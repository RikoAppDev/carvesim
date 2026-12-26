/*
 * Time trace of one scripted run on a plane. Arguments as key=value:
 * slope=10 v=14 heading=180 ski=allmountain hard=0.35 fresh=0.35 assist=0.7 t=4 every=0.1 wild=0
 * keys="steer:0-1.5=1,steer:1.5-3=-1,brake:3-9=1"
 */
import { Terrain } from '../../src/world/terrain';
import { makeSyntheticResort } from '../../src/world/synthetic';
import { SkierSim, neutralInput } from '../../src/physics';
import type { SkiType } from '../../src/core/ui';
import type { ControlInput } from '../../src/core/types';

const args = Object.fromEntries(process.argv.slice(2).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
const num = (k: string, d: number) => (k in args ? Number(args[k]) : d);

const relief = num('relief', 0) > 0;
const terrain = new Terrain(
  makeSyntheticResort({ slopeDeg: num('slope', 10), plane: !relief, groomedAll: num('wild', 0) === 0 }),
  { freshDepth: num('fresh', 0.35), temperature: num('temp', -6), pisteHardness: num('hard', 0.35) },
);
const sim = new SkierSim(terrain, { detail: args.detail === 'lite' ? 'lite' : 'full', params: { ski: (args.ski ?? 'allmountain') as SkiType } });
const rad = Math.PI / 180;
const wild = num('wild', 0) > 0 ? 200 : 0;
sim.reset(num('x', wild), num('z', -600), num('heading', 180) * rad, num('v', 14));

type Key = { name: string; a: number; b: number; v: number };
const keys: Key[] = (args.keys ?? '').split(',').filter(Boolean).map((k) => {
  const m = /^(\w+):([\d.]+)-([\d.]+)=(-?[\d.]+)$/.exec(k)!;
  return { name: m[1], a: +m[2], b: +m[3], v: +m[4] };
});
const input = neutralInput();
input.assist = num('assist', 0.7);
const dt = 1 / num("hz", 120);
const T = num('t', 4);
const every = Math.max(1, Math.round(num('every', 0.1) / dt));
const d = (v: number) => (v / rad).toFixed(1).padStart(6);
const f = (v: number, n = 2, w = 6) => v.toFixed(n).padStart(w);
const y0 = sim.state.com.y;
for (let i = 0; i <= T / dt; i++) {
  const t = i * dt;
  for (const k of keys) {
    const on = t >= k.a && t < k.b;
    const cur = input as unknown as Record<string, unknown>;
    if (k.name === 'jump' || k.name === 'push') {
      if (on) cur[k.name] = true;
      else if (t >= k.b && t < k.b + dt * 1.5) cur[k.name] = false;
    } else if (on) cur[k.name] = k.v;
    else if (t >= k.b && t < k.b + dt * 1.5) cur[k.name] = keys.some((q) => q.name === k.name && t >= q.a && t < q.b) ? cur[k.name] : 0;
  }
  sim.step(dt, input as ControlInput);
  const s = sim.state;
  if (i % every === 0 && (i === 0 || t >= num("from", 0))) {
    const g = sim.debug;
    const all: Record<string, string> = {
      t: f(t, 2, 5), kmh: f(s.speed * 3.6, 1), head: d(s.heading), lean: d(s.lean), eL: d(s.skis[0].edge), eR: d(s.skis[1].edge),
      cmd: d(g.edgeCmd), beta: d(g.slipAngle), bRef: d(g.betaRef), NL: f(s.skis[0].load, 0), NR: f(s.skis[1].load, 0), g: f(s.g),
      slip: f(Math.max(s.skis[0].slip, s.skis[1].slip)), skid: f(s.skid), grip: f(g.grip), use: f(g.use), len: f(g.legLen), Y: f(s.foreAft),
      twist: f(g.twist), R: f(s.curvature ? Math.max(-9999, Math.min(9999, 1 / s.curvature)) : 0, 1, 7), xRef: d(g.leanRef), Fb: f(g.assistForce, 0),
      alt: f(s.com.y - y0, 1), aF: f(g.aF, 1), aM: f(s.curvature * s.speed * s.speed, 1), yRef: f(g.yRef), fp: f(g.fp, 0), fric: f(g.fric, 0),
      yawM: f(g.yawSnow, 0), drift: f(g.drift), cap: f(g.gripCap, 1), len2: f(s.flexion[0]), dN: f(s.skis[0].load - s.skis[1].load, 0),
      om: f(g.om), omRef: f(g.omRef), x: f(s.com.x, 1), z: f(s.com.z, 1), cop: f(g.copTrim), leg: f(g.leg, 0), star: f(g.cpStar), aFt: f(g.aFeet, 1), fea: f(g.feather), gN: f(g.gN, 1), share: f(g.share), brakeLean: f(g.brakeLean), fricT: f(g.fric, 0), NR1: f(sim.state.skis[1].load, 0), alL: f(((sim as any).feet[0].contact.al / rad), 2), alR: f(((sim as any).feet[1].contact.al / rad), 2), zL: f((sim as any).feet[0].contact.z * 1000, 1), zR: f((sim as any).feet[1].contact.z * 1000, 1), vnR: f((sim as any).feet[1].contact.velNormal, 2), vnL: f((sim as any).feet[0].contact.velNormal, 2), tR: f((sim as any).feet[1].touch), tL: f((sim as any).feet[0].touch), eL2: f((sim as any).feet[0].edge / rad, 1), latL: f((sim as any).feet[0].contact.lateral, 0), latR: f((sim as any).feet[1].contact.lateral, 0),
    };
    const cols = (args.cols ?? 't,kmh,head,lean,eL,cmd,beta,bRef,NL,NR,g,slip,use,len,Y,twist,R,xRef,Fb,aF,aM,drift').split(',');
    if (i === 0) console.log(cols.map((k) => k.padStart(all[k].length)).join(' '));
    console.log(cols.map((k) => all[k]).join(' '), s.mode === 'ski' ? '' : s.mode, s.crashReason);
  }
  if (args.dump && Math.abs(t - Number(args.dump)) < dt / 2) {
    const feet = (sim as unknown as { feet: { contact: Record<string, Float64Array & number>; om: number }[] }).feet;
    for (const ft of feet) {
      const c = ft.contact;
      const g = (a: Float64Array, k = 1, n = 1) => Array.from(a, (v) => (v * k).toFixed(n).padStart(7)).join('');
      console.log('  s    ', g((c as unknown as { prof: { s: Float64Array } }).prof.s, 100, 0));
      console.log('  depth', g(c.depth, 1000, 2), ' mm');
      console.log('  load ', g(c.load, 1, 0), ' N   loose', g(c.loadLoose, 1, 0));
      console.log('  lat  ', g(c.lat, 1, 0), ' N   cap', g(c.cap as unknown as Float64Array, 1, 0));
      console.log('  slip ', g(c.slip, 1, 2), ' m/s  tan', g(c.tan as unknown as Float64Array, 1000, 1));
      const cop = c.load.reduce((a, v, j) => a + v * (c as unknown as { prof: { s: Float64Array } }).prof.s[j], 0) / c.load.reduce((a, v) => a + v, 0);
      console.log('  yaw moment', c.yawMoment.toFixed(1), 'cop', cop.toFixed(3), 'pitch', (c.al / rad).toFixed(2), 'om', ft.om.toFixed(2), 'comp', c.compaction.toFixed(1), 'along', c.along.toFixed(1));
    }
  }
  if (s.mode === 'crash' && t > 0 && !args.after) break;
}
