import { describe, expect, it } from 'vitest';
import {
  LangZsh,
  nodeEnd,
  nodePos,
  parseSync,
  parseWithPositionsSync,
  printSync,
  walk,
} from '../src/index.js';
import type { File, Node } from '../src/index.js';
import { firstNode } from './regression-helpers.js';

const options = { Variant: LangZsh };

/** Visits pattern children through the public traversal API. */
function walkedNodes(file: File): Node[] {
  const result: Node[] = [];
  walk(file, (node) => {
    if (node !== null) {
      result.push(node);
    }
    return true;
  });
  return result;
}

describe('selected Go reverse-subscript representation', () => {
  it.each([
    ['$(printf foo)', 'CmdSubst', 38],
    ['${b[1]}', 'ParamExp', 32],
    ['<(printf foo)', 'ProcSubst', 38],
  ] as const)('walks %s as a Word part at its UTF-8 byte bounds', (pattern, type, end) => {
    const source = 'echo é🐚中é ${a[(r)' + pattern + ']}\n';
    const { File: file, Positions } = parseWithPositionsSync(source, options);
    const { X: word } = firstNode(file, 'FlagsArithm');
    if (word?.Type !== 'Word') {
      throw new Error('Expected a reverse-subscript pattern Word');
    }
    expect(word.Parts).toHaveLength(1);
    const part = word.Parts?.[0];
    if (part === undefined || part === null) {
      throw new Error('Expected a reverse-subscript pattern part');
    }
    expect(part.Type).toBe(type);
    expect(walkedNodes(file)).toContain(part);
    expect([nodePos(part).Offset, nodeEnd(part).Offset]).toEqual([25, end]);
    expect(Positions.get(part)).toMatchObject({
      Pos: { Offset: 25, Line: 1, Col: 26 },
      End: { Offset: end, Line: 1, Col: end + 1 },
    });
  });

  it('enumerates both echo and printf CallExprs', () => {
    const file = parseSync('echo ${a[(r)$(printf foo)]}', options);
    const commands = walkedNodes(file)
      .filter((node) => node.Type === 'CallExpr')
      .map((call) => firstNode(call, 'Lit').Value);
    expect(commands).toEqual(['echo', 'printf']);
  });

  it.each([
    '${a[(r)${b[1]}]}',
    '${a[(r)foo[ab]]}',
    '${a[(r)$(printf a,b)]}',
    '${a[(r)foo*]}',
    '${a[(r)foo[0-9]]}',
  ])('round-trips %s before and after replacing Index', (expansion) => {
    const source = 'echo ' + expansion + '\n';
    const file = parseSync(source, options);
    const edited = parseSync('echo ${a[(r)old]}\n', options);
    firstNode(edited, 'ParamExp').Index = firstNode(file, 'ParamExp').Index;
    for (const printOptions of [{}, { KeepPadding: true }]) {
      expect(printSync(file, printOptions)).toBe(source);
      expect(printSync(edited, printOptions)).toBe(source);
    }
  });
});
