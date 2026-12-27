import { describe, expect, it } from 'vitest';
import type { ControlInput, SkierState } from '../src/core/types';
import { neutralInput, Pilot, raceParams, SkierSim, type SkierParams } from '../src/physics';
import type { Terrain } from '../src/world/terrain';
import { plane, RAD, softPlane } from '../tools/physics/lab';

/* The slope falls to +Z: heading pi looks down the hill, larger headings are to the right of it. */
const DT = 1 / 60;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const fromFall = (s: SkierState) => wrap(s.heading - Math.PI) / RAD;

function skier(slope: number, angle: number, kmh: number, snow: Terrain = plane({ slope }), params: Partial<SkierParams> = {}): { sim: SkierSim; s: SkierState; input: ControlInput; go: (time: number) => void } {
  const sim = new SkierSim(snow, { params });
  sim.reset(200, -300, Math.PI + angle * RAD, kmh / 3.6);
  const input = neutralInput();
  input.assist = 0.7;
  return {
    sim, s: sim.state, input,
    go: (time) => {
      for (let t = 0; t < time - 1e-9; t += DT) sim.step(DT, input);
    },
  };
}

describe('hockey stop', () => {
  it('goes to the side of the steering key and ends across the hill', () => {
    for (const side of [-1, 1]) {
      const a = skier(15, 0, 45);
      a.go(0.3);
      a.input.steer = side;
      a.input.brake = 1;
      a.go(4.5);
      expect(a.s.mode).toBe('idle');
      expect(fromFall(a.s) * side).toBeGreaterThan(75);
      expect(fromFall(a.s) * side).toBeLessThan(105);
    }
  });

  it('turns uphill out of a traverse without a steering key', () => {
    for (const side of [-1, 1]) {
      const a = skier(15, side * 55, 40);
      a.go(0.3);
      a.input.brake = 1;
      a.go(7);
      expect(a.s.speed).toBeLessThan(0.1);
      expect(fromFall(a.s) * side).toBeGreaterThan(75);
    }
  });

  it('comes to rest out of a traverse without rolling on along the skis', () => {
    for (const side of [-1, 1]) {
      const a = skier(8, side * 55, 30);
      a.go(0.3);
      a.input.brake = 1;
      let slow = 0, along = 0;
      for (let t = 0; t < 9 && a.s.mode !== 'idle'; t += DT) {
        a.go(DT);
        const v = a.s.speed;
        if (v * 3.6 > 12) continue;
        slow += DT;
        along += Math.abs(a.s.vel.x * Math.sin(a.s.heading) - a.s.vel.z * Math.cos(a.s.heading)) * DT;
      }
      expect(a.s.mode).toBe('idle');
      expect(slow).toBeLessThan(3);
      expect(along).toBeLessThan(2.5);
    }
  });

  it('swings to the other side while the brake stays pressed', () => {
    const a = skier(15, 0, 60);
    a.input.brake = 1;
    a.input.steer = 1;
    a.go(1.2);
    expect(fromFall(a.s)).toBeGreaterThan(45);
    a.input.steer = -1;
    a.go(0.95);
    expect(fromFall(a.s)).toBeLessThan(-45);
    expect(a.s.mode).toBe('ski');
  });
});

