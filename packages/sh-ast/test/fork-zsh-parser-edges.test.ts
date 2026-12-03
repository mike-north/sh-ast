/** Zsh function, expansion and heredoc regressions and the mksh EOF boundary. */
import { describe, expect, it } from 'vitest';
import {
  LangMirBSDKorn,
  LangZsh,
  ParseError,
  parseSync,
  parseWithPositionsSync,
  printSync,
} from '../src/index.js';
import { firstNode } from './regression-helpers.js';
import type { File } from '../src/index.js';

const continuation = '\\\n';
const dollar = `$${continuation}${continuation}`;
const zsh = { Variant: LangZsh } as const;

function roundTrip(file: File): File {
  const printed = printSync(file);
  if (typeof printed !== 'string') throw new Error('Expected UTF-8 output');
  const reparsed = parseSync(printed, zsh);
  expect(printSync(reparsed)).toBe(printed);
  return reparsed;
}

describe('Zsh function declarations (#135 and #137)', () => {
  it('keeps parentheses separate from a name ending in a literal dollar', () => {
    const file = parseSync(`f p/${dollar}()/end\n`, zsh);
    expect(printSync(file)).toBe('f p/$ () /end\n');
    expect(firstNode(roundTrip(file), 'FuncDecl')).toMatchObject({
      Names: [{ Value: 'f' }, { Value: 'p/$' }],
      Body: { Cmd: { Type: 'CallExpr', Args: [{ Parts: [{ Value: '/end' }] }] } },
    });
  });

  it('parses a keyword function with a raw dollar name and a block', () => {
    const file = parseSync('function p/$ { :; }\n', zsh);
    expect(firstNode(roundTrip(file), 'FuncDecl')).toMatchObject({
      RsrvWord: true,
      Name: { Value: 'p/$' },
      Body: { Cmd: { Type: 'Block' } },
    });
  });

  it('distinguishes a continued header from a function body on a new line', () => {
    const continued = parseSync(`function f ${continuation}p/$ () { :; }\n`, zsh);
    const separate = parseSync('function f\np/$ () { :; }\n', zsh);
    expect(firstNode(roundTrip(continued), 'FuncDecl')).toMatchObject({
      Names: [{ Value: 'f' }, { Value: 'p/$' }],
      Body: { Cmd: { Type: 'Block' } },
    });
    expect(firstNode(roundTrip(separate), 'FuncDecl')).toMatchObject({
      Name: { Value: 'f' },
      Body: { Cmd: { Type: 'FuncDecl', Name: { Value: 'p/$' } } },
    });
  });
});

