/*
 * Whether the course as it is drawn leads through the gates: the middle of the painted lane and the line of the small map
 * against the poles. Argument: parts of course ids
 */
import { paintedLane, setCourse, Path } from '../../src/game/gates';
import { loadResort, parseArgs, RESORTS } from './world';

const { words } = parseArgs(process.argv.slice(2));
for (const id of RESORTS) {
  const { meta, terrain } = await loadResort(id);
  for (const course of meta.courses) {
    if (words.length && !words.some((w) => course.id.includes(w))) continue;
    const setup = setCourse(course, terrain);
    const line = new Path(setup.raceLine);
    let through = 0, raced = 0, off = 0, narrow = Infinity;
    const [left, right] = paintedLane(setup);
    const middle = new Path(left.map((v, i) => (v + right[i]) / 2));
    const p = { x: 0, z: 0, dx: 0, dz: 0 };
    for (const g of setup.gates) {
      const ux = g.outer.x - g.inner.x, uz = g.outer.z - g.inner.z, l = Math.hypot(ux, uz);
      const share = (x: number, z: number) => ((x - g.inner.x) * ux + (z - g.inner.z) * uz) / (l * l);
      middle.at(middle.project((g.inner.x + g.outer.x) / 2, (g.inner.z + g.outer.z) / 2).s, p);
      const u = share(p.x, p.z);
      if (u > 0 && u < 1) through++;
      off += Math.max(0, -u * l);
      line.at(line.project(g.inner.x, g.inner.z).s, p);
      const r = share(p.x, p.z);
      if (r > 0 && r < 1) raced++;
      narrow = Math.min(narrow, r * l, (1 - r) * l);
    }
    console.log(`${course.id.padEnd(16)} ${course.discipline} gates ${setup.gates.length}: the painted lane leads through ${through}, on average ${(off / setup.gates.length).toFixed(1)} m beside the turning pole; the line of the small map through ${raced}, nearest pole ${narrow.toFixed(1)} m`);
  }
}
