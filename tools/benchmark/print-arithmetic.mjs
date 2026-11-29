/** Isolated public print measurements for the arithmetic reproduction from issue #115. */
import assert from 'node:assert/strict';

const [entry, statements, separator, iterations] = process.argv.slice(2);
let linearMemory;
// Observe the memory after each call without instrumenting the measured bridge.
WebAssembly.Instance = class extends WebAssembly.Instance {
  constructor(...args) {
    super(...args);
    linearMemory = this.exports.mem;
  }
};
const { parseSync, printSync } = await import(entry);
const count = Number(statements);
const term = '1+'.repeat(29) + '1';
const input = Array(count)
  .fill('echo $(( ' + term + ' ))')
  .join(separator);
// The default printer separates independent statements by newlines, retains
// && links, and puts spaces around each arithmetic +. A File ends in a newline.
const expected =
  Array(count)
    .fill('echo $((' + term.replaceAll('+', ' + ') + '))')
    .join(separator === '; ' ? '\n' : separator) + '\n';

const memory = () => ({
  rss: process.memoryUsage.rss(),
  peakRss: process.resourceUsage().maxRSS * 1024,
  wasmBytes: linearMemory.buffer.byteLength,
});
const measure = (run) => {
  const cpuBefore = process.cpuUsage();
  const start = performance.now();
  const result = run();
  const wallMs = performance.now() - start;
  const { user, system } = process.cpuUsage(cpuBefore);
  return { result, sample: { wallMs, cpuMs: (user + system) / 1000, ...memory() } };
};

// Measure steady-state runtime work in the same process and exclude checks.
parseSync('');
const { result: tree, sample: parse } = measure(() => parseSync(input));
const prints = [];
const retained = [];
for (let i = 0; i < Number(iterations); i++) {
  const { result, sample } = measure(() => printSync(tree));
  assert.equal(result, expected);
  prints.push(sample);
  // Establish comparable retained-heap samples outside the measured calls.
  if (typeof globalThis.gc === 'function' && (i === 1 || i === Number(iterations) - 1)) {
    globalThis.gc();
    retained.push(process.memoryUsage().heapUsed);
  }
}
console.log(JSON.stringify({ parse, prints, retained }));
