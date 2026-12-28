import type { LiftTouch } from '../lifts';
import type { Contact } from './contact';

/** Speed across the contact with somebody in a queue above which nobody stays on their feet, m/s. */
const FALL_QUEUE = 2.5;
/** The same for the edge of a carrier: up to a brisk walk it pushes a skier along on the skis. */
const FALL_CARRIER = 1.3;

/**
 * Lets a carrier or somebody in a queue act on a skier on the snow. Returns the speed across the contact, m/s; the skier
 * lies in the snow afterwards when it was too much. Somebody who lies there already is pushed along.
 */
export function meetLift(me: Contact, hit: LiftTouch, hard: boolean): number {
  const { sim } = me;
  const s = sim.state;
  if (s.mode === 'crash') {
    if (hit.kind === 'carrier') me.press(hit);
    return 0;
  }
  const into = (hit.vx - s.vel.x) * hit.nx + (hit.vz - s.vel.z) * hit.nz;
  if (into > (hit.kind === 'carrier' ? FALL_CARRIER : FALL_QUEUE)) sim.crash(hit.kind === 'carrier' && !hard ? 'balance' : 'collision', hit);
  else {
    const k = 6000 * hit.depth + Math.max(0, into) * 700;
    sim.applyForce(hit.nx * k, 0, hit.nz * k);
  }
  return into;
}
