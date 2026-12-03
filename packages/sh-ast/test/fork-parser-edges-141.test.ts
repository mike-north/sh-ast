/** Binding regressions for the syntax boundaries fixed in sh-ast#141. */
import { describe, expect, expectTypeOf, it } from 'vitest';
import { SYNTAX_SCHEMA } from '../generated/syntax-schema.js';
import {
  Eql,
  Geq,
  LangBash,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  Leq,
  ParseError,
  Pow,
  Shl,
  ShlAssgn,
  nodePos,
  parseSync,
  parseWithPositionsSync,
  printSync,
  walk,
} from '../src/index.js';
import { isSyntaxFile } from '../src/syntax-wire.js';
import { firstNode, nodes } from './regression-helpers.js';
import type { File, LangVariant, Lit, Node, Word } from '../src/index.js';

const continued = '\\\n';
const dollar = `$${continued}${continued}`;
const zsh = { Variant: LangZsh } as const;
const variants = [LangBash, LangPOSIX, LangMirBSDKorn, LangZsh] as const;

function roundTrip(file: File, Variant: LangVariant): File {
  expect(isSyntaxFile(file)).toBe(true);
  for (const node of nodes(file)) {
    expect(Object.keys(node).sort()).toEqual(
      ['Type', ...Object.keys(SYNTAX_SCHEMA[node.Type].fields)].sort(),
    );
  }
  const printed = printSync(file);
  if (typeof printed !== 'string') throw new Error('Expected UTF-8 output');
  expect(printSync(structuredClone(file))).toBe(printed);
  expect(printSync(new Proxy(file, {}))).toBe(printed);
  const reparsed = parseSync(printed, { Variant });
  expect(printSync(reparsed)).toBe(printed);
  return reparsed;
}

describe('Zsh expanding function names (#141 items 1 and 5)', () => {
  it.each([
    [
      `f a{b,c} ${dollar}()`,
      'a{b,c}',
      ['f', null, '$'],
      [null, { Parts: [{ Value: 'a{b,c}' }] }, null],
    ],
    [
      `f file* ${dollar}()`,
      'file*',
      ['f', null, '$'],
      [null, { Parts: [{ Value: 'file*' }] }, null],
    ],
    [`f ~ ${dollar}()`, '~', ['f', null, '$'], [null, { Parts: [{ Value: '~' }] }, null]],
    ['file*()', 'file*', [null], [{ Parts: [{ Value: 'file*' }] }]],
    [
      `f "$(printf made)" ${dollar}()`,
      '"$(printf made)"',
      ['f', null, '$'],
      [null, { Parts: [{ Type: 'DblQuoted', Parts: [{ Type: 'CmdSubst' }] }] }, null],
    ],
  ] as const)(
    'preserves the unexpanded word in %s',
    (header, spelling, names, words) => {
      const source = `# 界🐚é\n${header} printf 'BODY\\n'\n`;
      const { File, Positions } = parseWithPositionsSync(source, zsh);
      expect(SYNTAX_SCHEMA.FuncDecl.fields.NameWords).toEqual({
        kind: 'struct',
        type: 'Word',
        nullable: true,
        slice: true,
        elementNullable: true,
      });
      for (const file of [File, roundTrip(File, LangZsh)]) {
        const decl = firstNode(file, 'FuncDecl');
        expectTypeOf(decl.Names).toEqualTypeOf<(Lit | null)[] | null>();
        expectTypeOf(decl.NameWords).toEqualTypeOf<(Word | null)[] | null>();
        expect(decl.Name).toBeNull();
        expect(decl.Names?.map((name) => name?.Value ?? null)).toEqual(names);
        expect(decl.NameWords).toMatchObject(words);
        const word = decl.NameWords?.[names.indexOf(null)];
        if (!word) throw new Error('Expected the expanding name word');
        const visited: Node[] = [];
        walk(decl, (node) => {
          if (node !== null) visited.push(node);
          return true;
        });
        const nameNodes = names.map((name, index) => (name === null ? word : decl.Names?.[index]));
        expect(
          visited.filter((node) => nameNodes.some((name) => name === node) || node === decl.Body),
        ).toEqual([...nameNodes, decl.Body]);
        if (spelling === '"$(printf made)"') {
          expect(visited).toContain(firstNode(word, 'CmdSubst'));
        }
        if (file === File) {
          const span = Positions.get(word);
          if (!span) throw new Error('Expected the expanding name position');
          const bytes = new TextEncoder().encode(source);
          expect(new TextDecoder().decode(bytes.slice(span.Pos.Offset, span.End.Offset))).toBe(
            spelling,
          );
          expect(nodePos(word)).toEqual(span.Pos);
        }
      }
    },
    15_000,
  );

  it('prints edits to the unexpanded name in both codecs', () => {
    const file = parseSync(`f "$(printf made)" ${dollar}() printf 'BODY\\n'\n`, zsh);
    const decl = firstNode(file, 'FuncDecl');
    const word = decl.NameWords?.[1];
    if (!word) throw new Error('Expected the computed name');
    const substitution = firstNode(word, 'CmdSubst');
    const argument = firstNode(substitution, 'CallExpr').Args?.[1]?.Parts?.[0];
    if (argument?.Type !== 'Lit') throw new Error('Expected a literal substitution argument');
    argument.Value = 'renamed';
    const printed = `f "$(printf renamed)" $ () printf 'BODY\\n'\n`;
    expect(printSync(file)).toBe(printed);
    expect(printSync(new Proxy(file, {}))).toBe(printed);
  });

  it('still refuses the semicolon in a continued parenthesized word (#141 item 4)', () => {
    const source = `printf '<%s>\\n' "$( : ${dollar}( :; printf Y))"\n`;
    for (const parse of [parseSync, parseWithPositionsSync]) {
      for (const RecoverErrors of [0, 10]) {
        const parseSource = () => parse(source, { ...zsh, RecoverErrors });
        expect(parseSource).toThrow(ParseError);
        expect(parseSource).toThrow(/`;` terminates a Zsh parenthesized word/u);
      }
    }
  });
});

