/*
 * The tightest places of every race course: radius of the line through the gates and of the course itself, and the sideways
 * acceleration a racer needs there. Arguments: parts of course ids, show=<number of places>
 */
import { Path, setCourse } from '../../src/game/gates';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, num } = parseArgs(process.argv.slice(2));
/** Speed at which an amateur comes there, m/s, and the length over which a bend is measured, m. */
const SPEED = { DH: 27, SG: 20, GS: 15, SL: 9 };
const OVER = { DH: 30, SG: 18, GS: 10, SL: 5 };

function radius(line: Path, s: number, over: number): number {
  const q = [s - over, s, s + over].map((a) => line.at(a, { x: 0, z: 0, dx: 0, dz: 0 }));
  const [a, b, c] = q;
  const area = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  return (Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(c.x - a.x, c.z - a.z)) / Math.max(1e-6, 2 * Math.abs(area));
}

for (const id of RESORTS) {
  const { meta, terrain } = await loadResort(id);
  for (const course of meta.courses) {
    if (words.length && !words.some((w) => course.id.includes(w))) continue;
    const setup = setCourse(course, terrain);
    const over = OVER[course.discipline], v = SPEED[course.discipline];
    const out: string[] = [];
    for (const [name, pts] of [['gates', setup.raceLine], ['course', setup.course.line]] as const) {
      const line = new Path(pts);
      const at: { s: number; r: number }[] = [];
      for (let s = over; s < line.length - over; s += 2) at.push({ s, r: radius(line, s, over) });
      const worst = at.filter((p, i) => at.slice(Math.max(0, i - 10), i + 11).every((q) => q.r >= p.r)).sort((a, b) => a.r - b.r).slice(0, num('show', 4));
      const all = at.map((p) => p.r).sort((a, b) => a - b);
      out.push(`${name}: ${worst.map((p) => `${p.r.toFixed(0)} m at ${p.s.toFixed(0)} (${((v * v) / p.r / 9.81).toFixed(1)} g)`).join(', ')}; 5 % below ${all[Math.floor(all.length * 0.05)].toFixed(0)} m`);
    }
    console.log(`${course.id.padEnd(16)} ${out.join('\n'.padEnd(18))}`);
  }
}
