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
      const output = execFileSync(process.execPath, [worker, entry, '4000', separator, '6'], {
        encoding: 'utf8',
        timeout: 110_000,
      });
      const { parse, prints } = JSON.parse(output);
      t.diagnostic(JSON.stringify({ separator, parse, prints }));
      const [first, second, ...steady] = prints;
      steadyCpu.push(steady.map(({ cpuMs }) => cpuMs).sort((a, b) => a - b)[2]);
      assert(first.cpuMs <= 4 * parse.cpuMs, 'first print CPU exceeds four times parse CPU');
      assert(prints.at(-1).peakRss < 640e6, 'peak RSS exceeds 640 MB');
      const warmPeak = Math.max(first.rss, second.rss);
      assert(
        steady.every(({ rss }) => rss <= warmPeak + 64e6),
        'RSS grows by more than 64 MB after the first two prints',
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
