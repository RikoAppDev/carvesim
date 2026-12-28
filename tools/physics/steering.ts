/*
 * How a skier at racing speed answers the controls, on even slopes and with race skis.
 * Argument 1: course | mix | change | tap | stop; then ski=giant|downhill|slalom slope= kmh= off= hard=0.9 assist=0.7 brake=1 v=1 (every ride)
 * course: the brake alone on a straight run at an angle to the fall line. mix: brake and steering one after the other.
 * change: from a full turn to one side into the other. tap: a key touched for 0.1 s. stop: hockey stops.
 */
import type { SkiType } from '../../src/core/ui';
import { courseKept, edgeChange, hockey, MIXES, mixed, tapped } from './lab';
import { parseArgs } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const kind = words[0] ?? 'course';
const o = { hard: num('hard', 0.9), assist: num('assist', 0.7), brake: num('brake', 1) };
const list = (k: string, d: number[]) => (kv[k] ? kv[k].split(',').map(Number) : d);
const pad = (v: number, d: number, w: number) => (Number.isFinite(v) ? v.toFixed(d) : '-').padStart(w);
const skis = (kv.ski ? [kv.ski] : ['giant', 'downhill']) as SkiType[];

for (const ski of skis) {
  if (kind === 'course') {
    console.log(`${ski}: brake for 1.5 s, then let go. Course change deg after 1.5 s, most while faster than 30 km/h, off the straight m | speed km/h | 0.7 s later: course change deg, slip deg`);
    for (const slope of list('slope', [10, 18, 26])) for (const off of list('off', [0, 20, 40, 60])) for (const kmh of list('kmh', [50, 70, 90, 110])) {
      const r = [-1, 1].map((side) => courseKept(ski, slope, off * side, kmh, o)), free = courseKept(ski, slope, off, kmh, { ...o, brake: 0 });
      console.log(`${pad(slope, 0, 3)} deg, ${pad(off, 0, 2)} off, ${pad(kmh, 0, 3)} km/h: ${r.map((q) => `${pad(q.end, 1, 6)} ${pad(q.most, 1, 5)} ${pad(q.metres, 2, 6)} | ${pad(q.kmh, 0, 3)} | ${pad(q.after, 1, 5)} ${pad(q.slip, 0, 4)} ${q.fall}`).join('   ')}    unbraked ${pad(free.end, 1, 5)}`);
    }
  }
  if (kind === 'mix') {
    console.log(`${ski}: worst of every script: falls | change of the snow force per 1/60 s in body weights, of the lean rate deg/s | seconds after the brake until the slip angle is that of the turn without it`);
    let all = 0, down = 0;
    for (const [name, script] of Object.entries(MIXES)) {
      let rides = 0, falls = 0, jolt = 0, tip = 0;
      const bites: number[] = [];
      for (const slope of list('slope', [10, 18, 26])) for (const kmh of list('kmh', [40, 60, 80, 100, 130])) for (const side of [-1, 1]) {
        const r = mixed(ski, slope, kmh, side, script, o);
        rides++;
        if (r.fall) falls++;
        jolt = Math.max(jolt, r.jolt);
        tip = Math.max(tip, r.tip);
        if (kmh > 40) bites.push(r.bite);
        if (num('v', 0) || r.fall) console.log(`   ${pad(slope, 0, 3)} deg ${pad(kmh, 0, 4)} km/h ${side < 0 ? 'left ' : 'right'}: way ${pad(r.way, 0, 5)} deg ${pad(r.kmh, 0, 4)} km/h | ${pad(r.jolt, 2, 5)} ${pad(r.tip, 0, 4)} | ${pad(r.bite, 2, 5)}  ${r.fall}`);
      }
      bites.sort((a, b) => a - b);
      console.log(`${name.padEnd(34)} ${pad(falls, 0, 3)} of ${rides} | ${pad(jolt, 2, 5)} ${pad(tip, 0, 4)} | median ${pad(bites[bites.length >> 1], 2, 4)}, worst ${pad(bites[bites.length - 1], 2, 4)}`);
      all += rides;
      down += falls;
    }
    console.log(`${ski}: ${down} falls in ${all} rides`);
  }
  if (kind === 'change') {
    console.log(`${ski}: seconds from the key until the body is upright, until lean and edges reach 80 % of the new side, from upright to 80 %; largest rate deg/s; lean deg`);
    for (const slope of list('slope', [10, 18, 26])) for (const kmh of list('kmh', [40, 60, 80, 100, 130])) {
      const r = edgeChange(ski, slope, kmh, o);
      console.log(`${pad(slope, 0, 3)} deg ${pad(kmh, 0, 4)} km/h: ${pad(r.upright, 2, 5)}  lean ${pad(r.lean, 2, 5)}  edge ${pad(r.edge, 2, 5)} | from upright: lean ${pad(r.leanUp, 2, 5)} edge ${pad(r.edgeUp, 2, 5)} | from straight: lean ${pad(r.first, 2, 5)} | ${pad(r.rate, 0, 4)} deg/s, ${pad(r.top, 0, 3)} deg ${r.fall}`);
    }
  }
  if (kind === 'tap') {
    console.log(`${ski}: full steering for 0.1 s: largest lean deg, course change deg, aside after 1.5 s m`);
    for (const kmh of list('kmh', [40, 60, 90, 130])) {
      const r = tapped(ski, num('slope', 18), kmh, o);
      console.log(`${pad(kmh, 0, 4)} km/h: ${pad(r.lean, 1, 5)} ${pad(r.course, 1, 5)} ${pad(r.aside, 2, 6)} ${r.fall}`);
    }
  }
  if (kind === 'stop') {
    console.log(`${ski}: brake alone and with steering until the skier stands: way m, seconds, direction of the skis from the fall line deg`);
    for (const slope of list('slope', [5, 10, 18, 26])) for (const kmh of list('kmh', [15, 25, 50, 90])) {
      const say = (steer: number, off = 0) => {
        const r = hockey(ski, slope, kmh, steer, { ...o, off });
        return `${pad(r.way, 1, 6)} ${pad(r.time, 1, 5)} ${pad(r.across, 0, 5)} ${r.fall}`;
      };
      console.log(`${pad(slope, 0, 3)} deg ${pad(kmh, 0, 4)} km/h: alone ${say(0)}   out of 40 deg ${say(0, 40)}   steered left ${say(-1)}   right ${say(1)}`);
    }
  }
}
