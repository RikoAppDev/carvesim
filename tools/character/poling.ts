/*
 * Double poling as a movement analysis of the drawn skeleton.
 * node tools/physics/run.mjs ../character/poling [trace] slope=0 v=0 time=7 hz=60 from=0 to=99
 */
import { parseArgs } from '../physics/world';
import { pushes, record, worst } from './measure';
import { SCENES } from './scenes';

const { words, num } = parseArgs(process.argv.slice(2));
const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);

const rows = record(SCENES.push({ slope: num('slope', 0), speed: num('v', 0) }), num('time', 7), num('hz', 60), num('seed', 3));
if (words.includes('trace')) {
  console.log('    t  km/h phase press pitch | elbow l/r   plane  out  down | hand fwd  out   up  height | pole clear | twist roll wrist | chin  hip | knees');
  for (const q of rows) {
    if (q.t < num('from', 0) || q.t > num('to', 99)) continue;
    const a = q.arms[1], b = q.arms[0];
    console.log(f(q.t, 2), f(q.speed * 3.6, 1), f(q.stroke, 2), f(q.press, 2), f(q.pitch), '|', f(b.elbow), f(a.elbow), f(a.plane), f(a.out, 2), f(a.down, 2), '|', f(a.hand[0], 2, 6), f(a.hand[1], 2), f(a.hand[2], 2), f(a.height, 2), '  |',
      f(a.pole), f(a.clear, 2), '|', f(a.twist), f(a.roll), f(a.wrist), '|', f(q.chin, 2), f(q.hip, 2), '|', f(q.knees[0]), f(q.knees[1]));
  }
}
console.log('push  km/h contact cycle | drift cm | elbow plant  min (at) release | plane | pole plant release | sym | pitch plant max | force peak | hand low at hip, x end, back most, over chin | twist roll wrist | turn/frame jolt m/s | tip clear');
pushes(rows).forEach((p, i) => console.log(f(i, 0, 3), f(p.speed * 3.6, 1), f(p.contact, 2), f(p.cycle, 2, 6), '|', f(p.drift * 100, 1, 6), '  |', f(p.plant, 0, 6), f(p.min, 0, 8), `(${p.minAt.toFixed(2)})`, f(p.release), '  |', f(p.plane), '|', f(p.polePlant), f(p.poleRelease, 0, 8),
  '     |', f(p.sym, 0, 3), '|', f(p.pitchPlant, 0, 6), f(p.pitchMax, 0, 6), '   |', f(p.peak, 2), '  |', f(p.handHip[0], 2), f(p.handHip[1], 2), f(p.back, 2), f(p.high, 2), '    |', f(p.twist), f(p.roll), f(p.wrist), '|', f(p.turn), f(p.jolt, 1), '   |', f(p.clear, 2)));
console.log(worst(rows));
