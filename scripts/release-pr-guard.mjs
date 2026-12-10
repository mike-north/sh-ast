import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';

const [base, branch, headRepository, author] = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

try {
  if (!base || !branch || !headRepository || !author) throw new Error('Missing PR context');
  // Only the Changesets action's PR from this repository gets the exemption.
  if (
    branch === 'changeset-release/main' &&
    headRepository === 'mike-north/sh-ast' &&
    author === 'github-actions[bot]'
  ) {
    console.log('Changesets Version Packages PR.');
  } else {
    const tree = (ref) => {
      const files = new Set(
        git('ls-tree', '-r', '--name-only', '-z', ref).split('\0').filter(Boolean),
      );
      // Changesets selects Yarn first when a Yarn lock and workspace declaration both exist.
      if (files.has('yarn.lock') && files.has('package.json')) {
        const { workspaces } = JSON.parse(git('show', `${ref}:package.json`));
        if (Array.isArray(workspaces) || Array.isArray(workspaces?.packages))
          throw new Error('Yarn workspace detected; update the release PR guard.');
      }
      // Keep discovery aligned with pnpm's workspace declaration; fail closed if it changes.
      const workspace = git('show', `${ref}:pnpm-workspace.yaml`);
      const flow =
        /^packages:[ \t]*\[[ \t]*['\"]?packages\/\*['\"]?[ \t]*\][ \t]*(?:#[^\r\n]*)?$/m.test(
          workspace,
        );
      if (
        (workspace.match(/^packages:/gm) ?? []).length !== 1 ||
        (!flow &&
          !/^packages:[ \t]*(?:#[^\r\n]*)?\r?\n[ \t]+-[ \t]+['\"]?packages\/\*['\"]?[ \t]*(?:#[^\r\n]*)?\r?\n(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*(?=[^ \t#\r\n-]|(?![\s\S]))/m.test(
            workspace,
          ))
      )
        throw new Error('Workspace package patterns changed; update the release PR guard.');
      const manifests = new Map();
      for (const path of files) {
        if (
          path !== 'package.json' &&
          !/^packages\/(?!node_modules\/|\.)[^/]+\/package\.json$/.test(path)
        )
          continue;
        const manifest = JSON.parse(git('show', `${ref}:${path}`));
        if (manifest.private !== true)
          manifests.set(path, { name: manifest.name, version: manifest.version });
      }
      return { files, manifests };
    };
    const before = tree(base);
    const after = tree('HEAD');
    const changed = new Set(
      git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD').split('\0').filter(Boolean),
    );
    const violations = [];
    for (const path of new Set([...before.manifests.keys(), ...after.manifests.keys()])) {
      if (
        !before.manifests.has(path) ||
        !after.manifests.has(path) ||
        JSON.stringify(before.manifests.get(path)) !== JSON.stringify(after.manifests.get(path))
      )
        violations.push(`${path}: package name or version changed`);
      const changelog = posix.join(posix.dirname(path), 'CHANGELOG.md');
      if (changed.has(changelog)) violations.push(`${changelog}: changed`);
    }
    if (violations.length) {
      throw new Error(
        `${violations.join('\n')}\nVersions are set by changesets: add a .changeset/*.md file instead.`,
      );
    }
    console.log('Published package versions and changelogs are unchanged.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
