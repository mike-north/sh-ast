import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('scripts/release-pr-guard.mjs');

test('release PR guard compares published files in real Git histories', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-pr-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (path, contents) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', join(dir, 'empty-hooks'));
  mkdirSync(join(dir, 'empty-hooks'));
  write('pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");
  write('packages/example/package.json', '{"name":"example","version":"0.1.0"}\n');
  write('packages/example/CHANGELOG.md', '# Changelog\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const run = (branch = 'feature', owner = 'mike-north/sh-ast', author = 'github-actions[bot]') =>
    spawnSync(process.execPath, [script, base, branch, owner, author], {
      cwd: dir,
      encoding: 'utf8',
    });
  const reset = () => git('reset', '--hard', '-q', base);
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'change');
  };

  write('packages/example/package.json', '{"name":"example","version":"0.2.0"}\n');
  commit();
  let result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /versions are set by changesets.*\.changeset\/\*\.md/i);
  assert.equal(run('changeset-release/main').status, 0);
  assert.equal(run('changeset-release/main', 'fork/sh-ast').status, 1);
  assert.equal(run('changeset-release/main', 'mike-north/sh-ast', 'someone').status, 1);

  reset();
  write('packages/example/CHANGELOG.md', '# Changelog\n\nChanged\n');
  commit();
  assert.equal(run().status, 1);

  reset();
  write(
    'packages/example/package.json',
    '{"name":"example","version":"0.1.0","description":"new"}\n',
  );
  commit();
  assert.equal(run().status, 0);

  reset();
  write('.changeset/example.md', '---\n"example": minor\n---\n\nExample\n');
  commit();
  assert.equal(run().status, 0);

  reset();
  git('mv', 'packages/example', 'packages/renamed');
  commit();
  assert.equal(run().status, 1);

  reset();
  write('packages/example/package.json', '{"name":"renamed","version":"0.1.0"}\n');
  commit();
  assert.equal(run().status, 1);

  reset();
  write('fixtures/example/package.json', '{"name":"fixture","version":"1.0.0"}\n');
  commit();
  assert.equal(run().status, 0);

  reset();
  write('packages/.fixture/package.json', '{"name":"hidden-fixture","version":"1.0.0"}\n');
  commit();
  assert.equal(run().status, 0);

  reset();
  write(
    'pnpm-workspace.yaml',
    "packages: # Packages managed here.\n  - 'packages/*' # Workspace packages.\n# Build policy follows.\nallowBuilds: {}\n",
  );
  commit();
  assert.equal(run().status, 0);

  reset();
  write('pnpm-workspace.yaml', "packages: ['packages/*']\n");
  commit();
  assert.equal(run().status, 0);

  reset();
  write('pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n\n  - 'extras/*'\n");
  commit();
  assert.equal(run().status, 1);

  reset();
  write('package.json', '{"name":"root","private":true,"workspaces":["packages/*","extras/*"]}\n');
  write('yarn.lock', '# yarn\n');
  write('extras/new/package.json', '{"name":"new","version":"0.1.0"}\n');
  commit();
  assert.equal(run().status, 1);

  reset();
  write('packages/new/package.json', '{"name":"new","version":"0.1.0"}\n');
  commit();
  assert.equal(run().status, 1);
});
