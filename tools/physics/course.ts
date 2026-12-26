/* Shape of the real race lines and the planned speeds. Arguments: course name part, key=value for the plan, every=<m>. */
import { readFileSync, existsSync } from 'node:fs';
import { decodeResort, RESORT_FILES } from '../../src/world/codec';
import { Terrain } from '../../src/world/terrain';
import { setCourse } from '../../src/game/gates';
import { LinePlan } from '../../src/physics/plan';

const root = (globalThis as unknown as { PROJECT_ROOT: string }).PROJECT_ROOT;
const args = process.argv.slice(2);
const only = args.find((a) => !a.includes('=')) ?? '';
const kv = Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => a.split('='))) as Record<string, string>;
const every = Number(kv.every ?? 0);

for (const id of ['wengen', 'kitzbuhel', 'verbier', 'stmoritz', 'jasna']) {
  const dir = `${root}/public/resorts/${id}/`;
  if (!existsSync(`${dir}core.bin`)) continue;
  const meta = JSON.parse(readFileSync(`${dir}meta.json`, 'utf8'));
  const files = Object.fromEntries(
    RESORT_FILES.map((f) => {
      const b = readFileSync(dir + f);
      return [f, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)];
    }),
  ) as Parameters<typeof decodeResort>[1];
  const r = await decodeResort(meta, files);
  const t = new Terrain(r);
  t.conditions = { freshDepth: 0, temperature: -8, pisteHardness: 0.9 };
  for (const c of meta.courses) {
    if (!c.id.includes(only)) continue;
    const setup = setCourse(c, t);
    const rho = 1.29 * Math.exp(-(meta.baseAltitude + t.height(setup.start.x, setup.start.z)) / 8400);
    const t0 = performance.now();
    const p = new LinePlan(setup.raceLine, t, {
      platform: Number(kv.platform ?? 1.5), jerk: Number(kv.jerk ?? 45), slack: Number(kv.slack ?? 1.5), cut: Number(kv.cut ?? 0.2),
      braking: Number(kv.braking ?? 0.3), scrub: 0.06, wind: (rho * 0.55) / (2 * 94), top: 45, drag: (rho * Number(kv.cda ?? 0.185)) / (2 * 94), mu: 0.028, start: 3,
    });
    const ms = performance.now() - t0;
    let kmax = 0, top = 0, drop = t.height(p.x[0], p.z[0]) - t.height(p.x[p.n - 1], p.z[p.n - 1]);
    for (let i = 0; i < p.n; i++) {
      kmax = Math.max(kmax, Math.abs(p.k[i]));
      top = Math.max(top, p.v[i]);
    }
    console.log(
      `${c.id} ${c.discipline}: ${(p.n * p.ds).toFixed(0)} m, drop ${drop.toFixed(0)} m, altitude ${(meta.baseAltitude + t.height(p.x[0], p.z[0])).toFixed(0)}, ${setup.gates.length} gates, ` +
        `min R ${(1 / kmax).toFixed(1)} m, plan ${p.time().toFixed(1)} s, top ${(top * 3.6).toFixed(0)} km/h, real ${c.reference?.time ?? '?'} s, rho ${rho.toFixed(3)}, ${ms.toFixed(0)} ms`,
    );
    if (every > 0) {
      let row = '';
      const step = Math.round(every / p.ds);
      for (let i = 0; i < p.n; i += step) {
        let kk = 0, lim = 99, g = 0, b = 0;
        for (let j = i; j < Math.min(p.n, i + step); j++) {
          if (Math.abs(p.k[j]) > Math.abs(kk)) kk = p.k[j];
          lim = Math.min(lim, p.limit[j]);
          g += p.grade[j] / step;
          if (p.bend[j] < b) b = p.bend[j];
        }
        row += `  ${(i * p.ds).toFixed(0).padStart(5)} m  slope ${((-Math.atan(g) * 180) / Math.PI).toFixed(0).padStart(3)}  R ${(1 / kk).toFixed(0).padStart(6)}  crest R ${(b ? 1 / b : 0).toFixed(0).padStart(6)}  limit ${(lim * 3.6).toFixed(0).padStart(4)}  plan ${(p.v[i] * 3.6).toFixed(0).padStart(4)}\n`;
      }
      console.log(row);
    }
  }
}
