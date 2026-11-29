/** Measure large prints in fresh processes so their RSS excludes other test fixtures. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entry =
  process.env.SH_AST_ENTRY ??
  fileURLToPath(new URL('../../packages/sh-ast/dist/index.js', import.meta.url));
const worker = fileURLToPath(new URL('./print-arithmetic.mjs', import.meta.url));

test(
  'large arithmetic lists print exact bytes with bounded CPU and peak RSS',
  { timeout: 240_000 },
  (t) => {
    const steadyCpu = [];
    for (const separator of ['; ', ' && ']) {
      const output = execFileSync(
        process.execPath,
        ['--expose-gc', worker, entry, '4000', separator, '6'],
        { encoding: 'utf8', timeout: 110_000 },
      );
      const { parse, prints, retained } = JSON.parse(output);
      t.diagnostic(JSON.stringify({ separator, parse, prints, retained }));
      const [first, second, ...steady] = prints;
      steadyCpu.push(steady.map(({ cpuMs }) => cpuMs).sort((a, b) => a - b)[2]);
      assert(first.cpuMs <= 4 * parse.cpuMs, 'first print CPU exceeds four times parse CPU');
      assert(first.peakRss < 640e6, 'peak RSS after the first print exceeds 640 MB');
      assert(
        first.wasmBytes <= parse.wasmBytes + 8 * 1024 ** 2,
        'first print must reuse the WASM heap released by parse',
      );
      assert(prints.at(-1).peakRss < 768e6, 'peak RSS during repeated prints exceeds 768 MB');
      const [warmHeap, finalHeap] = retained;
      assert(
        finalHeap <= warmHeap + 16 * 1024 ** 2,
        'retained JS heap grows by more than 16 MiB after the first two prints',
      );
      assert(
        steady.every(({ wasmBytes }) => wasmBytes <= second.wasmBytes + 8 * 1024 ** 2),
        'WASM linear memory grows by more than 8 MiB after the first two prints',
      );
    }
    assert(
      Math.max(...steadyCpu) <= 2 * Math.min(...steadyCpu),
      'separator changes print CPU by more than 2x',
    );
  },
);
