import { describe, expect, it } from 'vitest';
import type { Lift, LiftType, TerrainSampler } from '../src/core/types';
import { corralFences, inCorral, makeCorral, type Corral, type Spot } from '../src/lifts/corral';
import { Drive } from '../src/lifts/drive';
import type { StationZone } from '../src/lifts/layout';
import { Loop, newPose, Shuttle } from '../src/lifts/loop';
import { People, SKI_BACK, SKI_FRONT, SKI_HALF, type Person } from '../src/lifts/people';
import { liftSpec, solveProfile, SWITCH, unloadAt } from '../src/lifts/profile';
import { StationQueue, type Service } from '../src/lifts/queue';
import { settleTime, WINDOW } from '../src/lifts/ride';
import { leaveRamp, type Ramp } from '../src/lifts/unload';

const metas = import.meta.glob('../public/resorts/*/meta.json', { import: 'default' });

const flat = { height: () => 0, normal: (_x: number, _z: number, o: { x: number; y: number; z: number }) => Object.assign(o, { x: 0, y: 1, z: 0 }), pisteDistance: () => -50 } as unknown as TerrainSampler;

/** The bottom station of a lift that runs north from the origin: a = -z, b = x. */
function station(type: LiftType, seats: number, speed: number, capacity?: number, L = 700) {
  const lift = { id: `${type}${seats}`, name: '', type, seats, speed, capacity, line: [0, 0, 0, -L] } as unknown as Lift;
  const spec = liftSpec(lift);
  const loop = type === 'chair_lift' || type === 'drag_lift' || type === 'gondola' ? new Loop(solveProfile(lift, flat, [])) : null;
  const shuttle = type === 'cable_car' ? new Shuttle(7.5, L - 9.5, speed, () => {}) : null;
  const zone = { x: 0, z: 0, dx: 0, dz: -1, spec, enclosed: false } as unknown as StationZone;
  const c = makeCorral(zone, loop ? loop.headway : shuttle ? shuttle.cycle : 3.6, L);
  const drive = new Drive(speed);
  const people = new People(120);
  const op = { clock: 0, said: [] as string[] };
  const service: Service = {
    get clock() {
      return op.clock;
    },
    first: loop ? loop.tBoard : shuttle ? -shuttle.dwell : 0,
    slow: loop ? loop.at(loop.tBoard, newPose()).speed : shuttle ? 0 : speed,
    stopTime: speed / 2,
    dwell: shuttle ? shuttle.dwell : 0,
  };
  const queue = new StationQueue(c, service, people, (k) => op.said.push(k), 7);
  queue.spur.len = 12;
  queue.load = 0.95;
  const T = settleTime(c.foot);
  const step = (dt: number, seated: (p: Person) => void) => {
    if (queue.late > 0) drive.slow(1 - queue.late);
    op.clock += drive.advance(dt);
    queue.step(dt, () => true);
    for (let p = queue.pick(c.foot ? 1e9 : T / 2); p; p = queue.pick(c.foot ? 1e9 : T / 2)) seated(p);
  };
  return { lift, spec, loop, c, drive, people, queue, op, step };
}

/** Corners of the ski outline of a person. */
function outline(s: Spot): [number, number][] {
  const out: [number, number][] = [];
  for (const [f, q] of [[SKI_FRONT, SKI_HALF], [SKI_FRONT, -SKI_HALF], [-SKI_BACK, -SKI_HALF], [-SKI_BACK, SKI_HALF]]) out.push([s.a + s.ha * f - s.hb * q, s.b + s.hb * f + s.ha * q]);
  return out;
}

/** Gap between two rectangles along the best separating axis; negative when they overlap. */
function gapOf(s: Spot, t: Spot): number {
  const p = outline(s);
  const q = outline(t);
  let gap = -Infinity;
  for (const [x, y] of [[s.ha, s.hb], [-s.hb, s.ha], [t.ha, t.hb], [-t.hb, t.ha]]) {
    let p0 = Infinity;
    let p1 = -Infinity;
    let q0 = Infinity;
    let q1 = -Infinity;
    for (const [a, b] of p) {
      p0 = Math.min(p0, a * x + b * y);
      p1 = Math.max(p1, a * x + b * y);
    }
    for (const [a, b] of q) {
      q0 = Math.min(q0, a * x + b * y);
      q1 = Math.max(q1, a * x + b * y);
    }
    gap = Math.max(gap, q0 - p1, p0 - q1);
  }
  return gap;
}

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) => {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  return side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) < 0 && side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) < 0;
};

