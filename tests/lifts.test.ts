import { describe, expect, it } from 'vitest';
import type { Lift, LiftType, TerrainSampler } from '../src/core/types';
import { cabinSpot, cabinSpots, corralFences, inCorral, makeCorral, openFrom, type Corral, type Spot } from '../src/lifts/corral';
import { Drive } from '../src/lifts/drive';
import type { StationZone } from '../src/lifts/layout';
import { Loop, newPose, Shuttle } from '../src/lifts/loop';
import { People, SKI_BACK, SKI_FRONT, SKI_HALF, type Person } from '../src/lifts/people';
import { liftSpec, solveProfile, SWITCH, unloadAt } from '../src/lifts/profile';
import { StationQueue, type Service } from '../src/lifts/queue';
import { Ride, settleTime, WINDOW } from '../src/lifts/ride';
import { FAR, FREE, leaveRamp, type Ramp } from '../src/lifts/unload';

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
    // A cabin takes no more people than find a place in it.
    const full = ((s.c.foot ? Math.min(s.c.seats, s.c.spots) : s.c.seats) * 60 * minutes) / s.c.period;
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

  it.each(['gondola', 'cable_car', 'funicular'])('everybody in a %s has a place of his own beside the aisle of the player', (type) => {
    const spots = Array.from({ length: cabinSpots(type) }, (_, i) => {
      const at = { x: 0, z: 0 };
      cabinSpot(type, i, at);
      return at;
    });
    spots.forEach((p, i) => {
      expect(Math.hypot(p.x, p.z), `place ${i}`).toBeGreaterThan(0.55);
      if (type === 'gondola') expect(Math.abs(p.x), `place ${i}`).toBeGreaterThan(0.55);
      for (const q of spots.slice(0, i)) expect(Math.hypot(p.x - q.x, p.z - q.z), `place ${i}`).toBeGreaterThan(0.4);
    });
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

describe('changing the line', () => {
  /** A player in lane `lane` behind the people of a full station, and one frame of the lift. */
  const inLine = (type: LiftType, seats: number, speed: number, lane: number, others: number, capacity?: number) => {
    const s = station(type, seats, speed, capacity);
    s.queue.fill(others);
    const me = new People(1).take(type, s.c.foot, 1)!;
    s.queue.enter(me, lane, s.queue.tail(lane), 0, 0);
    const press = (key: 'left' | 'right') => {
      s.queue.control[key] = true;
      s.step(1 / 60, (p) => p !== me && s.people.release(p));
      s.queue.control[key] = false;
    };
    const run = (seconds: number, each: () => void = () => {}) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        s.step(1 / 60, (p) => p !== me && s.people.release(p));
        each();
      }
    };
    return { ...s, me, press, run };
  };

  it('takes him straight sideways into a free place in two steps', () => {
    for (const [type, seats] of [['chair_lift', 4], ['gondola', 10]] as const) {
      const s = inLine(type, seats, type === 'gondola' ? 6 : 2.5, 2, 8);
      const at = s.queue.place(s.me, { a: 0, b: 0, ha: 0, hb: 0 });
      const { a, b } = at;
      s.press('right');
      expect(s.me.lane).toBe(1);
      let done = -1;
      let t = 0;
      let raised = 0;
      s.run(1.6, () => {
        t += 1 / 60;
        s.queue.place(s.me, at);
        if (done < 0) expect(Math.abs(at.b - b)).toBeLessThan(0.3);
        if (s.me.sidling >= 0) raised = Math.max(raised, 1);
        else if (done < 0) done = t;
      });
      expect(raised).toBe(1);
      expect(done).toBeGreaterThan(0.8);
      expect(done).toBeLessThan(1.5);
      expect(at.a - a).toBeCloseTo(s.c.between, 1);
      expect(s.op.said).toEqual([]);
    }
  });

  it('leaves him where he is when the place beside him is taken', () => {
    const s = inLine('chair_lift', 4, 2.5, 3, 15);
    const { u } = s.me;
    s.press('right');
    expect(s.op.said).toEqual(['full']);
    expect(s.me.lane).toBe(3);
    let most = -Infinity;
    let least = Infinity;
    s.run(1, () => {
      if (s.me.lane !== 3) return;
      most = Math.max(most, s.me.u);
      least = Math.min(least, s.me.u);
    });
    expect(most).toBeLessThan(u + 0.01);
    expect(least).toBeGreaterThan(u - 0.01);
  });

  it('tells him about the barriers where they stand', () => {
    for (const [type, seats] of [['chair_lift', 4], ['chair_lift', 6], ['drag_lift', 2]] as const) {
      const rails = corralFences(inLine(type, seats, 2.5, 1, 0).c);
      for (let u = 0; u < 8; u += 0.1) {
        const s = inLine(type, seats, 2.5, 1, 0);
        s.me.u = u;
        s.press('right');
        // The tips cross the middle between the lanes at this height.
        const a = (s.c.gates[0].a + s.c.gates[1].a) / 2;
        const b = s.c.gates[0].b + u - SKI_FRONT;
        const stands = rails.some((r) => Math.abs(r.a0 - a) < 0.2 && b < r.b1 - 0.06 && b + SKI_FRONT > r.b0);
        const free = rails.some((r) => Math.abs(r.a0 - a) < 0.2 && b > r.b1 - 0.04);
        if (stands) expect(s.op.said, `${type} ${u}`).toEqual(['rail']);
        if (free) expect(s.me.lane, `${type} ${u}`).toBe(0);
      }
    }
  });

  it('turns to the other lane on the way in without going back', () => {
    const got = { asked: 0, over: 0, gap: Infinity, back: 0 };
    for (const [type, seats, speed, capacity] of kinds) {
      if (type === 'magic_carpet' || (type === 'drag_lift' && seats === 1)) continue;
      for (let run = 0; run < 24; run++) {
        const s = station(type, seats, speed, capacity);
        const { queue, c } = s;
        const lanes = c.fast >= 0 ? c.fast : c.gates.length;
        queue.target = Math.round(c.room * (run % 3) * 0.45);
        queue.fill(queue.target);
        for (let k = 0; k < 60 * (run % 7); k++) s.step(1 / 60, (p) => s.people.release(p));
        const rails = corralFences(c);
        const at = { a: 0, b: 0, ha: 0, hb: 0 };
        const start = c.gates[run % lanes];
        const b0 = start.b + c.rows * c.pitch + 3 + (run % 5);
        // He comes in where nobody is.
        const taken = () => queue.lanes.some((l) => l.some((p) => {
          queue.place(p, at);
          return Math.hypot(at.a - start.a, at.b - b0) < 2.4;
        }));
        while (taken()) s.step(1 / 60, (p) => s.people.release(p));
        const me = new People(1).take(type, c.foot, 1)!;
        const ride = new Ride({
          lift: s.lift, car: { loop: s.loop, shuttle: null, clock: 0, drive: s.drive, rock: null!, rider: -1, sway: 0, held: false, hip: { x: 0, y: 0, z: 0 } }, queue, me,
          advance: (dt) => s.step(dt, (p) => p !== me && s.people.release(p)),
          ground: () => 0, floor: () => 0, world: (q, o) => Object.assign(o, { x: q.b, z: -q.a, hx: q.hb, hz: -q.ha }), seatAt: () => {},
          exit: { pts: new Float32Array([0, 0, 0, -9]), heading: 0, piste: null!, reason: '', climb: 0, price: 0 }, ramp: null, deck: 0, walk: 0, free: () => 9, makeRoom: () => {}, seatDrop: 2, stand: 0.48, platform1: 0, towers: new Float32Array(0),
          kind: type === 'drag_lift' ? 'drag' : 'hang', tStart: 0, tEnd: 100, slow: 1, say: () => {}, skipped: () => {}, release: () => {},
        }, { x: b0, z: -start.a, heading: -Math.PI / 2, speed: 2 + (run % 3) });
        let nearest = Infinity;
        let last = { ...at };
        let lane = me.lane;
        const when = 0.4 + 0.12 * run;
        let asked = false;
        for (let t = 0; t < 14 && me.hold; t += 1 / 60) {
          if (t > when && !asked) {
            asked = true;
            got.asked++;
            ride.input[(run % 2 ? me.lane + 1 < lanes : me.lane === 0) ? 'left' : 'right'] = true;
            lane = me.lane;
            nearest = Infinity;
          }
          ride.update(1 / 60);
          ride.input.left = ride.input.right = false;
          const m = ride.matrix.elements;
          Object.assign(at, { a: -m[14], b: m[12], ha: m[10], hb: -m[8] });
          if (asked) {
            nearest = Math.min(nearest, at.b);
            got.back = Math.max(got.back, at.b - nearest);
          }
          if (t > 0) for (const f of rails) expect(cross(last.a, last.b, at.a, at.b, f.a0, f.b0, f.a1, f.b1), `${type} ${seats} run ${run}: rail`).toBe(false);
          last = { ...at };
          for (const l of queue.lanes)
            for (const p of l) {
              if (p === me) continue;
              const q = queue.place(p, { a: 0, b: 0, ha: 0, hb: 0 });
              const d = Math.hypot(q.a - at.a, q.b - at.b);
              if (d < 2.6) got.gap = Math.min(got.gap, c.foot ? d - 0.5 : gapOf(q, at));
            }
        }
        expect(me.hold, `${type} ${seats} run ${run}: arrives`).toBe(false);
        if (asked && me.lane !== lane) got.over++;
      }
    }
    expect(got.over / got.asked).toBeGreaterThan(0.8);
    expect(got.back).toBeLessThan(0.5);
    expect(got.gap).toBeGreaterThan(0);
  });

  /** Wishes of players who come one after the other and change the lane now and then, in lines of a certain length. */
  const wishes = (fill: number) => {
    const sum = { asked: 0, once: 0, soon: 0, gap: Infinity, back: 0, along: 0 };
    let seed = 3;
    const random = () => {
      const f = Math.sin(seed++ * 91.17) * 43758.5453;
      return f - Math.floor(f);
    };
    for (const [type, seats, speed, capacity] of kinds) {
      if (type === 'magic_carpet' || (type === 'drag_lift' && seats === 1)) continue;
      const s = station(type, seats, speed, capacity);
      const { queue, c } = s;
      queue.target = Math.round(c.room * fill);
      queue.fill(queue.target);
      queue.control.auto = true;
      const mine = new People(1);
      let me: Person | null = null;
      let pause = 0;
      let since = -1;
      let went = false;
      let from = { a: 0, b: 0, ha: 0, hb: 0 };
      const at = { a: 0, b: 0, ha: 0, hb: 0 };
      let lane = 0;
      const [n0, dt] = [sum.asked, 1 / 30];
      for (let t = 0; t < 1500 && sum.asked - n0 < 60; t += dt) {
        if (!me) {
          me = mine.take(type, c.foot, seed)!;
          const k = queue.shortest();
          queue.enter(me, k, queue.tail(k), 0, 0);
          pause = random() * 3;
          since = -1;
        }
        if (me.stage === 'line' && since < 0 && me.sidling < 0 && (pause -= dt) < 0) {
          const step = random() < 0.5 ? -1 : 1;
          const to = me.lane + step;
          if (to >= 0 && to < c.gates.length && to !== c.fast && me.u >= openFrom(c, me.lane, to)) {
            sum.asked++;
            since = 0;
            went = false;
            lane = me.lane;
            from = { ...queue.place(me, at) };
            queue.control[step < 0 ? 'right' : 'left'] = true;
          }
          pause = 1 + random() * 5;
        }
        s.step(dt, (p) => {
          if (p !== me) s.people.release(p);
        });
        queue.control.left = queue.control.right = false;
        if (me.stage === 'line') queue.place(me, at);
        if (since >= 0) {
          since += dt;
          if (me.lane !== lane && me.sidling < 0) {
            sum.along = Math.max(sum.along, Math.abs(at.b - from.b));
            since = -1;
          } else {
            if (me.lane !== lane && !went) {
              went = true;
              if (since < 0.52) sum.once++;
              if (since <= 3.05) sum.soon++;
            }
            sum.back = Math.max(sum.back, at.b - from.b);
            if (since > 5) since = -1;
          }
        }
        for (const l of queue.lanes)
          for (const p of l)
            if (p !== me && me.stage === 'line') {
              const q = queue.place(p, { a: 0, b: 0, ha: 0, hb: 0 });
              const d = Math.hypot(q.a - at.a, q.b - at.b);
              if (d < 2.6) sum.gap = Math.min(sum.gap, c.foot ? d - 0.5 : gapOf(q, at));
            }
        if (me.stage === 'seat') {
          queue.leave();
          mine.release(me);
          me = null;
        }
      }
    }
    return sum;
  };

  it('grants most wishes in half full lines at once and in full ones within three seconds', () => {
    const half = wishes(0.5);
    const full = wishes(1);
    expect(Math.min(half.asked, full.asked)).toBeGreaterThan(600);
    expect(half.once / half.asked).toBeGreaterThan(0.8);
    expect(full.soon / full.asked).toBeGreaterThan(0.6);
    for (const w of [half, full]) {
      expect(w.gap).toBeGreaterThan(0.02);
      expect(w.back).toBeLessThan(0.3);
      expect(w.along).toBeLessThan(0.3);
    }
  });
});

