// `npm run verify [-- --cli]`: the checks CI runs (the version check against HEAD; build:cli only with
// --cli; never CI's install smoke test), one after another, printing one line per passing
// check and only the end of a failing one's output (so reading the result costs little).
// --cli also builds the standalone CLI package (build:cli).
import { spawnSync } from 'node:child_process';

const steps = [
  ['typecheck'],
  ['typecheck:client'],
  ['lint'],
  ['format:check'],
  ['check:versioning', '--', '--base', 'HEAD'],
  ['test'],
  ['build'],
];
if (process.argv.includes('--cli')) steps.push(['build:cli']);
const TAIL = 40;

let failed = 0;
for (const [step, ...stepArgs] of steps) {
  const started = Date.now();
  const result = spawnSync('npm', ['run', '-s', step, ...stepArgs], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status === 0) {
    console.log(`ok    ${step} (${seconds}s)`);
    continue;
  }
  failed++;
  const lines = `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd().split('\n');
  console.log(`FAIL  ${step} (${seconds}s, exit ${result.status ?? result.signal})`);
  if (lines.length > TAIL) console.log(`      … ${lines.length - TAIL} earlier lines`);
  console.log(
    lines
      .slice(-TAIL)
      .map((line) => `      ${line}`)
      .join('\n'),
  );
}
console.log(failed === 0 ? `verify: all ${steps.length} checks passed` : `verify: ${failed} of ${steps.length} failed`);
process.exit(failed === 0 ? 0 : 1);