describe('Zsh and mksh parser gaps (#138)', () => {
  it.each([
    ['(printf INNER)', { Type: 'CmdSubst' }],
    ['((1+2))', { Type: 'ArithmExp', Bracket: false }],
    ['[1+2]', { Type: 'ArithmExp' }],
    ['{v:-INNER}', { Type: 'ParamExp', Param: { Value: 'v' } }],
  ])('re-lexes %s as an expansion inside the continued group', (inner, part) => {
    const source = `printf '%s\\n' ${dollar}((printf %s "$${continuation}${inner}"))\n`;
    const original = parseSync(source, zsh);
    for (const file of [original, roundTrip(original)]) {
      const group = firstNode(file, 'CmdSubst');
      const call = firstNode(firstNode(group, 'Subshell'), 'CallExpr');
      expect(firstNode(call, 'DblQuoted').Parts).toMatchObject([part]);
    }
  });

  it('retains the nested command substitution in the continued group command name', () => {
    const source = `printf '%s\\n' ${dollar}(("$${continuation}(printf printf)" INNER))\n`;
    const original = parseSync(source, zsh);
    for (const file of [original, roundTrip(original)]) {
      const call = firstNode(firstNode(file, 'Subshell'), 'CallExpr');
      expect(call.Args?.[0]?.Parts).toMatchObject([
        {
          Type: 'DblQuoted',
          Parts: [{ Type: 'CmdSubst', Stmts: [{ Cmd: { Type: 'CallExpr' } }] }],
        },
      ]);
      expect(firstNode(firstNode(call, 'CmdSubst'), 'CallExpr').Args?.[1]?.Parts).toMatchObject([
        { Value: 'printf' },
      ]);
    }
  });

  it('keeps apparent commands inside the Zsh ANSI-C heredoc until cAq', () => {
    const body = "body\ncA\\q\nprintf 'FAKE\\n'\n";
    const source = `cat <<$'\\cA\\q'\n${body}cAq\nprintf 'REAL\\n'\n`;
    const file = parseSync(source, zsh);
    expect(file.Stmts).toHaveLength(2);
    expect(firstNode(file, 'Redirect')).toMatchObject({
      ClosePos: { Offset: 41, Line: 5, Col: 1 },
      CloseEnd: { Offset: 44, Line: 5, Col: 4 },
      Hdoc: { Parts: [{ Value: body }] },
    });
    expect(printSync(structuredClone(file))).toBe(source);
    expect(roundTrip(file).Stmts).toHaveLength(2);
  });

  it('parses a continued command substitution as the Zsh length operand', () => {
    const source = `printf '<%s>\\n' \${${continuation}#$${continuation}(printf X)}\n`;
    const original = parseSync(source, zsh);
    for (const file of [original, roundTrip(original)]) {
      const param = firstNode(file, 'ParamExp');
      expect(param).toMatchObject({
        Length: true,
        Param: null,
        NestedParam: {
          Type: 'CmdSubst',
          Stmts: [
            {
              Cmd: {
                Type: 'CallExpr',
                Args: [{ Parts: [{ Value: 'printf' }] }, { Parts: [{ Value: 'X' }] }],
              },
            },
          ],
        },
      });
    }
  });

  it.each([
    ['"quoted"', 'quoted', 'quoted', 10],
    ['a\\ b', 'a b', "'a b'", 6],
    [`'界'" 🐚é"`, '界 🐚é', "'界 🐚é'", 17],
  ])(
    'retains the spelling and quote-removed value of function name %s',
    (spelling, value, invoke, end) => {
      const source = `f ${spelling} ${dollar}() printf 'BODY\\n'\n${invoke}\n`;
      const { File, Positions } = parseWithPositionsSync(source, zsh);
      const decl = firstNode(File, 'FuncDecl');
      expect(decl.Names).toMatchObject([{ Value: 'f' }, { Value: value }, { Value: '$' }]);
      const name = decl.Names?.[1];
      if (!name) throw new Error('Expected the quote-removed name');
      expect(Positions.get(name)).toMatchObject({ Pos: { Offset: 2 }, End: { Offset: end } });
      const printed = printSync(File);
      expect(printSync(structuredClone(File))).toBe(printed);
      expect(printSync(new Proxy(File, {}))).toBe(printed);
      expect(firstNode(roundTrip(File), 'FuncDecl').Names).toMatchObject([
        { Value: 'f' },
        { Value: value },
        { Value: '$' },
      ]);
    },
  );

  it('rejects a partial mksh empty-delimiter heredoc without the final LF', () => {
    const source = "cat <<$'\\0'\nlast";
    const mksh = { Variant: LangMirBSDKorn };
    expect(() => parseSync(source, mksh)).toThrow(ParseError);
    expect(() => parseSync(source, mksh)).toThrow(/unclosed here-document/u);
    const complete = `${source}\n`;
    const file = parseSync(complete, mksh);
    expect(firstNode(file, 'Redirect')).toMatchObject({
      ClosePos: { IsValid: false },
      CloseEnd: { IsValid: false },
      Hdoc: { Parts: [{ Value: 'last\n' }] },
    });
    expect(printSync(file)).toBe(complete);
    expect(printSync(parseSync(complete, mksh))).toBe(complete);
  });
});
