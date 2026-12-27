// Contact sheets of the character lab. The check server has to run: node_modules/.bin/vite --config tools/check/vite.still.ts --port <port>
// Usage: node tools/character/sheet.mjs <port> <out folder> '<json>' ['<json>' ...]; "reload" as the first json loads the page again.
// LAB_PATH takes another page, for example the lab of an older copy of the sources.
// { name, scene, view, from, step, frames, cols, w, h, size, up, still, bones, outfit, race, slope, speed, ... }
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [port, out, ...jobs] = process.argv.slice(2);
const ab = (args, input) => execFileSync('agent-browser', ['--session', `lab-${port}`, ...args], { input, encoding: 'utf8', timeout: 90000, maxBuffer: 1e8 }).trim();
const js = (code) => JSON.parse(ab(['eval', '--stdin'], code));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = `http://localhost:${port}/${process.env.LAB_PATH || 'tools/character/page.html'}`;

async function until(code, seconds = 90) {
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    try {
      const r = js(code);
      if (r) return r;
    } catch { /* the page is still loading */ }
    await sleep(250);
  }
  throw new Error(`no answer: ${code}`);
}

if (jobs[0] === 'close') {
  ab(['close']);
  process.exit(0);
}
if (jobs[0] === 'reload') {
  jobs.shift();
  ab(['open', url]);
}
await until('window.ready?"yes":""');
for (const job of jobs) {
  const o = JSON.parse(job);
  js(`window.done='';window.lab(${JSON.stringify(o)}).then(r=>{window.done=r},e=>{window.done='ERROR '+(e&&e.stack||e)});'started'`);
  const r = await until('window.done');
  if (r.startsWith('ERROR')) {
    console.log(r);
    continue;
  }
  let data = '';
  const len = Number(js('window.sheet.length'));
  for (let i = 0; i < len; i += 400000) data += js(`window.sheet.slice(${i},${i + 400000})`);
  const file = `${out}/${o.name ?? o.scene}.jpg`;
  writeFileSync(file, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
  console.log(file, r);
}
