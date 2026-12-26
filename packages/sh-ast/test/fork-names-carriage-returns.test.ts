/**
 * Binding regressions for Zsh Unicode parameter names (sh-ast#126) and carriage
 * returns in literal values (sh-ast#127). Expected values are the bytes and
 * fields that Bash, dash, mksh and Zsh 5.9 print for each source, as recorded
 * in the issues, and byte offsets are counted by hand.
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
import { firstNode, nodes, sourceText } from './regression-helpers.js';
import type { File, GoString, LangVariant, Node } from '../src/index.js';

const zsh = { Variant: LangZsh } as const;
const variants = [
  ['Bash', LangBash],
  ['POSIX', LangPOSIX],
  ['mksh', LangMirBSDKorn],
  ['Zsh', LangZsh],
] as const;

/** Literal values in source order. */
function literals(root: Node): GoString[] {
  return nodes(root)
    .filter((node) => node.Type === 'Lit')
    .sort((a, b) => nodePos(a).Offset - nodePos(b).Offset)
    .map((node) => node.Value);
}

function reparsed(file: File, Variant: LangVariant): File {
  const printed = printSync(file);
  if (typeof printed !== 'string') throw new Error('Expected UTF-8 output');
  const again = parseSync(printed, { Variant });
  expect(printSync(again)).toBe(printed);
  return again;
}

describe('Zsh Unicode parameter names (#126)', () => {
  it('parses the reported assignment and short expansion', () => {
    const source = 'α=(a b c); print -l $α';
    const file = parseSync(source, zsh);
    const assign = firstNode(file, 'Assign');
    expect(assign.Name?.Value).toBe('α');
    expect(assign.Array?.Elems).toHaveLength(3);

    const expansion = firstNode(file, 'ParamExp');
    expect(expansion).toMatchObject({ Short: true, Param: { Type: 'Lit', Value: 'α' } });
    expect(sourceText(source, expansion)).toBe('$α');
    // α is two bytes, so the dollar is at byte 21 and the source ends at 24.
    expect([nodePos(expansion).Offset, nodeEnd(expansion).Offset]).toEqual([21, 24]);
    expect(printSync(file)).toBe('α=(a b c)\nprint -l $α\n');
  });

  it.each([
    ['name boundary', 'print $aé $日本。', ['aé', '日本']],
    ['braces', 'print ${α}é "${α:-d}"', ['α', 'α']],
    ['prefixes', 'print $#α $+α $=α', ['α', 'α', 'α']],
    ['not a name', 'print $€ "$😀"', []],
    ['positional parameter', 'print $1é', ['1']],
  ])('finds the parameters: %s', (_name, source, expected) => {
    const names = (file: File) =>
      nodes(file).flatMap((node) => (node.Type === 'ParamExp' ? [node.Param?.Value] : []));
    const file = parseSync(source, zsh);
    expect(names(file)).toEqual(expected);
    expect(names(reparsed(file, LangZsh))).toEqual(expected);
  });

  it.each(variants.filter(([, variant]) => variant !== LangZsh))(
    'keeps the dollar literal in %s',
    (_name, Variant) => {
      expect(literals(parseSync('print $α', { Variant }))).toEqual(['print', '$', 'α']);
    },
  );
});

describe.each(variants)('carriage returns in %s (#127)', (_name, Variant) => {
  it('keeps quoted CRLF', () => {
    const source = "printf %s 'a\r\nb'";
    const quoted = firstNode(parseSync(source, { Variant }), 'SglQuoted');
    expect(quoted.Value).toBe('a\r\nb');
    expect([quoted.Left.Offset, quoted.Right.Offset]).toEqual([10, 15]);
    expect(literals(parseSync('printf %s "a\r\nb"', { Variant }))).toEqual([
      'printf',
      '%s',
      'a\r\nb',
    ]);
  });

  it('keeps CRLF before a continuation in double quotes', () => {
    const source = 'printf %s "a\r\n\\\n$x\n"';
    expect(literals(parseSync(source, { Variant }))).toEqual(['printf', '%s', 'a\r\n', 'x', '\n']);
  });

  it('keeps CRLF in an expanding heredoc body', () => {
    const file = parseSync('cat <<EOF\na\r\nb\nEOF\n', { Variant });
    const redirect = nodes(file).find((node) => node.Type === 'Redirect');
    expect(redirect).toMatchObject({ Hdoc: { Parts: [{ Type: 'Lit', Value: 'a\r\nb\n' }] } });
  });

  it('keeps a bare carriage return in an unquoted word', () => {
    const source = 'printf %s é/a\r/q \r x\r';
    const file = parseSync(source, { Variant });
    expect(literals(file)).toEqual(['printf', '%s', 'é/a\r/q', '\r', 'x\r']);
    for (const node of nodes(file)) {
      if (node.Type === 'Lit') expect(sourceText(source, node)).toBe(node.Value);
    }
    // A final carriage return is escaped so that the newline cannot absorb it.
    expect(literals(reparsed(file, Variant))).toEqual(['printf', '%s', 'é/a\r/q', '\\\r', 'x\\\r']);
  });

  it('omits the carriage return of an unquoted CRLF line ending', () => {
    expect(literals(parseSync('echo a\r\necho b \r\n', { Variant }))).toEqual([
      'echo',
      'a',
      'echo',
      'b',
    ]);
  });
});
