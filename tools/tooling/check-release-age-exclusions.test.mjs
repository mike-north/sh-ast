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
const pinnedWorkspace = 'minimumReleaseAgeExclude:\n  - example@1.2.3\n';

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
      return Response.json({
        time,
        versions: Object.fromEntries(Object.keys(time).map((version) => [version, {}])),
      });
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

test('bare names and pnpm globs are informational without registry lookups', async () => {
  const { exitCode, messages, urls } = await check(
    `minimumReleaseAgeExclude:\n  - sh-ast\n  - '@eslint-sh/*'\n  - example-*\n  - example-*/*\n`,
  );
  assert.equal(exitCode, 0);
  assert.deepEqual(urls, []);
  assert.equal(messages.length, 4);
  assert.match(messages[0], /sh-ast.*never expires/);
  assert.match(messages[1], /@eslint-sh\/\*.*never expires/);
  assert.match(messages[2], /example-\*.*never expires/);
  assert.match(messages[3], /example-\*\/\*.*never expires/);
});

for (const selector of [
  'name@^1.2',
  'name@latest',
  '@scope/example@',
  '@scope/*@1.2.3',
  'example@1.2.3 || 1.2.4.5',
  'example@1.2.3-01',
]) {
  test(`a non-exact version selector fails loudly (${selector})`, async () => {
    const { exitCode, messages, urls } = await check(
      `minimumReleaseAgeExclude:\n  - ${JSON.stringify(selector)}\n`,
      {},
      { githubActions: true },
    );
    assert.equal(exitCode, 1);
    assert.deepEqual(urls, []);
    assert.match(
      messages[0],
      /^::error file=pnpm-workspace\.yaml,line=2::.*Unsupported minimumReleaseAgeExclude selector/,
    );
    assert.ok(messages[0].includes(selector));
  });
}

test('a v-prefixed exact pin uses the unprefixed registry version', async () => {
  const { exitCode, messages, urls } = await check(
    'minimumReleaseAgeExclude:\n  - example@v1.2.3\n',
    { '1.2.3': yesterday },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(urls, ['https://registry.npmjs.org/example']);
  assert.match(messages[0], /example@v1\.2\.3 expired.*Remove this line/);
});

test('a v-prefixed pin in a mixed list keeps its spelling in the edit hint', async () => {
  const { exitCode, messages } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.4 || v1.2.3\n',
    { '1.2.3': yesterday, '1.2.4': recent },
  );
  assert.equal(exitCode, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /example@v1\.2\.3 expired.*Remove v1\.2\.3 from this line/);
});

test('the workspace minimumReleaseAge is used in minutes', async () => {
  const { exitCode } = await check(
    'minimumReleaseAgeExclude:\n  - example@1.2.3\n"minimumReleaseAge": 30 # Minutes\n',
    { '1.2.3': recent },
  );
  assert.equal(exitCode, 1);
});

test('a quoted numeric age overrides the default threshold', async () => {
  const result = await check('minimumReleaseAge: "43200"\n' + pinnedWorkspace, {
    '1.2.3': yesterday,
  });
  assert.deepEqual(result, {
    exitCode: 0,
    messages: [],
    urls: ['https://registry.npmjs.org/example'],
  });
});

test('a quoted nonnumeric age fails loudly', async () => {
  await assert.rejects(
    check('minimumReleaseAge: " "\n' + pinnedWorkspace, { '1.2.3': yesterday }),
    /pnpm-workspace\.yaml:1: minimumReleaseAge must be a non-negative number of minutes/,
  );
});

