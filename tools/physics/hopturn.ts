/* Taps and presses of the jump key in turns: height of the outer and the inner ski, flight and falls, by speed and steering. */
import { SkierSim, neutralInput } from '../../src/physics';
import { plane } from './lab';

const FRAME = 1 / 60;
console.log('ski        slope km/h steer | press: outer / inner ski cm, falls of 12 (falls of the same turn without a jump)');
for (const ski of ['allmountain', 'slalom', 'giant'] as const) {
  for (const [slope, speed, steer] of [[8, 6, 0.6], [12, 12, 0.6], [18, 16, 0.6], [18, 16, 1], [22, 22, 0.5]] as const) {
    const cells: string[] = [];
    for (const frames of [0, 3, 15, 40]) {
      let outer = 0;
      let inner = 0;
      let falls = 0;
      for (let k = 0; k < 12; k++) {
        const sim = new SkierSim(plane({ slope }), { params: { ski } });
        const input = neutralInput();
        input.assist = 0.7;
        const s = sim.state;
        sim.reset(0, -300, Math.PI, speed);
        for (let i = 0; i < 30; i++) sim.step(FRAME, input);
        input.steer = k % 2 ? steer : -steer;
        for (let i = 0; i < 24 + k * 4; i++) sim.step(FRAME, input);
        let a = 0;
        let b = 0;
        for (let f = 0; f < frames + 90; f++) {
          input.jump = f < frames;
          sim.step(FRAME, input);
          if (s.mode === 'crash') {
            falls++;
            break;
          }
          const h = s.skis.map((q) => q.pos.y - sim.terrain.height(q.pos.x, q.pos.z));
          a = Math.max(a, Math.max(h[0], h[1]));
          b = Math.max(b, Math.min(h[0], h[1]));
        }
        outer += a / 12;
        inner += b / 12;
      }
      cells.push(frames ? `${Math.round(frames * FRAME * 1000)} ms: ${(outer * 100).toFixed(0)} / ${(inner * 100).toFixed(0)} cm ${falls}` : `none: ${falls}`);
    }
    console.log(ski.padEnd(12), String(slope).padStart(3), String(Math.round(speed * 3.6)).padStart(4), String(steer).padStart(4), '|', cells.join('  |  '));
  }
}
