/*
 * Getting off every lift in every way: on time, early, late, never; hands off, forward, left, right, brake; at 30, 60 and 120
 * pictures per second. Counts falls, collisions and things through which somebody goes.
 * Run: pnpm check:getoff   One resort: RESORT=jasna   One lift: LIFT=12   A part of the lifts: PART=1/3   Rows: OUT=<file>
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';
import { Rider, type Act, type Timing, type Trace, type Way } from './rider';

const TIMINGS: Timing[] = ['early', 'time', 'late', 'never', 'auto'];
const ACTS: Act[] = ['none', 'forward', 'left', 'right', 'brake'];
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number);

describe.each(resortIds())('getting off in %s', async (id) => {
  const resort = await readResort(id);
  const built = buildLifts(resort);
  const { lifts } = built;
  lifts.setDemand(0, 12);
  const rider = new Rider(built, resort);
  const only = process.env.LIFT ? Number(process.env.LIFT) : -1;

  it('without a fall', () => {
    const rows: (Way & Trace & { lift: string; type: string })[] = [];
    for (const l of lifts.lifts) {
      if (only >= 0 ? l.index !== only : l.index % parts !== part - 1) continue;
      const cabin = !['chair_lift', 'drag_lift', 'magic_carpet'].includes(l.lift.type);
      const ways: Way[] = [];
      for (const act of ACTS)
        for (const timing of cabin ? (['time'] as Timing[]) : TIMINGS)
          for (const fps of timing === 'auto' ? [60] : [30, 60, 120]) ways.push({ timing, act, fps, delay: 0.25 });
      if (!cabin) for (const act of ['left', 'right'] as Act[]) ways.push({ timing: 'time', act, fps: 60, delay: 0.25, before: true });
      for (const w of ways) {
        const r = { ...w, ...rider.ride(l.index, w), lift: `${l.index} ${l.lift.name}`, type: l.lift.type };
        rows.push(r);
        if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify({ resort: id, ...r })}\n`);
      }
    }
    const right = rows.filter((r) => r.timing !== 'late' && r.timing !== 'never' && !r.before);
    const wrong = rows.filter((r) => !right.includes(r));
    const bad = (l: typeof rows) => l.filter((r) => r.fell).length;
    console.log(`${id}: ${rows.length} rides; falls ${bad(right)}/${right.length} in the correct ways, ${bad(wrong)}/${wrong.length} late or steering early; ${rows.filter((r) => r.hits.length).length} with a collision, ${rows.filter((r) => r.through.length).length} through something`);
    for (const r of rows.filter((q) => q.fell || q.through.length)) console.log(`${id} ${r.type} ${r.lift}: ${r.timing} ${r.act} ${r.fps}${r.before ? ' before' : ''}: ${r.fell} at ${r.at.toFixed(1)} m, ${r.hits.join(' ')} | ${r.through.join(' ')}`);
    expect.soft(bad(right), 'falls in the correct ways').toBe(0);
    expect.soft(bad(wrong) / Math.max(1, wrong.length), 'falls when late or steering early').toBeLessThanOrEqual(0.02);
    expect.soft(rows.filter((r) => r.through.length).length, 'through something').toBe(0);
  }, 600000);
});
