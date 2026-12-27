/*
 * Pilot on the real race courses. Arguments: parts of course ids, skill=1 every=<m of the log> from=<m> to=<m>
 * fine=<s between lines inside from..to> detail=full|lite assist=0.7 stop=1 (end at the first crash)
 * hard= fresh= temp= (snow) quiet=1 (results only) short=1 (short lines) sway=<m by which the line moves from side to side,
 * as for people in the way> phase=, and numbers of the plan: scrub= braking= platform= ...
 */
import { setCourse } from '../../src/game/gates';
import { Race } from '../../src/game/race';
import { neutralInput, Pilot, raceParams, SkierSim, type PilotStyle } from '../../src/physics';
import { loadResort, parseArgs, RESORTS } from './world';

const { words, kv, num } = parseArgs(process.argv.slice(2));
const SKI = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' } as const;
const DT = 1 / 120;

for (const id of RESORTS) {
  {
    const { meta, terrain } = await loadResort(id);
    terrain.conditions = { freshDepth: num('fresh', 0), temperature: num('temp', -8), pisteHardness: num('hard', 0.9) };
    for (const course of meta.courses) {
      if (words.length && !words.some((w) => course.id.includes(w))) continue;
      const setup = setCourse(course, terrain);
      const sim = new SkierSim(terrain, { detail: kv.detail === 'lite' ? 'lite' : 'full', params: kv.plain ? { ski: SKI[course.discipline] } : raceParams(SKI[course.discipline]) });
      sim.reset(setup.start.x, setup.start.z, setup.start.heading);
      const race = new Race(setup, () => {}, 'check');
      race.add('pilot', sim.state, true);
      const pilot = new Pilot(setup.raceLine, { skill: num('skill', 1), style: (kv.style as PilotStyle) ?? 'race', width: num('width', 3), seed: 1 });
      /* Tries other numbers of the plan. */
      const own = pilot as unknown as { planOptions(s: typeof sim.state): Record<string, number> };
      const planOptions = own.planOptions.bind(pilot);
      own.planOptions = (state) => {
        const o = planOptions(state);
        for (const k of Object.keys(o)) o[k] = num(k, o[k]);
        return o;
      };
      const input = neutralInput();
      input.assist = num('assist', 0.7);
      const sway = num('sway', 0), phase = num('phase', num('skill', 1) * 100);
      const every = num('every', 0), from = num('from', 1e9), to = num('to', 1e9), fine = num('fine', 0.1);
      let next = every || Infinity, nextFine = 0, crashes = 0, missed = 0, top = 0, topAt = 0, maxG = 0, air = 0, was = 'ski';
      let offMax = 0, overMax = 0, overAt = 0, g95 = 0, frames = 0;
      let airFrom = 0, airT = 0;
      const jumps: string[] = [];
      const cpu0 = process.cpuUsage();
      while (race.phase !== 'finished' && race.phase !== 'dsq' && race.time < 400) {
        race.update(DT);
        if (!race.started) continue;
        if (sway) (pilot as unknown as { wish: number }).wish = sway * Math.sin(race.time * 0.9 + phase);
        pilot.drive(sim.state, terrain, input);
        sim.step(DT, input);
        frames++;
        const s = sim.state, d = pilot.debug;
        if (s.speed > top) {
          top = s.speed;
          topAt = d.s;
        }
        maxG = Math.max(maxG, s.g);
        if (s.g > 2) g95++;
        offMax = Math.max(offMax, Math.abs(d.offset));
        if (s.speed - d.planned > overMax) {
          overMax = s.speed - d.planned;
          overAt = d.s;
        }
        const deg = 180 / Math.PI;
        const short = () =>
          `${race.time.toFixed(2).padStart(6)} ${d.s.toFixed(0).padStart(4)} m ${(s.speed * 3.6).toFixed(0).padStart(3)}/${(d.planned * 3.6).toFixed(0).padStart(3)}  off ${d.offset.toFixed(1).padStart(5)} psi ${(d.headingError * deg).toFixed(0).padStart(3)}  st ${input.steer.toFixed(2).padStart(5)} br ${input.brake.toFixed(2)} lean ${(s.lean * deg).toFixed(0).padStart(3)}/${(sim.debug.leanRef * deg).toFixed(0).padStart(3)} acc ${(s.curvature * s.speed * s.speed).toFixed(1).padStart(5)}/${d.wanted.toFixed(1).padStart(5)} beta ${(sim.debug.slipAngle * deg).toFixed(0).padStart(3)} skid ${s.skid.toFixed(1)} g ${s.g.toFixed(1)} fb ${sim.debug.assistForce.toFixed(0)} len ${sim.debug.legLen.toFixed(2)}`;
        const line = () => kv.short ? short() + (s.mode === 'crash' ? ' ' + s.crashReason : '') :
          `${race.time.toFixed(2).padStart(7)} s ${d.s.toFixed(0).padStart(5)} m  ${(s.speed * 3.6).toFixed(0).padStart(4)} km/h plan ${(d.planned * 3.6).toFixed(0).padStart(4)}  off ${d.offset.toFixed(1).padStart(5)}  psi ${((d.headingError * 180) / Math.PI).toFixed(0).padStart(4)}  st ${input.steer.toFixed(2).padStart(5)} br ${input.brake.toFixed(2)} tk ${input.tuck.toFixed(1)}  lean ${((s.lean * 180) / Math.PI).toFixed(0).padStart(4)} edge ${((s.skis[0].edge * 180) / Math.PI).toFixed(0).padStart(4)}  g ${s.g.toFixed(2)} skid ${s.skid.toFixed(2)} acc ${(s.curvature * s.speed * s.speed).toFixed(1).padStart(6)}/${d.wanted.toFixed(1).padStart(6)} Y ${s.foreAft.toFixed(2)}/${sim.debug.yRef.toFixed(2)} len ${sim.debug.legLen.toFixed(2)} beta ${((sim.debug.slipAngle * 180) / Math.PI).toFixed(0)}/${((sim.debug.betaRef * 180) / Math.PI).toFixed(0)} tw ${sim.debug.twist.toFixed(2)} N ${s.skis[0].load.toFixed(0)} ${s.skis[1].load.toFixed(0)} ref ${((sim.debug.leanRef * 180) / Math.PI).toFixed(0)} fb ${sim.debug.assistForce.toFixed(0)} om ${sim.debug.om.toFixed(2)}/${sim.debug.omRef.toFixed(2)} yM ${sim.debug.yawSnow.toFixed(0)} cop ${sim.debug.copTrim.toFixed(2)} fp ${sim.debug.fp.toFixed(0)} ${s.mode}${s.mode === 'crash' ? ' ' + s.crashReason : ''}`;
        if (s.mode === 'air' && was !== 'air') {
          airFrom = d.s;
          airT = race.time;
        }
        if (was === 'air' && s.mode !== 'air' && race.time - airT > 0.35) jumps.push(`${airFrom.toFixed(0)} m: ${(d.s - airFrom).toFixed(0)} m, ${(race.time - airT).toFixed(2)} s`);
        air = Math.max(air, s.airTime);
        if (race.view.missed > missed) {
          missed = race.view.missed;
          if (missed <= 5 && !kv.quiet) console.log(`missed  ${line()}`);
        }
        if (d.s >= from && d.s < to && race.time >= nextFine) {
          console.log(line());
          nextFine = race.time + fine;
        } else if (d.s >= next) {
          console.log(line());
          next += every;
        }
        if (s.mode === 'crash' && was !== 'crash') {
          crashes++;
          if (!kv.quiet) console.log(`CRASH   ${line()}`);
          if (kv.stop || crashes > 6) break;
          const at = race.path.project(s.com.x, s.com.z).s;
          const p = race.path.at(at, { x: 0, z: 0, dx: 0, dz: 0 });
          sim.reset(p.x, p.z, Math.atan2(p.dx, -p.dz), 5);
        }
        was = s.mode;
      }
      const cpu = process.cpuUsage(cpu0);
      console.log(
        `${course.id}: ${race.phase} ${race.time.toFixed(2)} s, real ${course.reference?.time ?? '-'}, mean ${((course.length ?? 0) / race.time * 3.6).toFixed(0)} km/h, top ${(top * 3.6).toFixed(0)} at ${topAt.toFixed(0)} m, max ${maxG.toFixed(1)} g, ` +
          `above 2 g ${((100 * g95) / frames).toFixed(0)} %, air ${air.toFixed(2)} s [${jumps.join('; ')}], missed ${race.view.missed}, crashes ${crashes}, off max ${offMax.toFixed(1)} m, over the plan ${(overMax * 3.6).toFixed(0)} km/h at ${overAt.toFixed(0)} m, ${((cpu.user + cpu.system) / 1000 / (frames / 2)).toFixed(3)} ms CPU per 60 Hz frame`,
      );
    }
  }
}
