/*
 * Leisure pilots on the real pistes: falls and why. Arguments: part of the resort id, runs=40 time=60 detail=lite assist=0.9
 * fresh=0.35 skill=.. style=.. show=1 (the last second before each fall, and how stuck pilots stand) trace=<run> (while it is slow)
 */
import { neutralInput, Pilot, SkierSim, type PilotStyle } from '../../src/physics';
import { RAD } from './lab';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const DT = 1 / 60;
const f = (v: number, n = 0, w = 5) => v.toFixed(n).padStart(w);
let seed = num('seed', 1);
const rand = () => (seed = (Math.imul(seed, 48271) + 11) & 0x7fffffff) / 0x7fffffff;

for (const id of RESORTS) {
  if (words[0] && !id.includes(words[0])) continue;
  const { meta, terrain } = await loadResort(id);
  terrain.conditions = { freshDepth: num('fresh', 0.35), temperature: num('temp', -6), pisteHardness: num('hard', 0.35) };
  const pistes = meta.pistes.filter((p) => p.groomed && p.line.length >= 40);
  const why: Record<string, number> = {};
  let falls = 0, km = 0, time = 0, still = 0, skid = 0, frames = 0;
  const N = num('runs', 40);
  for (let r = 0; r < N; r++) {
    const p = pistes[Math.floor(rand() * pistes.length)];
    const from = Math.floor(rand() * (p.line.length / 2 - 12)) * 2;
    const line = p.line.slice(from);
    const skill = kv.skill ? num('skill', 0.4) : 0.1 + 0.85 * rand();
    const style = (kv.style ?? (skill < 0.3 ? 'school' : skill < 0.65 ? 'cruise' : 'carve')) as PilotStyle;
    const pilot = new Pilot(line, { skill, style, width: p.width * 0.72, seed: r });
    const sim = new SkierSim(terrain, { detail: kv.detail === 'full' ? 'full' : 'lite' });
    sim.reset(line[0], line[1], Math.atan2(line[2] - line[0], -(line[3] - line[1])), 3 + 6 * skill);
    const input = neutralInput(), s = sim.state;
    input.assist = num('assist', 0.9);
    const log: string[] = [];
    let slow = 0;
    for (let t = 0; t < num('time', 60); t += DT) {
      pilot.drive(s, terrain, input);
      input.assist = num('assist', 0.9);
      sim.step(DT, input);
      km += (s.speed * DT) / 1000;
      time += DT;
      skid += s.skid;
      frames++;
      const g = sim.debug;
      if (kv.show) {
        log.push(`${f(t, 2, 6)} ${f(s.speed * 3.6)} km/h st ${f(input.steer, 2)} br ${f(input.brake, 2)} w ${f(input.wedge, 2)} lean ${f(s.lean / RAD)}/${f(g.leanRef / RAD, 0, 4)} edge ${f(s.skis[0].edge / RAD)}/${f(s.skis[1].edge / RAD, 0, 4)} cmd ${f(g.edgeCmd / RAD)} beta ${f(g.slipAngle / RAD)}/${f(g.betaRef / RAD, 0, 4)} slip ${f(s.skis[0].slip, 1)} ${f(s.skis[1].slip, 1)} N ${f(s.skis[0].load)} ${f(s.skis[1].load)} aF ${f(g.aF, 1)} is ${f(g.aFeet, 1)} fb ${f(g.assistForce)} len ${f(g.legLen, 2)} drift ${f(g.drift, 2)} Y ${f(s.foreAft, 2)} tw ${f(g.twist, 2)} g ${f(s.g, 2)} ${s.mode}`);
        if (log.length > 80) log.shift();
      }
      slow = s.speed < 0.4 ? slow + DT : 0;
      if (num('trace', -1) === r && slow > 0 && frames % 12 === 0) {
        const n = terrain.surface(s.com.x, s.com.z, { h: 0, nx: 0, ny: 1, nz: 0 }), fall = Math.atan2(n.nx, -n.nz);
        console.log(`${f(t, 2)} v ${f(s.speed, 2)} skis ${f(Math.atan2(Math.sin(s.heading - fall), Math.cos(s.heading - fall)) / RAD)} st ${f(input.steer, 2)} push ${input.push} ${s.mode} ${s.gait.kind} edge ${f(s.skis[0].edge / RAD)} ${f(s.skis[1].edge / RAD)} slip ${f(s.skis[0].slip, 2)} drift ${f(g.drift, 2)} om ${f(g.om, 2)} ref ${f(g.omRef, 2)} N ${f(s.skis[0].load)} ${f(s.skis[1].load)} at ${f(s.com.x, 2, 8)} ${f(s.com.z, 2, 8)} slope ${f(Math.acos(n.ny) / RAD, 1)}`);
      }
      if (slow > 10) {
        still++;
        if (kv.show) {
          const n = terrain.surface(s.com.x, s.com.z, { h: 0, nx: 0, ny: 1, nz: 0 }), sn = s.skis[0], tilt = Math.hypot(n.nx, n.nz) / n.ny;
          const off = (h: number) => f(Math.atan2(Math.sin(h - Math.atan2(n.nx, -n.nz)), Math.cos(h - Math.atan2(n.nx, -n.nz))) / RAD);
          const snow = terrain.snow(s.com.x, s.com.z, { groomed: 0, loose: 0, density: 0, hardness: 0, shear: 0, mu: 0 });
          console.log(`stuck ${p.name} run ${r} t ${f(t, 1)} slope ${f(Math.atan(tilt) / RAD, 1)} skis from the fall line ${off(s.heading)} st ${f(input.steer, 2)} br ${f(input.brake, 2)} w ${f(input.wedge, 2)} push ${input.push} ${s.mode} ${s.gait.kind} v ${f(s.speed, 2)} edge ${f(sn.edge / RAD)} loose ${f(snow.loose, 2)} groomed ${f(snow.groomed, 2)} offset ${f(pilot.debug.offset, 1)} of ${f(p.width / 2, 1)}`);
        }
        break;
      }
      if (s.mode === 'crash') {
        falls++;
        why[s.crashReason] = (why[s.crashReason] ?? 0) + 1;
        if (kv.show) {
          console.log(`--- ${id} ${p.name} run ${r} ${style} ${skill.toFixed(2)} ${s.crashReason} at ${t.toFixed(1)} s`);
          log.filter((_, i) => i % 5 === 0 || i > log.length - 3).forEach((l) => console.log(l));
        }
        break;
      }
      if (Math.hypot(s.com.x - line[line.length - 2], s.com.z - line[line.length - 1]) < 15) break;
    }
  }
  console.log(`${id}: ${N} runs, ${km.toFixed(1)} km, ${(time / 60).toFixed(0)} min, ${falls} falls ${JSON.stringify(why)}, ${still} stuck, mean ${((km / time) * 3.6e3).toFixed(0)} km/h, skid ${(skid / frames).toFixed(2)}`);
}
