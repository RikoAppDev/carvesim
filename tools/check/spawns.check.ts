/*
 * Starts of every shipped resort: a place to stand, skis across the slope, and for freeride a line that can be skied.
 * Run: pnpm check:spawns   One resort: RESORT=jasna pnpm check:spawns
 */
import { describe, expect, it } from 'vitest';
import { Obstacles } from '../../src/game/obstacles';
import { findFreeride, inStation, lineFaults, lineLength, LINE_LENGTH, nearestSafeStart, runOut, slopeAt, startAt, START_SLOPE, type Site } from '../../src/game/spawns';
import { Terrain } from '../../src/world/terrain';
import { ride } from './leisure';
import { readResort, resortIds } from './resort';

describe.each(resortIds())('starts of %s', async (id) => {
  const resort = await readResort(id);
  const { spawns } = resort.meta;
  const terrain = new Terrain(resort);
  const obstacles = new Obstacles(resort, (x, z) => terrain.height(x, z));
  const site: Site = { terrain, ground: terrain, solid: (x, z, r) => obstacles.query(x, z, r) };

  it.each(spawns.filter((s) => s.kind !== 'race').map((s) => [s.name, s] as const))('%s: a skier can stand here', (_n, s) => {
    const p = startAt(site, s.x, s.z, s.heading, s.line);
    expect(Math.hypot(p.x - s.x, p.z - s.z)).toBeLessThan(15);
    expect(terrain.rock(p.x, p.z)).toBeLessThan(0.05);
    expect(obstacles.query(p.x, p.z, 1.2)).toBeNull();
    expect(inStation(resort.meta, p.x, p.z, 3.5), 'at a station').toBe(false);
    const slope = slopeAt(terrain, p.x, p.z);
    expect(slope).toBeLessThan(START_SLOPE[1]);
    /* The view goes down. */
    for (const d of [20, 40]) expect(terrain.height(p.x + Math.sin(p.aim) * d, p.z - Math.cos(p.aim) * d)).toBeLessThan(terrain.height(p.x, p.z));
    /* Along the skis the ground is level. */
    const e = 0.5;
    const rise = terrain.height(p.x + Math.sin(p.heading) * e, p.z - Math.cos(p.heading) * e) - terrain.height(p.x - Math.sin(p.heading) * e, p.z + Math.cos(p.heading) * e);
    expect(Math.abs(rise) / (2 * e)).toBeLessThan(0.06);
  });

  it('puts a jump to either end of every lift on free ground', () => {
    const bad: string[] = [];
    for (const l of terrain.meta.lifts)
      for (const e of [0, l.line.length - 2]) {
        const p = startAt(site, l.line[e], l.line[e + 1]);
        if (site.solid(p.x, p.z, 0.5) || inStation(terrain.meta, p.x, p.z, 0) || terrain.borderDistance(p.x, p.z) < 20) bad.push(`${l.name}, ${e ? 'top' : 'bottom'}`);
      }
    expect(bad).toEqual([]);
  });

  it('has a start on a groomed run for the mountain rescue', () => {
    for (const p of spawns) {
      const s = nearestSafeStart(site, p.x, p.z);
      expect(terrain.pisteDistance(s.x, s.z)).toBeGreaterThan(0);
      expect(slopeAt(terrain, s.x, s.z)).toBeLessThan(21);
    }
  });

  const free = spawns.filter((s) => s.kind === 'freeride');
  if (free.length) {
    it.each(free.map((s) => [s.name, s] as const))('%s: the line is free and a leisure skier comes down', (name, s) => {
      const line = s.line ?? findFreeride(site, s.x, s.z, s.heading)?.line;
      expect(line, 'no line: run pnpm data:freeride').toBeDefined();
      const slope = slopeAt(terrain, s.x, s.z);
      expect(slope).toBeGreaterThanOrEqual(START_SLOPE[0]);
      expect(slope).toBeLessThanOrEqual(START_SLOPE[1]);
      const n = line!.length;
      const length = lineLength(terrain, line!);
      const gentle = slopeAt(terrain, line![n - 2], line![n - 1]) < 15 || terrain.pisteDistance(line![n - 2], line![n - 1]) > 0;
      expect(length > LINE_LENGTH || gentle).toBe(true);
      expect(lineFaults(site, line!, Infinity)).toEqual([]);
      const beyond = lineFaults(site, runOut(line!), Infinity);
      if (beyond.length) console.warn(`${id}: ${name} ends ${beyond[0]} straight on`);

      for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const r = ride(terrain, obstacles, line!, length, seed);
        console.log(`${id}: ${name}, run ${seed}: ${r.way.toFixed(0)} m, at most ${r.off.toFixed(1)} m off the line, ${(r.top * 3.6).toFixed(0)} km/h${r.fell ? ', fell' : ''}`);
        expect(r.contact, `${name}, run ${seed}`).toBeNull();
        if (!r.fell) expect(r.way).toBeGreaterThan(r.wanted - 1);
      }
    });
  }
});
