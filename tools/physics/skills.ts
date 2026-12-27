/*
 * What a competent skier must be able to do, measured with the keys of the player on even slopes.
 * Argument 1: stop | swing | short | hold | answer | carve | wedge | stand | climb | round | mix | soft [run stop turn link enter]
 * then key=value: hard=0.35 assist=0.7 detail=full ski=allmountain v=1 (every run), slope= kmh= half= both=1 json=1 fresh= temp=
 * The slope falls to +Z, so heading 180 looks down; angles are printed from the fall line, positive to the right of the skier.
 */
import { neutralInput, SkierSim, type SkierParams } from '../../src/physics';
import type { ControlInput, SkierState } from '../../src/core/types';
import { plane, RAD, SNOW, softPlane } from './lab';
import { parseArgs } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const kind = words[0] ?? 'stop';
const verbose = num('v', 0) > 0;
const DT = 1 / 60;
const f = (v: number, n = 0, w = 6) => (Number.isFinite(v) ? v.toFixed(n) : '-').padStart(w);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ski = (kv.ski ?? 'allmountain') as SkierParams['ski'];

/** The keys of the player, shaped as in src/game/input.ts. */
export class Keys {
  readonly input: ControlInput = neutralInput();
  private steer = 0;
  constructor() {
    this.input.assist = num('assist', 0.7);
  }
  set(dir: number, brake = 0, wedge = 0, forward = 0): ControlInput {
    if (dir !== 0 && this.steer * dir < 0) this.steer = 0;
    const rate = DT / (dir === 0 ? 0.1 : 0.16);
    this.steer += Math.max(-rate, Math.min(rate, dir - this.steer));
    const i = this.input;
    i.steer = this.steer;
    i.brake = brake;
    i.back = brake > 0;
    i.wedge = wedge;
    i.tuck = forward;
    i.push = forward > 0;
    return i;
  }
}

const make = (slope: number) => new SkierSim(plane({ slope, hard: num('hard', 0.35) }), { params: { ski }, detail: kv.detail === 'lite' ? 'lite' : 'full' });
/** Directions of the skis and of the path from the fall line, rad. */
const skis = (s: SkierState) => wrap(s.heading - Math.PI);
const path = (s: SkierState) => wrap(Math.atan2(s.vel.x, -s.vel.z) - Math.PI);
const place = (s: SkierState) => [s.com.x, s.com.y, s.com.z];
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

if (kind === 'stop') {
  /* Hockey stops: which way the skis turn, how hard they brake, how the skier stands afterwards. */
  let runs = 0, falls = 0, wrong = 0, open = 0;
  const cases = ['key', 'turn', 'traverse', 'last'] as const;
  const rows = new Map<string, { a: number[]; d: number[]; t: number[]; creep: number[]; across: number[] }>();
  for (const slope of kv.slope ? [num('slope', 15)] : [5, 10, 15, 20, 25, 28])
    for (const kmh of kv.kmh ? [num('kmh', 50)] : [15, 40, 50, 70])
      for (const c of cases)
        for (const side of [-1, 1]) {
          const sim = make(slope), s = sim.state, k = new Keys();
          sim.reset(200, -500, Math.PI + (c === 'traverse' ? side * 55 * RAD : 0), kmh / 3.6);
          let t = 0;
          const go = (time: number, dir: number, brake: number, until?: () => boolean) => {
            const end = t + time;
            while (t < end && s.mode !== 'crash' && !until?.()) {
              sim.step(DT, k.set(dir, brake));
              t += DT;
            }
          };
          if (c === 'turn') go(0.7, side, 0);
          else if (c === 'last') {
            go(0.35, -side, 0);
            go(0.45, side, 0);
            go(1.2, 0, 0);
          } else go(0.25, 0, 0);
          const v0 = s.speed, t0 = t;
          let dist = 0, off = 0;
          const p0 = place(s);
          let last = p0;
          go(c === 'key' ? 14 : 14, c === 'key' ? side : 0, 1, () => {
            const p = place(s);
            dist += gap(p, last);
            last = p;
            const o = wrap(s.heading - Math.atan2(s.vel.x, -s.vel.z));
            if (s.speed > 0.3 * v0 && Math.abs(o) > Math.abs(off)) off = o;
            return s.speed < 0.25;
          });
          const time = t - t0, stopped = s.speed < 0.25;
          const p1 = place(s);
          const across = Math.abs(skis(s)) / RAD;
          go(4, c === 'key' ? side : 0, 1);
          go(4, 0, 0);
          const creep = gap(place(s), p1);
          runs++;
          const fall = (s.mode as string) === 'crash';
          if (fall) falls++;
          const bad = Math.sign(off) !== side || Math.sign(skis(s)) !== side;
          if (bad) wrong++;
          if (!stopped) open++;
          const key = `${slope}:${kmh}`;
          let r = rows.get(key);
          if (!r) rows.set(key, (r = { a: [], d: [], t: [], creep: [], across: [] }));
          r.a.push((v0 * v0) / (2 * dist));
          r.d.push(dist);
          r.t.push(time);
          r.creep.push(creep);
          r.across.push(across);
          if (verbose || fall || bad || !stopped)
            console.log(f(slope, 0, 3), f(kmh, 0, 3), c.padEnd(8), side > 0 ? 'right' : 'left ', '| turned', f(off / RAD), 'dist', f(dist, 1), 'time', f(time, 2), 'a', f((v0 * v0) / (2 * dist), 2), 'across', f(across), 'creep', f(creep, 2), fall ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '', bad ? 'WRONG SIDE' : '', stopped ? '' : 'NOT STOPPED');
        }
  const mm = (a: number[], n: number) => `${Math.min(...a).toFixed(n)}..${Math.max(...a).toFixed(n)}`;
  console.log('slope km/h | deceleration m/s2   distance m     time s     skis from the fall line   creeping in 8 s m');
  for (const [k, r] of rows) console.log(k.replace(':', '   ').padEnd(9), '|', mm(r.a, 2).padStart(14), mm(r.d, 1).padStart(16), mm(r.t, 1).padStart(12), mm(r.across, 0).padStart(14), mm(r.creep, 2).padStart(20));
  console.log(`${runs} runs, ${falls} falls, ${wrong} to the wrong side, ${open} not stopped`);
}

