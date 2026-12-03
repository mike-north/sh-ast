/** Dialect-specific arithmetic delimiters and fallback (sh-ast#125). */
import { describe, expect, it } from 'vitest';
import {
  Add,
  LangBash,
  LangBats,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  Neq,
  ParseError,
  newPos,
  nodeEnd,
  parseSync,
  parseWithPositionsSync,
  printSync,
  walk,
} from '../src/index.js';
import { firstNode, nodes } from './regression-helpers.js';
import type { LangVariant } from '../src/index.js';

const continuation = '\\\n';
const splitOpener = `$(${continuation}(`;
const dialects = [
  ['Bash', LangBash],
  ['Bats', LangBats],
  ['POSIX', LangPOSIX],
  ['mksh', LangMirBSDKorn],
  ['Zsh', LangZsh],
] as const;

function stableFormat(source: string, Variant: LangVariant): string {
  const formatted = printSync(parseSync(source, { Variant }));
  if (typeof formatted !== 'string') throw new Error('Expected UTF-8 output');
  expect(printSync(parseSync(formatted, { Variant }))).toBe(formatted);
  return formatted;
}

describe.each(dialects)('%s arithmetic delimiters (#125)', (_name, Variant) => {
  it.each([
    ['continued inequality', `1 !${continuation}= 2`, Neq],
    ['split arithmetic opener', '1+2', Add],
  ] as const)('parses $0 as arithmetic', (_case, expr, op) => {
    const source = `printf '<%s>\\n' "${splitOpener}${expr}))"\n`;
    for (const input of [source, stableFormat(source, Variant)]) {
      const file = parseSync(input, { Variant });
      expect(firstNode(file, 'ArithmExp').X).toMatchObject({ Type: 'BinaryArithm', Op: op });
      expect(nodes(file).some(({ Type }) => Type === 'CmdSubst')).toBe(false);
    }
  });

  it('uses the physical end of a split closer or a Zsh command substitution', () => {
    const source = `printf '%s' 🐚é界 $((1)${continuation}${continuation})tail\n`;
    const { File, Positions } = parseWithPositionsSync(source, { Variant });
    const parts = firstNode(File, 'CallExpr').Args?.at(-1)?.Parts;
    const expansion = parts?.[0];
    if (expansion?.Type !== 'ArithmExp' && expansion?.Type !== 'CmdSubst') {
      throw new Error('Expected an expansion');
    }
    const end = { Offset: 33, Line: 3, Col: 2, IsValid: true };
    expect(Positions.get(expansion)?.End).toMatchObject(end);
    expect(nodeEnd(structuredClone(expansion))).toMatchObject(end);
    expect(parts?.[1]).toMatchObject({ Value: 'tail', ValuePos: end });
    if (Variant === LangZsh) {
      expect(expansion).toMatchObject({
        Type: 'CmdSubst',
        Right: { Offset: 32, Line: 3, Col: 1 },
        Stmts: [{ Cmd: { Type: 'Subshell' } }],
      });
    } else {
      expect(expansion).toMatchObject({
        Type: 'ArithmExp',
        Right: { Offset: 27, Line: 1, Col: 28 },
        RightEnd: end,
      });
    }
    const printed = stableFormat(source, Variant);
    const reparsed = firstNode(parseSync(printed, { Variant }), 'CallExpr').Args?.at(-1)?.Parts;
    expect(reparsed?.map((part) => part?.Type)).toEqual([expansion.Type, 'Lit']);
  });

  it.each(['$((', splitOpener])('applies the dialect fallback for opener %j', (opener) => {
    const source = `printf '<%s>\\n' "${opener}${continuation}printf first); printf second)"\n`;
    if (Variant === LangPOSIX) {
      expect(() => parseSync(source, { Variant })).toThrow(ParseError);
      return;
    }
    for (const input of [source, stableFormat(source, Variant)]) {
      const file = parseSync(input, { Variant });
      const substitution = firstNode(file, 'CmdSubst');
      if (Variant === LangZsh) {
        expect(substitution.Stmts).toMatchObject([
          {
            Cmd: {
              Type: 'CallExpr',
              Args: [{ Parts: [{ Value: 'printf' }] }, { Parts: [{ Value: 'first' }] }],
            },
          },
        ]);
        expect(firstNode(file, 'DblQuoted').Parts?.[1]).toMatchObject({
          Type: 'Lit',
          Value: '; printf second)',
        });
      } else {
        expect(substitution.Stmts).toMatchObject([
          { Cmd: { Type: 'Subshell' } },
          {
            Cmd: {
              Type: 'CallExpr',
              Args: [{ Parts: [{ Value: 'printf' }] }, { Parts: [{ Value: 'second' }] }],
            },
          },
        ]);
      }
    }
  });
});

it('keeps RightEnd invalid for a contiguous arithmetic closer', () => {
  const arithmetic = firstNode(parseSync('echo $((1))\n'), 'ArithmExp');
  expect(arithmetic.RightEnd.IsValid).toBe(false);
  expect(nodeEnd(arithmetic)).toMatchObject({ Offset: 11, Line: 1, Col: 12 });
});

it('uses the live split closer to order a statement comment inside the span', () => {
  const file = parseSync(`echo 🐚é界 $((1)${continuation})\n`);
  const arithmetic = firstNode(file, 'ArithmExp');
  const stmt = firstNode(file, 'Stmt');
  stmt.Comments = [{ Type: 'Comment', Hash: newPos(23, 2, 1), Text: 'at the second parenthesis' }];
  const order: string[] = [];
  const recordOrder = () => {
    order.length = 0;
    walk(stmt, (node) => {
      if (node?.Type === 'Comment' || node?.Type === 'ArithmExp') order.push(node.Type);
      return true;
    });
    return order;
  };
  expect(recordOrder()).toEqual(['Comment', 'ArithmExp']);
  arithmetic.RightEnd = newPos(0, 0, 0);
  expect(recordOrder()).toEqual(['ArithmExp', 'Comment']);
});
