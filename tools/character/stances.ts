/*
 * Stances in numbers: node tools/physics/run.mjs ../character/stances [ride ...] [trace=0.1] [seed=3] [both] [table]
 * One line for each part of a ride with the middle value and the range that holds 90 % of the frames; with "table" the share
 * of the frames inside the permitted ranges of table.ts, and every value that leaves its range.
 */
import { parseArgs } from '../physics/world';
import type { Stance } from './angles';
import { RIDES, film } from './situations';
import { TABLE, frames, judge } from './table';

const { words, num } = parseArgs(process.argv.slice(2));
const names = words.filter((w) => w in RIDES), step = num('trace', 0);

const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);
const COLS: [string, (s: Stance, o: 0 | 1) => number, number][] = [
  ['kOut', (s, o) => s.knee[o], 0], ['kIn', (s, o) => s.knee[1 - o], 0], ['hOut', (s, o) => s.hip[o], 0], ['hIn', (s, o) => s.hip[1 - o], 0],
  ['shOut', (s, o) => s.shank[o], 0], ['shIn', (s, o) => s.shank[1 - o], 0], ['vOut', (s, o) => s.valgus[o], 0], ['vIn', (s, o) => s.valgus[1 - o], 0],
  ['trunk', (s) => s.trunk, 0], ['plumb', (s) => s.plumb, 0], ['tilt', (s) => s.tilt, 0], ['shldr', (s) => s.shoulders, 0], ['hips', (s) => s.hips, 0],
  ['pYaw', (s) => s.pelvisYaw, 0], ['cYaw', (s) => s.chestYaw, 0], ['lead', (s) => s.lead * 100, 0], ['fore', (s) => s.fore * 100, 0], ['off', (s) => s.off * 100, 0],
  ['seat', (s) => s.seat * 100, 0], ['back', (s) => s.back * 100, 0], ['tall', (s) => s.tall * 100, 0], ['elb', (s) => (s.elbow[0] + s.elbow[1]) / 2, 0],
  ['ahd', (s) => ((s.ahead[0] + s.ahead[1]) / 2) * 100, 0], ['hgt', (s) => ((s.height[0] + s.height[1]) / 2) * 100, 0], ['aprt', (s) => s.apart * 100, 0],
  ['pole', (s) => (s.pole[0] + s.pole[1]) / 2, 0], ['nape', (s) => s.nape, 0], ['gaze', (s) => s.gaze, 0], ['err', (s) => s.error * 1000, 0],
];
const outer = (s: Stance): 0 | 1 => (s.lean > 0 ? 0 : 1);
const line = (label: string, rows: Stance[], how: (v: number[]) => number) =>
  console.log(label.padEnd(20), COLS.map(([, g, n]) => f(how(rows.map((r) => g(r, outer(r)))), n)).join(' '));
const pick = (q: number) => (v: number[]) => v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))];

if (words.includes('table')) {
  const films = new Map<string, Stance[]>();
  for (const row of TABLE) {
    if (names.length && !names.includes(row.ride)) continue;
    for (const other of [false, true]) {
      const key = `${row.ride}${other}`, part = frames(row, films.get(key) ?? films.set(key, film(row.ride, num('seed', 3), other)).get(key)!), r = judge(row, part);
      console.log(`${row.label}${other ? ' *' : ''}`.padEnd(40), `${(r.all * 100).toFixed(1)} %`.padStart(8), `of ${part.length}`.padStart(8),
        r.each.filter((e) => e.share < 0.995).map((e) => `${e.eye} ${e.low.toFixed(0)}..${e.mid.toFixed(0)}..${e.high.toFixed(0)} [${row.see[e.eye]}] ${(e.share * 100).toFixed(0)}`).join('  '));
    }
  }
  process.exit(0);
}
console.log(''.padEnd(20), COLS.map(([n]) => n.padStart(5)).join(' '));
for (const name of names.length ? names : Object.keys(RIDES)) for (const other of words.includes('both') ? [false, true] : [false]) {
  const rows = film(name, num('seed', 3), other), o = RIDES[name];
  if (step) {
    rows.forEach((r, i) => {
      if (i % Math.round(step * 60) === 0) line(`${r.t.toFixed(2)} ${(r.speed * 3.6).toFixed(0)} ${r.lean.toFixed(0)} ${r.mode}`, [r], (v) => v[0]);
    });
    continue;
  }
  const last = rows[rows.length - 1], head = `${name}${other ? '*' : ''} ${(last.speed * 3.6).toFixed(0)}`;
  if (!o.turns) {
    const part = rows.filter((r) => r.t > o.seconds * 0.55);
    line(head, part, pick(0.5));
    line('', part, pick(0.05));
    line('', part, pick(0.95));
    continue;
  }
  const from = 0.4 + o.turns[0] * 1.5, all = rows.filter((r) => r.t > from), top = Math.max(...all.map((r) => Math.abs(r.lean)));
  line(`${head} top ${top.toFixed(0)}`, all.filter((r) => Math.abs(r.lean) > top * 0.8), pick(0.5));
  line('  begin', all.filter((r, i) => i && Math.abs(r.lean) > Math.abs(all[i - 1].lean) && Math.abs(r.lean) < top * 0.6 && Math.abs(r.lean) > top * 0.15), pick(0.5));
  line('  end', all.filter((r, i) => i && Math.abs(r.lean) < Math.abs(all[i - 1].lean) && Math.abs(r.lean) < top * 0.6 && Math.abs(r.lean) > top * 0.15), pick(0.5));
  line('  change', all.filter((r) => Math.abs(r.lean) < top * 0.15), pick(0.5));
}
