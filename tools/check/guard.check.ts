/*
 * A person in the way of the carriers: somebody lies there after a fall, stands there, or comes in from the side at speed.
 * Asks for every lift whether a carrier goes through the body, how fast it still is when it touches, whether the lift runs
 * again, and where the skier stands in the end.
 * Run: pnpm check:guard   One resort: RESORT=jasna   One lift: LIFT=12   Rows: OUT=<file>
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { neutralInput } from '../../src/physics';
import { newPose } from '../../src/lifts/loop';
import { buildLifts } from './lifts';
import { readResort, resortIds } from './resort';
import { Rider } from './rider';

const DT = 1 / 60;
/** Seconds that a scene lasts at most. */
const LONG = 45;

interface Row {
  lift: string;
  type: string;
  scene: string;
  /** Frames in which the middle of the body was inside a carrier. */
  through: number;
  /** Speed of the carrier at the first touch, m/s; -1 without one. */
  touch: number;
  /** Lowest rate of the drive, seconds until the lift runs at full speed again, seconds until the skier is out of the way. */
  rate: number;
  runs: number;
  clear: number;
  /** Longest way of the body in one picture while it is not falling, metres. */
  jump: number;
  /** Where it ends. */
  busy: boolean;
}

describe.each(resortIds())('a person on the line in %s', async (id) => {
  const resort = await readResort(id);
  const built = buildLifts(resort);
  const { lifts } = built;
  const rider = new Rider(built, resort);
  const s = rider.state;
  const pose = newPose();

  /** Runs a scene that has been set up and watches it. */
  const watch = (index: number, scene: string): Row => {
    const l = lifts.lifts[index];
    const row: Row = { lift: `${index} ${l.lift.name}`, type: l.lift.type, scene, through: 0, touch: -1, rate: 1, runs: -1, clear: -1, jump: 0, busy: false };
    const real = lifts.contact.bind(lifts);
    let touched = false;
    lifts.contact = (q) => {
      const hit = real(q);
      if (hit?.kind === 'carrier') touched = true;
      return hit;
    };
    let px = s.com.x;
    let pz = s.com.z;
    for (let t = 0; t < LONG; t += DT) {
      touched = false;
      Object.assign(rider.input, neutralInput());
      rider.ski(DT);
      rider.world(DT, false);
      if (touched && row.touch < 0) row.touch = Math.abs(l.loop ? l.service.slow : l.lift.speed) * l.drive.rate;
      row.rate = Math.min(row.rate, l.drive.rate);
      if (s.mode !== 'crash') row.jump = Math.max(row.jump, Math.hypot(s.com.x - px, s.com.z - pz) - s.speed * DT);
      px = s.com.x;
      pz = s.com.z;
      if (middle(index)) row.through++;
      const busy = lifts.busy(px, pz);
      if (!busy && row.clear < 0 && s.mode !== 'crash') row.clear = t;
      if (busy) row.clear = -1;
      if (row.rate < 0.98 && l.drive.rate > 0.98 && row.runs < 0) row.runs = t;
      if (l.drive.rate < 0.9) row.runs = -1;
      if (row.clear >= 0 && t > row.clear + 1 && l.drive.rate > 0.98 && s.speed < 0.3) break;
    }
    lifts.contact = real;
    row.busy = lifts.busy(s.com.x, s.com.z);
    return row;
  };

  /** Whether the middle of the body is inside a carrier. */
  const middle = (index: number): boolean => {
    const l = lifts.lifts[index];
    if (!l.loop) return false;
    const cabin = l.lift.type === 'gondola';
    if (l.lift.type === 'drag_lift') return false;
    for (let k = 0; k < l.loop.count; k++) {
      l.loop.at(l.clock + k * l.loop.headway, pose);
      const dx = s.com.x - pose.x;
      const dz = s.com.z - pose.z;
      if (dx * dx + dz * dz > 9 || pose.y - (cabin ? 3.9 : 3) > s.com.y + 0.9) continue;
      if (Math.abs(dx * pose.hx + dz * pose.hz) < (cabin ? 0.9 : 0.15) && Math.abs(dz * pose.hx - dx * pose.hz) < (cabin ? 0.8 : 0.25 * l.lift.seats)) return true;
    }
    return false;
  };

  it('is not run over', () => {
    const rows: Row[] = [];
    for (const l of lifts.lifts) {
      if (process.env.LIFT && l.index !== Number(process.env.LIFT)) continue;
      if (!l.loop) continue;
      for (const end of ['bottom', 'top'] as const) {
        const z = l[end];
        const g = z.spec.gauge / 2;
        const side = end === 'bottom' ? 1 : -1;
        if (z.enclosed) continue;
        const at = (a: number, b: number) => ({ x: z.x + z.dx * a - z.dz * b, z: z.z + z.dz * a + z.dx * b });
        const a = end === 'bottom' ? Math.min(z.front - 1, 5) : 6;
        for (const scene of ['lies', 'stands', 'crosses'] as const)
          for (const lead of [0.2, 0.6]) {
            // The next carrier is a part of the distance between two carriers away.
            const p = at(a, side * g);
            let best = Infinity;
            let clock = l.clock;
            for (let t = 0; t < l.loop.headway; t += 0.05) {
              l.loop.at(l.clock + t, pose);
              for (let k = 0; k < l.loop.count; k += 1) {
                l.loop.at(l.clock + t + k * l.loop.headway, pose);
                const d = Math.hypot(pose.x - p.x, pose.z - p.z);
                if (d < best) {
                  best = d;
                  clock = l.clock + t;
                }
              }
            }
            l.clock = clock - lead * l.loop.headway;
            l.drive.rate = 1;
            l.guard = -1;
            const q = scene === 'crosses' ? at(a, side * (g + 7)) : p;
            const heading = scene === 'crosses' ? Math.atan2(p.x - q.x, -(p.z - q.z)) : Math.atan2(z.dx, -z.dz);
            rider.sim.reset(q.x, q.z, heading, scene === 'crosses' ? 7 : 0);
            rider.me.reset();
            rider.held = scene === 'stands';
            if (scene === 'lies') rider.sim.crash('balance');
            const row = watch(l.index, `${end} ${scene} ${lead}`);
            rows.push(row);
            if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify({ resort: id, ...row })}\n`);
          }
      }
    }
    const lies = rows.filter((r) => r.scene.includes('lies'));
    console.log(`${id}: ${rows.length} scenes; ${rows.filter((r) => r.through).length} through a body; ${lies.filter((r) => r.busy).length}/${lies.length} still on the line after lying there; ${lies.filter((r) => r.runs < 0 && r.rate < 0.98).length} lifts not running again`);
    for (const r of rows.filter((q) => q.through || (q.scene.includes('lies') && (q.busy || q.runs < 0)) || q.jump > 0.3)) console.log(`${id} ${JSON.stringify(r)}`);
    expect.soft(rows.filter((r) => r.through).length, 'carriers through a body').toBe(0);
    expect.soft(lies.filter((r) => r.busy).length, 'left on the line').toBe(0);
    expect.soft(rows.filter((r) => r.jump > 0.3).length, 'moved without a reason').toBe(0);
  }, 600000);
});
