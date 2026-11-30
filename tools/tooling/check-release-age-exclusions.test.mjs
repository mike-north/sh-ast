import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkReleaseAgeExclusions } from '../check-release-age-exclusions.mjs';

const now = Date.parse('2026-11-30T00:00:00Z');
const yesterday = '2026-11-29T00:00:00Z';
const recent = '2026-11-29T23:30:00Z';

async function check(workspace, time = {}, overrides = {}) {
  const urls = [];
  const messages = [];
  const exitCode = await checkReleaseAgeExclusions(workspace, {
    now,
    registry: 'https://registry.npmjs.org/',
    githubActions: false,
    report: (message) => messages.push(message),
    fetch: async (url) => {
      urls.push(String(url));
      return Response.json({ time });
    },
    ...overrides,
  });
  return { exitCode, messages, urls };
}

test('an exact pin expires at the default 1440-minute boundary and annotates its YAML line', async () => {
  const { exitCode, messages, urls } = await check(
    'minimumReleaseAgeExclude:\r\n  # 一時的 🐚 e\u0301\r\n  - example@1.2.3 # Remove tomorrow\r\n',
    { '1.2.3': yesterday },
    { githubActions: true },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(urls, ['https://registry.npmjs.org/example']);
  assert.match(messages.join('\n'), /example@1\.2\.3.*2026-11-29T00:00:00Z.*remove this line/i);
  assert.ok(
    messages.some((message) => message.startsWith('::error file=pnpm-workspace.yaml,line=3::')),
  );
});

test('a fresh exact pin passes', async () => {
  const { exitCode, messages } = await check('minimumReleaseAgeExclude:\n- example@1.2.3\n', {
    '1.2.3': recent,
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(messages, []);
});

test('bare names, globs and version ranges are informational without registry lookups', async () => {
  const { exitCode, messages, urls } = await check(
    `minimumReleaseAgeExclude:\n  - example\n  - '@eslint-sh/*'\n  - example@^1.2.3\n`,
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(urls, []);
  assert.equal(messages.length, 3);
  assert.match(messages[0], /example.*never expires/);
  assert.match(messages[1], /@eslint-sh\/\*.*never expires/);
  assert.match(messages[2], /example@\^1\.2\.3.*never expires/);
});

test('the workspace minimumReleaseAge is used in minutes', async () => {
  const { exitCode } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.3\n"minimumReleaseAge": 30 # Minutes\n',
    { '1.2.3': recent },
  );
  assert.equal(exitCode, 1);
});

test('an unpublished version passes', async () => {
  const { exitCode, urls } = await check('minimumReleaseAgeExclude:\n  - example@1.2.3\n', {
    '1.2.2': yesterday,
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(urls, ['https://registry.npmjs.org/example']);
});

test('an unpublished package passes on a registry 404', async () => {
  const { exitCode } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.3\n',
    {},
    {
      fetch: async () => new Response(null, { status: 404 }),
    },
  );
  assert.equal(exitCode, 0);
});

test('a scoped prerelease is looked up under the configured registry path', async () => {
  const { exitCode, urls } = await check(
    'minimumReleaseAgeExclude: ["@scope/example@1.2.3-rc.1+build.2"]\n',
    { '1.2.3-rc.1': yesterday },
    { registry: 'https://npm.example.test/npm' },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(urls, ['https://npm.example.test/npm/@scope%2Fexample']);
});

test('a pin list reports only expired versions and keeps the fresh and unpublished versions', async () => {
  const { exitCode, messages, urls } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.3 || 1.2.4 || 1.2.5\n',
    { '1.2.3': yesterday, '1.2.4': recent },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(urls, ['https://registry.npmjs.org/example']);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /example@1\.2\.3.*remove 1\.2\.3 from this line/i);
  assert.doesNotMatch(messages[0], /1\.2\.[45]/);
});

test('a pin list with every version expired can be removed in full', async () => {
  const { exitCode, messages } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.3 || 1.2.4\n',
    { '1.2.3': yesterday, '1.2.4': yesterday },
  );
  assert.equal(exitCode, 1);
  assert.match(messages.join('\n'), /example@1\.2\.3.*remove this line/i);
  assert.match(messages.join('\n'), /example@1\.2\.4.*remove this line/i);
});

test('a workspace without an exclusions key passes without contacting the registry', async () => {
  const result = await check(
    'packages:\n  - packages/*\nbootConfig:\n  minimumReleaseAgeExclude:\n    - example@1.2.3\n',
  );
  assert.deepEqual(result, { exitCode: 0, messages: [], urls: [] });
});

test('a flow list uses the line of each entry for annotations', async () => {
  const { exitCode, messages } = await check(
    `minimumReleaseAgeExclude: [ # Temporary exclusions
  example,
  'example@1.2.3',
]
`,
    { '1.2.3': yesterday },
    { githubActions: true },
  );
  assert.equal(exitCode, 1);
  assert.ok(
    messages.some((message) => message.startsWith('::error file=pnpm-workspace.yaml,line=3::')),
  );
});

test('registry and network failures fail the check with a clear message', async () => {
  for (const [fetch, detail] of [
    [async () => new Response(null, { status: 503 }), /HTTP 503/],
    [
      async () => {
        throw new Error('connection reset');
      },
      /connection reset/,
    ],
    [async () => Response.json({}), /missing publication times/],
    [async () => Response.json({ time: { '1.2.3': 'invalid' } }), /invalid publication time/],
  ]) {
    const { exitCode, messages } = await check(
      'minimumReleaseAgeExclude:\n- example@1.2.3\n',
      {},
      { fetch },
    );
    assert.equal(exitCode, 1);
    assert.match(messages[0], /pnpm-workspace\.yaml:2:.*registry.*example/i);
    assert.match(messages[0], detail);
  }
});

test('the CLI honors npm_config_registry and reports an expired pin under GitHub Actions', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sh-ast-release-age-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'minimumReleaseAgeExclude:\n  - example@1.2.3\n');
  const mockFetch = `
    globalThis.fetch = async (url) => {
      if (String(url) !== 'https://npm.example.test/npm/example') throw new Error('Unexpected URL');
      return Response.json({ time: { '1.2.3': '2020-01-01T00:00:00Z' } });
    };
  `;
  const script = fileURLToPath(new URL('../check-release-age-exclusions.mjs', import.meta.url));
  const result = spawnSync(
    process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(mockFetch)}`, script],
    {
      cwd,
      env: {
        ...process.env,
        npm_config_registry: 'https://npm.example.test/npm',
        GITHUB_ACTIONS: 'true',
      },
      encoding: 'utf8',
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(
    result.stdout + result.stderr,
    /::error file=pnpm-workspace.yaml,line=2::.*2020-01-01T00:00:00Z/,
  );
});
