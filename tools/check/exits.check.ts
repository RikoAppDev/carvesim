/*
 * Ways from the top of every lift to the runs: side on which people leave, length on foot and on skis, climb.
 * Run: pnpm check:exits   One resort: RESORT=jasna pnpm check:exits   Rows for a comparison: OUT=<file> pnpm check:exits
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';

const hypot = Math.hypot;

describe.each(resortIds())('exits of %s', async (id) => {
  const { lifts, terrain } = buildLifts(await readResort(id));
  // The plan and the walk are private to the game.
  const inner = lifts as unknown as { planExit(i: number, budget: number): void; walkEnd(l: unknown, e: unknown): number };

  it.each(lifts.lifts.map((l) => [`${l.index} ${l.lift.type} ${l.lift.name}`, l] as const))('%s', (name, l) => {
    inner.planExit(l.index, Infinity);
    const exit = lifts.exits[l.index];
    const { pts } = exit;
    const n = pts.length / 2;
    const { top } = l;
    const side = (x: number, z: number) => ({ a: (x - top.x) * top.dx + (z - top.z) * top.dz, b: (x - top.x) * -top.dz + (z - top.z) * top.dx });
    let length = 0;
    let wall = Infinity;
    for (let i = 1; i < n; i++) {
      length += hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
      if (i < 3) continue;
      for (let k = 0; k < lifts.solids.length; k += 3) wall = Math.min(wall, hypot(pts[i * 2] - lifts.solids[k], pts[i * 2 + 1] - lifts.solids[k + 1]) - lifts.solids[k + 2]);
    }
    const doors = l.lift.type === 'gondola' || l.lift.type === 'cable_car' || l.lift.type === 'funicular';
    const walk = doors ? inner.walkEnd(l, exit) : 0;
    const from = side(pts[0], pts[1]);
    // Where the way leaves the station, and where it ends.
    let out = from;
    for (let i = 0; i < n; i++) {
      out = side(pts[i * 2], pts[i * 2 + 1]);
      if (Math.abs(out.b) > top.halfW - 1.3 || out.a < top.back + 1.4 || out.a > top.front) break;
    }
    const s = Math.sign(from.b) || 1;
    const door = !doors ? '-' : out.a < top.back + 1.5 ? 'head' : out.b * s > 0 ? 'arrival' : 'far';
    const end = side(pts[n * 2 - 2], pts[n * 2 - 1]);
    const inside = terrain.pisteDistance(pts[n * 2 - 2], pts[n * 2 - 1]);
    const row = {
      resort: id, index: l.index, type: l.lift.type, name: l.lift.name, hall: top.enclosed, door, seat: [+from.a.toFixed(1), +(from.b * s).toFixed(1)],
      end: [+end.a.toFixed(0), +(end.b * s).toFixed(0)], foot: +walk.toFixed(1), skis: +(length - walk).toFixed(1), climb: +exit.climb.toFixed(2),
      piste: exit.piste ? `${exit.piste.name || exit.piste.ref || exit.piste.id} (${exit.piste.difficulty})` : '', reason: exit.reason, inside: +inside.toFixed(1), clear: +wall.toFixed(2),
    };
    if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify(row)}\n`);
    console.log(JSON.stringify(row));
    expect(length, name).toBeGreaterThan(5);
    expect(wall, 'distance to anything solid').toBeGreaterThan(0.6);
    expect(exit.reason === '' ? inside > 1 : true, 'ends on a piste').toBe(true);
  });
});
