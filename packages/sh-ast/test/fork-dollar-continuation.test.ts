/** Zsh continuation grammar and shared parser/formatter fixes from the pinned fork. */
import { describe, expect, it } from 'vitest';
import {
  LangBash,
  LangZsh,
  Neq,
  ParseError,
  RemSmallPrefix,
  parseSync,
  printSync,
} from '../src/index.js';
import { firstNode } from './regression-helpers.js';

const continuation = '\\\n';
const dollar = `$${continuation}${continuation}`;

describe('Zsh dollar before continued parentheses (#133)', () => {
  it.each([
    { prefix: 'f ', body: 'date', dollarOffset: 2, innerOffset: 8 },
    { prefix: 'set -- ', body: '1+2', dollarOffset: 7, innerOffset: 13 },
  ])('parses $body as a command in a subshell', ({ prefix, body, dollarOffset, innerOffset }) => {
    const source = `${prefix}${dollar}((${body}))\n`;
    const file = parseSync(source, { Variant: LangZsh });
    const call = firstNode(file, 'CallExpr');
    expect(call.Args?.at(-1)?.Parts).toMatchObject([
      {
        Type: 'CmdSubst',
        Left: { Offset: dollarOffset },
        Stmts: [
          {
            Cmd: {
              Type: 'Subshell',
              Lparen: { Offset: innerOffset },
              Stmts: [
                {
                  Cmd: {
                    Type: 'CallExpr',
                    Args: [{ Parts: [{ Type: 'Lit', Value: body }] }],
                  },
                },
              ],
            },
          },
        ],
      },
    ]);
    expect(firstNode(parseSync(source, { Variant: LangBash }), 'ArithmExp').Left.Offset).toBe(
      dollarOffset,
    );
  });

  it('parses empty parentheses after p/$ as a two-name function declaration', () => {
    const source = `f p/${dollar}()/end\n`;
    const file = parseSync(source, { Variant: LangZsh });
    expect(file.Stmts).toHaveLength(1);
    expect(file.Stmts?.[0]?.Cmd).toMatchObject({
      Type: 'FuncDecl',
      Names: [{ Value: 'f' }, { Value: 'p/$', ValueEnd: { Offset: 5 } }],
      Body: { Cmd: { Type: 'CallExpr', Args: [{ Parts: [{ Value: '/end' }] }] } },
    });
  });
});

describe('remaining continuation edge cases fixed by the fork (#125)', () => {
  it('preserves comment padding that keeps the next command separate', () => {
    const source = 'echo A # x\\\r \necho B\n';
    const options = { KeepComments: true };
    const file = parseSync(source, options);
    expect(file.Stmts).toHaveLength(2);
    expect(printSync(file)).toBe(source);
  });

  it('joins the continued inequality operator with the compact arithmetic opener', () => {
    const source = `printf '<%s>\\n' $((1 !${continuation}= 2))\n`;
    const file = parseSync(source);
    expect(firstNode(file, 'BinaryArithm')).toMatchObject({ Op: Neq, OpPos: { Offset: 21 } });
  });

  it('ends a quoted heredoc literal dollar before its continuation', () => {
    const source = `cat <<"界$${continuation}[x]"\nbody\n界$[x]\n`;
    const delimiter = firstNode(firstNode(parseSync(source), 'Redirect'), 'DblQuoted');
    expect(delimiter.Parts?.at(-2)).toMatchObject({
      Type: 'Lit',
      Value: '界$',
      ValueEnd: { Offset: 11, Line: 1, Col: 12 },
    });
  });

  it('distinguishes Zsh length from prefix removal with a leading continuation', () => {
    const options = { Variant: LangZsh };
    const length = firstNode(parseSync(`f "\${${continuation}#$((1+1))}"`, options), 'ParamExp');
    expect(length).toMatchObject({ Length: true, NestedParam: { Type: 'ArithmExp' } });
    const removal = firstNode(parseSync('f "${##X}"', options), 'ParamExp');
    expect(removal).toMatchObject({
      Length: false,
      Param: { Value: '#' },
      Exp: { Op: RemSmallPrefix, Word: { Parts: [{ Value: 'X' }] } },
    });
    expect(() => parseSync('f "${^^#-A}"', options)).toThrow(ParseError);
  });
});
