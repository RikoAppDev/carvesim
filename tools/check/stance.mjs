// Contact sheets of all stances from eight sides. The check server has to run:
// node_modules/.bin/vite --config tools/check/vite.still.ts --port <port>
// Usage: node tools/check/stance.mjs <port> <out folder> [w=300] [dark] [other] [open] [sheet or ride ...]; "close" ends the browser.
// Rows are situations, columns the views: from behind, then every 45 degrees clockwise around the skier.
// "random" makes 100 stills at random moments of five minutes from random directions: people at rest and people skiing.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [port, out, ...words] = process.argv.slice(2);
const VIEWS = '180,225,270,315,0,45,90,135';

/** Ride, time in it and what the row is called. */
const SHEETS = {
  rest: [['rest', 6, 'standing'], ['rest', 6, 'standing, other person', { seed: 8 }], ['wait', 24, 'waiting'], ['wait', 40, 'waiting', { seed: 5 }], ['wait', 55, 'waiting', { seed: 7 }]],
  hold: [['wait', 28, 'leaning on both poles', { seed: 1 }], ['wait', 52, 'hand on the hip', { seed: 2 }], ['wait', 36, 'arms hanging', { seed: 1 }], ['wait', 48, 'poles in front', { seed: 5 }], ['queue', 6, 'in a queue', { speed: 0.6 }], ['wait', 58, 'hand on the hip', { seed: 7 }]],
  slope: [['across6', 6, 'across 6'], ['across12', 6, 'across 12'], ['across25', 6, 'across 25'], ['across25', 6, 'across 25, other side', { other: true }], ['across35', 6, 'across 35'], ['stopped', 8, 'after a stop']],
  straight: [['slow', 3, 'running slow'], ['fast', 3, 'running fast'], ['dip', 2.4, 'compression'], ['tuck', 4, 'tuck'], ['tuckfast', 4, 'low tuck'], ['traverse', 3, 'traverse']],
  plough: [['glide', 4, 'gliding plough'], ['plough', 1.6, 'braking plough'], ['ploughturn', 3.2, 'plough turn'], ['sideslip', 4.5, 'side slip'], ['novice', 3.2, 'first day, plough turn'], ['novicerun', 3, 'first day, running']],
  push: [['push', 1.1, 'first push'], ['push', 1.5, 'first push'], ['push', 5, 'pushing'], ['push', 5.25, 'pushing'], ['push', 5.5, 'pushing'], ['push', 5.75, 'pushing']],
  wide: [['wide', 4.8, 'parallel, begin'], ['wide', 5.5, 'parallel, fall line'], ['wide', 6.2, 'parallel, end'], ['short', 3.6, 'short, begin'], ['short', 3.8, 'short, fall line'], ['short', 4.05, 'short, end']],
  carve: [['carve40', 4.6, 'carving 40'], ['carve60', 4.6, 'carving 60'], ['carve80', 5, 'carving 80'], ['sl', 4.75, 'slalom'], ['gs', 6, 'giant slalom'], ['dh', 6, 'downhill']],
  stop: [['stop', 0.8, 'stop, start'], ['stop', 1.1, 'stop'], ['stop', 1.5, 'stop'], ['stop', 2.2, 'stop, end'], ['stop', 4, 'at rest'], ['deep', 5, 'deep snow']],
  air: [['jump', 1, 'crouch'], ['jump', 1.45, 'take-off'], ['drop', 1.65, 'flight'], ['drop', 1.95, 'flight'], ['bumps', 2.2, 'bumps'], ['shoved', 1.2, 'off balance']],
};

let dice = 20;
const random = () => (dice = (dice * 48271) % 2147483647) / 2147483647, one = (list) => list[Math.floor(random() * list.length)];
const AT_REST = ['wait', 'wait', 'queue', 'across6', 'across12', 'across25', 'across35', 'stopped'];
const SKIING = { slow: 4, fast: 4, traverse: 4, glide: 5, ploughturn: 9, push: 8, sideslip: 6, wide: 12, short: 7, carve40: 9, carve60: 10, carve80: 11, deep: 9, bumps: 5, dip: 5, stop: 4, novice: 9 };
function stills(resting) {
  return Array.from({ length: 50 }, () => {
    const scene = resting ? one(AT_REST) : one(Object.keys(SKIING)), at = resting ? (scene === 'stopped' ? 6 + 60 * random() : 4 + (scene === 'queue' ? 30 : 296) * random()) : 1 + (SKIING[scene] - 1) * random();
    return { scene, at: [Math.round(at * 60) / 60], view: String(Math.floor(360 * random())), title: `${scene} ${at.toFixed(1)}`, seed: 1 + Math.floor(40 * random()), outfit: Math.floor(8 * random()), speed: 0.6, other: random() < 0.5, cols: 1, w, h: w, size: 2.2, up: 0.85, dark };
  });
}

const ab = (args, input) => execFileSync('agent-browser', ['--session', `stance-${port}`, ...args], { input, encoding: 'utf8', timeout: 90000, maxBuffer: 1e8 }).trim();
const js = (code) => JSON.parse(ab(['eval', '--stdin'], code));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(code, seconds = 120) {
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    try {
      const r = js(code);
      if (r) return r;
    } catch { /* the page is still loading */ }
    await sleep(300);
  }
  throw new Error(`no answer: ${code}`);
}

if (out === 'close') {
  ab(['close']);
  process.exit(0);
}
const w = Number(words.find((v) => v.startsWith('w='))?.slice(2) ?? 300), dark = words.includes('dark'), other = words.includes('other');
const wanted = words.flatMap((v) => (v === 'random' ? ['random-rest', 'random-ski'] : v in SHEETS ? [v] : []));
if (words.includes('open')) ab(['open', `http://localhost:${port}/tools/character/page.html`]);
await until('window.ready?"yes":""');
for (const name of wanted.length ? wanted : Object.keys(SHEETS)) {
  const rows = SHEETS[name]?.map(([scene, at, title, more]) => ({ scene, at: [at], title, view: VIEWS, cols: 8, w, h: w, size: 2.2, up: 0.85, dark, other, seed: 3, ...more })) ?? stills(name === 'random-rest');
  js(`window.done='';window.rows(${JSON.stringify(rows)},${10 * w}).then(r=>{window.done=r},e=>{window.done='ERROR '+(e&&e.stack||e)});'started'`);
  const r = await until('window.done');
  if (r.startsWith('ERROR')) {
    console.log(r);
    continue;
  }
  let data = '';
  const len = Number(js('window.sheet.length'));
  for (let i = 0; i < len; i += 400000) data += js(`window.sheet.slice(${i},${i + 400000})`);
  const file = `${out}/${name}${dark ? '-dark' : ''}${other ? '-other' : ''}.jpg`;
  writeFileSync(file, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
  console.log(file, r);
}
