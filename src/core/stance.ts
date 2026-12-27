import type { SkierState } from './types';

/** Height of the centre of mass over the boots in a skiing stance, m. */
const HEIGHT = 0.9;

/**
 * Fore-aft position of the centre of mass, m, positive forward, from the line along which the snow carries the skier.
 * Whoever brakes has to stay behind the boots by the height times braking force over load, and is still centred.
 */
export function centred(s: SkierState): number {
  const { snowNormal: n, snowLateral: l, friction: r } = s.forces;
  const load = Math.hypot(n.x, n.y, n.z);
  if (load < 100) return s.foreAft;
  const a = s.skis[0].fwd, b = s.skis[1].fwd;
  const x = a.x + b.x, y = a.y + b.y, z = a.z + b.z;
  const along = ((l.x + r.x) * x + (l.y + r.y) * y + (l.z + r.z) * z) / (Math.hypot(x, y, z) || 1);
  return s.foreAft - (HEIGHT * along) / load;
}
