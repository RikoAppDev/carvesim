/*
 * Company on a lift: whoever sits beside the player, or on the carriers before and behind, is still there after the ride
 * has been skipped, and gets off at the top like everybody else.
 * Run: pnpm check:company   One resort: RESORT=jasna   One lift: LIFT=12   Rows: OUT=<file>
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Person } from '../../src/lifts/people';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';
import { Rider } from './rider';

const DT = 1 / 30;

describe.each(resortIds())('company on the lifts of %s', async (id) => {
  const resort = await readResort(id);
  const built = buildLifts(resort);
  const { lifts } = built;
  const rider = new Rider(built, resort);
  const s = rider.state;
  lifts.setDemand(40, 10.7);

  const only = process.env.LIFT;
  const all = lifts.lifts.map((_, i) => i).filter((i) => only === undefined || +only === i);
  it.each(all.map((i) => [i, lifts.lifts[i].lift.name] as const))('%i %s', (index) => {
    const l = lifts.lifts[index];
    const spot = lifts.boarding(index);
    rider.sim.reset(spot.x, spot.z, 0);
    rider.world(DT, false);
    const ride = lifts.board(index);
    ride.input.auto = true;
    const step = () => {
      ride.update(DT);
      Object.assign(s.com, ride.com);
      s.mode = 'lift';
      rider.world(DT, true);
    };
    for (let t = 0; t < 400 && ride.phase !== 'ride'; t += DT) step();
    expect(ride.phase).toBe('ride');
    // The carrier behind is loaded as well before the ride is skipped.
    for (let t = 0; t < Math.min(6, l.queue.c.period + 1); t += DT) step();
    if (!ride.canSkip) return;
    const mine = lifts.me.arrival;
    const near = (p: Person) => p.stage === 'seat' && Math.abs(p.arrival - mine) <= 1;
    const before = l.riders.filter(near);
    const beside = before.filter((p) => p.arrival === mine);
    // People are used again for others once they have left.
    const was = new Map(before.map((p) => [p, p.arrival]));
    ride.skip();
    step();
    // Those on the carrier ahead may be getting off at this moment.
    const after = before.filter((p) => l.riders.includes(p) && p.arrival === was.get(p));
    const lost = beside.filter((p) => !after.includes(p)).length;
    // The carrier ahead may have been at the top for a while.
    const early = before.filter((p) => !after.includes(p) && l.service.start - l.queue.tau(was.get(p)!) > l.service.end + 2.9).length;
    const behind = l.riders.filter((p) => p.stage === 'seat' && p.arrival > mine).length;
    // Up to the top: nobody disappears from a carrier before its end.
    let gone = 0;
    let off = 0;
    const left = new Set(after);
    for (let t = 0; t < 60 && !ride.done; t += DT) {
      step();
      for (const p of left) {
        if (l.riders.includes(p) && p.stage === 'seat') continue;
        left.delete(p);
        if (p.stage === 'off') off++;
        else if (l.service.start - l.queue.tau(p.arrival) < l.service.end - 0.1) gone++;
      }
    }
    // On the snow: the player glides on without a key while the others leave beside him.
    let close = 9;
    let touching = 0;
    if (!l.queue.c.foot) {
      const e = ride.exit;
      rider.sim.reset(e.x, e.z, e.heading, e.speed);
      rider.me.reset();
      for (let t = 0; t < 8; t += DT) {
        rider.ski(DT);
        rider.world(DT, false);
        for (const p of l.riders) {
          if (p.stage !== 'off') continue;
          const d = Math.hypot(p.x - s.com.x, p.z - s.com.z);
          close = Math.min(close, d);
          if (d < 0.5) touching += DT;
        }
      }
    }
    const row = { resort: id, lift: `${index} ${l.lift.name}`, type: l.lift.type, beside: beside.length, near: before.length, kept: after.length, early, behind, lost, gone, off, close: +close.toFixed(2), touching: +touching.toFixed(2) };
    if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(row)}\n`);
    expect({ beside: lost, near: before.length - after.length - early, gone, touching }).toEqual({ beside: 0, near: 0, gone: 0, touching: 0 });
  });
});
