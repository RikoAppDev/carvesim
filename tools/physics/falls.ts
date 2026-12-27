/*
 * Random falls against the limits of the human body. Arguments: count (default 40), seed (default 1), dt=1/60,
 * turn=1 only falls out of a turn, wild=0|1, waves=<height of the rolls, m>, quiet=1 only the summary.
 * Lists of the falls behind a figure: heads=1 whips=1 skis=1 arches=1 laps=1 gain=1.
 * one=<number> prints the course of a single fall (from= to= every=), in more detail with yaw=1, ski=1, trunk=1 or stick=1.
 * trace=<number> prints the same for a fall in the middle of the run; the reflexes draw other random numbers there.
 */
import { SkierSim, neutralInput } from '../../src/physics';
import { ABDOMEN, ARM, CHEST, FORE, HEAD, NB, NC, P_ELBOW, P_HAND, P_HEAD, P_SKI, P_WRIST, PELVIS, POLE, SHANK, SKI, THIGH } from '../../src/physics/fallbody';
import { PoseSolver } from '../../src/character/solver';
import { makeSyntheticResort } from '../../src/world/synthetic';
import { DEFAULT_SNOW, Terrain } from '../../src/world/terrain';
import { parseArgs } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
const count = Number(words[0] ?? 40), first = Number(words[1] ?? 1), one = num('one', -1);
const DT = num('dt', 1 / 60), DEG = Math.PI / 180;
/** Height of the rolls laid over the even slope, m; without them all snow planes under the body are the same. */
const WAVE = num('waves', 0.25);

/** An even slope with rolls some 35 m long, as every real piste has them. */
class Rolling extends Terrain {
  override height(x: number, z: number): number {
    return super.height(x, z) + WAVE * Math.sin(x * 0.17) * Math.sin(z * 0.19);
  }

  override surface(x: number, z: number, out: Parameters<Terrain['surface']>[2]): ReturnType<Terrain['surface']> {
    const s = super.surface(x, z, out), dx = WAVE * 0.17 * Math.cos(x * 0.17) * Math.sin(z * 0.19), dz = WAVE * 0.19 * Math.sin(x * 0.17) * Math.cos(z * 0.19);
    const nx = s.nx / s.ny - dx, nz = s.nz / s.ny - dz, l = 1 / Math.hypot(nx, 1, nz);
    s.h += WAVE * Math.sin(x * 0.17) * Math.sin(z * 0.19);
    s.nx = nx * l;
    s.ny = l;
    s.nz = nz * l;
    return s;
  }
}

const slopes = new Map<string, Terrain>();
const slope = (deg: number, groomed: boolean) => {
  const k = `${deg}${groomed}`;
  let t = slopes.get(k);
  if (!t) slopes.set(k, (t = new Rolling(makeSyntheticResort({ slopeDeg: deg, plane: true, groomedAll: groomed }), DEFAULT_SNOW)));
  return t;
};
const WHY = ['grip', 'edge', 'balance', 'landing', 'tree', 'collision', 'net', 'marker'];
const JOINTS = [ABDOMEN, CHEST, HEAD, ARM, ARM + 1, FORE, FORE + 1, THIGH, THIGH + 1, SHANK, SHANK + 1];
const BODY = ['pelvis', 'abdomen', 'chest', 'head', 'armL', 'armR', 'foreL', 'foreR', 'thighL', 'thighR', 'shankL', 'shankR', 'skiL', 'skiR', 'poleL', 'poleR'];
const NAMES = ['lumbar', 'spine', 'neck', 'shoulderL', 'shoulderR', 'elbowL', 'elbowR', 'hipL', 'hipR', 'kneeL', 'kneeR'];

