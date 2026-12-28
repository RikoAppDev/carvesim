/*
 * Plays a recording of a player in front of the camera (?debug, key N) through the solver as it is now.
 * node tools/physics/run.mjs replay <file.json or .json.gz> [out.html]
 * Prints what the game recognised then and what the solver recognises now, and draws both over time.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { BodyTracker } from '../../src/motion';
import { replay, type Recording } from '../../src/motion/recording';
import { RAD } from './lab';

Object.assign(globalThis, { document: { createElement: () => ({}) } });
const [file, out = file?.replace(/(\.json)?(\.gz)?$/, '.html')] = process.argv.slice(2);
if (!file) throw new Error('usage: node tools/physics/run.mjs replay <file.json.gz> [out.html]');
const raw = readFileSync(file);
const r = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString()) as Recording;
if (r.format !== 1) throw new Error('unknown format of the recording');

/* ------------------------------------------------------------------ playing */

const SIGNS = ['turn left', 'turn right', 'crouch', 'plough', 'stop left', 'stop right', 'arms spread', 'push', 'jump', 'hand left', 'hand right', 'calibrated'] as const;
type Sign = (typeof SIGNS)[number];
interface Span { sign: Sign; from: number; to: number }
interface Row { t: number; lean: number; feet: number; yaw: number; crouch: number; up: number; out: number; swing: number }

const b = new BodyTracker();
const now: Span[] = [], rows: Row[] = [];
const open = new Map<Sign, Span>();
const mark = (sign: Sign, on: boolean, t: number) => {
  const s = open.get(sign);
  if (on && !s) open.set(sign, now[now.push({ sign, from: t, to: t }) - 1]);
  else if (on) s!.to = t;
  else open.delete(sign);
};
const flash = (sign: Sign, t: number) => now.push({ sign, from: t, to: t + 250 });
let at = 0, gone = 0;
b.onReady = () => flash('calibrated', at);
b.onHand = (side) => flash(side === 'left' ? 'hand left' : 'hand right', at);
replay(r, b, (t, seen) => {
  at = t;
  if (!seen) gone++;
  const p = b.pose, m = b.body, n = b.neutral;
  mark('turn left', p.turn < 0, t);
  mark('turn right', p.turn > 0, t);
  mark('crouch', p.flexion > 0.5, t);
  mark('plough', p.wedge > 0, t);
  mark('stop left', p.stop < 0, t);
  mark('stop right', p.stop > 0, t);
  mark('arms spread', p.brake > 0, t);
  mark('push', p.push, t);
  if (p.hop) flash('jump', t);
  if (!n || !seen) return;
  const k = m.trunk / n.trunk;
  rows.push({ t, lean: (m.lean - n.lean) / RAD, feet: m.stance * k, yaw: (m.yaw - n.yaw) / RAD, crouch: p.flexion, up: Math.max(m.left.up, m.right.up) * k, out: Math.min(m.left.out, m.right.out) * k, swing: Math.max(m.left.up, m.right.up) * k });
});

/* Then: the changes that were written down while playing. */
const then: Span[] = [];
{
  const end = r.times[r.times.length - 1] ?? 0;
  const names: Record<string, (v: number) => Sign | ''> = {
    turn: (v) => (v < 0 ? 'turn left' : v > 0 ? 'turn right' : ''), stop: (v) => (v < 0 ? 'stop left' : v > 0 ? 'stop right' : ''),
    brake: (v) => (v ? 'arms spread' : ''), push: (v) => (v ? 'push' : ''), hop: (v) => (v ? 'jump' : ''),
  };
  const last = new Map<string, Span>();
  for (const [t, name, value] of r.events) {
    if (name === 'neutral' && value) then.push({ sign: 'calibrated', from: t, to: t + 250 });
    const sign = names[name]?.(Number(value));
    if (sign === undefined) continue;
    const s = last.get(name);
    if (s) s.to = t;
    last.delete(name);
    if (sign) last.set(name, then[then.push({ sign, from: t, to: end }) - 1]);
  }
}

/* ----------------------------------------------------------------- printing */

const s1 = (ms: number) => (ms / 1000).toFixed(1).padStart(6);
const length = (r.times[r.times.length - 1] ?? 0) / 1000;
const middle = (a: number[], k = 0.5) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(k * a.length))] : NaN);
console.log(`${r.started}  ${r.times.length} results in ${length.toFixed(0)} s = ${(r.times.length / Math.max(1, length)).toFixed(1)} per second, nobody seen in ${((100 * gone) / Math.max(1, r.times.length)).toFixed(1)} %`);
console.log(`delay ${middle(r.delays).toFixed(0)} ms, 95 %: ${middle(r.delays, 0.95).toFixed(0)} ms`);
console.log('\nsign           then   now   longest now, s');
for (const sign of SIGNS) {
  const a = then.filter((s) => s.sign === sign), c = now.filter((s) => s.sign === sign);
  console.log(`${sign.padEnd(12)} ${String(a.length).padStart(6)} ${String(c.length).padStart(5)}   ${c.length ? Math.max(...c.map((s) => (s.to - s.from) / 1000)).toFixed(1) : ''}${sign === 'crouch' || sign === 'plough' || sign.startsWith('hand') ? '   (then: not written down)' : ''}`);
}
console.log('\n  time   what happened (sentence on the screen, then the signs recognised now)');
const lines: [number, string][] = [
  ...r.events.filter(([, n, v]) => (n === 'say' || n === 'act' || n === 'mode') && v !== '').map(([t, n, v]) => [t, `${n === 'say' ? '    ' : '  = '}${n} ${v}`] as [number, string]),
  ...now.map((s) => [s.from, `        ${s.sign}${s.to - s.from > 300 ? ` for ${((s.to - s.from) / 1000).toFixed(1)} s` : ''}`] as [number, string]),
];
for (const [t, text] of lines.sort((x, y) => x[0] - y[0])) console.log(`${s1(t)} ${text}`);