describe('continued parser boundaries (#141 items 2 and 3)', () => {
  it.each(variants)('reports the physical split <<- closer in variant %i', (Variant) => {
    const repro = `EOF() { printf 'EOF-RAN\\n'; }\ncat <<-EOF\nE${continued}OF\nprintf 'BETWEEN\\n'\nEOF\n`;
    for (const [source, shift, lineShift] of [
      [repro, 0, 0],
      [`# 界🐚é\n${repro}`, 13, 1],
    ] as const) {
      const file = parseSync(source, { Variant });
      const redirect = firstNode(file, 'Redirect');
      const posix = Variant === LangPOSIX;
      expect(redirect.ClosePos).toMatchObject({
        Offset: (posix ? 66 : 41) + shift,
        Line: (posix ? 6 : 3) + lineShift,
        Col: 1,
      });
      expect(redirect.CloseEnd).toMatchObject({
        Offset: (posix ? 69 : 46) + shift,
        Line: (posix ? 6 : 4) + lineShift,
        Col: posix ? 4 : 3,
      });
      if (posix) expect(redirect.Hdoc).not.toBeNull();
      else expect(redirect.Hdoc).toBeNull();
      expect(file.Stmts).toHaveLength(posix ? 2 : 4);
      expect(roundTrip(file, Variant).Stmts).toHaveLength(posix ? 2 : 4);
    }
  });

  it.each([
    ['1 <', '= 2', Leq],
    ['1 =', '= 1', Eql],
    ['2 >', '= 1', Geq],
    ['2 *', '* 3', Pow],
    ['1 <', '< 2', Shl],
    [`a <${continued}<`, '= 2', ShlAssgn],
  ] as const)('joins the arithmetic operator in %s … %s', (left, right, op) => {
    const source = `printf '界🐚é <%s>\\n' "$(${continued}(${left}${continued}${right}))"\n`;
    for (const Variant of variants) {
      const file = parseSync(source, { Variant });
      const expr = firstNode(firstNode(file, 'ArithmExp'), 'BinaryArithm');
      expect(expr.Op).toBe(op);
      expect(expr.OpPos).toMatchObject({ Offset: 35, Line: 2, Col: 4 });
      expect(firstNode(roundTrip(file, Variant), 'BinaryArithm').Op).toBe(op);
    }
  });
});
