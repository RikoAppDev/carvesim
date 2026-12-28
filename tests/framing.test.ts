import { describe, expect, it } from 'vitest';
import { Framing, NEAREST, type Blockers, type Shot } from '../src/game/framing';
import type { Obstacles } from '../src/game/obstacles';
import { HIDES, NET, Occluders, type Shapes } from '../src/game/occluders';

const DEG = Math.PI / 180;
const flat = () => 0;

/** Surroundings of upright boxes: x, z, half length along x, half width along z, lower and upper end, flags. */
type Box = [number, number, number, number, number, number, number];
function around(solids: Box[], nets: Box[] = []): Occluders {
  const fill = (list: Box[], out: Shapes) => list.forEach(([x, z, a, b, y0, y1, f]) => out.put(x, z, 1, 0, a, b, y0, y1, f));
  const obstacles = {
    course: 0,
    shapes: (_x: number, _z: number, _r: number, _h: unknown, out: Shapes) => fill(solids, out),
    meshes: (_x: number, _z: number, _r: number, out: Shapes) => fill(nets, out),
  } as unknown as Obstacles;
  const o = new Occluders(obstacles, { lifts: [], boards: [] }, flat);
  o.gather(0, 0, 10);
  return o;
}

const shot = (o: Partial<Shot> = {}): Shot => ({ x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, dist: 5, height: 1.4, down: true, slow: true, held: false, ...o });

/** Runs the framing and gives the place of the camera per picture. */
function run(f: Framing, s: Shot, seconds: number, fps = 60, each?: (yaw: number, near: number) => void): number {
  let yaw = 0;
  for (let k = 0; k < seconds * fps; k++) {
    f.update(s, 0, 1 / fps);
    yaw = s.yaw + f.turn.x;
    const near = f.approach(s, s.x - Math.sin(yaw) * s.dist, s.y + s.height, s.z + Math.cos(yaw) * s.dist, 1 / fps);
    each?.(yaw, near);
  }
  return yaw;
}

describe('occluders', () => {
  const wall: Box = [0, 3, 2, 0.1, 0, 4, HIDES];

  it('stop a ball by its own radius before a wall', () => {
    const o = around([wall]);
    expect(o.free(0, 1, 0, 0, 1, 5, 0.3)).toBeCloseTo((3 - 0.1 - 0.3) / 5, 6);
    expect(o.free(0, 1, 0, 0, 1, -5, 0.3)).toBe(1);
    expect(o.free(0, 6, 0, 0, 6, 5, 0.3)).toBe(1);
  });

  it('measure the distance to the nearest solid, 0 inside', () => {
    const o = around([wall]);
    expect(o.gap(0, 1, 2, 3)).toBeCloseTo(0.9, 6);
    expect(o.gap(0, 1, 3, 3)).toBe(0);
    expect(o.gap(0, 1, -5, 3)).toBe(3);
  });

  it('hide a body behind a wall and not one that leans against it', () => {
    const o = around([wall]);
    expect(o.hidden(0, 1, 0, 0, 1, 5)).toBe(true);
    expect(o.hidden(0, 1, 0, 4, 1, 0)).toBe(false);
    expect(o.hidden(0, 1, 3.05, 0, 1, 6)).toBe(false);
  });

  it('count a net as hiding unless it is asked to be ignored', () => {
    const o = around([], [[0, 3, 4, 0.03, 0, 4, HIDES | NET]]);
    expect(o.hidden(0, 1, 0, 0, 1, 5)).toBe(true);
    expect(o.hidden(0, 1, 0, 0, 1, 5, false)).toBe(false);
    expect(o.free(0, 1, 0, 0, 1, 5, 0.3, 0, false)).toBe(1);
    expect(o.meshed(0, 1, 0, 0, 1, 5)).toBe(true);
    expect(o.meshed(0, 1, 0, 0, 1, -5)).toBe(false);
  });

  it('push a point out of what it is too near to', () => {
    const o = around([wall]);
    const p = { x: 0.2, y: 1, z: 2.95 };
    o.keepOff(p, 0.24);
    expect(o.gap(p.x, p.y, p.z, 3)).toBeGreaterThan(0.239);
    const q = { x: 0, y: 1, z: 1 };
    o.keepOff(q, 0.24);
    expect(q).toEqual({ x: 0, y: 1, z: 1 });
  });
});

describe('framing', () => {
  it('changes nothing where nothing is in the way', () => {
    const f = new Framing(around([]), flat);
    run(f, shot(), 2, 60, (yaw, near) => {
      expect(yaw).toBe(0);
      expect(near).toBe(1);
    });
  });

  it.each([30, 60])('starts on an open side of a wall behind the skier at %i pictures per second', (fps) => {
    const o = around([[0, 2, 3, 0.1, 0, 6, HIDES]]);
    const f = new Framing(o, flat);
    const s = shot();
    const yaw = run(f, s, 1, fps);
    expect(o.free(0, 1, 0, -Math.sin(yaw) * s.dist, 1 + s.height, Math.cos(yaw) * s.dist, 0.3)).toBe(1);
  });

  it('turns no faster than an eye follows when something comes in between, apart from cuts', () => {
    let blocked = false;
    const behind: Blockers = {
      free: (ax, _ay, az, bx, _by, bz) => (blocked && Math.abs(Math.atan2(bx - ax, bz - az)) < 0.7 ? 0.1 : 1),
      gap: (_x, _y, _z, most) => most,
    };
    const f = new Framing(behind, flat);
    run(f, shot(), 0.5);
    blocked = true;
    let last = 0;
    let cuts = 0;
    run(f, shot(), 3, 60, (yaw) => {
      if (f.cut) cuts++;
      else expect(Math.abs(yaw - last) * 60).toBeLessThan(106 * DEG);
      last = yaw;
    });
    expect(Math.abs(last)).toBeGreaterThan(0.7);
    expect(cuts).toBeLessThanOrEqual(1);
  });

  it('comes no nearer than the least distance and leaves a view that the player holds alone', () => {
    const f = new Framing(around([[0, 2, 9, 0.1, 0, 9, HIDES], [0, -2, 9, 0.1, 0, 9, HIDES]]), flat);
    const s = shot({ held: true });
    run(f, s, 2, 60, (yaw, near) => {
      expect(yaw).toBeCloseTo(0, 6);
      expect(near * Math.hypot(s.dist, s.height)).toBeGreaterThanOrEqual(NEAREST - 1e-6);
    });
  });

  it('goes back to the direction of travel once the way is free', () => {
    let blocked = true;
    const f = new Framing({ free: (ax, _ay, az, bx, _by, bz) => (blocked && Math.abs(Math.atan2(bx - ax, bz - az)) < 0.7 ? 0.1 : 1), gap: (_x, _y, _z, most) => most }, flat);
    const s = shot({ down: false, slow: false });
    expect(Math.abs(run(f, s, 2))).toBeGreaterThan(0.7);
    blocked = false;
    expect(Math.abs(run(f, s, 4))).toBeLessThan(0.02);
  });
});
