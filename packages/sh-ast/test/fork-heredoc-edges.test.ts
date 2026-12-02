/** Heredoc closer positions cover the physical source bytes and end before LF. */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { LangPOSIX, LangZsh, parseSync, printSync } from '../src/index.js';
import { firstNode } from './regression-helpers.js';

const continuation = '\\\n';

function bash(script: string): { stdout: string; stderr: string } {
  const result = spawnSync(
    process.env.SH_AST_TEST_BASH ?? 'bash',
    ['--noprofile', '--norc', '-s'],
    { input: script, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  return { stdout: result.stdout, stderr: result.stderr };
}

describe('physical heredoc closer span (#131)', () => {
  it.each([
    {
      name: 'quoted CJK delimiter after emoji and a combining mark',
      source: "cat <<'界'\n🐚é\n界\n",
      closer: '界',
      start: { Offset: 20, Line: 3, Col: 1 },
      end: { Offset: 23, Line: 3, Col: 4 },
    },
    {
      name: 'CRLF with a literal CR in the delimiter',
      source: "cat <<'EOF'\r\n界\r\nEOF\r\n",
      closer: 'EOF\r',
      start: { Offset: 18, Line: 3, Col: 1 },
      end: { Offset: 22, Line: 3, Col: 5 },
    },
    {
      name: 'tab stripping before the quoted closer',
      source: "cat <<-'界'\n\t🐚é\n\t\t界\n",
      closer: '界',
      start: { Offset: 24, Line: 3, Col: 3 },
      end: { Offset: 27, Line: 3, Col: 6 },
    },
    {
      name: 'empty heredoc',
      source: 'cat <<EOF\nEOF\n',
      closer: 'EOF',
      start: { Offset: 10, Line: 2, Col: 1 },
      end: { Offset: 13, Line: 2, Col: 4 },
    },
  ])('reports byte positions for $name', ({ source, closer, start, end }) => {
    const redirect = firstNode(parseSync(source), 'Redirect');
    expect(redirect.ClosePos).toMatchObject({ ...start, IsValid: true });
    expect(redirect.CloseEnd).toMatchObject({ ...end, IsValid: true });
    const bytes = new TextEncoder().encode(source);
    expect(new TextDecoder().decode(bytes.slice(start.Offset, redirect.CloseEnd.Offset))).toBe(
      closer,
    );
    expect(bytes[redirect.CloseEnd.Offset]).toBe(0x0a);
  });

  it('leaves CloseEnd invalid for ordinary redirects and partial heredocs', () => {
    for (const source of ['cat <input\n', "cat <<'EOF'\nEOF\r\nlast"]) {
      const redirect = firstNode(parseSync(source), 'Redirect');
      expect(redirect.ClosePos.IsValid).toBe(false);
      expect(redirect.CloseEnd.IsValid).toBe(false);
    }
    expect(firstNode(parseSync('cat <<EOF\nEOF\n'), 'Redirect').Hdoc).toBeNull();
  });
});

describe('heredoc parser and printer edge cases (#128)', () => {
  it('recognizes the closer after an empty continuation in a plain heredoc', () => {
    const source = `cat <<EOF\n${continuation}EOF\nprintf 'after\\n'\n`;
    const file = parseSync(source);
    const redirect = firstNode(file, 'Redirect');
    expect(redirect.Hdoc).toBeNull();
    expect(redirect.ClosePos).toMatchObject({ Offset: 12, Line: 3, Col: 1 });
    expect(redirect.CloseEnd).toMatchObject({ Offset: 15, Line: 3, Col: 4 });
    const printed = printSync(file);
    expect(typeof printed).toBe('string');
    if (typeof printed !== 'string') throw new Error('Expected valid UTF-8 output');
    expect(printSync(parseSync(printed))).toBe(printed);
    const observed = { stdout: 'after\n', stderr: '' };
    expect(bash(source)).toEqual(observed);
    expect(bash(printed)).toEqual(observed);
  });

  it('preserves the unterminated Bash body and its EOF warning', () => {
    const source = "cat <<'EOF'\nEOF\r\nlast";
    const file = parseSync(source);
    expect(firstNode(file, 'Redirect').Hdoc?.Parts).toMatchObject([
      { Type: 'Lit', Value: 'EOF\r\nlast' },
    ]);
    expect(printSync(file)).toBe(source);
    const observed = bash(source);
    expect(observed.stdout).toBe('EOF\r\nlast\n');
    expect(observed.stderr).toMatch(/here-document .* delimited by end-of-file/u);
  });

  it('keeps the final partial backquote byte in POSIX mode', () => {
    const source = "printf '<%s>\\n' \"`wc -c <<-'EOF'\nEOF\r\nlast`\"\n";
    const file = parseSync(source, { Variant: LangPOSIX });
    expect(firstNode(file, 'Redirect').Hdoc?.Parts).toMatchObject([
      { Type: 'Lit', Value: 'EOF\r\nlast' },
    ]);
    expect(printSync(file)).toBe(source);
  });

  it.each([
    { name: 'literal NUL delimiter', opener: "$'\\0'", closer: '\0' },
    { name: 'literal control escape spelling', opener: "$'\\c@'", closer: 'c@' },
  ])('prints a Zsh ANSI-C heredoc with a $name', ({ opener, closer }) => {
    const source = `cat <<${opener}\nbody\n${closer}\nprintf 'after\\n'\n`;
    const file = parseSync(source, { Variant: LangZsh });
    expect(file.Stmts).toHaveLength(2);
    expect(firstNode(file, 'Redirect').CloseEnd.IsValid).toBe(true);
    expect(printSync(file)).toBe(source);
    expect(printSync(structuredClone(file))).toBe(source);
    // A proxy uses the validated JSON request instead of the packed fast path.
    expect(printSync(new Proxy(file, {}))).toBe(source);
  });
});
