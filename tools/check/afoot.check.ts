/*
 * On foot out of a cabin: the legs of everybody move with the way he covers, and nobody has his skis on from one picture to the next.
 * Run: pnpm check:afoot   One resort: RESORT=jasna   One lift: LIFT=12   Rows: OUT=<file>
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Person } from '../../src/lifts/people';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';
import { Rider } from './rider';

const DT = 1 / 30;
/** Metres that a pair of steps covers at most. */
const PAIR = 1.7;

describe.each(resortIds())('on foot out of the cabins of %s', async (id) => {
  const resort = await readResort(id);
  const built = buildLifts(resort);
  const { lifts } = built;
  const rider = new Rider(built, resort);
  const s = rider.state;
  lifts.setDemand(40, 10.7);

  const only = process.env.LIFT;
  const all = lifts.lifts.map((_, i) => i).filter((i) => lifts.lifts[i].queue.c.foot && (only === undefined || +only === i));
  it.skipIf(!all.length).each(all.map((i) => [i, lifts.lifts[i].lift.name] as const))('%i %s', (index) => {
    const l = lifts.lifts[index];
    const spot = lifts.boarding(index);
    rider.sim.reset(spot.x, spot.z, 0);
    rider.world(DT, false);
    const ride = lifts.board(index);
    ride.input.auto = true;
    const was = new Map<Person, { phase: number; carry: number; x: number; z: number; hx: number; hz: number }>();
    let walked = 0;
    let slid = 0;
    let slider = '';
    let popped = 0;
    let dressed = 0;
    let close = 9;
    let pair = '';
    /* Seconds in which two people are in one another, and one of them in the player; steps of people who found no place for their skis. */
    let touching = 0;
    let through = 0;
    let met = '';
    let lost = 0;
    /* Fastest movement, m/s, and turn, rad/s. */
    let leap = 0;
    let leaper = '';
    let spin = 0;
    const what = (p: Person) => `${p.s.carry === 0 ? 'skis' : p.s.mode === 'walk' ? 'place' : 'file'}@${p.off.toFixed(1)}/${p.side.toFixed(1)}`;
    const watch = () => {
      const off = l.riders.filter((p) => p.stage === 'off');
      for (const p of off) {
        const { gait, carry } = p.s;
        const b = was.get(p);
        if (b) {
          const way = Math.hypot(p.x - b.x, p.z - b.z);
          if (way / DT > leap) {
            leap = way / DT;
            leaper = what(p);
          }
          spin = Math.max(spin, Math.acos(Math.min(1, p.hx * b.hx + p.hz * b.hz)) / DT);
          if (carry === 1 && way > 0.3 * DT) {
            walked += way;
            const steps = (((gait.phase - b.phase) % 1) + 1) % 1;
            if (gait.kind !== 'walk' || steps < way / PAIR) {
              slid += way;
              slider = `${what(p)} ${gait.kind}`;
            }
          }
        }
        if (b && b.carry > 0 && carry === 0) {
          if (b.carry > 0.2) popped++;
          else dressed++;
        }
        was.set(p, { phase: gait.phase, carry, x: p.x, z: p.z, hx: p.hx, hz: p.hz });
        if (carry > 0 && p.off > l.walk + 18) lost++;
        for (const q of off) {
          if (q === p) continue;
          const d = Math.hypot(p.x - q.x, p.z - q.z);
          if (d < close) {
            close = d;
            pair = `${what(p)} ${what(q)}`;
          }
          if (d < 0.4) touching += DT / 2;
        }
        const d = Math.hypot(p.x - s.com.x, p.z - s.com.z);
        if (d < 0.4) {
          through += DT;
          met = what(p);
        }
      }
      for (const p of was.keys()) if (p.stage !== 'off') was.delete(p);
    };
    const step = () => {
      ride.update(DT);
      Object.assign(s.com, ride.com);
      s.mode = 'lift';
      rider.world(DT, true);
      watch();
    };
    for (let t = 0; t < 900 && ride.phase !== 'ride'; t += DT) step();
    expect(ride.phase).toBe('ride');
    for (let t = 0; t < 2; t += DT) step();
    if (ride.canSkip) ride.skip();
    for (let t = 0; t < 400 && !ride.done; t += DT) step();
    expect(ride.done).toBe(true);
    // The player stays where his way on foot ends and watches the others.
    rider.sim.reset(ride.exit.x, ride.exit.z, ride.exit.heading, 0);
    rider.me.reset();
    for (let t = 0; t < 40; t += DT) {
      rider.world(DT, false);
      watch();
    }
    // The next time he leaves the walk out: he stands where it ends, and nobody else does.
    const end = { ...ride.exit };
    let beside = 9;
    rider.sim.reset(spot.x, spot.z, 0);
    const again = lifts.board(index);
    again.input.auto = true;
    const on = () => {
      again.update(DT);
      Object.assign(s.com, again.com);
      s.mode = 'lift';
      rider.world(DT, true);
    };
    for (let t = 0; t < 900 && again.phase !== 'ride'; t += DT) on();
    for (let t = 0; t < 2; t += DT) on();
    if (again.canSkip) again.skip();
    for (let t = 0; t < 400 && again.phase !== 'exit'; t += DT) on();
    for (let t = 0; t < 1; t += DT) on();
    expect(again.canSkip).toBe(true);
    again.skip();
    expect(again.done).toBe(true);
    expect(Math.hypot(again.exit.x - end.x, again.exit.z - end.z)).toBeLessThan(0.1);
    rider.sim.reset(again.exit.x, again.exit.z, again.exit.heading, 0);
    rider.me.reset();
    for (let t = 0; t < 10; t += DT) {
      rider.world(DT, false);
      for (const p of l.riders) if (p.stage === 'off') beside = Math.min(beside, Math.hypot(p.x - s.com.x, p.z - s.com.z));
    }
    const row = { resort: id, lift: `${index} ${l.lift.name}`, type: l.lift.type, walk: +l.walk.toFixed(1), walked: +walked.toFixed(1), slid: +slid.toFixed(1), slider, popped, dressed, berths: l.alight?.berths.length ?? 0, close: +close.toFixed(2), pair, touching: +touching.toFixed(2),
      through: +through.toFixed(2), met, lost, beside: +beside.toFixed(2), leap: +leap.toFixed(1), leaper, spin: +spin.toFixed(1) };
    if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(row)}\n`);
    // Somebody who is pushed aside takes no step for it.
    expect({ slid: row.slid > walked / 200 ? row.slid : 0, popped, touching: row.touching, through: row.through, lost }).toEqual({ slid: 0, popped: 0, touching: 0, through: 0, lost: 0 });
    expect(beside).toBeGreaterThan(0.4);
  });
});
