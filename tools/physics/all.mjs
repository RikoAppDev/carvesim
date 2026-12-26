/* Runs the manoeuvre grids side by side and prints falls and totals only. Extra arguments are passed on. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = fileURLToPath(new URL('./run.mjs', import.meta.url));
const extra = process.argv.slice(2).filter((a) => a !== 'full');
const full = process.argv.includes('full');
const kinds = ['turn', 'link', 'brake', 'wedge'];
const out = await Promise.all(kinds.map((k) => new Promise((done) => {
  const p = spawn('node', [run, 'matrix', k, ...extra]);
  let text = '';
  p.stdout.on('data', (d) => (text += d));
  p.stderr.on('data', (d) => (text += d));
  p.on('close', () => done(text));
})));
out.forEach((text, i) => {
  console.log(`== ${kinds[i]}`);
  const lines = text.split('\n');
  const hits = lines.filter((l) => /FALL|rror/.test(l));
  console.log(full ? text : [lines[0], ...hits.slice(0, 14), lines[lines.length - 2]].join('\n'));
});
