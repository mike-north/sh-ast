import { describe, expect, it } from 'vitest';
import { LangZsh, ShParseMaxDepthError, parseSync, parseWithPositionsSync } from '../src/index.js';

describe.each([0, 100000])('reverse-subscript patterns with RecoverErrors=%i', (RecoverErrors) => {
  it('refuses deeply nested substitutions and keeps the parser usable', () => {
    const source = 'echo ${a[(r)' + '$('.repeat(200) + 'printf foo' + ')'.repeat(200) + ']}';
    const options = { Variant: LangZsh, RecoverErrors };
    for (const parse of [parseSync, parseWithPositionsSync]) {
      expect(() => parse(source, options)).toThrow(ShParseMaxDepthError);
      expect(() => parse(source, options)).toThrow(
        expect.objectContaining({
          code: 'SH_AST_PARSE_MAX_DEPTH',
          maxDepth: 128,
          estimatedDepth: 129,
        }),
      );
      expect(() => parse('echo ${a[(r)$(printf foo)]}', options)).not.toThrow();
    }
  });
});
