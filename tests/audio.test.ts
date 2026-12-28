import { describe, expect, it } from 'vitest';
import { SkierEvents, type Cue } from '../src/audio/events';
import type { LiftStance, SkierState } from '../src/core/types';

const DT = 1 / 60;

function skier(): SkierState {
  const ski = () => ({ lifted: false });
  return {
    mode: 'ski',
    com: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    speed: 0,
    carry: 0,
    polePlant: [0, 0],
    skis: [ski(), ski()],
  } as unknown as SkierState;
}

function listen() {
  const s = skier();
  const ev = new SkierEvents();
  const heard: Cue[] = [];
  const forces: number[] = [];
  const step = (n = 1) => {
    for (let i = 0; i < n; i++)
      ev.update(s, DT, (c, f) => {
        heard.push(c);
        forces.push(f);
      });
  };
  ev.reset(s);
  return { s, ev, heard, forces, step };
}

describe('SkierEvents', () => {
  it('is silent while nothing happens', () => {
    const { heard, step } = listen();
    step(120);
    expect(heard).toEqual([]);
  });

  it('lands louder from a faster drop and only once', () => {
    const force = (vy: number) => {
      const { s, heard, forces, step } = listen();
      s.mode = 'air';
      s.vel.y = -vy;
      step(10);
      s.mode = 'ski';
      s.vel.y = 0;
      step(10);
      expect(heard).toEqual(['land']);
      return forces[0];
    };
    expect(force(3)).toBeLessThan(force(7));
  });

  it('forgets a drop that did not end on the skis', () => {
    const { s, heard, step } = listen();
    s.mode = 'air';
    s.vel.y = -8;
    step(5);
    s.mode = 'crash';
    step(30);
    s.mode = 'air';
    s.vel.y = 0;
    step(5);
    s.mode = 'ski';
    step(5);
    expect(heard).not.toContain('land');
  });

  it('hears a ski when it is set down, not when it is lifted', () => {
    const { s, heard, step } = listen();
    s.skis[0].lifted = true;
    step(5);
    expect(heard).toEqual([]);
    s.skis[0].lifted = false;
    step(5);
    expect(heard).toEqual(['skistep']);
  });

  it('hears both bindings and the skis when they come off and go on', () => {
    const { s, heard, step } = listen();
    s.mode = 'walk';
    for (let t = 0; t <= 1.0001; t += DT / 2.6) {
      s.carry = Math.min(1, t);
      step();
    }
    s.carry = 1;
    step();
    expect(heard).toEqual(['release', 'release', 'clatter']);
    heard.length = 0;
    for (let t = 0; t <= 1.0001; t += DT / 2.8) {
      s.carry = Math.max(0, 1 - t);
      step();
    }
    expect(heard).toEqual(['clatter', 'latch', 'latch']);
  });

  it('knocks when the snow stops a falling body, not while it only carries it', () => {
    const { s, heard, step } = listen();
    s.mode = 'crash';
    step(30);
    expect(heard).toEqual([]);
    s.vel.x = 1.4;
    step();
    expect(heard).toEqual(['tumble']);
    s.vel.x = 0;
    step();
    expect(heard).toEqual(['tumble']);
  });

  it('follows a chair lift from the gate to the ramp', () => {
    const { s, heard, step } = listen();
    const l = { kind: 'chair_lift', phase: 'queue', sit: 0, bar: 0 } as LiftStance;
    s.mode = 'lift';
    s.lift = l;
    s.speed = 1;
    step(60);
    expect(heard).toEqual(['shuffle']);
    heard.length = 0;
    s.speed = 0;
    step(5);
    l.phase = 'board';
    step(5);
    l.phase = 'ride';
    for (l.sit = 0; l.sit < 1; l.sit += 0.05) step();
    for (l.bar = 0; l.bar < 1; l.bar += 0.05) step();
    for (l.bar = 1; l.bar > 0; l.bar -= 0.05) step();
    l.phase = 'exit';
    step(5);
    expect(heard).toEqual(['turnstile', 'seat', 'bar', 'bar', 'ramp']);
  });

  it('says nothing about a jump to another place', () => {
    const { s, heard, step } = listen();
    s.mode = 'air';
    s.vel.y = -9;
    step(3);
    s.com.x = 500;
    s.mode = 'ski';
    s.vel.y = 0;
    s.skis[0].lifted = true;
    step(3);
    expect(heard).toEqual([]);
  });
});