describe('short turns', () => {
  it('links ten turns with a pole plant on the inside of each and keeps the speed', () => {
    const a = skier(15, 0, 27);
    let side = 1, plants = 0, wrong = 0, was = 0;
    for (let turn = 0; turn < 10; turn++) {
      a.input.steer = side;
      for (let t = 0; t < 0.8 - 1e-9; t += DT) {
        a.sim.step(DT, a.input);
        const p = a.s.polePlant[0] > a.s.polePlant[1] ? -1 : 1, v = Math.max(...a.s.polePlant);
        if (v > 0.5 && was <= 0.5) {
          plants++;
          if (p !== side) wrong++;
        }
        was = v;
      }
      side = -side;
    }
    expect(a.s.mode).toBe('ski');
    expect(plants).toBeGreaterThanOrEqual(8);
    expect(wrong).toBe(0);
    expect(a.s.speed * 3.6).toBeGreaterThan(18);
    expect(a.s.speed * 3.6).toBeLessThan(34);
  });

  it('plants the pole towards the valley only, not when a traverse is turned up the hill', () => {
    const planted = (side: number, to: number) => {
      const a = skier(22, side * 65, 22);
      a.input.steer = -to * 0.6;
      a.go(0.35);
      a.input.steer = to;
      let most = 0;
      for (let t = 0; t < 1; t += DT) {
        a.go(DT);
        most = Math.max(most, ...a.s.polePlant);
      }
      return most;
    };
    for (const side of [-1, 1]) {
      expect(planted(side, side), 'uphill').toBe(0);
      expect(planted(side, -side), 'to the valley').toBeGreaterThan(0.5);
    }
  });

  it('controls the speed on every ski, but carves between gates', () => {
    const after = (params: Partial<SkierParams>) => {
      const a = skier(15, 0, 33, plane({ slope: 15 }), params);
      for (let turn = 0; turn < 10; turn++) {
        a.input.steer = turn % 2 ? -1 : 1;
        a.go(0.8);
      }
      expect(a.s.mode).toBe('ski');
      return a.s.speed * 3.6;
    };
    for (const ski of ['allmountain', 'freeride', 'slalom', 'giant'] as const) expect(after({ ski })).toBeLessThan(45);
    expect(after(raceParams('slalom'))).toBeGreaterThan(55);
  });

  it('leans about as far to the left as to the right', () => {
    const a = skier(20, 0, 27);
    const peak = [0, 0];
    for (let turn = 0; turn < 12; turn++) {
      a.input.steer = turn % 2 ? -1 : 1;
      let lean = 0;
      for (let t = 0; t < 0.8 - 1e-9; t += DT) {
        a.go(DT);
        lean = Math.max(lean, a.s.lean * a.input.steer);
      }
      if (turn >= 8) peak[turn % 2] += lean / RAD / 2;
    }
    expect(Math.abs(peak[0] - peak[1])).toBeLessThan(9);
    expect(Math.max(...peak)).toBeLessThan(50);
  });

  it('closes the turn across the hill while the key is held', () => {
    for (const side of [-1, 1]) {
      const a = skier(12, 0, 30);
      a.input.steer = side;
      a.go(3);
      expect(a.s.speed * 3.6).toBeLessThan(15);
      expect(fromFall(a.s) * side).toBeGreaterThan(80);
      expect(fromFall(a.s) * side).toBeLessThan(135);
    }
  });
});

describe('plough', () => {
  it('stops on a gentle slope and runs straight', () => {
    const a = skier(8, 0, 25);
    a.input.wedge = 1;
    a.go(8);
    expect(a.s.speed).toBeLessThan(0.3);
    expect(Math.abs(fromFall(a.s))).toBeLessThan(5);
  });

  it('turns to the side of the key', () => {
    for (const side of [-1, 1]) {
      const a = skier(10, 0, 15);
      a.input.wedge = 0.7;
      a.input.steer = side;
      a.go(2);
      expect(fromFall(a.s) * side).toBeGreaterThan(30);
      expect(a.s.mode).toBe('ski');
    }
  });
});

describe('loose snow', () => {
  it('runs slower the deeper the skis sink', () => {
    const speed = (kind: 'powder' | 'settled') => {
      const a = skier(20, 0, 30, softPlane(20, kind));
      a.go(25);
      return a.s.speed * 3.6;
    };
    const powder = speed('powder'), piste = skier(20, 0, 30);
    piste.go(25);
    expect(powder).toBeGreaterThan(25);
    expect(powder).toBeLessThan(speed('settled'));
    expect(piste.s.speed * 3.6).toBeGreaterThan(1.8 * powder);
  });

  it('brakes a skid strongly but without a jolt and without a fall', () => {
    for (const kind of ['powder', 'settled', 'heavy'] as const) {
      const a = skier(20, 0, 50, softPlane(20, kind));
      a.go(0.3);
      a.input.steer = a.input.brake = 1;
      let peak = 0;
      for (let i = 0; i < 70; i++) {
        const v = a.s.speed;
        a.go(0.1);
        peak = Math.max(peak, (v - a.s.speed) / 0.1);
      }
      expect(a.s.mode).toBe('idle');
      expect(peak).toBeGreaterThan(5);
      expect(peak).toBeLessThan(15);
    }
  });

  it('takes the step from the piste into heavy snow', () => {
    const a = skier(15, 0, 60, softPlane(15, 'heavy', 0.3, -270));
    a.go(5);
    expect(a.s.mode).not.toBe('crash');
    const loose = a.s.speed, b = skier(15, 0, 60);
    b.go(5);
    expect(a.s.com.z).toBeGreaterThan(-270);
    expect(loose).toBeLessThan(0.8 * b.s.speed);
  });

  it('holds a skier who stands and lets him go with the poles', () => {
    const a = skier(6, 30, 0, softPlane(6, 'powder'));
    a.go(5);
    expect(a.s.mode).toBe('idle');
    const { x, z } = a.s.com;
    a.go(5);
    expect(Math.hypot(a.s.com.x - x, a.s.com.z - z)).toBeLessThan(0.02);
    a.input.push = true;
    a.go(6);
    expect(a.s.speed).toBeGreaterThan(2);
  });
});

