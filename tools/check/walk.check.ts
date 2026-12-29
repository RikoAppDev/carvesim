/*
 * The way back to a run on foot from random places between trees and off the runs, after a real fall, in the shipped resorts.
 * Run: pnpm check:walk   One resort: RESORT=jasna pnpm check:walk
 */
import { describe, expect, it } from 'vitest';
import { Contact } from '../../src/game/contact';
import { Obstacles } from '../../src/game/obstacles';
import { OnFoot } from '../../src/game/onfoot';
import { inStation, slopeAt, standingRoom, type Site, type Start } from '../../src/game/spawns';
import { neutralInput, SkierSim } from '../../src/physics';
import { DEFAULT_SNOW, Terrain } from '../../src/world/terrain';
import { readResort, resortIds } from './resort';

const DT = 1 / 60;
const PLACES = 15;

describe.each(resortIds())('walking back in %s', async (id) => {
  const resort = await readResort(id);
  const ground = new Terrain(resort);
  const obstacles = new Obstacles(resort, (x, z) => ground.height(x, z));

  it.each([0.35, 0.05, 1])(`${PLACES} places with %s m of new snow`, (freshDepth) => {
    const terrain = new Terrain(resort, { ...DEFAULT_SNOW, freshDepth });
    const site: Site = { terrain, ground: terrain, solid: (x, z, r) => obstacles.query(x, z, r) };
    let seed = 7 + Math.round(freshDepth * 100);
    terrain.rock(0, 0);
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const { trees } = resort.rasters;
    const { pistes } = resort.meta;
    const input = neutralInput();
    const max = { leap: 0, slip: 0, hit: 0, slope: 0, speed: 0, step: 0, search: 0, metres: 0, up: 0, skip: 0 };
    let walked = 0;
    let rescued = 0;
    let skipped = 0;
    let there = 0;
    const slow: string[] = [];

    for (let n = 0; n < PLACES; ) {
      let x: number;
      let z: number;
      if (n % 3 !== 2) {
        const i = Math.floor((rnd() * trees.length) / 4) * 4;
        x = trees[i] + 1.5 * (rnd() - 0.5);
        z = trees[i + 1] + 1.5 * (rnd() - 0.5);
      } else {
        const p = pistes[Math.floor(rnd() * pistes.length)];
        const i = Math.floor((rnd() * p.line.length) / 2) * 2;
        const a = rnd() * 2 * Math.PI;
        const d = 20 + 300 * rnd();
        x = p.line[i] + Math.sin(a) * d;
        z = p.line[i + 1] + Math.cos(a) * d;
      }
      if (terrain.borderDistance(x, z) < 60 || terrain.pisteDistance(x, z) > -4) continue;
      n++;

      const sim = new SkierSim(terrain);
      sim.room = (px, pz, h, from) => standingRoom(site, px, pz, h, from);
      const s = sim.state;
      let done = false;
      let dark = false;
      /* Every fourth one leaves the way out while he still lies there. */
      const leaves = n % 4 === 0;
      const foot = new OnFoot(site, resort.meta, sim, {
        t: (k) => k,
        toast: () => {},
        curtain: () => {},
        place: (p: Start) => {
          sim.reset(p.x, p.z, p.heading);
          dark = true;
        },
        ready: () => {
          done = true;
        },
      });

      sim.reset(x, z, rnd() * 6.28, 4 + 6 * rnd());
      const body = new Contact(sim, { obstacles, markers: null, height: (px, pz) => terrain.height(px, pz) });
      sim.crash('balance');
      let t = 0;
      for (; s.mode === 'crash' && t < 45 && !(leaves && t > 1 && s.speed < 0.3); t += DT) body.advance(DT, input);
      if (!leaves) expect(s.mode, `on the feet again at ${x.toFixed(0)}, ${z.toFixed(0)}`).not.toBe('crash');
      max.up = Math.max(max.up, t);
      const from = `${s.com.x.toFixed(0)}, ${s.com.z.toFixed(0)}`;
      if (!leaves) expect(obstacles.query(s.com.x, s.com.z, 0.28), `gets up inside a solid at ${from}`).toBeNull();

      if (terrain.pisteDistance(s.com.x, s.com.z) > 0) {
        there++;
        continue;
      }
      if (leaves) expect(foot.skip(), `leaves the way out from ${from}`).toBe(true);
      else foot.hold();
      const last = { ...s.com };
      const boots = s.skis.map((k) => ({ ...k.pos, up: true }));
      let way = 0;
      let time = 0;
      for (; time < 1500 && !done && !(dark && !foot.carried); time += DT) {
        const q = performance.now();
        const onFoot = foot.update(DT, input);
        max.step = Math.max(max.step, performance.now() - q);
        /* As in the game: the skier stands where he got up until the player moves him. */
        if (!onFoot && s.mode === 'crash') body.advance(DT, input);
        const d = Math.hypot(s.com.x - last.x, s.com.y - last.y, s.com.z - last.z);
        Object.assign(last, s.com);
        if (foot.carried) continue;
        // Getting up lifts him without a speed.
        if (s.mode !== 'crash') max.leap = Math.max(max.leap, d - s.speed * DT);
        if (!foot.active) continue;
        way += d;
        max.speed = Math.max(max.speed, s.speed);
        const p = foot.walker.position;
        if (foot.walker.phase === 'walk') {
          max.hit = Math.max(max.hit, obstacles.query(p.x, p.z, 0.28)?.depth ?? 0);
          if (way > 3) max.slope = Math.max(max.slope, slopeAt(terrain, p.x, p.z));
        }
        s.skis.forEach((k, i) => {
          const b = boots[i];
          if (!k.lifted && !b.up) max.slip = Math.max(max.slip, Math.hypot(k.pos.x - b.x, k.pos.y - b.y, k.pos.z - b.z));
          if (k.lifted || b.up) Object.assign(b, k.pos);
          b.up = k.lifted;
        });
      }
      max.search = Math.max(max.search, foot.finder.spent);
      max.metres = Math.max(max.metres, way);
      if (leaves) {
        expect(dark, `is taken to a run from ${from}`).toBe(true);
        max.skip = Math.max(max.skip, time);
        skipped++;
      } else if (dark) rescued++;
      else if (done) walked++;
      if (time > 900) slow.push(`${way.toFixed(0)} m in ${time.toFixed(0)} s`);
      const end = `from ${from}, now at ${s.com.x.toFixed(0)}, ${s.com.z.toFixed(0)}`;
      expect(done || dark, `reaches a run ${end}`).toBe(true);
      expect(terrain.pisteDistance(s.com.x, s.com.z), `stands on a run ${end}`).toBeGreaterThan(0);
      expect(obstacles.query(s.com.x, s.com.z, 0.28), `stands free ${end}`).toBeNull();
      expect(inStation(resort.meta, s.com.x, s.com.z, 0.5), `ends in a station ${end}`).toBe(false);
    }
    console.log(
      `${id}, ${freshDepth} m: walked ${walked}, rescued ${rescued}, left out ${skipped} in at most ${max.skip.toFixed(1)} s, slid onto a run ${there}; on the feet after at most ${max.up.toFixed(1)} s, longest way ${max.metres.toFixed(0)} m, ` +
        `steepest ${max.slope.toFixed(0)} degrees, fastest ${max.speed.toFixed(2)} m/s, slip ${(max.slip * 100).toFixed(2)} cm, leap ${(max.leap * 100).toFixed(1)} cm, ` +
        `overlap ${(max.hit * 1000).toFixed(1)} mm, search ${max.search.toFixed(0)} ms, worst step ${max.step.toFixed(1)} ms${slow.length ? `; long: ${slow.join(', ')}` : ''}`,
    );
    expect(walked + rescued + skipped + there).toBe(PLACES);
    expect(max.skip).toBeLessThan(6);
    expect(max.slip).toBeLessThan(0.02);
    expect(max.leap).toBeLessThan(0.03);
    expect(max.hit).toBeLessThan(0.02);
    expect(max.slope).toBeLessThanOrEqual(38.5);
    expect(max.speed).toBeLessThan(1.5);
  });
});