test('a successful packument missing the pin in both maps passes', async () => {
  const { exitCode, urls } = await check('minimumReleaseAgeExclude:\n  - example@1.2.3\n', {
    '1.2.2': yesterday,
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(urls, ['https://registry.npmjs.org/example']);
});

for (const status of [404, 206]) {
  test(`an HTTP ${status} registry response fails`, async () => {
    const { exitCode, messages } = await check(
      pinnedWorkspace,
      {},
      {
        fetch: async () => Response.json({ time: {}, versions: {} }, { status }),
      },
    );
    assert.equal(exitCode, 1);
    assert.match(messages[0], new RegExp(`HTTP ${status}`));
  });
}

test('registry redirects fail without fetching the destination', async () => {
  const { exitCode, messages } = await check(
    pinnedWorkspace,
    {},
    {
      fetch: async (_url, { redirect }) =>
        redirect === 'manual'
          ? Response.redirect('https://npm.example.test', 302)
          : Response.json({ time: {}, versions: {} }),
    },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /HTTP 302/);
});

test('a listed version with no publication time fails', async () => {
  const { exitCode, messages } = await check(
    pinnedWorkspace,
    {},
    {
      fetch: async () => Response.json({ time: {}, versions: { '1.2.3': {} } }),
    },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /missing publication time for 1\.2\.3/);
});

test('a packument with no versions map cannot establish that a pin is unpublished', async () => {
  const { exitCode, messages } = await check(
    pinnedWorkspace,
    {},
    {
      fetch: async () => Response.json({ time: {} }),
    },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /missing versions/);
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

test('indented root keys are read without treating nested settings as root keys', async () => {
  const { exitCode, messages } = await check(
    `  bootConfig:
    minimumReleaseAgeExclude: []
  minimumReleaseAgeExclude:
    - example@1.2.3
`,
    { '1.2.3': yesterday },
    { githubActions: true },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /^::error file=pnpm-workspace\.yaml,line=4::/);
});

test('an indented minimumReleaseAge value on the next line sets the cutoff', async () => {
  const { exitCode, messages } = await check(
    "minimumReleaseAge: # In minutes\n  '30'\n" + pinnedWorkspace,
    { '1.2.3': recent },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /example@1\.2\.3 expired/);
});

test('an indented flow list on the next line uses the entry line for annotations', async () => {
  const { exitCode, messages } = await check(
    `  minimumReleaseAgeExclude:
    # Temporary exclusions
    [
      example@1.2.3,
    ]
`,
    { '1.2.3': yesterday },
    { githubActions: true },
  );
  assert.equal(exitCode, 1);
  assert.match(messages[0], /^::error file=pnpm-workspace\.yaml,line=4::/);
});

test('an indented empty flow list passes without a lookup', async () => {
  const result = await check('minimumReleaseAgeExclude:\n  []\n');
  assert.deepEqual(result, { exitCode: 0, messages: [], urls: [] });
});

test('an unsupported root flow mapping fails loudly', async () => {
  await assert.rejects(
    check('{ minimumReleaseAgeExclude: ["example@1.2.3"] }\n'),
    /pnpm-workspace\.yaml:1:.*top-level/,
  );
});

test('a list entry using a YAML alias fails loudly', async () => {
  await assert.rejects(
    check('example: &pin example@1.2.3\nminimumReleaseAgeExclude:\n  - *pin\n'),
    /pnpm-workspace\.yaml:3:.*(?:anchor|alias)/,
  );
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
    [async () => new Response('not JSON'), /JSON/],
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

for (const published of [
  'invalid',
  '2026-11-31T00:00:00.000Z',
  '2025-02-29T00:00:00Z',
  '2026-11-30T00:00:00',
]) {
  test(`rejects an invalid publication timestamp (${published})`, async () => {
    const { exitCode, messages } = await check(pinnedWorkspace, { '1.2.3': published });
    assert.equal(exitCode, 1);
    assert.match(messages[0], /invalid publication time for 1\.2\.3/);
  });
}

test('explicit offsets are applied before comparing timestamps at millisecond precision', async () => {
  const expired = await check(pinnedWorkspace, { '1.2.3': '2026-11-28T23:00:00.000-01:00' });
  assert.equal(expired.exitCode, 1);
  assert.match(expired.messages[0], /example@1\.2\.3 expired/);
  const fresh = await check(pinnedWorkspace, { '1.2.3': '2026-11-29T05:30:00.001+05:30' });
  assert.equal(fresh.exitCode, 0);
});

test('the CLI honors npm_config_registry and reports an expired pin under GitHub Actions', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'sh-ast-release-age-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'pnpm-workspace.yaml'), 'minimumReleaseAgeExclude:\n  - example@1.2.3\n');
  const mockFetch = `
    globalThis.fetch = async (url) => {
      if (String(url) !== 'https://npm.example.test/npm/example') throw new Error('Unexpected URL');
      return Response.json({
        time: { '1.2.3': '2020-01-01T00:00:00Z' },
        versions: { '1.2.3': {} },
      });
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
