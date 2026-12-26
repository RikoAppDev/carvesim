/*
 * One overview after a change of the controller: falls of the manoeuvre grids on several skis and the race courses,
 * all run side by side. Arguments are passed on; 'courses' or 'grids' runs only that part.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = fileURLToPath(new URL('./run.mjs', import.meta.url));
const args = process.argv.slice(2);
const only = args.find((a) => a === 'courses' || a === 'grids');
const extra = args.filter((a) => a !== only);
const jobs = [];
const setups = { all: [], giant: ['ski=giant', 'hard=0.9'], slalom: ['ski=slalom', 'hard=0.9'], lite: ['detail=lite', 'assist=0.9'] };
if (only !== 'courses')
  for (const [name, a] of Object.entries(setups))
    for (const k of ['turn', 'link', 'brake', 'wedge']) if (k !== 'wedge' || name === 'all' || name === 'lite') jobs.push([`${name} ${k}`, ['matrix', k, ...a]]);
if (only !== 'grids') for (const c of ['lauberhorn', 'wengen-gs', 'wengen-sl']) jobs.push([c, ['racer', c, 'from=1e9']]);

const out = await Promise.all(
  jobs.map(
    ([name, a]) =>
      new Promise((done) => {
        const p = spawn('node', ['--no-warnings', run, ...a, ...extra]);
        let text = '';
        p.stdout.on('data', (d) => (text += d));
        p.stderr.on('data', (d) => (text += d));
        p.on('close', () => done([name, text]));
      }),
  ),
);
let grid = '';
for (const [name, text] of out) {
  const last = text.trimEnd().split('\n').at(-1);
  const m = /(\d+) runs, (\d+) falls/.exec(last);
  if (m) grid += `${name} ${m[2]}/${m[1]}   `;
  else {
    const crashes = text.split('\n').filter((l) => l.startsWith('CRASH')).map((l) => l.replace(/\s+/g, ' ').replace(/plan (\d+).*lean/, 'plan $1 lean').replace(/g 0\.00.*Y/, 'Y').replace(/yM.*crash/, 'crash'));
    console.log(crashes.join('\n'));
    console.log(last);
  }
}
if (grid) console.log(grid);