if (kind === 'swing') {
  /* S held, the steering key changed: time until the skis stand across on the other side. */
  let falls = 0, n = 0;
  for (const slope of [5, 10, 15, 20, 25])
    for (const kmh of [30, 50, 70])
      for (const side of [-1, 1]) {
        const sim = make(slope), s = sim.state, k = new Keys();
        sim.reset(200, -500, Math.PI, kmh / 3.6);
        const off = () => wrap(s.heading - Math.atan2(s.vel.x, -s.vel.z)) / RAD;
        for (let t = 0; t < num('from', 0.9); t += DT) sim.step(DT, k.set(side, t > 0.2 ? 1 : 0));
        const from = off(), v0 = s.speed;
        let done = NaN, zero = NaN, edge0 = 9, t = 0, twist = 0;
        for (; t < 2 && Number.isNaN(done) && s.mode !== 'crash'; t += DT) {
          sim.step(DT, k.set(-side, 1));
          twist = Math.max(twist, Math.abs(s.counter));
          if (Number.isNaN(zero) && off() * side < 0) zero = t;
          if (Math.abs(off()) < 30) edge0 = Math.min(edge0, Math.abs(s.skis[0].edge));
          if (off() * side < -55) done = t;
        }
        n++;
        if (s.mode === 'crash') falls++;
        console.log(f(slope, 0, 3), f(kmh, 0, 3), side > 0 ? 'right to left' : 'left to right', '| from', f(from), 'through the fall line', f(zero, 2), 'across', f(done, 2), 's  flattest edge', f(edge0 / RAD), 'speed', f(v0 * 3.6), '->', f(s.speed * 3.6), 'trunk against the skis', f(twist / RAD), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
      }
  console.log(`${n} runs, ${falls} falls`);
}

if (kind === 'short') {
  /* Ten linked turns with the keys pressed for `half` seconds each. */
  let runs = 0, falls = 0;
  console.log('slope km/h half | end km/h  max  ratio | body m skis m  drift m  turn R m | skid  edge  g min..max | plants');
  for (const slope of kv.slope ? [num('slope', 15)] : [10, 15, 22])
    for (const kmh of kv.kmh ? [num('kmh', 27)] : [20, 27, 35])
      for (const half of kv.half ? [num('half', 0.8)] : [0.6, 0.8, 1])
        for (const side of kv.both ? [-1, 1] : [runs % 2 ? -1 : 1]) {
          const sim = make(slope), s = sim.state, k = new Keys();
          sim.reset(200, -700, Math.PI, kmh / 3.6);
          let t = 0, vm = 0, sk = 0, em = 0, kn = 0, n = 0, g0 = 9, g1 = 0, plants = 0, was = 0;
          const xs: number[] = [], left: number[] = [], right: number[] = [], total = 0.3 + half * 10.5;
          for (; t < total; t += DT) {
            const i = Math.floor((t - 0.3 + half / 2) / half);
            sim.step(DT, k.set(t < 0.3 ? 0 : i % 2 ? -side : side));
            if (s.mode === 'crash') break;
            xs.push(s.com.x);
            const reach = s.skis.flatMap((q) => [q.pos.x + 0.86 * q.fwd.x, q.pos.x - 0.86 * q.fwd.x]);
            left.push(Math.min(...reach));
            right.push(Math.max(...reach));
            vm = Math.max(vm, s.speed);
            em = Math.max(em, Math.abs(s.skis[0].edge));
            const p = Math.max(s.polePlant[0], s.polePlant[1]);
            if (p > 0.5 && was <= 0.5) plants++;
            was = p;
            if (t > 1) {
              n++;
              sk += s.skid;
              kn += Math.abs(s.curvature);
              g0 = Math.min(g0, s.g);
              g1 = Math.max(g1, s.g);
            }
          }
          runs++;
          const fall = s.mode === 'crash';
          if (fall) falls++;
          const drift = xs[xs.length - 1] - xs[0];
          let lo = 1e9, hi = -1e9, lo2 = 1e9, hi2 = -1e9;
          /* Width of the path of the body, and of the strip that the skis sweep, both without a slow drift to one side. */
          xs.forEach((x, i) => {
            const c = xs[0] + (drift * i) / xs.length;
            lo = Math.min(lo, x - c);
            hi = Math.max(hi, x - c);
            lo2 = Math.min(lo2, left[i] - c);
            hi2 = Math.max(hi2, right[i] - c);
          });
          console.log(f(slope, 0, 4), f(kmh, 0, 5), f(half, 1, 5), '|', f(s.speed * 3.6, 1), f(vm * 3.6, 0), f(s.speed / (kmh / 3.6), 2), '|', f(hi - lo, 1), f(hi2 - lo2, 1), f(drift, 1, 9), f(n / Math.max(1e-9, kn), 1, 9), '|', f(sk / Math.max(1, n), 2), f(em / RAD), f(g0, 2), f(g1, 2), '|', plants, fall ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '');
        }
  console.log(`${runs} runs, ${falls} falls`);
}

if (kind === 'hold') {
  /* A key held from the fall line: the turn has to close across the hill. */
  let runs = 0, falls = 0;
  console.log('slope km/h | smallest R m at km/h   R at start speed | below 15 km/h after s, m, at angle | lowest km/h  final angle  at 8 s km/h | max edge  max skid');
  for (const slope of kv.slope ? [num('slope', 15)] : [2, 6, 10, 15, 22, 28])
    for (const kmh of kv.kmh ? [num('kmh', 30)] : [15, 20, 25, 30, 35, 45, 60])
      for (const side of [-1, 1]) {
        const sim = make(slope), s = sim.state, k = new Keys();
        sim.reset(200, -500, Math.PI, kmh / 3.6);
        let t = 0, r = 1e9, rv = 0, r0 = 1e9, low = 99, slow = NaN, slowAt = 0, d = 0, slowD = 0, em = 0, sm = 0;
        for (; t < 8; t += DT) {
          sim.step(DT, k.set(t > 0.3 ? side : 0));
          if (s.mode === 'crash') break;
          if (t > 0.3) d += s.speed * DT;
          const R = 1 / Math.max(1e-4, Math.abs(s.curvature));
          if (R < r && s.speed > 3) {
            r = R;
            rv = s.speed;
          }
          if (Math.abs(s.speed * 3.6 - kmh) < 0.12 * kmh) r0 = Math.min(r0, R);
          low = Math.min(low, s.speed);
          em = Math.max(em, Math.abs(s.skis[0].edge));
          if (s.speed > 2) sm = Math.max(sm, s.skid);
          if (Number.isNaN(slow) && s.speed * 3.6 < 15 && t > 0.6) {
            slow = t - 0.3;
            slowD = d;
            slowAt = path(s) * side;
          }
        }
        runs++;
        const fall = s.mode === 'crash';
        if (fall) falls++;
        if (side > 0 || fall || verbose)
          console.log(f(slope, 0, 4), f(kmh, 0, 5), '|', f(r, 1), f(rv * 3.6), f(r0, 1, 12), '|', f(slow, 2, 8), f(slowD, 1), f(slowAt / RAD), '|', f(low * 3.6, 1), f((skis(s) * side) / RAD), f(s.speed * 3.6, 1), '|', f(em / RAD), f(sm, 2), fall ? `FALL ${s.crashReason} ${t.toFixed(2)}` : '');
      }
  console.log(`${runs} runs, ${falls} falls`);
}

if (kind === 'answer') {
  /* Time from the key to a turning rate of 10 deg/s of the skis towards the new side, and to 3 degrees of heading. */
  console.log('slope km/h | from straight: rate s, 3 deg s | out of the opposite turn: rate s, lean through zero s');
  for (const slope of [10, 20])
    for (const kmh of [15, 25, 35, 50, 70, 90]) {
      const one = (before: number) => {
        const sim = make(slope), s = sim.state, k = new Keys();
        sim.reset(200, -500, Math.PI, kmh / 3.6);
        for (let t = 0; t < 1; t += DT) sim.step(DT, k.set(before));
        const h0 = s.heading;
        let last = s.heading, rate = NaN, turned = NaN, cross = NaN;
        const lean0 = Math.sign(s.lean);
        for (let t = DT; t < 1.5; t += DT) {
          sim.step(DT, k.set(1));
          const om = wrap(s.heading - last) / DT;
          last = s.heading;
          if (Number.isNaN(rate) && om > 10 * RAD) rate = t;
          if (Number.isNaN(turned) && wrap(s.heading - h0) > 3 * RAD) turned = t;
          if (Number.isNaN(cross) && s.lean * lean0 < 0) cross = t;
        }
        return { rate, turned, cross };
      };
      const a = one(0), b = one(-1);
      console.log(f(slope, 0, 4), f(kmh, 0, 5), '|', f(a.rate, 2, 10), f(a.turned, 2, 8), '|', f(b.rate, 2, 14), f(b.cross, 2, 8));
    }
}

if (kind === 'carve') {
  /* Steady turns at speed: radius and skid. `json` prints a table to keep as a reference. */
  const table: Record<string, number[]> = {};
  if (!kv.json) console.log('slope km/h steer | R m   skid  lean  edge  km/h');
  for (const slope of [8, 16, 25])
    for (const kmh of [50, 65, 90])
      for (const st of [0.3, 0.65, 1]) {
        const sim = make(slope), s = sim.state, input = neutralInput();
        input.assist = num('assist', 0.7);
        sim.reset(200, -300, Math.PI, kmh / 3.6);
        const T = Math.min(3, 2.2 / (0.3 + st) + 0.6);
        let kn = 0, sk = 0, le = 0, ed = 0, sp = 0, n = 0;
        for (let t = 0; t < T; t += DT) {
          input.steer = t > 0.3 ? st : 0;
          sim.step(DT, input);
          if (t > T - 1) {
            n++;
            kn += s.curvature;
            sk += s.skid;
            le += s.lean;
            ed += s.skis[0].edge;
            sp += s.speed;
          }
        }
        table[`${slope}:${kmh}:${st}`] = [+(n / kn).toFixed(2), +(sk / n).toFixed(3)];
        if (!kv.json) console.log(f(slope, 0, 4), f(kmh, 0, 5), f(st, 2, 5), '|', f(n / kn, 1), f(sk / n, 2), f(le / n / RAD), f(ed / n / RAD), f((sp / n) * 3.6), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
      }
  if (kv.json) console.log(JSON.stringify(table));
}

if (kind === 'wedge') {
  console.log('straight wedge: slope km/h | after 10 s km/h  settled km/h  distance to a stop m  course off deg');
  for (const [slope, kmh] of [[5, 25], [8, 15], [8, 25], [8, 40], [12, 10], [12, 25], [12, 40], [16, 30], [20, 20], [20, 40], [20, 55], [25, 40]]) {
    const sim = make(slope), s = sim.state, k = new Keys();
    sim.reset(200, -700, Math.PI, kmh / 3.6);
    let d = 0, stop = NaN, v10 = 0, off = 0, tail = 0, n = 0;
    for (let t = 0; t < 25 && s.mode !== 'crash'; t += DT) {
      sim.step(DT, k.set(0, 0, t > 0.2 ? 1 : 0));
      d += s.speed * DT;
      if (Number.isNaN(stop) && s.speed < 0.25) stop = d;
      if (t < 10) v10 = s.speed;
      if (t > 20) {
        tail += s.speed;
        n++;
      }
      if (s.speed > 1) off = Math.max(off, Math.abs(path(s)));
    }
    console.log(f(slope, 0, 15), f(kmh, 0, 4), '|', f(v10 * 3.6, 1), f((tail / n) * 3.6, 1), f(stop, 1), f(off / RAD, 1), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
  }
  console.log('wedge turns: slope km/h side | heading change after 2 s  speed km/h  after the turn back');
  for (const slope of [6, 10, 14, 20])
    for (const kmh of [10, 20, 30])
      for (const side of [-1, 1]) {
        const sim = make(slope), s = sim.state, k = new Keys();
        sim.reset(200, -700, Math.PI, kmh / 3.6);
        for (let t = 0; t < 1; t += DT) sim.step(DT, k.set(0, 0, 1));
        for (let t = 0; t < 2; t += DT) sim.step(DT, k.set(side, 0, 1));
        const a = (path(s) * side) / RAD, h = (skis(s) * side) / RAD, v = s.speed;
        for (let t = 0; t < 3; t += DT) sim.step(DT, k.set(-side, 0, 1));
        console.log(f(slope, 0, 12), f(kmh, 0, 4), side > 0 ? 'right' : 'left ', '| path', f(a), 'skis', f(h), f(v * 3.6, 1), ' back', f((skis(s) * side) / RAD), f(s.speed * 3.6, 1), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
      }
}

/** A skier on an even slope with the skis turned by `angle` degrees from the fall line, in soft snow with `wild`. */
const standing = (slope: number, angle: number, wild = false) => {
  const sim = new SkierSim(plane({ slope, hard: num('hard', 0.35), wild, fresh: num('fresh', 0.35), temp: num('temp', -6) }), { params: { ski }, detail: kv.detail === 'lite' ? 'lite' : 'full' });
  sim.reset(200, 0, Math.PI + angle * RAD, 0);
  return sim;
};

if (kind === 'stand') {
  console.log('standing 60 s: snow slope angle | boots moved cm  body moved cm  longest step count');
  for (const wild of [false, true])
    for (const slope of [5, 15, 25, 35, 40])
      for (const angle of [90, -90, 80, 100, 150]) {
        const sim = standing(slope, angle, wild), s = sim.state, k = new Keys();
        for (let t = 0; t < 2; t += DT) sim.step(DT, k.set(0));
        const p = [s.skis[0].pos.x, s.skis[0].pos.y, s.skis[0].pos.z], b = place(s);
        let far = 0, body = 0, steps = 0;
        for (let t = 0; t < 60; t += DT) {
          sim.step(DT, k.set(0));
          far = Math.max(far, gap([s.skis[0].pos.x, s.skis[0].pos.y, s.skis[0].pos.z], p));
          body = Math.max(body, gap(place(s), b));
          if (s.gait.kind !== 'none') steps++;
        }
        console.log(wild ? 'soft  ' : 'piste ', f(slope), f(angle), '|', f(far * 100, 1), f(body * 100, 1), f(steps * DT, 1), s.mode);
      }
}

if (kind === 'climb') {
  /* Side steps with S, herringbone with W. */
  console.log('side steps: snow slope | cycle s  step m  height in 60 s m  time for 10 m s  slid back cm  both skis off  edge over slope deg');
  for (const wild of [false, true])
    for (const slope of [5, 10, 20, 25, 30, 35, 40]) {
      const sim = standing(slope, 88, wild), s = sim.state, k = new Keys();
      for (let t = 0; t < 1; t += DT) sim.step(DT, k.set(0));
      const y0 = s.com.y;
      let ten = NaN, cycles = 0, was = 0, back = 0, off = 0, over0 = 99, over1 = 0, h60 = 0;
      const hold = [[0, 0, 0], [0, 0, 0]], down = [false, false];
      for (let t = 0; t < 90; t += DT) {
        sim.step(DT, k.set(0, 1));
        if (s.gait.phase < was - 0.3) cycles++;
        was = s.gait.phase;
        if (Number.isNaN(ten) && s.com.y - y0 > 10) ten = t;
        if (t < 60) h60 = s.com.y - y0;
        if (s.skis[0].lifted && s.skis[1].lifted) off++;
        s.skis.forEach((q, i) => {
          const at = [q.pos.x, q.pos.y, q.pos.z];
          if (!q.lifted) {
            if (!down[i]) hold[i] = at;
            back = Math.max(back, Math.hypot(at[0] - hold[i][0], at[2] - hold[i][2]));
            if (t > 3) {
              over0 = Math.min(over0, Math.abs(q.edge) / RAD - slope);
              over1 = Math.max(over1, Math.abs(q.edge) / RAD - slope);
            }
          }
          down[i] = !q.lifted;
        });
      }
      const n = cycles / 90;
      console.log(wild ? 'soft  ' : 'piste ', f(slope), '|', f(1 / n, 2), f((h60 / 60 / n) / Math.sin(slope * RAD), 2), f(h60, 1), f(ten, 0), f(back * 100, 1), f(off), `${over0.toFixed(0)}..${over1.toFixed(0)}`.padStart(9), s.gait.kind);
    }
  console.log('herringbone: snow slope | speed m/s  kind  skis apart deg');
  for (const wild of [false, true])
    for (const slope of [4, 8, 12, 16, 20, 24, 28]) {
      const sim = standing(slope, 180, wild), s = sim.state, k = new Keys();
      for (let t = 0; t < 1.5; t += DT) sim.step(DT, k.set(0));
      const p = place(s);
      for (let t = 0; t < 10; t += DT) sim.step(DT, k.set(0, 0, 0, 1));
      const a = Math.acos(Math.min(1, s.skis[0].fwd.x * s.skis[1].fwd.x + s.skis[0].fwd.y * s.skis[1].fwd.y + s.skis[0].fwd.z * s.skis[1].fwd.z));
      console.log(wild ? 'soft  ' : 'piste ', f(slope), '|', f(gap(place(s), p) / 10, 2), s.gait.kind, f(a / RAD), s.mode, s.crashReason);
    }
}

if (kind === 'round') {
  console.log('stepping round: slope from side | turned in 3 s deg  deg/s  boots moved m | S from this direction: after 8 s skis, height m, kind');
  for (const slope of [0, 10, 20, 30])
    for (const angle of [90, 0, 180])
      for (const side of [-1, 1]) {
        const sim = standing(slope, angle), s = sim.state, k = new Keys();
        for (let t = 0; t < 0.3; t += DT) sim.step(DT, k.set(0));
        const h0 = s.heading, p = place(s);
        let last = h0, sum = 0;
        for (let t = 0; t < 3; t += DT) {
          sim.step(DT, k.set(side));
          sum += wrap(s.heading - last);
          last = s.heading;
        }
        const moved = gap(place(s), p);
        const s2 = standing(slope, angle), q = s2.state, k2 = new Keys();
        for (let t = 0; t < 0.3; t += DT) s2.step(DT, k2.set(0));
        const y = q.com.y;
        for (let t = 0; t < 8; t += DT) s2.step(DT, k2.set(0, 1));
        console.log(f(slope), f(angle), side > 0 ? 'right' : 'left ', '|', f(sum / RAD), f(sum / RAD / 3), f(moved, 2), s.mode, '|', f(skis(q) / RAD), f(q.com.y - y, 2), q.gait.kind, q.mode);
      }
}

if (kind === 'mix') {
  /* Keys pressed at random, as somebody does who is new to it: no press may throw the skier over or round. */
  const runs = num('runs', 12), time = num('time', 24), only = kv.keys;
  console.log('slope km/h | runs falls  falls per min  backwards s per min  mean km/h | causes');
  let all = 0, min = 0;
  for (const slope of kv.slope ? [num('slope', 15)] : [4, 8, 12, 16, 20, 25])
    for (const kmh of kv.kmh ? [num('kmh', 30)] : [15, 30, 50]) {
      let falls = 0, back = 0, sum = 0, n = 0;
      const why: Record<string, number> = {};
      for (let r = 0; r < runs; r++) {
        let seed = 1 + r + slope * 100 + kmh * 7;
        const rnd = () => {
          seed = (seed * 48271) % 2147483647;
          return seed / 2147483647;
        };
        rnd();
        const sim = make(slope), s = sim.state, k = new Keys();
        sim.reset(200, -700, Math.PI, kmh / 3.6);
        let next = 0.3, dir = 0, brake = 0, wedge = 0, log = '';
        for (let t = 0; t < time && s.mode !== 'crash'; t += DT) {
          if (t >= next) {
            next = t + 0.12 + 1.3 * rnd() * rnd();
            const a = rnd();
            dir = a < 0.4 ? -1 : a < 0.8 ? 1 : 0;
            const b = rnd();
            brake = b < 0.3 && only !== 'steer' ? 1 : 0;
            wedge = b > 0.92 && only !== 'steer' ? 1 : 0;
            log += ` ${t.toFixed(2)}:${dir},${brake},${wedge}`;
          }
          sim.step(DT, k.set(dir, brake, wedge));
          n++;
          sum += s.speed;
          if (s.speed > 2.5 && Math.abs(wrap(s.heading - Math.atan2(s.vel.x, -s.vel.z))) > 2.3) back++;
        }
        if (s.mode === 'crash') {
          falls++;
          why[s.crashReason ?? ''] = (why[s.crashReason ?? ''] ?? 0) + 1;
          if (verbose) console.log('  fall', slope, kmh, 'run', r, s.crashReason, log.split(' ').slice(-6).join(' '));
        }
      }
      all += falls;
      min += (n * DT) / 60;
      console.log(f(slope, 0, 3), f(kmh, 0, 4), '|', f(runs, 0, 4), f(falls), f(falls / ((n * DT) / 60), 2), f((back * DT) / ((n * DT) / 60), 2), f((sum / n) * 3.6), '|', Object.entries(why).map(([w, c]) => `${w} ${c}`).join(', '));
    }
  console.log(`${all} falls in ${min.toFixed(1)} min, one in ${(min / Math.max(1, all)).toFixed(1)} min`);
}

if (kind === 'soft') {
  /*
   * Off the piste in three kinds of snow, 0.3 m deep: the measured value beside one that is worked out by hand here,
   * without the ski model. `depth=` changes the layer, words after `soft` choose the parts.
   */
  const G = 9.81, MASS = 90, SOLID = 550, depth = num('depth', 0.3);
  const kinds = SNOW;
  type Kind = keyof typeof kinds;
  const part = (w: string) => words.length < 2 || words.includes(w);
  const chosen = (Object.keys(kinds) as Kind[]).filter((k) => !kv.snow || k === kv.snow);
  const slopes = kv.slope ? [num('slope', 25)] : [15, 25, 35];
  const ground = (slope: number, k: Kind, from?: number) => softPlane(slope, k, depth, from, num('hard', 0.35));
  const start = (slope: number, k: Kind, kmh: number, from?: number) => {
    const sim = new SkierSim(ground(slope, k, from), { params: { ski, airDensity: 1.05 } });
    sim.reset(200, -700, Math.PI, kmh / 3.6);
    return { sim, s: sim.state, k: new Keys() };
  };
  /*
   * By hand: the load on two skis of 0.09 x 1.55 m is carried by the layer, p x / (1 - x / xm), and by the flow under a base
   * that is inclined by its own sinkage over its length. Both take the snow down once, so the resistance is load x inclination.
   */
  const sinkOf = (k: Kind, slope: number, v: number) => {
    const { rho, press } = kinds[k], xm = 1 - rho / SOLID, q = (MASS * G * Math.cos(slope * RAD)) / (2 * 0.09 * 1.55 * 1000);
    let lo = 0, hi = 0.99 * xm;
    for (let i = 0; i < 40; i++) {
      const x = (lo + hi) / 2, p = (press * x) / (1 - x / xm) + (0.785 * rho * v * v * depth * x) / 1.55 / 1000;
      if (p > q) hi = x;
      else lo = x;
    }
    return { sink: depth * lo, drag: (0.6 * MASS * G * Math.cos(slope * RAD) * depth * lo) / 1.55 };
  };
  /** Speed at which friction, compaction, air and the snow in front of boots and shins balance the slope, m/s. */
  const handRun = (k: Kind, slope: number) => {
    let v = 0;
    for (let i = 0; i < 4000; i++) {
      const { sink, drag } = sinkOf(k, slope, v), { rho, mu, press } = kinds[k];
      const area = 2 * 0.035 * Math.max(0, sink - 0.045) + 2 * 0.1 * 0.012;
      const R = mu * MASS * G * Math.cos(slope * RAD) + drag + 0.29 * v * v + area * (2500 * press + rho * v * v);
      v = Math.max(0, v + ((MASS * G * Math.sin(slope * RAD) - R) / MASS) * 0.02);
    }
    return v;
  };
  if (part('run')) {
    console.log('straight run: snow slope | settled km/h  by hand | sink cm  by hand | lean back cm  load min..max g');
    for (const k of chosen)
      for (const slope of slopes) {
        const { sim, s, k: keys } = start(slope, k, 30);
        let v = 0, d = 0, y = 0, n = 0, g0 = 9, g1 = 0;
        for (let t = 0; t < 26 && s.mode !== 'crash'; t += DT) {
          sim.step(DT, keys.set(0));
          if (s.com.z > 700) sim.reset(200, -700, Math.PI, s.speed);
          if (t > 22) {
            n++;
            v += s.speed;
            d += sim.debug.sink;
            y += s.foreAft;
            g0 = Math.min(g0, s.g);
            g1 = Math.max(g1, s.g);
          }
        }
        const h = handRun(k, slope);
        console.log(k.padEnd(8), f(slope, 0, 3), '|', f((v / n) * 3.6), f(h * 3.6), '|', f((100 * d) / n, 1), f(100 * sinkOf(k, slope, h).sink, 1), '|', f((-100 * y) / n, 1), f(g0, 2), f(g1, 2), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
      }
  }
  if (part('stop')) {
    console.log('skid from 50 km/h: snow slope | mean m/s2  to 5 km/h in m | first 0.25 s  0.5 s  peak | by hand for a platform of 38..45 deg | sink cm');
    for (const k of chosen)
      for (const slope of slopes) {
        const { sim, s, k: keys } = start(slope, k, 50);
        for (let t = 0; t < 0.4; t += DT) sim.step(DT, keys.set(0));
        const v0 = s.speed;
        let d = 0, t = 0, a = 0, b = 0, peak = 0, was = v0, sink = 0;
        for (; t < 14 && s.speed > 1.4 && s.mode !== 'crash'; t += DT) {
          sim.step(DT, keys.set(0, 1));
          d += s.speed * DT;
          if (t < 0.25) a = (v0 - s.speed) / (t + DT);
          else if (t < 0.5) b = (v0 - (a * 0.25 + s.speed)) / (t + DT - 0.25);
          peak += ((was - s.speed) / DT - peak) * 0.2;
          sink = Math.max(sink, peak);
          was = s.speed;
        }
        const gn = G * Math.cos(slope * RAD), gs = G * Math.sin(slope * RAD);
        console.log(k.padEnd(8), f(slope, 0, 3), '|', f((v0 * v0 - s.speed * s.speed) / (2 * d), 2), f(d, 1), '|', f(a, 1), f(b, 1), f(sink, 1), '|', f(gn * Math.tan(38 * RAD) - gs, 1), f(gn - gs, 1), '|', f(100 * sim.debug.sink, 1), s.mode === 'crash' ? `FALL ${s.crashReason} ${t.toFixed(2)}` : t >= 14 ? 'does not stop' : '');
      }
  }
  if (part('turn')) {
    console.log('key held: snow slope from km/h | smallest R m at km/h  by hand | after 6 s: skis deg  km/h | max edge  load max g');
    for (const k of chosen)
      for (const slope of slopes)
        for (const kmh of [25, 40]) {
          const { sim, s, k: keys } = start(slope, k, kmh);
          let r = 1e9, rv = 0, em = 0, g = 0, cv = 0;
          for (let t = 0; t < 6 && s.mode !== 'crash'; t += DT) {
            sim.step(DT, keys.set(t > 0.4 ? 1 : 0));
            cv += (s.curvature - cv) * 0.08;
            if (t > 0.8 && s.speed > 3 && 1 / Math.abs(cv) < r) {
              r = 1 / Math.abs(cv);
              rv = s.speed;
            }
            em = Math.max(em, Math.abs(s.skis[0].edge));
            g = Math.max(g, s.g);
          }
          /* The bent ski (sag 4 cm in powder, 2 in settled, 1 in heavy snow) with its sidecut, or the lean of 45 degrees. */
          const sag = { powder: 0.04, settled: 0.02, heavy: 0.01 }[k], bent = 1 / (((8 * sag) / 1.55 ** 2) * 0.75 + 0.66 / 17);
          console.log(k.padEnd(8), f(slope, 0, 3), f(kmh, 0, 4), '|', f(r, 1), f(rv * 3.6), f(Math.max(bent, (rv * rv) / (G * Math.cos(slope * RAD))), 1), '|', f(skis(s) / RAD), f(s.speed * 3.6), '|', f(em / RAD), f(g, 2), s.mode === 'crash' ? `FALL ${s.crashReason}` : '');
        }
  }
  if (part('link')) {
    console.log('linked medium turns over 200 m: snow slope | runs falls | km/h end  max | swing m  turns | load min..max g  edge deg | skid');
    for (const k of chosen)
      for (const slope of slopes) {
        let falls = 0, n = 0, end = 0, max = 0, swing = 0, turns = 0, g0 = 0, g1 = 0, edge = 0, skid = 0;
        const why: string[] = [];
        for (let r = 0; r < num('runs', 20); r++) {
          const { sim, s, k: keys } = start(slope, k, 22 + (r % 5) * 4), half = 1.1 + 0.1 * (r % 7), first = r % 2 ? 1 : -1;
          let d = 0, lo = 1e9, hi = -1e9, a = 9, b = 0, m = 0, was = 0, sk = 0, i = 0, e = 0;
          for (let t = 0; d < 200 && t < 60 && s.mode !== 'crash'; t += DT) {
            const dir = t < 0.4 ? 0 : Math.floor((t - 0.4 + half / 2) / half) % 2 ? -first : first;
            if (dir !== was) turns++;
            was = dir;
            sim.step(DT, keys.set(dir));
            d += s.speed * DT;
            lo = Math.min(lo, s.com.x);
            hi = Math.max(hi, s.com.x);
            m = Math.max(m, s.speed);
            e = Math.max(e, Math.abs(s.skis[0].edge));
            sk += s.skid;
            i++;
            if (t > 1) {
              a = Math.min(a, s.g);
              b = Math.max(b, s.g);
            }
          }
          n++;
          if (s.mode === 'crash') {
            falls++;
            why.push(`${s.crashReason} ${d.toFixed(0)} m`);
          }
          end += s.speed;
          max += m;
          swing += hi - lo;
          g0 += a;
          g1 += b;
          edge += e;
          skid += sk / i;
        }
        console.log(k.padEnd(8), f(slope, 0, 3), '|', f(n, 0, 3), f(falls, 0, 4), '|', f((end / n) * 3.6), f((max / n) * 3.6), '|', f(swing / n, 1), f(turns / n), '|', f(g0 / n, 2), f(g1 / n, 2), f(edge / n / RAD), '|', f(skid / n, 2), why.slice(0, 4).join(', '));
      }
  }
  if (part('enter')) {
    console.log('from the piste into the snow without any key: snow slope km/h | runs falls | first 0.3 s m/s2  peak | body pitch deg | after 3 s km/h');
    for (const k of chosen)
      for (const slope of slopes)
        for (const kmh of kv.kmh ? [num('kmh', 60)] : [40, 60, 80]) {
          let falls = 0, n = 0, dec = 0, peak = 0, pitch = 0, end = 0;
          const why: string[] = [];
          for (let r = 0; r < num('runs', 18); r++) {
            /* Straight, at an angle, and in the middle of a turn that is let go. */
            const edge = -700 + 14 + (r % 6) * 1.3, { sim, s, k: keys } = start(slope, k, kmh, edge), way = (r % 3) - 1;
            const line = way * (4 + 4 * (r % 4)) * RAD;
            sim.reset(200, -700, Math.PI + line, kmh / 3.6);
            let v0 = 0, t0 = NaN, q = 0, was = 0, y0 = 0, y1 = 0;
            for (let t = 0; t < 4 && s.mode !== 'crash'; t += DT) {
              sim.step(DT, keys.set(t < 0.3 && r % 2 ? way : 0));
              if (Number.isNaN(t0) && s.com.z > edge) {
                t0 = t;
                v0 = s.speed;
                y0 = s.foreAft;
              }
              if (t - t0 < 0.3) dec += (v0 - s.speed) / 0.3 / (0.3 / DT) * 2;
              if (t > t0) {
                q += ((was - s.speed) / DT - q) * 0.25;
                peak = Math.max(peak, q);
                y1 = Math.max(y1, s.foreAft - y0);
              }
              was = s.speed;
            }
            pitch += Math.atan(y1) / RAD;
            end += s.speed;
            n++;
            if (s.mode === 'crash') {
              falls++;
              why.push(`${s.crashReason} #${r}`);
            }
          }
          console.log(k.padEnd(8), f(slope, 0, 3), f(kmh, 0, 4), '|', f(n, 0, 3), f(falls, 0, 4), '|', f(dec / n, 1), f(peak, 1), '|', f(pitch / n, 1), '|', f((end / n) * 3.6), why.slice(0, 5).join(', '));
        }
  }
}
