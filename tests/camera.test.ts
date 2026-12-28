import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ControlInput } from '../src/core/types';
import { BodyTracker, faultOf } from '../src/motion';
import { emptyMeasure, emptyPose, LANDMARKS, LM_STRIDE, measure, neutralFrom, PoseSolver } from '../src/motion/solve';
import { byHand, walkByBody } from '../src/motion/walk';
import { neutralInput, SkierSim } from '../src/physics';
import { DT, plane, softPlane } from '../tools/physics/lab';

class Track extends EventTarget {
  readyState = 'live';
  stop(): void {
    this.readyState = 'ended';
  }
}

const stream = () => {
  const track = new Track();
  return { track, getTracks: () => [track], getVideoTracks: () => [track] };
};

const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  constructor() {
    workers.push(this);
  }
  postMessage(m: { type: string }): void {
    if (m.type === 'init') queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } }));
  }
}

let ask: () => Promise<ReturnType<typeof stream>>;

beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal('document', { createElement: () => ({ play: async () => {}, videoWidth: 0, videoHeight: 0, srcObject: null }) });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => ask() } });
  vi.stubGlobal('location', { href: 'http://localhost/' });
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('webcam', () => {
  it('turns off a camera which is granted only after the player has left', async () => {
    const s = stream();
    let grant!: () => void;
    ask = () => new Promise((r) => (grant = () => r(s)));
    const t = new BodyTracker();
    const started = t.start();
    t.stop();
    grant();
    await started;
    expect(s.track.readyState).toBe('ended');
    expect(t.status).toBe('off');
  });

  it('stays off when a result was still on its way', async () => {
    ask = async () => stream();
    const t = new BodyTracker();
    await t.start();
    const late = workers[0].onmessage!;
    t.stop();
    expect(workers[0].onmessage).toBeNull();
    expect(late).toBeTypeOf('function');
    expect(t.status).toBe('off');
  });

  it('reports a camera that is taken away and stops steering', async () => {
    const s = stream();
    ask = async () => s;
    const t = new BodyTracker();
    let lost = 0;
    t.onLost = () => lost++;
    await t.start();
    t.pose.confidence = 1;
    s.track.dispatchEvent(new Event('ended'));
    expect([t.status, t.error, t.pose.confidence, lost]).toEqual(['error', 'lost', 0, 1]);
  });

  it('lets a silent camera go after half a second', async () => {
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    ask = async () => stream();
    const t = new BodyTracker();
    await t.start();
    t.pose.confidence = 1;
    for (let i = 0; i < 8; i++) {
      now += 200;
      vi.advanceTimersByTime(200);
    }
    expect(t.pose.confidence).toBe(0);
    t.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('names why the camera did not start', async () => {
    for (const [name, fault] of [
      ['NotAllowedError', 'denied'],
      ['NotFoundError', 'none'],
      ['NotReadableError', 'busy'],
      ['TypeError', 'tracker'],
    ]) {
      ask = () => Promise.reject(Object.assign(new Error(), { name }));
      const t = new BodyTracker();
      await expect(t.start()).rejects.toBeTruthy();
      expect(t.error).toBe(fault);
      expect(faultOf({ name })).toBe(fault);
    }
  });
});

describe('on foot in front of the camera', () => {
  const input = () => ({ steer: 0, push: false }) as ControlInput;

  it('stands while the person stands', () => {
    const c = input();
    walkByBody(emptyPose(), c);
    expect(c).toEqual({ steer: 0, push: false });
  });

  it('turns with a clear lean and walks with a bend', () => {
    const c = input();
    walkByBody({ ...emptyPose(), turn: -0.8, torsoPitch: 0.5 }, c);
    expect(c.steer).toBeCloseTo(-0.8);
    expect(c.push).toBe(true);
  });

  it('walks when the trunk bends 30 degrees towards the camera', () => {
    // Only hips and shoulders matter: image points, visibility, then metres with z pointing away from the camera.
    const body = (bend: number) => {
      const lm = new Float32Array(LANDMARKS * LM_STRIDE);
      const set = (i: number, x: number, y: number, wy: number, wz: number) => lm.set([x, y, 0.95, 0, wy, wz], i * LM_STRIDE);
      for (const [i, x] of [[11, 0.55], [12, 0.45]]) set(i, x, 0.35, -0.5 * Math.cos(bend), -0.5 * Math.sin(bend));
      for (const [i, x] of [[23, 0.53], [24, 0.47]]) set(i, x, 0.55, 0, 0);
      for (const [i, x] of [[27, 0.53], [28, 0.47]]) set(i, x, 0.9, 0.85, 0);
      return lm;
    };
    const m = emptyMeasure();
    const solver = new PoseSolver();
    solver.neutral = neutralFrom([{ ...measure(body(0), 4 / 3, m) }]);
    for (let i = 0; i < 60; i++) solver.update(measure(body(Math.PI / 6), 4 / 3, m), 1 / 30, 0);
    const c = input();
    walkByBody(solver.pose, c);
    expect(c.push).toBe(true);
  });

  it('leaves a held key alone', () => {
    const c = { ...input(), steer: 1 };
    walkByBody({ ...emptyPose(), turn: -1 }, c);
    expect(c.steer).toBe(1);
  });
});

describe('keys and pad before the body', () => {
  it('counts every control that moves the skier', () => {
    expect(byHand(neutralInput())).toBe(false);
    for (const use of [{ steer: -1 }, { tuck: 1 }, { brake: 0.5 }, { wedge: 1 }, { jump: true }, { push: true }]) expect(byHand({ ...neutralInput(), ...use })).toBe(true);
  });

  it('ignores a stick at rest', () => {
    expect(byHand({ ...neutralInput(), steer: 0.05 })).toBe(false);
  });
});

describe('a stop with the body turned sideways', () => {
  /** The player leans into a turn for 0.8 s and then turns sideways, with a lean that fades slowly. */
  const stop = (ground: ReturnType<typeof plane>, kmh: number, lean: number, side: number) => {
    const sim = new SkierSim(ground, {}), input = neutralInput(), s = sim.state;
    const p = (input.pose = { ...emptyPose(), confidence: 1, lean });
    sim.reset(0, -1200, Math.PI, kmh / 3.6);
    input.assist = 0.7;
    let t = 0, h = s.heading, turned = 0;
    while (t < 15 && s.mode !== 'crash' && (t < 1 || s.speed > 0.83)) {
      if (t > 0.8) {
        p.lean *= 0.98;
        p.stop = side;
      }
      sim.step(DT, input);
      if (t > 0.8) turned += Math.atan2(Math.sin(s.heading - h), Math.cos(s.heading - h));
      h = s.heading;
      t += DT;
    }
    return { mode: s.mode as string, speed: s.speed, side: Math.sign(turned) };
  };

  for (const [name, ground] of [['a piste', plane({ slope: 18 })], ['settled snow', softPlane(18, 'settled')]] as const)
    it(`holds with and against the running turn on ${name}`, () => {
      const sides = new Set<number>();
      for (const kmh of [35, 54, 70])
        for (const lean of [0, 0.32, -0.32]) {
          const r = stop(ground, kmh, lean, 1), l = stop(ground, kmh, lean, -1);
          for (const a of [r, l]) {
            expect(a.mode, `${kmh} km/h, lean ${lean}`).not.toBe('crash');
            expect(a.speed).toBeLessThan(0.84);
          }
          expect(l.side).toBe(-r.side);
          sides.add(r.side);
        }
      expect(sides.size).toBe(1);
    });
});
