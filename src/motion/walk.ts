import type { BodyPose, ControlInput } from '../core/types';

/** A bend of the trunk that walks on, rad. */
const WALK = 0.35;

/** A key or the pad is in use: it comes before the body in front of the camera. */
export function byHand(c: ControlInput): boolean {
  return c.push || c.jump || Math.abs(c.steer) + c.tuck + c.brake + c.wedge > 0.1;
}

/** On foot in front of the camera: leaning turns, bending forward walks, standing upright stands. Keys come first. */
export function walkByBody(pose: BodyPose, c: ControlInput): void {
  if (!c.steer) c.steer = pose.turn;
  if (pose.torsoPitch > WALK) c.push = true;
}
