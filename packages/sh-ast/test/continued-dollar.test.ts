/**
 * Pins the parse of a dollar followed by a backslash-LF continuation before a
 * brace, a double quote, or the Zsh tilde modifier (sh-ast#129). Shells join
 * the lines before deciding what the dollar starts, so the expansion must
 * begin at the original dollar. Expected offsets are hand-derived from the
 * source bytes: `f p$\<LF>` puts the dollar at offset 3 and the tail at 6.
 */
import { describe, expect, it } from 'vitest';
import {
  LangBash,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  nodeEnd,
  nodePos,
  parseSync,
  printSync,
} from '../src/index.js';
import type { LangVariant, Word, WordPart } from '../src/index.js';

const prefix = 'f p$\\\n';

function argument(source: string, Variant: LangVariant): Word {
  const call = parseSync(source, { Variant }).Stmts?.[0]?.Cmd;
  if (call?.Type !== 'CallExpr') throw new Error('expected a call');
  const word = call.Args?.[1];
  if (!word) throw new Error('expected a second argument');
  return word;
}

function wordParts(source: string, Variant: LangVariant): WordPart[] {
  return (argument(source, Variant).Parts ?? []).map((part) => {
    if (!part) throw new Error('expected a word part');
    return part;
  });
}

function parts(source: string, Variant: LangVariant): [string, number, number][] {
  return wordParts(source, Variant).map((part) => [
    part.Type,
    nodePos(part).Offset,
    nodeEnd(part).Offset,
  ]);
}

describe('continuation between a dollar and its expansion (sh-ast#129)', () => {
  it.each([
    ['Bash', LangBash],
    ['POSIX', LangPOSIX],
    ['Zsh', LangZsh],
    ['mksh', LangMirBSDKorn],
  ] as const)('%s: braced parameter expansion starts at the dollar', (_name, Variant) => {
    const source = `${prefix}{a:-x}`;
    expect(parts(source, Variant)).toEqual([
      ['Lit', 2, 3],
      ['ParamExp', 3, 12],
    ]);
    expect(printSync(parseSync(source, { Variant }))).toBe('f p${a:-x}\n');
  });

  it('Bash: a comma after the name is case modification, not a brace list', () => {
    expect(parts(`${prefix}{a,b}`, LangBash)).toEqual([
      ['Lit', 2, 3],
      ['ParamExp', 3, 11],
    ]);
  });

  it.each([
    ['Bash', LangBash],
    ['mksh', LangMirBSDKorn],
  ] as const)('%s: a double quote forms a dollar-quoted string', (_name, Variant) => {
    const source = `${prefix}"rintf"`;
    const quoted = wordParts(source, Variant).at(1);
    expect(quoted?.Type).toBe('DblQuoted');
    expect(quoted?.Type === 'DblQuoted' && quoted.Dollar).toBe(true);
    expect(parts(source, Variant)).toEqual([
      ['Lit', 2, 3],
      ['DblQuoted', 3, 13],
    ]);
  });

  it('Zsh: the tilde modifier stays part of the parameter expansion', () => {
    expect(parts(`${prefix}~root/x`, LangZsh)).toEqual([
      ['Lit', 2, 3],
      ['ParamExp', 3, 11],
      ['Lit', 11, 13],
    ]);
  });
});