interface Row {
  n: number; why: string; deg: number; kmh: number; wild: boolean; turn: number;
  over: number; overJoint: string; deep: number; deepAt: number; through: number; pair: string; nan: boolean; rest: number; up: number;
  hand: number; head: number; whip: number; power: number; rise: number; lost: number; mu: number; torque: number[];
  /** When and under which load the bindings opened. */
  opened: string;
  /** How long the seat was more than 0.25 m over the snow while the chest lay on it, s. */
  arch: number;
  /** How far the body turns away again after the feet have come to the front, degrees; -1 if they never do. */
  veer: number;
  /** Share of the load that head, chest and arms carry in the slide. */
  upper: number;
  /** First touch of the head, its largest load, N, and how long it lay on the snow, s. */
  touch: string; blow: number; rub: number; whipAt: string;
}

function fall(n: number): Row {
  let s = n * 7919 + 13;
  const r = () => ((s = (s * 48271) % 2147483647) / 2147483647);
  for (let i = 0; i < 5; i++) r();
  const deg = Math.round(r() * 8) * 5, wild = num('wild', r() < 0.3 ? 1 : 0) === 1, turning = num('turn', 0) === 1;
  let why = WHY[Math.floor(r() * WHY.length)], kmh = r() * 110;
  if (turning) {
    why = r() < 0.7 ? 'grip' : 'edge';
    kmh = 20 + r() * 70;
  }
  const v = kmh / 3.6, terrain = slope(deg, !wild), sim = new SkierSim(terrain), pose = new PoseSolver(1), input = neutralInput(), st = sim.state;
  pose.ground = (x, z) => terrain.height(x, z);
  sim.seen = pose.shape;
  input.assist = 0.7;
  const steer = turning ? (r() < 0.5 ? -1 : 1) * (0.5 + 0.4 * r()) : r() < 0.5 ? 0 : (r() - 0.5) * 1.6;
  sim.reset((r() - 0.5) * 60, -900 + r() * 60, Math.PI + (turning ? 0 : (r() - 0.5) * 1.6), v);
  const jump = why === 'landing', at = 0.5 + 0.7 * r();
  const pitch = jump ? (r() < 0.5 ? -1 : 1) * r() : 0, yaw = jump ? (r() - 0.5) * 2 : 0;
  const b = sim.ragdoll.body, tree = b.tree;
  if (num('yaw', 0)) b.touch = new Float64Array(NC * 6);
  const row: Row = { n, why, deg, kmh, wild, turn: steer, over: 0, overJoint: '', deep: 0, deepAt: -1, through: 0, pair: '', nan: false, rest: 0, up: 0, hand: 9, head: 9, whip: 0, power: 0, rise: 0, touch: '', whipAt: '', opened: '', arch: 0, veer: -1, upper: 0, blow: 0, rub: 0, lost: 0, mu: 0, torque: new Array(JOINTS.length).fill(0) };
  const own = new Float64Array(NB), over = new Float64Array(NB), peak = new Float64Array(NB), buried = new Float64Array(NC);
  let t = 0, c = -1, work = 0, e0 = 0, v5 = 0, upper = 0, whole = 1;
  for (let k = 0; k < 60 * 45; k++) {
    input.steer = t > 0.1 ? steer : 0;
    input.jump = jump && t > 0.1 && t < at;
    input.airPitch = jump && t > at ? pitch : 0;
    input.airYaw = jump && t > at ? yaw : 0;
    if (c < 0 && !jump && t >= at) sim.crash(why);
    if (c < 0 && jump && t > at + 2) sim.crash('landing');
    sim.step(DT, input);
    pose.update(st, DT);
    t += DT;
    if (st.mode !== 'crash') {
      if (c >= 0) {
        row.up = c;
        break;
      }
      continue;
    }
    c = c < 0 ? 0 : c + DT;
    if (row.rest && sim.ragdoll.up.active) continue;
    if (!Number.isFinite(st.com.x + tree.x[0] + tree.w[21])) {
      row.nan = true;
      break;
    }
    for (const [i, j] of JOINTS.entries()) {
      const x = (b.excess(j) - b.loose[j]) / DEG;
      over[j] = x > 5 ? over[j] + DT : 0;
      peak[j] = Math.max(peak[j], x);
      if (over[j] > 0.05 && x > row.over) {
        row.over = x;
        row.overJoint = NAMES[i];
      }
      row.torque[i] = Math.max(row.torque[i], b.effort[j]);
    }
    if (c > 0.15)
      for (let i = 0; i < P_SKI; i++) {
        const bo = b.bodyOf(i);
        if (bo >= POLE) continue;
        const d = b.depth(i);
        if (d > row.deep) {
          row.deep = d;
          row.deepAt = i;
        }
        buried[i] = d;
      }
    for (const i of [0, 1])
      if (!b.on[i] && !row.opened.includes('LR'[i])) row.opened += ` ${'LR'[i]} ${c.toFixed(2)} s ${sim.ragdoll.phase} lean ${b.strain[i].toFixed(0)} twist ${b.turn[i].toFixed(0)}`;
    const lap = b.overlap();
    if (lap > row.through) {
      row.through = lap;
      row.pair = b.worst.map((x) => BODY[x]).join('-');
    }
    for (let i = P_WRIST; i < P_HAND + 2; i++) if (b.load[i] - b.knock[i] > 15) row.hand = Math.min(row.hand, c);
    if (b.load[P_HEAD] - b.knock[P_HEAD] > 60) {
      if (row.head === 9) {
        const C = CHEST * 9, H = HEAD * 9, R = tree.rot, p = b.plane, up = (o: number) => (R[o] * p[0] + R[o + 1] * p[1] + R[o + 2] * p[2]).toFixed(1);
        row.touch = `${c.toFixed(2)} s ${sim.ragdoll.phase} tone ${sim.ragdoll.mind.tone.toFixed(2)} down ${sim.ragdoll.mind.down.toFixed(2)} v ${st.speed.toFixed(1)} chest side ${up(C)} upright ${up(C + 3)} belly ${up(C + 6)} head upright ${up(H + 3)} belly ${up(H + 6)}`;
      }
      row.head = Math.min(row.head, c);
      row.blow = Math.max(row.blow, b.load[P_HEAD] - b.knock[P_HEAD]);
      row.rub += DT;
    }
    for (const i of [FORE, FORE + 1]) {
      const a = i * 3, p = CHEST * 3;
      const turn = Math.hypot(tree.w[a] - tree.w[p], tree.w[a + 1] - tree.w[p + 1], tree.w[a + 2] - tree.w[p + 2]);
      if (turn > row.whip) {
        row.whip = turn;
        row.whipAt = `${c.toFixed(2)} s ${sim.ragdoll.phase} hand ${b.load[P_HAND + i - FORE].toFixed(0)} N wrist ${b.load[P_WRIST + i - FORE].toFixed(0)} N elbow ${b.load[P_ELBOW + i - FORE].toFixed(0)} N v ${st.speed.toFixed(0)}`;
      }
    }
    work += (b.power - work) * Math.min(1, DT / 0.3);
    row.power = Math.max(row.power, work);
    if (!sim.ragdoll.up.active && sim.ragdoll.mind.whirl < 2 && b.over(0, tree.x, 0) > 0.25 && b.over(1, tree.x, CHEST * 3) < 0.25) row.arch += DT;
    if (sim.ragdoll.phase === 'slide' && st.speed > 4) {
      const p = b.plane, V = [st.vel.x, st.vel.y, st.vel.z], vn = V[0] * p[0] + V[1] * p[1] + V[2] * p[2], u = V.map((x, i) => (x - vn * p[i]) / st.speed);
      let a = 0, n = 0;
      for (let i = 0; i < 3; i++) {
        a -= tree.rot[PELVIS * 9 + 3 + i] * u[i];
        n += tree.rot[PELVIS * 9 + 3 + i] * p[i];
      }
      const off = Math.acos(Math.max(-1, Math.min(1, a / Math.sqrt(Math.max(0.1, 1 - n * n))))) / DEG;
      if (off < 20 || row.veer >= 0) row.veer = Math.max(row.veer, off);
      let up = 0, sum = 1;
      for (let i = 0; i < P_SKI; i++) {
        const q = b.bodyOf(i);
        if (q >= POLE) continue;
        sum += b.load[i];
        if (q >= CHEST && q < THIGH) up += b.load[i];
      }
      upper += up;
      whole += sum;
      row.upper = upper / whole;
    }
    const e = sim.ragdoll.energy(), all = e.kinetic + e.mass * 9.81 * e.height;
    if (c > 0.02) row.rise = Math.max(row.rise, all - e0);
    if (Math.abs(c - 0.5) < DT / 2) v5 = st.speed;
    if (Math.abs(c - 2) < DT / 2) row.mu = ((v5 - st.speed) / 1.5 / 9.81 + Math.sin(deg * DEG)) / Math.cos(deg * DEG);
    if (sim.ragdoll.up.active) row.rest = c;
    if (num('gain', 0) && why !== 'net') {
      let top = 0, most = 0;
      for (let i = 0; i < NB; i++) {
        const q = tree.kinetic(i) + tree.mass[i] * 9.81 * tree.x[i * 3 + 1], dq = q - own[i];
        own[i] = q;
        if (dq > most) {
          most = dq;
          top = i;
        }
      }
      if (all - e0 > 5 && c > 0) console.log(`gain #${n} ${why} ${c.toFixed(2)} s: ${(all - e0).toFixed(1)} J, power ${b.power.toFixed(0)} W, on ${b.on.map(Number).join('')} ${BODY[top]} ${most.toFixed(0)} J tree ${JSON.stringify(tree.x.slice(top * 3, top * 3 + 3))}`);
    }
    if ((one >= 0 || n === num('trace', -1)) && c >= num('from', 0) && c <= num('to', 99) && k % num('every', 6) === 0) {
      const f = (x: number, d = 2) => x.toFixed(d).padStart(6);
      if (num('yaw', 0)) {
        /* Which contacts turn the body about the snow normal: angle of the spine to the way, rate, torque per body, N m. */
        const p = b.plane, V = [st.vel.x, st.vel.y, st.vel.z], vn = V[0] * p[0] + V[1] * p[1] + V[2] * p[2], u = V.map((x, i) => x - vn * p[i]), ul = Math.hypot(...u) || 1;
        for (let i = 0; i < 3; i++) u[i] /= ul;
        const s = [p[1] * u[2] - p[2] * u[1], p[2] * u[0] - p[0] * u[2], p[0] * u[1] - p[1] * u[0]], R = tree.rot, dot = (a: ArrayLike<number>, i: number, c: number[]) => a[i] * c[0] + a[i + 1] * c[1] + a[i + 2] * c[2];
        const part = new Float64Array(NB), force = new Float64Array(NB);
        for (let i = 0; i < tree.contacts; i++) {
          const o = i * 12, k = b.contactBody(i);
          const fx = tree.contact[o + 9], fy = tree.contact[o + 10], fz = tree.contact[o + 11], rx = b.touch[i * 3] - st.com.x, ry = b.touch[i * 3 + 1] - st.com.y, rz = b.touch[i * 3 + 2] - st.com.z;
          part[k] += (ry * fz - rz * fy) * p[0] + (rz * fx - rx * fz) * p[1] + (rx * fy - ry * fx) * p[2];
          force[k] += fx * p[0] + fy * p[1] + fz * p[2];
        }
        console.log(`${f(c)} spine ${f(Math.atan2(dot(R, 21, s), dot(R, 21, u)) / DEG, 0)}° side ${f(dot(R, 18, p as unknown as number[]), 1)} back ${f(dot(R, 24, p as unknown as number[]), 1)} rate ${f(dot(tree.w, 6, p as unknown as number[]), 1)} | ${BODY.map((x, i) => (Math.abs(part[i]) > 1 ? `${x} ${part[i].toFixed(0)}/${force[i].toFixed(0)}` : '')).filter(Boolean).join(' ')} dig ${f(b.dig[PELVIS], 1)} ${f(b.dig[SHANK], 1)} ${f(b.dig[FORE], 1)} whirl ${f(sim.ragdoll.mind.whirl, 1)} on ${b.on.map(Number).join('')}`);
        e0 = all;
        continue;
      }
      if (num('ski', 0)) {
        /* How each ski lies: running surface, tip and right edge against the snow, tip along the way; loads tail to tip, torques of the binding. */
        const p = b.plane, V = [st.vel.x, st.vel.y, st.vel.z], l = Math.hypot(...V) || 1, on = (o: number, u: ArrayLike<number>) => tree.rot[o] * u[0] + tree.rot[o + 1] * u[1] + tree.rot[o + 2] * u[2];
        const lies = [0, 1].map((i) => {
          const o = (SKI + i) * 9;
          return `${'LR'[i]}${b.on[i] ? '' : ' lost'} up ${f(on(o + 3, p), 1)} tip ${f(-on(o + 6, p), 1)} right ${f(on(o, p), 1)} way ${f(-on(o + 6, V) / l, 1)} loads ${Array.from(b.load.slice(P_SKI + i * 6, P_SKI + i * 6 + 6), (x) => x.toFixed(0)).join(' ')} boot ${Array.from(b.load.slice(P_SKI - 8 + i * 4, P_SKI - 4 + i * 4), (x) => x.toFixed(0)).join(' ')} lean ${b.strain[i].toFixed(0)} twist ${b.turn[i].toFixed(0)} ankle ${f(b.over(0, st.ragdoll, (11 + i * 3) * 3))}`;
        });
        console.log(`${f(c)} v ${f(st.speed, 1)} ${sim.ragdoll.phase} dig ${f(b.dig[SHANK], 1)} | ${lies.join(' | ')}`);
        e0 = all;
        continue;
      }
      if (num('trunk', 0)) {
        /* Axes of the trunk parts against the snow normal: right side, upwards along the spine, back. */
        const p = b.plane, on = (j: number) => [0, 3, 6].map((o) => f(tree.rot[j * 9 + o] * p[0] + tree.rot[j * 9 + o + 1] * p[1] + tree.rot[j * 9 + o + 2] * p[2], 1)).join('');
        console.log(`${f(c)} ${sim.ragdoll.phase.padEnd(6)} tone ${f(sim.ragdoll.mind.tone)} pelvis${on(0)} chest${on(CHEST)} head${on(HEAD)} | up ${f(b.depth(P_HEAD) * -100, 0)} cm | neck ${f(b.effort[HEAD], 0)} loads ${Array.from(b.load.slice(0, 18), (x) => x.toFixed(0)).join(' ')} dig ${[FORE, FORE + 1, THIGH, SHANK, SHANK + 1].map((j) => b.dig[j].toFixed(1)).join(' ')}`);
        e0 = all;
        continue;
      }
      if (num('stick', 0)) {
        /* Places of the segments over the snow: along the way, to the right of it, up. */
        const p = b.plane, vl = Math.hypot(st.vel.x, st.vel.y, st.vel.z) || 1, a = [st.vel.x / vl, st.vel.y / vl, st.vel.z / vl];
        const side = [a[1] * p[2] - a[2] * p[1], a[2] * p[0] - a[0] * p[2], a[0] * p[1] - a[1] * p[0]], o = [st.com.x, st.com.y, st.com.z];
        const at = (i: number) => {
          const d = [0, 1, 2].map((q) => st.ragdoll[i * 3 + q] - o[q]), dot = (u: ArrayLike<number>) => d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
          return `${f(dot(a))}${f(dot(side))}${f(p[0] * st.ragdoll[i * 3] + p[1] * st.ragdoll[i * 3 + 1] + p[2] * st.ragdoll[i * 3 + 2] - p[3])} |`;
        };
        console.log(`${f(c)} head${at(0)} pelvis${at(2)} handL${at(5)} handR${at(8)} bootL${at(11)} bootR${at(14)} knees ${f((-b.flex(SHANK) / DEG), 0)}${f((-b.flex(SHANK + 1) / DEG), 0)} skis ${f(b.load.slice(P_SKI, P_SKI + 6).reduce((x, y) => x + y, 0), 0)}${f(b.load.slice(P_SKI + 6, P_SKI + 12).reduce((x, y) => x + y, 0), 0)} hip ${f(b.effort[THIGH], 0)}${f(b.effort[THIGH + 1], 0)} knee ${f(b.effort[SHANK], 0)}${f(b.effort[SHANK + 1], 0)}`);
      }
      console.log(`${f(c)} ${sim.ragdoll.phase.padEnd(6)} v ${f(st.speed, 1)} tone ${f(sim.ragdoll.mind.tone)} down ${f(sim.ragdoll.mind.down)} jolt ${f(b.jolt, 0)} P ${f(b.power, 0)} dE ${f(all - e0, 1)} hands ${f(b.load[P_HAND], 0)} ${f(b.load[P_HAND + 1], 0)} head ${f(b.load[P_HEAD], 0)} over ${JOINTS.map((j) => (b.excess(j) / DEG).toFixed(0)).join(' ')} through ${f(b.overlap() * 100, 1)} on ${b.on.map(Number).join('')}`);
    }
    e0 = all;
  }
  row.lost = Number(!b.on[0]) + Number(!b.on[1]);
  return row;
}

