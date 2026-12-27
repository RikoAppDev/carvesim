/* How long falls slide in the wild and what they slide on: node tools/physics/run.mjs slides <resort> <fresh> <contact 0|1> [places] [trace] */
import { Contact } from '../../src/game/contact';
import { Obstacles } from '../../src/game/obstacles';
import { slopeAt, standingRoom, type Site } from '../../src/game/spawns';
import { neutralInput, SkierSim } from '../../src/physics';
import { DEFAULT_SNOW, Terrain } from '../../src/world/terrain';
import { readResort } from './world';

const [id = 'verbier', fresh = '0.35', solid = '1', places = '60', trace = ''] = process.argv.slice(2);
const DT = 1 / 60;
const resort = await readResort(id);
const terrain = new Terrain(resort, { ...DEFAULT_SNOW, freshDepth: Number(fresh) });
const obstacles = new Obstacles(resort, (x, z) => terrain.height(x, z));
const site: Site = { terrain, ground: terrain, solid: (x, z, r) => obstacles.query(x, z, r) };
let seed = 7 + Math.round(Number(fresh) * 100);
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const { trees } = resort.rasters, { pistes } = resort.meta;
const snow = { groomed: 1, loose: 0, density: 0, hardness: 0, shear: 0, mu: 0 };
const rows: { t: number; way: number; slope: number; text: string }[] = [];
for (let n = 0; n < Number(places); ) {
  let x: number, z: number;
  if (n % 3 !== 2) {
    const i = Math.floor((rnd() * trees.length) / 4) * 4;
    x = trees[i] + 1.5 * (rnd() - 0.5);
    z = trees[i + 1] + 1.5 * (rnd() - 0.5);
  } else {
    const p = pistes[Math.floor(rnd() * pistes.length)], i = Math.floor((rnd() * p.line.length) / 2) * 2, a = rnd() * 2 * Math.PI, d = 20 + 300 * rnd();
    x = p.line[i] + Math.sin(a) * d;
    z = p.line[i + 1] + Math.cos(a) * d;
  }
  if (terrain.borderDistance(x, z) < 60 || terrain.pisteDistance(x, z) > -4) continue;
  n++;
  const sim = new SkierSim(terrain), s = sim.state, input = neutralInput();
  sim.room = (px, pz, h, from) => standingRoom(site, px, pz, h, from);
  sim.reset(x, z, rnd() * 6.28, 4 + 6 * rnd());
  const c = new Contact(sim, { obstacles, markers: null, height: (a, b) => terrain.height(a, b) });
  sim.crash('balance');
  let t = 0, way = 0, steep = 0, deep = 0, k = 0;
  const log: string[] = [];
  for (; s.mode === 'crash' && t < 90; t += DT, k++) {
    const a = s.com.x, b = s.com.z;
    if (solid === '1') c.advance(DT, input);
    else sim.step(DT, input);
    way += Math.hypot(s.com.x - a, s.com.z - b);
    const g = slopeAt(terrain, s.com.x, s.com.z);
    steep += g * DT;
    terrain.snow(s.com.x, s.com.z, snow);
    deep = Math.max(deep, snow.loose);
    if (k % 120 === 0) log.push(`${t.toFixed(0)} s ${s.speed.toFixed(1)} m/s ${g.toFixed(0)} deg loose ${snow.loose.toFixed(2)} dens ${snow.density.toFixed(0)} groomed ${snow.groomed.toFixed(1)} ${sim.ragdoll.phase}`);
  }
  rows.push({ t, way, slope: steep / t, text: `${x.toFixed(0)}, ${z.toFixed(0)}: ${t.toFixed(1)} s, ${way.toFixed(0)} m, mean slope ${(steep / t).toFixed(0)}, loose ${deep.toFixed(2)}, ${s.mode}${trace && t > 20 ? `\n    ${log.join('\n    ')}` : ''}` });
}
rows.sort((a, b) => b.t - a.t);
for (const r of rows.slice(0, 12)) console.log(r.text);
const over = (q: number) => rows.filter((r) => r.t > q).length;
console.log(`${id} ${fresh} m contact ${solid}: ${rows.length} falls, median ${rows[rows.length >> 1].t.toFixed(1)} s, over 12 s ${over(12)}, over 20 s ${over(20)}, over 30 s ${over(30)}, farthest ${Math.max(...rows.map((r) => r.way)).toFixed(0)} m`);
