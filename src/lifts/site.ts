import type { Resort } from '../core/types';
import { setCourse } from '../game/gates';
import type { Terrain } from '../world/terrain';
import type { SiteCost } from './profile';

/** Keeps towers 12 m away from every race line and, where it costs little, off the groomed runs. */
export function siteCost(resort: Resort, terrain: Terrain): SiteCost {
  const CELL = 20;
  const FREE = 12.5;
  const cells = new Map<number, number[]>();
  const key = (i: number, k: number) => (i + 4096) * 8192 + k + 4096;
  for (const c of resort.meta.courses) {
    const p = setCourse(c, terrain).raceLine;
    for (let i = 0; i < p.length; i += 2) {
      const k = key(Math.floor(p[i] / CELL), Math.floor(p[i + 1] / CELL));
      const l = cells.get(k);
      if (l) l.push(p[i], p[i + 1]);
      else cells.set(k, [p[i], p[i + 1]]);
    }
  }
  return (x, z, radius) => {
    let d = Infinity;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let i = cx - 1; i <= cx + 1; i++)
      for (let k = cz - 1; k <= cz + 1; k++) {
        const l = cells.get(key(i, k));
        if (l) for (let j = 0; j < l.length; j += 2) d = Math.min(d, Math.hypot(l[j] - x, l[j + 1] - z));
      }
    const need = FREE + radius;
    const run = terrain.pisteDistance(x, z) + 1.5;
    return (d < need ? 100 + (need - d) * 10 : 0) + (run > 0 ? 1 + Math.min(12, run) * 0.2 : 0);
  };
}
