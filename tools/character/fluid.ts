/*
 * How evenly knees and hips move from picture to picture while a skier changes from turn to turn, stops and comes to rest.
 * node tools/physics/run.mjs ../character/fluid [part of a name ...] [trace=knee] [keys]
 * "trace" prints the pictures around the largest value of a measure, "keys" how far the path bends within 0.3 s of a key, cm, and after how many ms the body has passed upright.
 */
import { SkierSim } from '../../src/physics';
import { Terrain } from '../../src/world/terrain';
import { readResort } from '../physics/world';
import { LIMIT, type Measure, type Start, type Turns, RIDES, follow, jerk, measure } from './flow';

/** Holds the keys longer or shorter, so that the turns stay near the middle of the run they start on. */
function middle(lines: ArrayLike<number>[], s: SkierSim['state'], heading: number): (dir: number) => number {
  const beside = (l: ArrayLike<number>, x: number, z: number) => {
    let best = { d: 1e9, side: 0, ux: 0, uz: 0 };
    for (let i = 0; i + 3 < l.length; i += 2) {
      const bx = l[i + 2] - l[i], bz = l[i + 3] - l[i + 1], n = Math.hypot(bx, bz) || 1, f = Math.max(0, Math.min(1, ((x - l[i]) * bx + (z - l[i + 1]) * bz) / (n * n)));
      const dx = x - l[i] - bx * f, dz = z - l[i + 1] - bz * f, d = Math.hypot(dx, dz);
      if (d < best.d) best = { d, side: (dx * -bz + dz * bx) / n, ux: bx / n, uz: bz / n };
    }
    return best;
  };
  const line = [...lines].sort((a, b) => beside(a, s.com.x, s.com.z).d - beside(b, s.com.x, s.com.z).d)[0];
  return (dir) => {
    const b = beside(line, s.com.x, s.com.z), way = b.ux * Math.sin(heading) - b.uz * Math.cos(heading) < 0 ? -1 : 1;
    const off = b.side * way + (s.vel.x * -b.uz + s.vel.z * b.ux) * way * 0.5;
    return Math.min(1, Math.max(0.2, 0.8 - dir * off * 0.05));
  };
}

async function jasna(o: Turns): Promise<Start> {
  const r = await readResort('jasna'), ground = new Terrain(r), sim = new SkierSim(ground, { params: { ski: 'allmountain' } });
  ground.conditions = { freshDepth: 0.05, temperature: -6, pisteHardness: 0.4 };
  sim.reset(-27, -732, -1.369, o.kmh / 3.6);
  return { ground, sim, aim: middle(r.meta.pistes.map((p) => p.line).filter((l) => l?.length > 3), sim.state, -1.369) };
}

const argv = process.argv.slice(2), names = argv.filter((a) => !a.startsWith('trace') && a !== 'keys'), trace = argv.find((a) => a.startsWith('trace'))?.slice(6) as Measure | undefined;
const UNIT: Record<Measure, string> = { swivel: '°', knee: ' mm', hips: ' mm', side: ' cm', feet: ' mm', body: ' mm', trunk: ' mm', turn: '°' };
for (const [name, o] of Object.entries(RIDES)) {
  if (names.length && !names.some((n) => name.includes(n))) continue;
  for (const other of o.real ? [false] : [false, true]) {
    const { rows, keys } = follow(o, other, o.real ? await jasna(o) : undefined), title = (name + (other ? ' *' : '')).padEnd(28);
    if (argv.includes('keys')) {
      console.log(`${title} ${keys.map((k) => k.bend.toFixed(1).padStart(6)).join('')} | ${keys.map((k) => (k.after * 1000).toFixed(0).padStart(4)).join('')}`);
      continue;
    }
    const { worst: w, at, over, pictures, twice, from } = measure(o, rows), last = rows[rows.length - 1];
    const say = (k: Measure) => `${k} ${w[k].toFixed(1).padStart(5)}${UNIT[k]} ${w[k] > LIMIT[k] ? `(${((over[k] / pictures) * 100).toFixed(0)} % over, ${rows[at[k]].t.toFixed(2)} s)` : 'ok'}`.padEnd(38);
    console.log(`${title} ${(Object.keys(LIMIT) as Measure[]).map(say).join('')} twice ${twice}  hips ${w.speed.toFixed(1)} m/s  bend ${w.bend.toFixed(0)}°/s (${rows[at.bend].t.toFixed(2)} s)  ${rows[from].kmh.toFixed(0)}-${last.kmh.toFixed(0)} km/h ${last.mode}`);
    if (trace) for (let k = at[trace] - 10; k < at[trace] + 11; k++) {
      const r = rows[k], p = rows[k - 1], q = rows[k - 2];
      if (r && q) console.log(`    ${r.t.toFixed(2)} lean ${r.lean.toFixed(1).padStart(6)} edge ${r.edge.map((v) => v.toFixed(1).padStart(6)).join('')} swivel ${r.swivel.map((v) => v.toFixed(1).padStart(6)).join('')} side ${r.side.map((v) => (v * 100).toFixed(1).padStart(6)).join('')} bend ${r.bend.map((v) => v.toFixed(0).padStart(4)).join('')} g ${r.g.toFixed(2)} len ${r.len.toFixed(3)} knees ${[0, 1].map((i) => jerk(q.joint[i], p.joint[i], r.joint[i]).toFixed(1).padStart(5)).join('')} hip ${[2, 3].map((i) => jerk(q.joint[i], p.joint[i], r.joint[i]).toFixed(1).padStart(5)).join('')} ${r.mode} hips ${(r.hips[0] * 100).toFixed(1).padStart(6)}`);
    }
  }
}
