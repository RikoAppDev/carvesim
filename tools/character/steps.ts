/* Steps on skis and on foot in numbers: node tools/physics/run.mjs ../character/steps [scene] [slope=] [heading=] [side=] [speed=] [from=] [to=] */
import { POLE_LEN } from '../../src/character/dims';
import { B, PoseSolver } from '../../src/character/solver';
import { SCENES } from './scenes';

const args = process.argv.slice(2), num = (k: string, d: number) => Number(args.find((a) => a.startsWith(`${k}=`))?.split('=')[1] ?? d);
const name = args.find((a) => !a.includes('=')) ?? 'side', hz = num('hz', 60);
const s = SCENES[name]({ slope: num('slope', 0), heading: num('heading', 0), side: num('side', 1), speed: num('speed', 1.2) });
const q = new PoseSolver(num('seed', 3));
q.ground = s.ground;
const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);
const deg = (v: number) => (v * 180) / Math.PI;
const from = num('from', 1), to = num('to', 3.4), every = num('every', 4);
console.log('   t  kind   v  phase   com  high| pitch  roll  yaw | hips: side  up | knees      shanks     | elbows    | tips: L ahead out clear  R ahead out clear');
const was = [new Float64Array(3), new Float64Array(3)];
let jolt = 0, at = 0;
const vel = [[0, 0, 0], [0, 0, 0]];
for (let k = 0; k / hz < to; k++) {
  s.step(1 / hz);
  if (s.state.lift) q.follow(s.state.lift);
  q.update(s.state, 1 / hz);
  const t = (k + 1) / hz, d = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (let i = 0; i < 2; i++) {
    const g = [0, 1, 2].map((c) => q.pos[(B.hand + 9 * i) * 3 + c] + q.origin[c]), v = g.map((x, c) => (x - was[i][c]) * hz);
    const j = Math.hypot(...v.map((x, c) => x - vel[i][c]));
    if (t > from && j > jolt) { jolt = j; at = t; }
    vel[i] = v;
    was[i].set(g);
    if (num('hands', 0) && t > from) console.log(`${f(t, 3, 7)} ${'LR'[i]} ${s.state.gait.phase.toFixed(2)} speed ahead ${f(d(v, q.F), 2, 6)} right ${f(d(v, q.RT), 2, 6)} up ${f(d(v, q.N), 2, 6)}, change ${f(j, 2, 6)}`);
  }
  if (t < from || k % every) continue;
  const up = [q.BC[3], q.BC[4], q.BC[5]], st = s.state;
  const lx = q.RT[0], lz = q.RT[2], ll = Math.hypot(lx, lz), roll = Math.atan2((up[0] * lx + up[2] * lz) / ll, up[1]), pitch = Math.atan2(d(up, q.F), d(up, q.N)), m = q.legs;
  const hipLine = m[1].hip[1] - m[0].hip[1];
  const elbow = q.arms.map((a) => {
    const u = [0, 1, 2].map((c) => a.shoulder[c] - a.elbow[c]), v = [0, 1, 2].map((c) => a.wrist[c] - a.elbow[c]);
    return deg(Math.acos(d(u, v) / (Math.hypot(...u) * Math.hypot(...v))));
  });
  const tips = q.arms.map((a, i) => {
    const p = [0, 1, 2].map((c) => a.held[c] - a.poleB[3 + c] * POLE_LEN), r = p.map((x, c) => x - m[i].foot[c]);
    return `${f(d(r, q.F), 2, 6)}${f(d(r, q.RT) * (i ? 1 : -1), 2, 6)}${f(p[1] + q.origin[1] - s.ground(p[0] + q.origin[0], p[2] + q.origin[2]), 2, 6)}`;
  });
  const low = Math.min(st.skis[0].pos.y, st.skis[1].pos.y);
  console.log(f(t, 2), st.gait.kind.slice(0, 4).padStart(5) + f(st.speed, 2) + f(st.gait.phase, 2, 6) + f(st.com.y - low, 3, 7) + f(q.pelvis[1] + q.origin[1] - low, 3, 7), '|', f(deg(pitch)), f(deg(roll)), f(deg(q.psi)), '|',
    f(d(q.pelvis, q.RT), 3, 7), f(hipLine, 3, 7), '|', f(q.metrics.knee[0]), f(q.metrics.knee[1]), f(q.metrics.shank[0]), f(q.metrics.shank[1]), '|', f(elbow[0]), f(elbow[1]), '|', tips.join(' |'));
}
console.log(`hardest change of hand speed ${jolt.toFixed(2)} m/s in a frame at ${at.toFixed(2)} s`);