interface Log {
  gap: number;
  fence: number;
  hit: number;
  boarded: number;
  pause: number;
  most: number;
  jump: number;
  slowest: number;
}

function operate(s: ReturnType<typeof station>, minutes: number, dt = 1 / 30): Log {
  const { queue, c, loop } = s;
  const fences = corralFences(c);
  const log: Log = { gap: Infinity, fence: 0, hit: 0, boarded: 0, pause: 0, most: 0, jump: 0, slowest: 1 };
  const now = new Map<Person, Spot>();
  const pose = newPose();
  queue.target = 25;
  queue.fill(c.room);
  let quiet = 0;
  for (let k = 0; k < (minutes * 60) / dt; k++) {
    quiet += dt;
    s.step(dt, (p) => {
      now.delete(p);
      s.people.release(p);
      log.boarded++;
      quiet = 0;
    });
    log.pause = Math.max(log.pause, quiet);
    log.slowest = Math.min(log.slowest, s.drive.rate);
    const all: { p: Person; at: Spot }[] = [];
    for (const l of [...queue.lanes, queue.going])
      for (const p of l) {
        const at = queue.place(p, { a: 0, b: 0, ha: 0, hb: -1 });
        const last = now.get(p);
        if (last) {
          log.jump = Math.max(log.jump, Math.hypot(at.a - last.a, at.b - last.b));
          for (const f of fences) if (cross(last.a, last.b, at.a, at.b, f.a0, f.b0, f.a1, f.b1)) log.fence++;
        }
        now.set(p, at);
        all.push({ p, at });
      }
    log.most = Math.max(log.most, queue.count);
    if (k % 5) continue;
    for (let i = 0; i < all.length; i++)
      for (let j = 0; j < i; j++) {
        const d = Math.hypot(all[i].at.a - all[j].at.a, all[i].at.b - all[j].at.b);
        if (d > 2.6) continue;
        // On foot people hold the skis in the hand and stand closer.
        log.gap = Math.min(log.gap, c.foot ? d - 0.5 : gapOf(all[i].at, all[j].at));
      }
    if (!loop || c.kind !== 'chair_lift') continue;
    for (let n = 0; n < loop.count; n++) {
      loop.at(s.op.clock + n * loop.headway, pose);
      const a = -pose.z;
      const b = pose.x;
      if (a > 14 || a < -4) continue;
      for (const { p, at } of all) {
        if (p.stage === 'go' && (((-p.arrival % loop.count) + loop.count) % loop.count) === n) continue;
        const along = (at.a - a) * -pose.hz + (at.b - b) * pose.hx;
        const over = (at.a - a) * pose.hx + (at.b - b) * pose.hz;
        if (Math.abs(along) < 0.45 && Math.abs(over) < 0.25 * c.seats + 0.3) log.hit++;
      }
    }
  }
  return log;
}

const kinds: [LiftType, number, number, number?][] = [
  ['chair_lift', 2, 2.5],
  ['chair_lift', 3, 2.5],
  ['chair_lift', 4, 2.5],
  ['chair_lift', 4, 5],
  ['chair_lift', 6, 5],
  ['chair_lift', 8, 5],
  ['chair_lift', 6, 5, 3200],
  ['drag_lift', 1, 3],
  ['drag_lift', 2, 3],
  ['magic_carpet', 1, 0.7],
  ['gondola', 8, 6],
  ['gondola', 15, 6],
  ['gondola', 24, 5.6, 2500],
];

describe('drive', () => {
  it.each([[2.5], [3], [5], [6]])('stops a lift of %s m/s with 0.5 to 1.25 m/s2 and starts again', (speed) => {
    const d = new Drive(speed);
    const dt = 1 / 60;
    d.stop(2);
    let way = 0;
    let time = 0;
    let last = 1;
    let most = 0;
    while (d.rate > 0) {
      way += d.advance(dt) * speed;
      time += dt;
      most = Math.max(most, ((last - d.rate) * speed) / dt);
      last = d.rate;
    }
    expect(most).toBeGreaterThan(0.5);
    expect(most).toBeLessThan(1.25);
    expect(speed / time).toBeGreaterThan(0.5);
    expect(way).toBeCloseTo((speed * speed) / 2, 0);
    let still = 0;
    while (d.rate === 0) {
      d.advance(dt);
      still += dt;
    }
    expect(still).toBeGreaterThan(1.9);
    for (let i = 0; i < 60 * 15; i++) d.advance(dt);
    expect(d.rate).toBe(1);
  });

  it('stops a missed chair or bar before the turning wheel', () => {
    for (const [type, seats, speed] of kinds) {
      if (type !== 'chair_lift' && type !== 'drag_lift') continue;
      const s = liftSpec({ type, seats, speed } as Lift);
      const v = s.slow;
      const share = type === 'drag_lift' ? 0.91 : 1;
      expect(v * SWITCH + (v * s.speed * share) / 2).toBeLessThan(unloadAt(s) + 0.6);
      expect(SWITCH).toBeGreaterThan(WINDOW);
    }
  });
});