describe('skating', () => {
  it('turns into any direction on a gentle hill and keeps the speed', () => {
    for (const slope of [0.3, 3, 7])
      for (const from of [0, 90, 180, 270]) {
        const a = skier(slope, from, 8);
        a.input.push = true;
        a.input.tuck = 1;
        a.go(0.4);
        a.input.steer = 1;
        let turned = 0;
        for (let t = 0; t < 2; t += DT) {
          const was = a.s.heading;
          a.go(DT);
          turned += wrap(a.s.heading - was) / RAD;
        }
        expect(a.s.mode).toBe('ski');
        expect(turned).toBeGreaterThan(110);
        expect(turned).toBeLessThan(210);
        expect(a.s.speed * 3.6).toBeGreaterThan(6);
      }
  });

  it('lets a glide on a nearly flat track go round the uphill side too', () => {
    for (const from of [90, 135, 180]) {
      const a = skier(2.3, from, 9);
      a.go(0.3);
      const was = a.s.heading;
      a.input.steer = 1;
      a.go(1);
      expect(wrap(a.s.heading - was) / RAD).toBeGreaterThan(35);
    }
  });
});

describe('standing and stepping', () => {
  it('takes a held key that points to the valley, and no step when the brake and the key are released together', () => {
    const a = skier(15, 0, 40);
    a.input.steer = a.input.brake = 1;
    a.go(7);
    expect(a.s.mode).toBe('idle');
    const { x, z } = a.s.com;
    for (let i = 1; i <= 12; i++) {
      a.input.steer = a.input.brake = Math.max(0, 1 - i / 10);
      a.input.brake *= 0.6;
      a.go(DT);
    }
    a.go(3);
    expect(Math.hypot(a.s.com.x - x, a.s.com.z - z)).toBeLessThan(0.06);

    const b = skier(15, 80, 0);
    b.input.steer = -1;
    b.go(1.6);
    b.input.steer = 0;
    b.go(2);
    expect(b.s.speed).toBeGreaterThan(1);
  });

  it('stands across a steep slope without creeping', () => {
    const a = skier(35, 90, 0);
    a.go(1);
    const { x, z } = a.s.skis[0].pos;
    a.go(30);
    expect(Math.hypot(a.s.skis[0].pos.x - x, a.s.skis[0].pos.z - z)).toBeLessThan(0.05);
  });

  it('slips sideways down a steep slope while the wedge key is held and stands when it is let go', () => {
    const a = skier(35, 90, 0);
    a.go(1);
    const { x, z } = a.s.com;
    a.input.wedge = 1;
    a.go(4);
    expect(a.s.speed).toBeGreaterThan(0.9);
    expect(a.s.speed).toBeLessThan(1.5);
    expect(a.s.wedge).toBeLessThan(0.05);
    expect(Math.abs(a.s.com.x - x)).toBeLessThan(0.1);
    expect(a.s.com.z - z).toBeGreaterThan(2.5);
    a.input.wedge = 0;
    a.go(1);
    const end = a.s.com.z;
    a.go(5);
    expect(a.s.mode).toBe('idle');
    expect(Math.abs(a.s.com.z - end)).toBeLessThan(0.02);
  });

  it('climbs with side steps only after the key was released', () => {
    const a = skier(20, 0, 30);
    a.input.brake = a.input.steer = 1;
    a.input.back = true;
    a.go(6);
    expect(a.s.gait.kind).toBe('none');
    a.input.brake = a.input.steer = 0;
    a.input.back = false;
    a.go(0.5);
    const y = a.s.com.y;
    let both = 0;
    a.input.brake = 1;
    a.input.back = true;
    for (let i = 0; i < 20; i++) {
      a.go(0.5);
      if (a.s.skis[0].lifted && a.s.skis[1].lifted) both++;
    }
    expect(a.s.gait.kind).toBe('side');
    expect(both).toBe(0);
    expect(a.s.com.y - y).toBeGreaterThan(0.9);
  });

  it('walks up in a herringbone, slower where it is steeper', () => {
    const speed = (slope: number) => {
      const a = skier(slope, 180, 0);
      a.go(1);
      const y = a.s.com.y;
      a.input.push = true;
      a.input.tuck = 1;
      a.go(8);
      expect(a.s.gait.kind).toBe('herringbone');
      return (a.s.com.y - y) / Math.sin(slope * RAD) / 8;
    };
    const gentle = speed(12), steep = speed(20);
    expect(gentle).toBeGreaterThan(0.4);
    expect(gentle).toBeLessThan(0.8);
    expect(steep).toBeLessThan(gentle);
  });

  it('steps round on the spot and glides off once the skis point down', () => {
    const a = skier(15, 90, 0);
    a.go(0.5);
    a.input.steer = -1;
    a.go(0.4);
    expect(a.s.gait.kind).toBe('turn');
    a.go(0.6);
    a.input.steer = 0;
    a.go(4);
    expect(Math.abs(fromFall(a.s))).toBeLessThan(80);
    expect(a.s.speed).toBeGreaterThan(2);
  });

  it('answers the first key after a start at once and glides off while the key to the valley is held', () => {
    for (const [slope, snow] of [[12], [20], [33], [33, softPlane(33, 'powder', 0.3)]] as [number, Terrain?][])
      for (const side of [-1, 1]) {
        const a = skier(slope, -side * 90, 0, snow);
        a.input.steer = side;
        a.go(0.4);
        expect(a.s.gait.kind, `${slope} degrees`).toBe('turn');
        let off = 0, most = 0;
        for (let t = 0.4; t < 3; t += DT) {
          a.go(DT);
          if (!off && a.s.gait.kind === 'none') off = t;
          most = Math.max(most, a.s.speed);
        }
        expect(off, `${slope} degrees`).toBeGreaterThan(0);
        expect(off, `${slope} degrees`).toBeLessThan(1.2);
        expect(most, `${slope} degrees`).toBeGreaterThan(slope * 0.08);
        expect(a.s.mode).not.toBe('crash');
      }
  });

  it('steps round through the fall line without gliding off while the brake is held', () => {
    const a = skier(15, 90, 0);
    a.go(0.5);
    a.input.steer = -1;
    a.input.brake = 1;
    const { x, z } = a.s.com;
    let angle = 90;
    for (let t = 0; t < 9 && angle > -80; t += DT) {
      a.go(DT);
      angle = fromFall(a.s);
    }
    expect(angle).toBeLessThan(-75);
    expect(Math.hypot(a.s.com.x - x, a.s.com.z - z)).toBeLessThan(2.5);
  });

  it('lets a pilot who starts from rest in deep snow get going', () => {
    const line: number[] = [];
    for (let d = 0; d <= 300; d += 10) line.push(200, -300 + d);
    for (const slope of [12, 22, 33])
      for (const seed of [1, 2, 3, 4]) {
        const snow = softPlane(slope, 'powder', 0.35), a = skier(slope, seed % 2 ? 90 : -90, 0, snow, { ski: 'freeride' });
        const pilot = new Pilot(line, { skill: 0.45, style: 'cruise', width: 6, seed });
        for (let t = 0; t < 40; t += DT) {
          pilot.drive(a.s, snow, a.input);
          a.go(DT);
        }
        expect(a.s.com.z, `${slope} degrees, seed ${seed}`).toBeGreaterThan(-230);
      }
  });
});
