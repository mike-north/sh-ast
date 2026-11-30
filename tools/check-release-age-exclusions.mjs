/** Checks pnpm workspace exclusions against npm package publication times. */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const workspaceFile = 'pnpm-workspace.yaml';
const defaultAge = 1440;
const defaultRegistry = 'https://registry.npmjs.org/';
const semverNumber = String.raw`(?:0|[1-9]\d*)`;
const prereleaseIdentifier = String.raw`(?:${semverNumber}|\d*[a-zA-Z-][a-zA-Z\d-]*)`;
const exactVersion = new RegExp(
  String.raw`^v?${semverNumber}\.${semverNumber}\.${semverNumber}(?:-${prereleaseIdentifier}(?:\.${prereleaseIdentifier})*)?(?:\+[a-zA-Z\d-]+(?:\.[a-zA-Z\d-]+)*)?$`,
);
const packageNamePattern = /^(?:@[\w.-]+\/)?[\w.-]+$/;
const quotedScalar = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'/;
const flowItem = new RegExp(
  String.raw`^(?:${quotedScalar.source}|[^,'"\[\]#][^,\[\]#]*?)(?=\s*(?:,|\]|$)|\s+#)`,
);
const blockItem = new RegExp(
  `^\\s*-\\s+(${quotedScalar.source}|[^\\s'"][^\\r\\n]*?)(?:\\s+#.*)?\\s*$`,
);
const rootField = new RegExp(`^(${quotedScalar.source}|[\\w.-]+)\\s*:(?:\\s+(.*)|$)`);
const isoTimestamp =
  /^(\d{4}-\d{2}-\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?)(Z|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)$/;

function scalar(text) {
  if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('"')) return JSON.parse(text);
  return text;
}

function isBlank(text) {
  return text === '' || text.startsWith('#');
}

function indentation(line) {
  return line.length - line.trimStart().length;
}

