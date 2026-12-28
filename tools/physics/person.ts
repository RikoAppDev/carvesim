/*
 * A person on the race courses instead of the pilot: sees with a delay, aims at the next gate by eye, knows neither the
 * line nor the physics, and brakes when a gate seems out of reach. The measure of whether a race can be skied by hand.
 * Arguments: parts of course ids, by=keys|thumb seeds=3 dare=<km/h from which he brakes on his own> delay=0.22 lead=<s he lets go ahead of the aim> log=<s between lines>
 * why=1 adds which gates are missed, on which side and how fast, and what happens before each fall.
 */
import { setCourse } from '../../src/game/gates';
import { Race } from '../../src/game/race';
import { bend, pull } from '../../src/game/touch';
import { neutralInput, raceParams, SkierSim } from '../../src/physics';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;
const DARE = { DH: 105, SG: 85, GS: 62, SL: 42 };
const DT = 1 / 60;
const RAD = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

function chance(seed: number): () => number {
  let a = (seed * 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

for (const id of RESORTS) {
  const { meta, terrain } = await loadResort(id);
  terrain.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };
  for (const course of meta.courses) {
    if (words.length && !words.some((w) => course.id.includes(w))) continue;
    const setup = setCourse(course, terrain);
    for (const by of kv.by ? [kv.by] : ['keys', 'thumb']) {
      const out: string[] = [];
      let sumMissed = 0, sumFalls = 0;
      const wrong = new Map<number, { n: number; kmh: number; off: number[] }>(), tumbles: string[] = [];
      for (let seed = 1; seed <= num('seeds', 3); seed++) {
        const rnd = chance(seed);
        const sim = new SkierSim(terrain, { params: raceParams(SKI[course.discipline]) });
        sim.reset(setup.start.x, setup.start.z, setup.start.heading);
        const s = sim.state;
        let from = 0;
        const race = new Race(
          setup,
          (e, k = 0) => {
            if (e === 'miss')
              for (let i = from; i <= k; i++) {
                /* Metres from the turning pole towards the outer one; below 0 he passed behind the pole. */
                const q = setup.gates[i], wx = q.outer.x - q.inner.x, wz = q.outer.z - q.inner.z, w = wrong.get(i) ?? { n: 0, kmh: 0, off: [] };
                w.n++;
                w.kmh += s.speed * 3.6;
                w.off.push(((s.skis[0].pos.x - q.inner.x) * wx + (s.skis[0].pos.z - q.inner.z) * wz) / Math.hypot(wx, wz));
                wrong.set(i, w);
              }
            if (e === 'miss' || e === 'gate') from = k + 1;
          },
          'check',
        );
        race.add('person', s, true);
        const input = neutralInput();
        input.assist = num('assist', 0.7);
        const delay = Math.round(num('delay', 0.22) / DT);
        const seen: { x: number; z: number; vx: number; vz: number; k: number }[] = [];
        /* Where in each gate he aims, as a share of its width from the turning pole. */
        const aims = setup.gates.map(() => 0.38 + 0.16 * (rnd() - 0.5) * 2);
        const dare = num('dare', DARE[course.discipline]) / 3.6;
        let side = 0, held = 0, braking = false, dx = 0, dy = 0, falls = 0, lost = 0, nextLog = 0, top = 0, brakeTime = 0, was = '', flown = 9, fast = 0;
        while (race.phase !== 'finished' && race.phase !== 'dsq' && race.time < 400) {
          race.update(DT);
          if (!race.started) continue;
          top = Math.max(top, s.speed);
          seen.push({ x: s.com.x, z: s.com.z, vx: s.vel.x, vz: s.vel.z, k: s.curvature });
          const o = seen.length > delay ? seen.shift()! : seen[0];
          const v = Math.max(1, Math.hypot(o.vx, o.vz));
          /* He knows how he was moving and reckons on from there. */
          const lead = delay * DT;
          const turn = o.k * v * lead;
          const hx = (o.vx * Math.cos(turn) - o.vz * Math.sin(turn)) / v, hz = (o.vz * Math.cos(turn) + o.vx * Math.sin(turn)) / v;
          const px = o.x + (o.vx / v + hx) * 0.5 * v * lead, pz = o.z + (o.vz / v + hz) * 0.5 * v * lead;
          /* The eyes go to the following gate shortly before the present one is passed. */
          let g = race.view.gate;
          const gates = setup.gates;
          while (g < gates.length && (gates[g].inner.x - px) * gates[g].dx + (gates[g].inner.z - pz) * gates[g].dz < v * 0.32) g++;
          let tx: number, tz: number;
          if (g < gates.length) {
            const q = gates[g];
            tx = q.inner.x + (q.outer.x - q.inner.x) * aims[g];
            tz = q.inner.z + (q.outer.z - q.inner.z) * aims[g];
          } else {
            tx = setup.finish.x + setup.finish.dx * 5;
            tz = setup.finish.z + setup.finish.dz * 5;
          }
          const ex = tx - px, ez = tz - pz;
          const dist = Math.max(3, Math.hypot(ex, ez));
          /* Positive: the target lies to the right of where he is going. */
          const err = Math.atan2(hx * ez - hz * ex, hx * ex + hz * ez);
          const needs = (2 * Math.abs(Math.sin(clamp(err, -1.5, 1.5))) * v * v) / dist;
          held += DT;
          const wantBrake = needs > (braking ? 6 : 9) || v > dare * (braking ? 0.93 : 1);
          if (wantBrake !== braking && held > 0.12) {
            braking = wantBrake;
            held = 0;
          }
          if (s.mode === 'crash' || s.mode === 'air') braking = false;
          if (by === 'keys') {
            const on = 0.055, off = 0.02;
            const now = err - o.k * v * num('lead', 0.12);
            if (side === 0 ? Math.abs(now) > on : Math.sign(now) !== side || Math.abs(now) < off) side = Math.abs(now) > on ? Math.sign(now) : 0;
            input.steer += clamp(side - input.steer, -DT / 0.12, DT / 0.12);
            input.brake = braking ? 1 : 0;
          } else {
            const wish = clamp((err - o.k * v * num('lead', 0.06)) / 0.3, -1, 1) + 0.05 * (rnd() - 0.5);
            dx += (wish - dx) * Math.min(1, DT / 0.08);
            dy += ((braking ? 0.85 : 0) - dy) * Math.min(1, DT / 0.1);
            input.steer = bend(clamp(dx, -1, 1));
            input.brake = pull(dy, Math.abs(dx));
          }
          input.push = v < 7 && !braking;
          input.tuck = 0;
          if (input.brake > 0.3) brakeTime += DT;
          sim.step(DT, input);
          if (kv.log && race.time >= nextLog) {
            nextLog = race.time + num('log', 0.2);
            const p = race.path.project(s.com.x, s.com.z);
            console.log(
              `${race.time.toFixed(1).padStart(6)} s ${p.s.toFixed(0).padStart(5)} m ${(s.speed * 3.6).toFixed(0).padStart(4)} km/h gate ${g} err ${(err / RAD).toFixed(0).padStart(4)} dist ${dist.toFixed(0).padStart(3)} needs ${needs.toFixed(1).padStart(5)} ` +
                `st ${input.steer.toFixed(2).padStart(5)} br ${input.brake.toFixed(2)} lean ${(s.lean / RAD).toFixed(0).padStart(4)} acc ${(s.curvature * s.speed * s.speed).toFixed(1).padStart(6)} slip ${(sim.debug.slipAngle / RAD).toFixed(0).padStart(4)} missed ${race.view.missed} ${s.mode}`,
            );
          }
          const p = race.path.project(s.com.x, s.com.z);
          const crashed = s.mode === 'crash' && was !== 'crash';
          if (crashed) {
            falls++;
            tumbles.push(`seed ${seed} at ${p.s.toFixed(0)} m, gate ${g}: ${s.crashReason}, ${(fast * 3.6).toFixed(0)} km/h, lean ${(s.lean / RAD).toFixed(0)}, steer ${input.steer.toFixed(1)}, brake ${input.brake.toFixed(1)}, ${flown < 1.5 ? `${flown.toFixed(1)} s after a flight` : 'on the snow'}`);
          }
          flown = s.mode === 'air' ? 0 : flown + DT;
          if (s.mode !== 'crash') fast = s.speed;
          was = s.mode;
          if (crashed || p.dist > 35) {
            if (!crashed) {
              lost++;
              tumbles.push(`seed ${seed} at ${p.s.toFixed(0)} m, gate ${g}: lost, ${p.dist.toFixed(0)} m from the course, ${(s.speed * 3.6).toFixed(0)} km/h`);
            }
            if (falls + lost > 12) break;
            const at = race.path.at(p.s, { x: 0, z: 0, dx: 0, dz: 0 });
            sim.reset(at.x, at.z, Math.atan2(at.dx, -at.dz), 8);
            seen.length = 0;
            was = '';
          }
        }
        sumMissed += race.view.missed;
        sumFalls += falls + lost;
        out.push(`${race.view.missed}/${falls}/${lost} ${race.time.toFixed(0)} s top ${(top * 3.6).toFixed(0)} brake ${((100 * brakeTime) / race.time).toFixed(0)} %`);
      }
      const n = num('seeds', 3);
      console.log(`${course.id.padEnd(16)} ${by.padEnd(5)} gates ${String(setup.gates.length).padStart(3)}  missed ${((100 * sumMissed) / n / setup.gates.length).toFixed(0).padStart(3)} %  falls+lost ${(sumFalls / n).toFixed(1)}   [missed/falls/lost: ${out.join('; ')}]`);
      if (!kv.why) continue;
      for (const [i, w] of [...wrong].sort((a, b) => b[1].n - a[1].n || a[0] - b[0])) {
        const q = setup.gates[i];
        console.log(`   gate ${i} at ${q.at.toFixed(0)} m, turn ${q.turn > 0 ? 'right' : 'left'}: missed ${w.n} of ${n}, ${(w.kmh / w.n).toFixed(0)} km/h, from the turning pole ${w.off.map((v) => v.toFixed(1)).join(' ')} m of ${Math.hypot(q.outer.x - q.inner.x, q.outer.z - q.inner.z).toFixed(1)}`);
      }
      for (const t of tumbles) console.log(`   down ${t}`);
    }
  }
}