if (one >= 0) {
  const r = fall(one);
  console.log(JSON.stringify(r));
} else {
  const rows: Row[] = [];
  const t0 = performance.now();
  for (let i = 0; i < count; i++) rows.push(fall(first + i));
  const quiet = num('quiet', 0) === 1, bad = rows.filter((r) => r.nan || r.over > 5 || (!r.wild && r.deep > 0.08) || r.through > 0.04 || (r.deg < 25 && !(r.rest > 0 && r.rest <= 12)) || r.power > 400);
  for (const r of quiet ? [] : bad)
    console.log(`#${r.n} ${r.why} ${r.deg}° ${r.kmh.toFixed(0)} km/h ${r.wild ? 'wild' : 'piste'}: over ${r.over.toFixed(1)}° ${r.overJoint} deep ${(r.deep * 100).toFixed(1)} cm @${r.deepAt} through ${(r.through * 100).toFixed(1)} cm ${r.pair} rest ${r.rest.toFixed(1)} s power ${r.power.toFixed(0)} W${r.nan ? ' NaN' : ''}`);
  if (num('heads', 0)) for (const r of rows) if (r.touch && r.head < num('before', 99) && r.kmh < num('below', 999)) console.log(`#${r.n} ${r.why} ${r.deg}° ${r.kmh.toFixed(0)} km/h head ${r.touch} blow ${r.blow.toFixed(0)} N for ${r.rub.toFixed(2)} s of ${r.rest.toFixed(1)}`);
  if (num('whips', 0)) for (const r of rows) if (r.whip > 25 && r.kmh > 40) console.log(`#${r.n} ${r.why} ${r.deg}° ${r.kmh.toFixed(0)} km/h whip ${r.whip.toFixed(0)} at ${r.whipAt}`);
  if (num('skis', 0)) for (const r of rows) if (r.opened) console.log(`#${r.n} ${r.why} ${r.deg}° ${r.kmh.toFixed(0)} km/h opened${r.opened}`);
  if (num('arches', 0)) for (const r of rows) if (r.arch > 0.5) console.log(`#${r.n} ${r.why} ${r.deg}° ${r.kmh.toFixed(0)} km/h seat up for ${r.arch.toFixed(2)} s`);
  if (num('laps', 0)) for (const r of rows) if (r.through > 0.04) console.log(`#${r.n} ${r.why} through ${(r.through * 100).toFixed(1)} ${r.pair}`);
  const share = (a: Row[], f: (r: Row) => boolean) => `${((100 * a.filter(f).length) / Math.max(1, a.length)).toFixed(0)} % of ${a.length}`;
  const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))] ?? NaN;
  const fast = rows.filter((r) => r.kmh > 40), slow = rows.filter((r) => r.kmh < 50), turn = rows.filter((r) => Math.abs(r.turn) > 0.3 && (r.why === 'grip' || r.why === 'edge'));
  console.log(`${rows.length} falls, ${bad.length} outside the limits, NaN ${rows.filter((r) => r.nan).length}`);
  console.log(`joint excess > 5° for > 0.05 s: ${share(rows, (r) => r.over > 5)}, most ${Math.max(...rows.map((r) => r.over)).toFixed(1)}°`);
  console.log(`deepest on piste ${(100 * Math.max(...rows.filter((r) => !r.wild).map((r) => r.deep), 0)).toFixed(1)} cm, segments through each other ${(100 * Math.max(...rows.map((r) => r.through))).toFixed(1)} cm`);
  console.log(`at rest below 25°: worst ${Math.max(...rows.filter((r) => r.deg < 25).map((r) => r.rest || 99), 0).toFixed(1)} s, from 25° up: median ${q(rows.filter((r) => r.deg >= 25).map((r) => r.rest || 99), 0.5).toFixed(1)} s, worst ${Math.max(...rows.filter((r) => r.deg >= 25).map((r) => r.rest || 99), 0).toFixed(1)} s`);
  console.log(`hand before head, falls from a turn: ${share(turn, (r) => r.hand < r.head)}`);
  console.log(`head on the snow below 50 km/h: ${share(slow, (r) => r.head < 9)}, in the first 3 s ${share(slow, (r) => r.head < 3)}, harder than 250 N ${share(slow, (r) => r.head < 3 && r.blow > 250)}`);
  console.log(`head on the snow in the first 3 s below 50 km/h by cause: ${WHY.map((w) => `${w} ${share(slow.filter((r) => r.why === w), (r) => r.head < 3)}`).join(', ')}`);
  console.log(`forearm to trunk above 40 km/h, rad/s: min ${Math.min(...fast.map((r) => r.whip)).toFixed(1)} p5 ${q(fast.map((r) => r.whip), 0.05).toFixed(1)} median ${q(fast.map((r) => r.whip), 0.5).toFixed(1)} p95 ${q(fast.map((r) => r.whip), 0.95).toFixed(1)} max ${Math.max(...fast.map((r) => r.whip)).toFixed(1)}; within 5..25: ${share(fast, (r) => r.whip >= 5 && r.whip <= 25)}`);
  console.log(`seat in the air while the chest lies: mean ${(rows.reduce((s, r) => s + r.arch, 0) / rows.length).toFixed(2)} s, longer than 0.5 s ${share(rows, (r) => r.arch > 0.5)}, longer than 1 s ${share(rows, (r) => r.arch > 1)}`);
  const ahead = rows.filter((r) => r.veer >= 0).map((r) => r.veer).sort((x, y) => x - y), at = (q: number) => (ahead[Math.floor(q * (ahead.length - 1))] ?? 0).toFixed(0);
  console.log(`feet come to the front: ${share(rows, (r) => r.veer >= 0)}; turned away again: median ${at(0.5)}° p80 ${at(0.8)}°, more than 60° ${share(rows, (r) => r.veer > 60)}; load on the upper body ${(100 * rows.reduce((s, r) => s + r.upper, 0) / rows.length).toFixed(0)} %`);
  console.log(`muscle power over 0.3 s: median ${q(rows.map((r) => r.power), 0.5).toFixed(0)} most ${Math.max(...rows.map((r) => r.power)).toFixed(0)} W; energy gain in one frame ${Math.max(...rows.map((r) => r.rise)).toFixed(1)} J`);
  console.log(`skis lost: 0 ${share(rows, (r) => r.lost === 0)}, 1 ${share(rows, (r) => r.lost === 1)}, 2 ${share(rows, (r) => r.lost === 2)}`);
  console.log(`deceleration as friction 0.5-2 s on piste: median ${q(rows.filter((r) => !r.wild && r.mu).map((r) => r.mu), 0.5).toFixed(2)}`);
  const rose = rows.filter((r) => r.up > 0 && r.rest > 0).map((r) => r.up - r.rest);
  console.log(`getting up: ${q(rose, 0).toFixed(2)}..${q(rose, 1).toFixed(2)} s, median ${q(rose, 0.5).toFixed(2)} s of ${rose.length}`);
  console.log(`largest muscle torque: ${NAMES.map((n, i) => `${n} ${Math.max(...rows.map((r) => r.torque[i])).toFixed(0)}`).join(' ')}`);
  console.log(`${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
