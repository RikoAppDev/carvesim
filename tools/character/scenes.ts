/* Movements for the character lab and the tests: each scene is stepped at a fixed rate and leaves a SkierState to draw. */
import { SkierSim, neutralInput } from '../../src/physics';
import type { ControlInput, SkierState } from '../../src/core/types';
import { plane } from '../physics/lab';
import { changing, queueing, riding, stepping, walking, type GaitOpts } from './gait';

export interface SceneOpts {
  /** Degrees; positive = down the slope for skiing scenes. */
  slope?: number;
  speed?: number;
  /** Time before the first drawn frame, s. */
  lead?: number;
  seed?: number;
  half?: number;
}

export interface Scene {
  state: SkierState;
  ground: (x: number, z: number) => number;
  /** Heading along which the camera looks from behind. */
  heading: number;
  step(dt: number): void;
}

function skier(o: SceneOpts, drive: (t: number, input: ControlInput, s: SkierState) => void, assist = 0.7): Scene {
  const slope = o.slope ?? 0;
  const t = plane({ slope: Math.abs(slope), hard: 0.6 });
  const sim = new SkierSim(t, { params: { ski: 'allmountain' } });
  const input = neutralInput();
  input.assist = assist;
  const heading = slope < 0 ? 0 : Math.PI;
  sim.reset(200, -500, heading, o.speed ?? 0);
  let time = 0;
  return {
    state: sim.state,
    ground: (x, z) => t.height(x, z),
    heading,
    step(dt) {
      drive(time, input, sim.state);
      sim.step(dt, input);
      time += dt;
    },
  };
}

export const SCENES: Record<string, (o: GaitOpts) => Scene> = {
  push: (o) => skier(o, (t, c) => {
    c.push = t > 0.4;
    c.tuck = c.push ? 1 : 0;
  }),
  glide: (o) => skier(o, () => {}),
  turns: (o) => {
    let steer = 0;
    const half = o.half ?? 1.3;
    return skier(o, (t, c) => {
      const k = Math.floor((t - 0.4) / half), dir = t < 0.4 ? 0 : k % 2 ? 1 : -1;
      if (dir && steer * dir < 0) steer = 0;
      steer += Math.max(-1 / 60 / 0.16, Math.min(1 / 60 / 0.16, dir - steer));
      c.steer = steer;
    });
  },
  jump: (o) => skier(o, (t, c) => {
    c.jump = t > 0.5 && t < 1.1;
  }),
  tuck: (o) => skier(o, (t, c) => {
    c.tuck = t > 0.6 && t < 3 ? 1 : 0;
  }),
  stand: (o) => stepping('none', o),
  side: (o) => stepping('side', o),
  herringbone: (o) => stepping('herringbone', o),
  back: (o) => stepping('back', o),
  turn: (o) => stepping('turn', o),
  walk: walking,
  change: changing,
  queue: queueing,
  chair: (o) => riding('chair_lift', o),
  cabin: (o) => riding('gondola', o),
  drag: (o) => riding('drag_lift', o),
  belt: (o) => riding('magic_carpet', o),
};
