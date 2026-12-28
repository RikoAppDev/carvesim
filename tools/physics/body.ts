/* What the skier does with the body in front of the camera, from the stance of a person through the tracker to the skis. */
import { SkierSim, neutralInput } from '../../src/physics';
import { emptyPose } from '../../src/motion/solve';
import type { Stand } from '../../src/motion/figure';
import { anyRough, dice, mixArm, Player, ramp, REST, SPREAD } from '../../tests/player';
import { DT, RAD, plane } from './lab';

Object.assign(globalThis, { document: { createElement: () => ({}) } });
const f = (v: number, n = 1, w = 7) => v.toFixed(n).padStart(w);

/** A noisy player in front of the camera drives the skier; the results of the tracker arrive at their own pace. */
function drive(seed: number, slope: number, kmh: number, time: number, move: (t: number) => Partial<Stand>, stopAt = 0.83) {
  const r = dice(seed);
  const p = new Player(seed, anyRough(r)).settle();
  const sim = new SkierSim(plane({ slope }), {}), input = neutralInput(), s = sim.state;
  sim.reset(0, slope > 2 ? -1200 : -300, Math.PI, kmh / 3.6);
  input.assist = 0.7;
  input.pose = p.tracker.pose;
  const x0 = s.com.x, z0 = s.com.z;
  let t = 0, way = 0, turned = 0, h = s.heading, stopped = 0, first = 0;
  p.run(time, move, (now) => {
    p.tracker.rest = s.speed < 0.3;
    input.push = p.tracker.pose.push && s.speed < 4;
    while (t < now) {
      sim.step(DT, input);
      t += DT;
      if (!stopped) way += s.speed * DT;
      const d = Math.atan2(Math.sin(s.heading - h), Math.cos(s.heading - h));
      turned += d;
      h = s.heading;
      if (!first && Math.abs(turned) > 2 * RAD) first = t;
      if (!stopped && t > 0.2 && s.speed <= stopAt) stopped = t;
    }
  });
  return { way, turned: turned / RAD, stopped, first, moved: Math.hypot(s.com.x - x0, s.com.z - z0), mode: s.mode as string, speed: s.speed };
}
const middle = (a: number[], k = 0.5) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(k * a.length))];

console.log('1. At rest on the flat for 60 s: sway of 2 deg, weight from foot to foot 4 deg');
{
  const all = Array.from({ length: 20 }, (_, i) => drive(50 + i, 1, 0, 60, (t) => ({ lean: 2 * RAD * Math.sin(t * 1.3 + i), shift: 0.065 * Math.tanh(4 * Math.sin(t * 0.7 + i)) })));
  console.log(`   turned at most ${f(Math.max(...all.map((a) => Math.abs(a.turned))), 1, 4)} deg, moved at most ${f(Math.max(...all.map((a) => a.moved)), 2, 4)} m`);
  const on = Array.from({ length: 20 }, (_, i) => drive(80 + i, 1, 0, 3, (t) => ({ lean: 9 * RAD * ramp(t, 0.5, 0.35) })));
  console.log(`   lean of 9 deg that is meant: the skis turn ${f(middle(on.map((a) => a.first)) - 0.85, 2, 4)} s after the body has arrived, 95 %: ${f(middle(on.map((a) => a.first || 9), 0.95) - 0.85, 2, 4)} s`);
}

console.log('2. Braking with the pose alone on a groomed slope: way and time to below 3 km/h, or the speed after 15 s');
for (const slope of [8, 14, 20])
  for (const v of [30, 50])
    for (const how of ['nothing', 'key: stop', 'body: full plough', 'body: plough 2/3', 'body: plough 1/3', 'body: turned sideways', 'body: arms spread', 'body: hard lean']) {
      const sim = new SkierSim(plane({ slope }), {}), input = neutralInput();
      sim.reset(0, -1200, Math.PI, v / 3.6);
      input.assist = 0.7;
      const p = { ...emptyPose(), confidence: 0.9 };
      if (how === 'key: stop') input.brake = 1;
      if (how.startsWith('body')) input.pose = p;
      if (how === 'body: full plough') p.wedge = 1;
      if (how === 'body: plough 2/3') p.wedge = 0.67;
      if (how === 'body: plough 1/3') p.wedge = 0.34;
      if (how === 'body: turned sideways') p.stop = 1;
      if (how === 'body: arms spread') p.brake = 1;
      if (how === 'body: hard lean') p.lean = 0.7;
      const s = sim.state;
      let t = 0, way = 0;
      while (t < 15 && s.speed > 0.83 && s.mode !== 'crash') {
        sim.step(DT, input);
        way += s.speed * DT;
        t += DT;
      }
      console.log(`   ${slope} deg ${v} km/h ${how.padEnd(22)} ${s.mode === 'crash' ? 'FALL' : s.speed <= 0.83 ? `stops after ${f(way, 0, 4)} m, ${f(t, 1, 4)} s` : `still ${f(s.speed * 3.6, 0, 3)} km/h after 15 s`}`);
    }

console.log('3. The whole chain with a noisy tracker, 14 deg, 50 km/h, 30 people each: way from the moment the body has arrived');
for (const [name, move] of [
  ['full plough', (t: number) => ({ feet: 0.3 + 0.52 * ramp(t, 0, 0.35), crouch: 0.05 * ramp(t, 0, 0.35) })],
  ['turned sideways', (t: number) => ({ yaw: 1.1 * ramp(t, 0, 0.35), crouch: 0.12 * ramp(t, 0, 0.35) })],
  ...[40, 45, 50, 55].map((d) => [`turned ${d} deg`, (t: number) => ({ yaw: d * RAD * ramp(t, 0, 0.35), crouch: 0.12 * ramp(t, 0, 0.35) })]),
  ['arms spread', (t: number) => ({ left: mixArm(REST, SPREAD, ramp(t, 0, 0.35)), right: mixArm(REST, SPREAD, ramp(t, 0, 0.35)) })],
] as [string, (t: number) => Partial<Stand>][]) {
  const all = Array.from({ length: 30 }, (_, i) => drive(200 + i, 14, 50, 13, move));
  const ways = all.map((a) => (a.stopped ? a.way - 0.35 * (50 / 3.6) : 999));
  console.log(`   ${name.padEnd(16)} median ${f(middle(ways), 0, 3)} m, worst ${f(Math.max(...ways), 0, 3)} m, not stopped ${ways.filter((w) => w === 999).length}, falls ${all.filter((a) => a.mode === 'crash').length}, side ${all.filter((a) => a.turned > 0).length} right ${all.filter((a) => a.turned < 0).length} left`);
}

console.log('4. Double poling on the flat: speed after 10 s');
{
  const swing = (t: number): Partial<Stand> => {
    const u = t % 1.3, k = ramp(u, 0, 0.45) - ramp(u, 0.6, 0.35);
    const a = mixArm({ out: 0.15, front: -0.35, bend: 0.15 }, { out: 0.2, front: 1.25, bend: 1.2 }, k);
    return { left: a, right: a, pitch: 0.35 * (1 - k), crouch: 0.05 * (1 - k) };
  };
  const all = Array.from({ length: 10 }, (_, i) => drive(400 + i, 0.5, 0, 10, swing));
  console.log(`   ${f(middle(all.map((a) => a.speed)) * 3.6, 1, 4)} km/h, ${f(middle(all.map((a) => a.moved)), 0, 3)} m, turned at most ${f(Math.max(...all.map((a) => Math.abs(a.turned))), 0, 3)} deg`);
}
