import type { BodyPose, ControlInput } from '../core/types';

/** A side lean that turns the walker, the same threshold as for steps on skis, rad. */
const TURN = 0.16;
/** A bend of the trunk that walks on, rad. */
const WALK = 0.35;

/** A key or the pad is in use: it comes before the body in front of the camera. */
export function byHand(c: ControlInput): boolean {
  return c.push || c.jump || Math.abs(c.steer) + c.tuck + c.brake + c.wedge > 0.1;
}

/** On foot in front of the camera: leaning turns, bending forward walks, standing upright stands. Keys come first. */
export function walkByBody(pose: BodyPose, c: ControlInput): void {
  if (!c.steer && Math.abs(pose.lean) > TURN) c.steer = Math.max(-1, Math.min(1, pose.lean / 0.35));
  if (pose.torsoPitch > WALK) c.push = true;
}
