import type { ControlInput } from '../core/types';

export function neutralInput(): ControlInput {
  return {
    steer: 0,
    brake: 0,
    wedge: 0,
    tuck: 0,
    jump: false,
    push: false,
    back: false,
    airYaw: 0,
    airPitch: 0,
    assist: 0.7,
    pose: null,
  };
}
