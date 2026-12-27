/*
 * How quickly the skier answers the opposite key: seconds from the key to a straight track and to half of the new turn.
 * With across= (degrees off the fall line) the first part is a traverse and the key turns downhill.
 * Arguments: steer= slope= ski= assist= hold= (seconds of the first part) across=
 */
import { SkierSim, neutralInput, type SkierParams } from '../../src/physics';
import { DT, RAD, plane, softPlane } from './lab';
import { parseArgs } from './world';

const { kv, num } = parseArgs(process.argv.slice(2));
const slope = num('slope', 17);
const steer = num('steer', 0.7);
const hold = num('hold', 1.8);
const across = num('across', 0) * RAD;
const ski = (kv.ski ?? 'allmountain') as SkierParams['ski'];
const grounds = { piste: plane({ slope }), powder: softPlane(slope, 'powder'), settled: softPlane(slope, 'settled'), heavy: softPlane(slope, 'heavy') };
const f = (v: number, n = 2, w = 6) => (Number.isFinite(v) ? v.toFixed(n) : '-').padStart(w);
console.log('snow      v km/h | first turn: radius m, lean, turn deg/s | key to straight s, to half of the turn s | lean rate deg/s');
for (const [name, ground] of Object.entries(grounds))
  for (const v of [25, 40, 55, 70]) {
    const sim = new SkierSim(ground, { params: { ski } });
    const s = sim.state;
    const input = neutralInput();
    input.assist = num('assist', 0.7);
    sim.reset(0, -1000, Math.PI - across, v / 3.6);
    let straight = NaN;
    let half = NaN;
    let fastest = 0;
    let first = 0;
    let lean = 0;
    let at = 0;
    let curve = 0;
    let old = 0;
    for (let i = 0; i * DT < hold + 0.4 + 3 && s.mode !== 'crash'; i++) {
      const t = i * DT;
      input.steer = t < 0.4 ? 0 : t < 0.4 + hold ? (across ? 0 : steer) : across ? steer : -steer;
      sim.step(DT, input);
      const w = s.curvature * s.speed;
      if (t < 0.4 + hold) {
        first = w;
        curve = s.curvature;
        lean = s.lean;
        at = t;
      } else {
        fastest = Math.max(fastest, Math.abs(s.lean - old) / DT);
        // From a traverse: 5 and 15 degrees per second downhill.
        if (Number.isNaN(straight) && (across ? w > 5 * RAD : w * first <= 0)) straight = t - at;
        if (Number.isNaN(half) && (across ? w > 15 * RAD : w * first < 0 && Math.abs(w) > Math.abs(first) / 2)) half = t - at;
      }
      old = s.lean;
    }
    console.log(name.padEnd(9), f(v, 0), '|', f(1 / Math.abs(curve), 0), f(lean / RAD, 0), f(first / RAD, 0), '|', f(straight), f(half), '|', f(fastest / RAD, 0), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
  }
