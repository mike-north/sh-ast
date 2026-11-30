/** Checks pnpm workspace exclusions against npm package publication times. */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const workspaceFile = 'pnpm-workspace.yaml';
const defaultAge = 1440;
const defaultRegistry = 'https://registry.npmjs.org/';
const exactVersion =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-z\d-]+(?:\.[a-z\d-]+)*)?(?:\+[a-z\d-]+(?:\.[a-z\d-]+)*)?$/i;
const quotedScalar = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'/;
const flowItem = new RegExp(
  String.raw`^(?:${quotedScalar.source}|[^,'"\[\]#][^,\[\]#]*?)(?=\s*(?:,|\]|$)|\s+#)`,
);
const blockItem = new RegExp(
  `^\\s*-\\s+(${quotedScalar.source}|[^\\s'"][^\\r\\n]*?)(?:\\s+#.*)?\\s*$`,
);

function scalar(text) {
  if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('"')) return JSON.parse(text);
  return text;
}

function isBlank(text) {
  return text === '' || text.startsWith('#');
}

/** Reads plain and quoted strings from a flow sequence while retaining their source lines. */
function flowExclusions(lines, start, openingLine) {
  const entries = [];
  let needsEntry = true;
  for (let index = start; index < lines.length; index++) {
    let text = (index === start ? openingLine.slice(1) : lines[index]).trim();
    while (!isBlank(text)) {
      if (text.startsWith(']') && isBlank(text.slice(1).trim())) return entries;
      if (needsEntry) {
        const match = flowItem.exec(text);
        if (!match) break;
        entries.push({ selector: scalar(match[0]), line: index + 1, flow: true });
        text = text.slice(match[0].length).trimStart();
      } else {
        if (!text.startsWith(',')) break;
        text = text.slice(1).trimStart();
      }
      needsEntry = !needsEntry;
    }
    if (!isBlank(text)) break;
  }
  throw new Error(`${workspaceFile}:${start + 1}: Invalid minimumReleaseAgeExclude flow list`);
}

function findSetting(lines, name) {
  const key = new RegExp(`^(["']?)${name}\\1\\s*:(?:\\s+(.*)|$)`);
  const index = lines.findIndex((line) => key.test(line));
  return index === -1
    ? { index, value: '' }
    : { index, value: key.exec(lines[index])[2]?.trim() ?? '' };
}

/** Reads top-level numeric settings and block or flow lists of one-line selectors. */
function workspaceSettings(workspace) {
  const lines = workspace.replace(/^\uFEFF/, '').split(/\r?\n/);
  const ageSetting = findSetting(lines, 'minimumReleaseAge');
  const age = isBlank(ageSetting.value)
    ? defaultAge
    : Number(scalar(ageSetting.value.split(/\s+#/, 1)[0]));
  if (!Number.isFinite(age) || age < 0) {
    throw new Error(
      `${workspaceFile}:${ageSetting.index + 1}: minimumReleaseAge must be a non-negative number of minutes`,
    );
  }

  const { index: start, value } = findSetting(lines, 'minimumReleaseAgeExclude');
  if (start === -1) return { age, entries: [] };
  if (value.startsWith('[')) return { age, entries: flowExclusions(lines, start, value) };

  const entries = [];
  if (!isBlank(value)) {
    throw new Error(`${workspaceFile}:${start + 1}: minimumReleaseAgeExclude must be a list`);
  }
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (isBlank(line.trim())) continue;
    const match = blockItem.exec(line);
    if (match) {
      entries.push({ selector: scalar(match[1]), line: index + 1, flow: false });
    } else if (/^\S/.test(line) && !line.startsWith('- ')) {
      break;
    } else {
      throw new Error(
        `${workspaceFile}:${index + 1}: Expected a minimumReleaseAgeExclude list entry`,
      );
    }
  }
  return { age, entries };
}

async function publicationTimes(name, registry, fetch) {
  const base = new URL(registry);
  const packagePath = encodeURIComponent(name).replace(/^%40/, '@');
  base.pathname = base.pathname.replace(/\/?$/, '/') + packagePath;
  const response = await fetch(base, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const metadata = await response.json();
  if (!metadata?.time || typeof metadata.time !== 'object' || Array.isArray(metadata.time)) {
    throw new Error('missing publication times');
  }
  return metadata.time;
}

function expiredPins(versions, times, cutoff) {
  return versions.flatMap((version) => {
    const registryVersion = version.split('+', 1)[0];
    if (!Object.hasOwn(times, registryVersion)) return [];
    const published = times[registryVersion];
    const timestamp = typeof published === 'string' ? Date.parse(published) : NaN;
    if (!Number.isFinite(timestamp)) throw new Error(`invalid publication time for ${version}`);
    return timestamp <= cutoff ? [{ version, published }] : [];
  });
}

/** Reports expired exact pins and returns a process exit code. */
export async function checkReleaseAgeExclusions(
  workspace,
  {
    now = Date.now(),
    registry = process.env.npm_config_registry || defaultRegistry,
    fetch = globalThis.fetch,
    githubActions = process.env.GITHUB_ACTIONS === 'true',
    report = console.log,
  } = {},
) {
  const { age, entries } = workspaceSettings(workspace);
  const cutoff = now - age * 60_000;
  const timesByName = new Map();
  let exitCode = 0;
  function fail(line, message) {
    exitCode = 1;
    if (githubActions) {
      const escaped = message
        .replaceAll('%', '%25')
        .replaceAll('\r', '%0D')
        .replaceAll('\n', '%0A');
      report(`::error file=${workspaceFile},line=${line}::${escaped}`);
    } else {
      report(`${workspaceFile}:${line}: ${message}`);
    }
  }

  for (const { selector, line, flow } of entries) {
    const pin = /^((?:@[\w.-]+\/)?[\w.-]+)@(.+)$/.exec(selector);
    const versions = pin?.[2].split(/\s*\|\|\s*/);
    if (!versions?.every((version) => exactVersion.test(version))) {
      report(`${JSON.stringify(selector)} has no exact version pin and never expires.`);
      continue;
    }

    const name = pin[1];
    try {
      if (!timesByName.has(name)) timesByName.set(name, publicationTimes(name, registry, fetch));
      const expired = expiredPins(versions, await timesByName.get(name), cutoff);
      for (const { version, published } of expired) {
        const removeEntry = flow ? 'Remove this entry from the list' : 'Remove this line';
        const hint =
          expired.length === versions.length ? removeEntry : `Remove ${version} from this line`;
        fail(line, `${name}@${version} expired (published ${published}). ${hint}.`);
      }
    } catch (error) {
      fail(line, `Could not check npm registry publication times for ${name}: ${error.message}`);
    }
  }
  return exitCode;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.exitCode = await checkReleaseAgeExclusions(await readFile(workspaceFile, 'utf8'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