function readSelector(text, index, flow) {
  if (/^[&*!|>[{]/.test(text)) {
    throw new Error(`${workspaceFile}:${index + 1}: Unsupported YAML anchor, alias, or list entry`);
  }
  return { selector: scalar(text), line: index + 1, flow };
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
        entries.push(readSelector(match[0], index, true));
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

function rootSettings(lines) {
  const start = lines.findIndex((line) => !isBlank(line.trim()));
  let index = start;
  // An optional document marker can precede the root mapping.
  if (index !== -1 && /^---(?:\s+#.*)?\s*$/.test(lines[index])) {
    do {
      index++;
    } while (index < lines.length && isBlank(lines[index].trim()));
  }
  const rootIndent = index === -1 || index === lines.length ? 0 : indentation(lines[index]);
  const settings = new Map();
  for (let lineIndex = index; lineIndex >= 0 && lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const text = line.trim();
    if (isBlank(text) || indentation(line) > rootIndent) continue;
    const match = rootField.exec(text);
    if (indentation(line) !== rootIndent || !match) {
      // Indentless sequence entries and flow closing delimiters can share the key indent.
      if (lineIndex > index && /^(?:-\s|[\]}]\s*(?:#.*)?$)/.test(text)) continue;
      throw new Error(`${workspaceFile}:${lineIndex + 1}: Unsupported top-level workspace YAML`);
    }
    const name = scalar(match[1]);
    if (name === '<<') {
      throw new Error(`${workspaceFile}:${lineIndex + 1}: Unsupported top-level YAML merge key`);
    }
    settings.set(name, { index: lineIndex, value: match[2]?.trim() ?? '' });
  }
  return { settings, rootIndent };
}

function settingValue(lines, field, rootIndent) {
  if (!field || !isBlank(field.value)) return field;
  let index = field.index + 1;
  while (index < lines.length && isBlank(lines[index].trim())) index++;
  if (index === lines.length) return undefined;
  const value = lines[index].trim();
  if (indentation(lines[index]) > rootIndent || /^-\s/.test(value)) return { index, value };
  return undefined;
}

function blockExclusions(lines, start, rootIndent) {
  const entries = [];
  const listIndent = indentation(lines[start]);
  for (let index = start; index < lines.length; index++) {
    const line = lines[index];
    if (isBlank(line.trim())) continue;
    const indent = indentation(line);
    if (indent < listIndent || (indent === rootIndent && rootField.test(line.trim()))) break;
    const match = blockItem.exec(line);
    if (indent !== listIndent || !match) {
      throw new Error(
        `${workspaceFile}:${index + 1}: Expected a minimumReleaseAgeExclude list entry`,
      );
    }
    entries.push(readSelector(match[1], index, false));
  }
  return entries;
}

/** Reads top-level numeric settings and block or flow lists of one-line selectors. */
function workspaceSettings(workspace) {
  const lines = workspace.replace(/^\uFEFF/, '').split(/\r?\n/);
  const { settings, rootIndent } = rootSettings(lines);
  const ageSetting = settingValue(lines, settings.get('minimumReleaseAge'), rootIndent);
  const ageText = ageSetting && scalar(ageSetting.value.split(/\s+#/, 1)[0]).trim();
  const age = ageText === undefined ? defaultAge : Number(ageText);
  if (ageText === '' || !Number.isFinite(age) || age < 0) {
    throw new Error(
      `${workspaceFile}:${ageSetting.index + 1}: minimumReleaseAge must be a non-negative number of minutes`,
    );
  }

  const field = settings.get('minimumReleaseAgeExclude');
  const exclusion = settingValue(lines, field, rootIndent);
  if (!exclusion) return { age, entries: [] };
  const { index, value } = exclusion;
  if (value.startsWith('[')) return { age, entries: flowExclusions(lines, index, value) };
  if (index === field.index) {
    throw new Error(`${workspaceFile}:${index + 1}: minimumReleaseAgeExclude must be a list`);
  }
  return { age, entries: blockExclusions(lines, index, rootIndent) };
}

function isMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function packument(name, registry, fetch) {
  const base = new URL(registry);
  const packagePath = encodeURIComponent(name).replace(/^%40/, '@');
  base.pathname = base.pathname.replace(/\/?$/, '/') + packagePath;
  const response = await fetch(base, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  const metadata = await response.json();
  if (!isMap(metadata?.time)) throw new Error('missing publication times');
  if (!isMap(metadata.versions)) throw new Error('missing versions map');
  return metadata;
}

function parsePublicationTime(published) {
  const match = typeof published === 'string' && isoTimestamp.exec(published);
  if (!match) return NaN;
  const [, date, time, zone] = match;
  // Date.parse can roll invalid calendar dates forward. Check the date before applying the offset.
  const midnight = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) {
    return NaN;
  }
  return Date.parse(`${date}${time}${zone.length === 3 ? `${zone}:00` : zone}`);
}

function expiredPins(pins, { time, versions }, cutoff) {
  return pins.flatMap((version) => {
    const registryVersion = version.split('+', 1)[0].replace(/^v/, '');
    if (!Object.hasOwn(time, registryVersion)) {
      if (Object.hasOwn(versions, registryVersion)) {
        throw new Error(`missing publication time for ${version}`);
      }
      return [];
    }
    const published = time[registryVersion];
    const timestamp = parsePublicationTime(published);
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
  const packuments = new Map();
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
    // pnpm skips the leading scope marker when looking for a version separator.
    const separator = selector.indexOf('@', selector.startsWith('@') ? 1 : 0);
    if (separator === -1) {
      report(`${JSON.stringify(selector)} has no exact version pin and never expires.`);
      continue;
    }

    const name = selector.slice(0, separator);
    const versions = selector
      .slice(separator + 1)
      .split('||')
      .map((version) => version.trim());
    if (
      !packageNamePattern.test(name) ||
      !versions.every((version) => exactVersion.test(version))
    ) {
      fail(
        line,
        `Unsupported minimumReleaseAgeExclude selector ${JSON.stringify(selector)}. Use an exact pin or a bare package name or glob.`,
      );
      continue;
    }

    try {
      if (!packuments.has(name)) packuments.set(name, packument(name, registry, fetch));
      const expired = expiredPins(versions, await packuments.get(name), cutoff);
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