describe('getting off', () => {
  const ramp = (ground: Ramp['ground'], more: Partial<Ramp> = {}): Ramp => ({ x: 0, z: 0, heading: 0, speed: 0.95, end: 2.1, ground, room: () => 3, strip: (x, z, wide = 0.45) => Math.abs(x) < 1.2 + wide && z > -7, ...more });
  // The snow falls by half a metre just behind the line.
  const falls = (_x: number, z: number) => -0.5 * Math.max(0, Math.min(1, (-z - 0.4) / 4.6));

  it('takes a skier who does nothing 15 metres down the ramp at 4 to 15 km/h', () => {
    const l = leaveRamp(ramp(falls));
    expect(l.low * 3.6).toBeGreaterThan(4);
    expect(l.high * 3.6).toBeLessThan(15);
    expect(l.run).toBeGreaterThan(FAR);
  });

  it.each([['right', 1], ['left', -1]])('follows the planned way to the %s', (_name, side) => {
    const way = Array.from({ length: 20 }, (_, i) => [side * i * 0.4, -i * 0.92]).flat();
    const l = leaveRamp(ramp(falls, { way, strip: () => false }));
    expect(l.turn * side).toBeGreaterThan(0.2);
    expect(l.turn * side).toBeLessThan(0.7);
  });

  it('keeps a metre and a half beside what stands behind the wheel', () => {
    const l = leaveRamp(ramp(falls, { room: (x, z) => Math.min(3, Math.hypot(x, z + 12) - 1.45) }));
    expect(l.room).toBeGreaterThanOrEqual(FREE);
  });

  it('turns away from ground that falls off', () => {
    // Level for eight metres to the right, a steep slope ahead.
    const l = leaveRamp(ramp((_x, z) => (z < -4 ? (z + 4) * 0.3 : 0), { strip: () => false }));
    expect(l.z).toBeGreaterThan(-6);
    expect(l.high * 3.6).toBeLessThan(15);
  });

  it('leads a skier who is helped off out of the way by the shortest way', () => {
    const l = leaveRamp(ramp(() => 0, { strip: (x, _z, wide = 0.45) => Math.abs(x) < 1.2 + wide }), true);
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
