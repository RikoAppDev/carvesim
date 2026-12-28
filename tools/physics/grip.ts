/*
 * What the race skis hold in the simulation: grip [SL|GS] [slope=12] [speeds=30,36,42] [across=32]
 * Speeds and hardnesses of the piste against the lateral force of the snow over the mass that a full turn reaches and
 * keeps, the largest lean, and the time and rate of a change from edge to edge. Then what they hold straight across a
 * slope, standing and at a walking pace, where no turn is needed to press them into the snow.
 */
import { neutralInput, raceParams, SkierSim } from '../../src/physics';
import { plane, RAD } from './lab';
import { parseArgs } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const ski = words[0] === 'GS' ? 'giant' : 'slalom';
const SPEEDS = kv.speeds ? kv.speeds.split(',').map(Number) : ski === 'slalom' ? [15, 20, 25, 30, 33, 36, 39, 42, 48, 54] : [15, 25, 35, 40, 45, 50, 55, 65, 75];
const DT = 1 / 120;
/** Time over which a force counts as held, s: longer than the shortest pressure phase of a slalom turn. */
const HOLD = 0.4;

/** Force of the snow across the path and square to the slope, over the mass, m/s2. */
function snow(sim: SkierSim): [number, number] {
  const f = sim.state.forces, k = sim.state.skis[0], m = -f.gravity.y / 9.81;
  const ce = Math.cos(k.edge), se = Math.sin(k.edge);
  const n = [k.up.x * ce - k.right.x * se, k.up.y * ce - k.right.y * se, k.up.z * ce - k.right.z * se];
  const v = sim.state.vel, s = sim.state.speed || 1;
  const r = [(v.y * n[2] - v.z * n[1]) / s, (v.z * n[0] - v.x * n[2]) / s, (v.x * n[1] - v.y * n[0]) / s];
  const a = [f.snowNormal.x + f.snowLateral.x, f.snowNormal.y + f.snowLateral.y, f.snowNormal.z + f.snowLateral.z];
  return [(a[0] * r[0] + a[1] * r[1] + a[2] * r[2]) / m, (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / m];
}

for (const hard of [0.2, 0.9]) {
  for (const kmh of SPEEDS) {
    const terrain = plane({ slope: num('slope', 12), hard, fresh: 0 });
    const sim = new SkierSim(terrain, { detail: 'lite', params: raceParams(ski) });
    const input = neutralInput();
    input.assist = 0.9;
    const v = kmh / 3.6;
    sim.reset(0, 0, Math.PI, v);
    let peak = 0, held = 0, over = 0, lean = 0, edge = 0, fell = '';
    const last: [number, number][] = [];
    /* A turn to the right, then one to the left; a tow keeps the speed. */
    const change: number[] = [];
    let was = 0, rate = 0, from = 0;
    for (let t = 0; t < 5; t += DT) {
      input.steer = t < 2.4 ? 1 : -1;
      const s = sim.state, k = Math.max(1, s.speed), f = 91 * 4 * (v - k);
      sim.applyForce((s.vel.x / k) * f, (s.vel.y / k) * f, (s.vel.z / k) * f);
      sim.step(DT, input);
      if (s.mode === 'crash') {
        fell = `${s.crashReason} at ${t.toFixed(1)} s`;
        break;
      }
      const [q, nn] = snow(sim);
      if (t > 0.4) peak = Math.max(peak, Math.abs(q));
      last.push([Math.abs(q), nn]);
      if (last.length > HOLD / DT) last.shift();
      if (t > 0.9 && t < 2.4) {
        const m = last.reduce((a, b) => a + b[0], 0) / last.length;
        if (m > held) {
          held = m;
          over = m / (last.reduce((a, b) => a + b[1], 0) / last.length);
        }
      }
      lean = Math.max(lean, Math.abs(s.lean));
      edge = Math.max(edge, Math.abs(s.skis[0].edge));
      if (t > 2.3) {
        if (was > 0.7 * lean) from = t;
        rate = Math.max(rate, (was - s.lean) / DT);
        if (s.lean < -0.7 * lean && !change.length) change.push(t - from);
      }
      was = s.lean;
    }
    console.log(
      `${ski} hard ${hard} ${kmh} km/h: peak ${peak.toFixed(1)}, held ${held.toFixed(1)} m/s2 (over load ${over.toFixed(2)}), ` +
        `lean ${(lean / RAD).toFixed(0)}, edge ${(edge / RAD).toFixed(0)} deg, edge to edge ${change[0]?.toFixed(2) ?? '-'} s, rate ${(rate / RAD).toFixed(0)} deg/s ${fell}`,
    );
  }
}

for (const kmh of [0, 10]) {
  for (const extra of [0, 1, 2, 3, 4, 5]) {
    const slope = num('across', 32);
    const sim = new SkierSim(plane({ slope, hard: 0.9, fresh: 0 }), { detail: 'lite', params: raceParams(ski) });
    const input = neutralInput();
    input.assist = 0.9;
    /* East is across the fall line of this plane. A rope pulls down the slope. */
    sim.reset(0, 0, Math.PI / 2, kmh / 3.6);
    const cs = Math.cos(slope * RAD), sn = Math.sin(slope * RAD);
    let was = 0, down = 0, side = 0, count = 0;
    for (let t = 0; t < 1.2 && sim.state.mode !== 'crash'; t += DT) {
      const pull = 91 * extra * Math.min(1, t / 0.4);
      sim.applyForce(0, -sn * pull, cs * pull);
      sim.step(DT, input);
      if (t < 0.6) was = sim.state.skis[0].pos.z;
      else {
        down = sim.state.skis[0].pos.z - was;
        const f = sim.state.forces;
        side += Math.hypot(f.snowNormal.x + f.snowLateral.x, (f.snowNormal.y + f.snowLateral.y) * sn - (f.snowNormal.z + f.snowLateral.z) * cs) / 91;
        count++;
      }
    }
    const s = sim.state;
    console.log(`${ski} across ${slope} deg at ${kmh} km/h with a pull of ${(9.81 * sn + extra).toFixed(1)} m/s2: ${s.mode}, snow ${(side / count).toFixed(1)} m/s2, ${(down * 100).toFixed(0)} cm down in the last 0.6 s, heading ${(s.heading / RAD).toFixed(0)}`);
  }
}