describe('queue', () => {
  const check = (s: ReturnType<typeof station>, minutes: number, name: string) => {
    const log = operate(s, minutes);
    const full = (s.c.seats * 60 * minutes) / s.c.period;
    expect(log.most, `${name}: people`).toBeGreaterThanOrEqual(Math.min(20, s.c.room - 1));
    // Nobody stands on the skis of somebody else, passes a fence or meets a chair that is not his own.
    expect(log.gap, `${name}: gap`).toBeGreaterThan(0.03);
    expect(log.fence, `${name}: fences`).toBe(0);
    expect(log.hit, `${name}: chairs`).toBe(0);
    expect(log.jump, `${name}: step`).toBeLessThan(0.1);
    expect(log.pause, `${name}: jam`).toBeLessThan(2.4 * s.c.period + 1);
    // The first carriers leave empty while the line still forms.
    expect((log.boarded + 2 * s.c.seats) / full, `${name}: capacity`).toBeGreaterThan(0.9);
    expect(log.boarded / full, `${name}: capacity`).toBeLessThan(1.1);
  };

  it.each(kinds)('%s with %s seats at %s m/s runs for 30 minutes without a jam', (type, seats, speed, capacity) => {
    check(station(type, seats, speed, capacity), 30, type);
  });

  it.each(['jasna', 'wengen', 'kitzbuhel', 'verbier'])('every lift of %s serves its line', async (resort) => {
    const { lifts } = (await metas[`../public/resorts/${resort}/meta.json`]()) as { lifts: Lift[] };
    for (const l of lifts) {
      if (l.type === 'cable_car' || l.type === 'funicular') continue;
      const n = l.line.length;
      check(station(l.type, l.seats, l.speed, l.capacity, Math.hypot(l.line[n - 2] - l.line[0], l.line[n - 1] - l.line[1])), 5, l.name);
    }
  });

  it('gives the player no way through other people', () => {
    const s = station('chair_lift', 4, 2.5);
    s.queue.fill(16);
    const me = new People(1).take('chair_lift', false, 1)!;
    s.queue.enter(me, 0, s.queue.tail(0), 0, 0);
    s.queue.control.go = true;
    for (let k = 0; k < 1500 && me.stage === 'line'; k++) {
      s.step(1 / 30, (p) => s.people.release(p));
      const lane = s.queue.lanes[me.lane];
      const i = lane.indexOf(me);
      if (i > 0) expect(me.u - lane[i - 1].u).toBeGreaterThan(s.c.pitch - 0.02);
    }
    expect(me.stage).not.toBe('line');
  });

  it('puts him before people who are still on their way to the line', () => {
    const s = station('chair_lift', 4, 2.5);
    s.queue.fill(4);
    const n = s.queue.lanes[1].length;
    for (const u of [16, 19]) {
      const late = s.people.take('chair_lift', false, u)!;
      late.u = u;
      late.v = 2;
      s.queue.lanes[1].push(late);
    }
    const me = new People(1).take('chair_lift', false, 1)!;
    s.queue.enter(me, 1, s.queue.tail(1, 4), 0, 0, 4);
    expect(me.u).toBeLessThan(6);
    expect(s.queue.lanes[1].indexOf(me)).toBe(n);
    for (let k = 0; k < 300; k++) {
      s.step(1 / 30, (p) => p !== me && s.people.release(p));
      const lane = s.queue.lanes[1];
      const i = lane.indexOf(me);
      if (i >= 0 && lane[i + 1]) expect(lane[i + 1].u - me.u).toBeGreaterThan(s.c.pitch - 0.02);
    }
  });

  it('sends him back by one row when he pushes in', () => {
    const s = station('chair_lift', 4, 2.5);
    s.queue.fill(15);
    const me = new People(1).take('chair_lift', false, 1)!;
    s.queue.enter(me, 3, s.queue.tail(3), 0, 0);
    const u = me.u;
    s.queue.control.right = true;
    s.step(1 / 30, (p) => s.people.release(p));
    s.queue.control.right = false;
    expect(s.op.said).toContain('push');
    expect(me.lane).toBe(3);
    let back = 0;
    for (let k = 0; k < 120; k++) {
      s.step(1 / 30, (p) => s.people.release(p));
      back = Math.max(back, me.u - u);
    }
    expect(back).toBeCloseTo(s.c.pitch, 1);
  });

  it('lets him take the fast lane when it is open', () => {
    const s = station('chair_lift', 6, 5, undefined, 1500);
    expect(s.c.fast).toBe(6);
    s.queue.target = 25;
    s.queue.fill(s.c.room);
    const me = new People(1).take('chair_lift', false, 1)!;
    s.queue.enter(me, 5, s.queue.tail(5), 0, 0);
    const left = () => {
      s.queue.control.left = true;
      s.step(1 / 30, (p) => p !== me && s.people.release(p));
      s.queue.control.left = false;
    };
    left();
    expect(me.lane).toBe(5);
    expect(s.op.said).toContain('closed');
    s.queue.open = true;
    expect(s.queue.canPass).toBe(true);
    left();
    expect(me.lane).toBe(6);
    s.queue.control.go = true;
    let t = 0;
    for (; t < 60 && s.queue.player?.stage !== 'seat'; t += 1 / 30) s.step(1 / 30, (p) => p !== me && s.people.release(p));
    expect(t).toBeLessThan(24);
  });

  it('takes the player to a chair within 5 to 40 seconds behind a full queue of a main lift', () => {
    for (const [type, seats, speed] of kinds) {
      const s = station(type, seats, speed);
      s.queue.target = 25;
      s.queue.fill(s.c.room);
      const me = new People(1).take(type, s.c.foot, 1)!;
      const lane = s.queue.shortest();
      s.queue.enter(me, lane, s.queue.tail(lane), 0, 0);
      s.queue.control.go = true;
      let t = 0;
      let sat = false;
      for (; t < 120 && !sat; t += 1 / 30)
        s.step(1 / 30, (p) => {
          if (p === me) sat = true;
          else s.people.release(p);
        });
      expect(sat, `${type} ${seats}`).toBe(true);
      expect(t, `${type} ${seats}`).toBeGreaterThan(3);
      expect(t, `${type} ${seats}`).toBeLessThan(43);
    }
  });
});