/* ------------------------------------------------------------------ drawing */

const W = 1500, SPAN = 30000, X0 = 110;
const LANES: { name: string; key: keyof Row; from: number; to: number; lines: number[] }[] = [
  { name: 'lean, deg', key: 'lean', from: -20, to: 20, lines: [-6, 6] },
  { name: 'turned, deg', key: 'yaw', from: -70, to: 70, lines: [-33, 33] },
  { name: 'feet apart, trunks', key: 'feet', from: 0.3, to: 1.6, lines: [0.86, 1.34] },
  { name: 'crouch', key: 'crouch', from: 0, to: 1, lines: [0.5] },
  { name: 'higher hand, trunks', key: 'up', from: -1, to: 1.2, lines: [-0.74, 0.3] },
  { name: 'hands out, trunks', key: 'out', from: 0, to: 1.3, lines: [0.66, 0.86] },
];
const H = 62, SIGN = 15, ROW = LANES.length * (H + 8) + SIGNS.length * SIGN + 60;
const parts: string[] = [];
const pages = Math.max(1, Math.ceil((length * 1000) / SPAN));
for (let n = 0; n < pages; n++) {
  const t0 = n * SPAN, x = (t: number) => X0 + ((t - t0) / SPAN) * (W - X0), y0 = n * ROW + 20;
  for (let q = 0; q <= 30; q += 1) parts.push(`<path d="M${x(t0 + q * 1000)} ${y0}v${ROW - 40}" stroke="${q % 5 ? '#eef2f5' : '#ccd6de'}"/>${q % 5 ? '' : `<text x="${x(t0 + q * 1000)}" y="${y0 - 4}">${n * 30 + q} s</text>`}`);
  LANES.forEach((l, i) => {
    const top = y0 + i * (H + 8), y = (v: number) => top + H - ((Math.max(l.from, Math.min(l.to, v)) - l.from) / (l.to - l.from)) * H;
    parts.push(`<text x="4" y="${top + H / 2}">${l.name}</text>`);
    for (const v of l.lines) parts.push(`<path d="M${X0} ${y(v)}H${W}" stroke="#ff6a13" stroke-dasharray="3 4"/>`);
    let d = '', last = -1e9;
    for (const q of rows) {
      if (q.t < t0 || q.t > t0 + SPAN) continue;
      d += `${q.t - last > 300 ? 'M' : 'L'}${x(q.t).toFixed(1)} ${y(q[l.key]).toFixed(1)}`;
      last = q.t;
    }
    parts.push(`<path d="${d}" fill="none" stroke="#0a56a3" stroke-width="1.4"/>`);
  });
  const base = y0 + LANES.length * (H + 8);
  SIGNS.forEach((s, i) => {
    parts.push(`<text x="4" y="${base + i * SIGN + 11}">${s}</text>`);
    for (const [list, colour, dy, h] of [[then, '#9aa8b5', 0, 5], [now, '#157a3c', 5, 6]] as const)
      for (const q of list)
        if (q.sign === s && q.to >= t0 && q.from <= t0 + SPAN) parts.push(`<rect x="${x(Math.max(q.from, t0))}" y="${base + i * SIGN + 2 + dy}" width="${Math.max(2, x(Math.min(q.to, t0 + SPAN)) - x(Math.max(q.from, t0)))}" height="${h}" fill="${colour}"/>`);
  });
  for (const [t, name, v] of r.events) if (name === 'say' && v && t >= t0 && t < t0 + SPAN) parts.push(`<path d="M${x(t)} ${y0}v${ROW - 40}" stroke="#c8102e" stroke-width=".7"/><text x="${x(t) + 2}" y="${y0 + 9}" fill="#c8102e">${String(v).replace('tr_', '')}</text>`);
}
writeFileSync(out!, `<!doctype html><meta charset="utf-8"><title>${r.started}</title><style>body{margin:12px;font:13px sans-serif}text{font:10px sans-serif;fill:#0b1b2b}</style><p>${r.started}: blue = measured, orange = limits, grey = recognised while playing, green = recognised now, red = sentence on the screen</p><svg width="${W}" height="${pages * ROW + 20}">${parts.join('')}</svg>`);
console.log(`\ndrawn: ${out}`);
