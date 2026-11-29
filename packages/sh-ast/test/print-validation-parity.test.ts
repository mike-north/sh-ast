/** Check print diagnostics and output for caller-edited records. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { it } from 'vitest';
import type { File, Lit, Word } from '../generated/syntax-types.js';
import { parseSync } from '../src/syntax.js';
import { printSync } from '../src/syntax-print.js';

function argumentsOf(file: File): [Word, Word] {
  const cmd = file.Stmts?.[0]?.Cmd;
  assert(cmd?.Type === 'CallExpr');
  const [first, second] = cmd.Args ?? [];
  assert(first && second);
  return [first, second];
}

function literalOf(word: Word): Lit {
  const lit = word.Parts?.[0];
  assert(lit?.Type === 'Lit');
  return lit;
}

function mutateOnRead<T extends object>(object: T, field: keyof T, mutate: () => void): void {
  const value = object[field];
  Object.defineProperty(object, field, {
    configurable: true,
    enumerable: true,
    get() {
      Object.defineProperty(object, field, { value, enumerable: true, configurable: true });
      mutate();
      return value;
    },
  });
}

it('rejects a cycle introduced during validation and keeps the printer usable', () => {
  const entry = new URL('../dist/index.js', import.meta.url).href;
  const output = execFileSync(
    process.execPath,
    [
      '--max-old-space-size=128',
      '--input-type=module',
      '-e',
      `
      import assert from 'node:assert/strict';
      import { parseSync, printSync } from ${JSON.stringify(entry)};
      const file = parseSync('echo x');
      const [first, second] = file.Stmts[0].Cmd.Args;
      const parts = second.Parts;
      Object.defineProperty(second, 'Parts', {
        configurable: true,
        enumerable: true,
        get() {
          Object.defineProperty(second, 'Parts', { value: parts, enumerable: true });
          first.Parts[0] = first;
          return parts;
        },
      });
      assert.throws(() => printSync(file), {
        name: 'InputError',
        message: 'Syntax records cannot contain cycles',
      });
      assert.equal(printSync(parseSync('echo okay')), 'echo okay\\n');
      console.log('ok');
      `,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(output.trim(), 'ok');
}, 20_000);

it('rejects spoofed byte lengths and never reads old request bytes', () => {
  const file = parseSync('echo x');
  const lit = literalOf(argumentsOf(file)[1]);
  for (const [bytes, length] of [
    [Uint8Array.of(88), 8],
    [Uint8Array.of(97, 98, 99), 1],
  ] as const) {
    lit.Value = 'previous';
    assert.equal(printSync(file), 'echo previous\n');
    lit.Value = Object.defineProperty(bytes, 'length', { value: length });
    assert.throws(() => printSync(file), {
      name: 'RangeError',
      message: 'offset is out of bounds',
    });
    lit.Value = Uint8Array.of(88);
    assert.equal(printSync(file), 'echo X\n');
  }
});

it('reports invalid literal strings introduced by a position accessor', () => {
  const lit = literalOf(argumentsOf(parseSync('echo x'))[1]);
  mutateOnRead(lit, 'ValuePos', () => {
    Object.defineProperty(lit, 'Value', { value: { length: 1, 0: 88 } });
  });
  assert.throws(() => printSync(lit), {
    name: 'InputError',
    message: 'Lit.Value: expected a string or a Bytes record',
  });
});

it('reports overflowing coordinates introduced by a position accessor', () => {
  const lit = literalOf(argumentsOf(parseSync('echo x'))[1]);
  mutateOnRead(lit, 'ValuePos', () => {
    lit.ValueEnd.Col = 2 ** 32 + 7;
  });
  assert.throws(() => printSync(lit), {
    name: 'InputError',
    message: 'Lit.ValueEnd: expected uint32 integer',
  });
});

it('preserves the field path for a concrete node replaced by an accessor', () => {
  const file = parseSync('echo x');
  const [first, second] = argumentsOf(file);
  const cmd = file.Stmts?.[0]?.Cmd;
  assert(cmd?.Type === 'CallExpr' && cmd.Args);
  const args = cmd.Args;
  const { ValuePos, ValueEnd } = literalOf(first);
  mutateOnRead(second, 'Parts', () => {
    Object.defineProperty(args, 0, {
      value: { ...first, Type: 'DblQuoted', Dollar: false, Left: ValuePos, Right: ValueEnd },
    });
  });
  assert.throws(() => printSync(file), {
    name: 'InputError',
    message: 'File.Stmts: index 0: Stmt.Cmd: CallExpr.Args: index 0: expected Type Word',
  });
});

it('honors byte values with custom valueOf conversions and errors', () => {
  const lit = literalOf(argumentsOf(parseSync('echo x'))[1]);
  lit.Value = Object.assign(Uint8Array.of(88), { valueOf: () => 'converted' });
  assert.equal(printSync(lit), 'converted');

  let conversions = 0;
  lit.Value = Object.assign(Buffer.from('raw'), {
    valueOf() {
      conversions++;
      return Uint8Array.of(88, 0x80).subarray(1);
    },
  });
  assert.deepEqual(printSync(lit), Uint8Array.of(0x80));
  assert.equal(conversions, 1);

  const failure = new Error('conversion failed');
  lit.Value = Object.assign(Buffer.from('raw'), {
    valueOf() {
      throw failure;
    },
  });
  assert.throws(
    () => printSync(lit),
    (error) => error === failure,
  );
});

it('propagates an error from the second read of a byte length getter', () => {
  const lit = literalOf(argumentsOf(parseSync('echo x'))[1]);
  const failure = new Error('second read');
  let reads = 0;
  class Bytes extends Uint8Array {
    override get length(): number {
      if (++reads === 2) throw failure;
      return super.length;
    }
  }
  lit.Value = new Bytes([88]);
  assert.throws(
    () => printSync(lit),
    (error) => error === failure,
  );
  assert.equal(reads, 2);
});

it('copies a byte changed by the second read of its length getter', () => {
  const lit = literalOf(argumentsOf(parseSync('echo x'))[1]);
  const bytes = Buffer.from('X');
  let reads = 0;
  Object.defineProperty(bytes, 'length', {
    get() {
      if (++reads === 2) bytes[0] = 89;
      return 1;
    },
  });
  lit.Value = bytes;
  assert.equal(printSync(lit), 'Y');
});