describe('getting off', () => {
  const ramp = (ground: Ramp['ground']): Ramp => ({ x: 0, z: 0, heading: 0, out: 1, speed: 2.5, ground, room: () => 3, strip: (x, z, more = 0.45) => Math.abs(x) < 1.2 + more && z < 3 });

  it('ends at rest beside the lift on level ground', () => {
    const l = leaveRamp(ramp(() => 0));
    expect(l.rests).toBe(true);
    expect(l.run).toBeLessThan(15);
    expect(Math.abs(l.x)).toBeGreaterThan(1.6);
  });

  it('turns away from ground that falls off', () => {
    // Level for eight metres to the right, a steep slope ahead.
    const l = leaveRamp(ramp((_x, z) => (z < -4 ? (z + 4) * 0.3 : 0)));
    expect(l.rests).toBe(true);
    expect(l.z).toBeGreaterThan(-5);
  });

  it('leads a skier who is helped off out of the way by the shortest way', () => {
    const l = leaveRamp(ramp(() => 0), true);
    expect(l.rests).toBe(true);
    expect(Math.abs(l.x)).toBeGreaterThan(2);
    expect(l.run).toBeLessThan(6);
  });
});

describe('ground of the line', () => {
  it.each([['chair_lift', 4, 2.5], ['gondola', 10, 5], ['magic_carpet', 1, 0.7], ['drag_lift', 2, 2.8]] as const)('holds everybody who waits for a %s and ends in front of the line', (type, seats, speed) => {
    const { c } = station(type, seats, speed);
    // a = -z, b = x.
    const at = (lane: number, back: number) => inCorral(c, c.gates[lane].b - c.ub * back, -(c.gates[lane].a - c.ua * back));
    for (let lane = 0; lane < c.gates.length; lane++) for (let row = 0; row < c.rows; row++) expect(at(lane, row * c.pitch)).toBe(true);
    expect(at(0, c.rows * c.pitch + 9)).toBe(false);
    expect(at(0, -6)).toBe(false);
  });
});
