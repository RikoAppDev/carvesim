import type { BodyPose } from '../core/types';
import { Advisor, type Advice, type View } from './framing';
import { Hands } from './gestures';
import { FollowWatch, Probe, widenView } from './picture';
import { emptyMeasure, LANDMARKS, LM_STRIDE, measure, neutralFrom, PoseSolver, turnRound, type Measure, type Neutral } from './solve';
import { Calibrator, Centre, type StanceFault } from './stance';
import type { FromWorker, ToWorker } from './tracker.worker';

export type TrackerStatus = 'off' | 'loading' | 'searching' | 'tracking' | 'error';
/** Why the tracker stopped; the texts are `tr_err_<fault>`. */
export type TrackerFault = 'denied' | 'none' | 'busy' | 'lost' | 'tracker';
export type { Advice, StanceFault };

/** Longer side of the picture handed to the detector; the network itself works on 256 x 256. */
const DETECT_SIZE = 384;
/** Without a new result for this long, the last pose no longer steers. */
const STALL_MS = 500;
/** Without a result for this long nobody can be playing, ms. */
const LATE_MS = 3000;
/** Seeming to show the back for this long means that the tracker is wrong, s. */
const HOODED = 4;
/** Brightness and movement of the picture are looked at this often while the player finds the place, s. */
const PROBE_EVERY = 0.25;

/** Fault behind an error of `getUserMedia`; anything else went wrong in the tracking itself. */
export function faultOf(e: unknown): TrackerFault {
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'none';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'tracker';
  }
}

/** Webcam body tracking. The picture never leaves this computer: detection runs in a local worker. */
export class BodyTracker {
  readonly video: HTMLVideoElement;
  /** 33 points as x, y (0..1, mirrored for display), visibility. */
  readonly landmarks = new Float32Array(LANDMARKS * 3);
  status: TrackerStatus = 'off';
  error: TrackerFault | '' = '';
  latencyMs = 0;
  /** Called when a camera that was running goes away by itself. */
  onLost: () => void = () => {};
  /** A hand was held up for long enough. */
  onHand: (side: 'left' | 'right') => void = () => {};
  /** A neutral stance has been found. */
  onReady: () => void = () => {};
  /** Every result as it comes from the tracker, for recordings. */
  tap: ((data: Float32Array | null, t: number, aspect: number) => void) | null = null;

  /** The skier stands, so the middle may follow the player. */
  rest = false;
  readonly hands = new Hands();
  /** The raised hand means something now. */
  handsOn = false;
  /** The left hand has to stay up longer, because it ends something. */
  slowLeft = 1;
  /** Feet belong to the control. Without them the trunk alone steers. */
  whole = true;

  private readonly solver = new PoseSolver();
  private readonly m = emptyMeasure();
  private readonly calibrator = new Calibrator();
  private readonly centre = new Centre();
  private readonly advisor = new Advisor();
  private readonly probe = new Probe();
  private readonly watch = new FollowWatch();
  private readonly sight: View = { light: 128, aspect: 4 / 3, people: 1, follows: false, followed: false };
  private placing = false;
  private probeIn = 0;
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private busy = false;
  private ready = false;
  private lastT = 0;
  private lastSeen = 0;
  private lastGood = 0;
  private backFor = 0;
  /** Time since the body was last seen from the front, without a side view after it, s. */
  private frontAge = 9;
  /** The tracker mixes up front and back of this player. */
  private hooded = false;
  private lastResult = 0;
  /** Counts starts and stops, so that a start which was overtaken gives up. */
  private session = 0;
  private cancel = () => {};
  private samples: Neutral[] | null = null;
  private stopPoll = () => {};

  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
  }

  get pose(): BodyPose {
    return this.solver.pose;
  }

  get calibrated(): boolean {
    return this.solver.neutral !== null;
  }

  /** Looks for the neutral stance. */
  get seeking(): boolean {
    return this.placing;
  }

  get neutral(): Readonly<Neutral> | null {
    return this.solver.neutral;
  }

  get fullBody(): boolean {
    return this.m.fullBody;
  }

  get body(): Readonly<Measure> {
    return this.m;
  }

  get advice(): Advice {
    return this.advisor.advice;
  }

  /** How long the same advice has been standing, s. */
  get adviceFor(): number {
    return this.advisor.since;
  }

  get stance(): StanceFault | '' {
    return this.calibrator.fault;
  }

  /** Share of the quiet standing that is done, 0..1. */
  get progress(): number {
    return this.calibrator.progress;
  }

  /** Seconds since the player was last in the picture. A computer that is late with its results does not make the player leave. */
  get away(): number {
    if (this.status !== 'searching' && this.status !== 'tracking') return 0;
    const now = performance.now();
    return ((now - this.lastResult > LATE_MS ? now : this.lastResult) - this.lastGood) / 1000;
  }

  /** The player stands at the place of the calibration. */
  get here(): boolean {
    const n = this.solver.neutral, m = this.m;
    return n !== null && this.status === 'tracking' && this.away < 0.4 && Math.abs(m.trunk / n.trunk - 1) < 0.22 && m.fullBody === this.whole;
  }

  /** Somebody who leans only a little gets the same turns, 1..1.6. */
  set gain(k: number) {
    this.solver.gain = Math.max(1, Math.min(1.6, k));
  }

  get gain(): number {
    return this.solver.gain;
  }

  async start(): Promise<void> {
    if (this.status !== 'off' && this.status !== 'error') return;
    const session = ++this.session;
    this.status = 'loading';
    this.error = '';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 }, facingMode: 'user' },
        audio: false,
      });
      // The player may have left while the browser was still asking.
      if (session !== this.session) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      stream.getTracks().forEach((t) => t.addEventListener('ended', () => session === this.session && this.fail('lost')));
      this.video.srcObject = stream;
      await this.video.play();
      if (session !== this.session) return;
      await Promise.all([widenView(stream.getVideoTracks()[0], this.video, this.probe), this.startWorker()]);
      if (session !== this.session) return;
      this.status = 'searching';
      this.lastGood = performance.now();
      this.poll();
      if (this.placing) this.people(2);
    } catch (e) {
      if (session !== this.session) return;
      this.fail(faultOf(e));
      throw e;
    }
  }

  private fail(fault: TrackerFault): void {
    this.stop();
    this.status = 'error';
    this.error = fault;
    if (fault === 'lost') this.onLost();
  }

  private startWorker(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.cancel = resolve;
      const w = new Worker(new URL('./tracker.worker.ts', import.meta.url), { type: 'module' });
      this.worker = w;
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'ready') {
          this.ready = true;
          resolve();
        } else if (m.type === 'error') {
          this.busy = false;
          if (!this.ready) reject(new Error(m.message));
          else console.error(m.message);
        } else {
          this.busy = false;
          this.sight.people = m.people;
          this.receive(m.data, m.t);
        }
      };
      w.onerror = (e) => reject(new Error(e.message || 'tracker worker failed'));
      const base = new URL(import.meta.env.BASE_URL, location.href).href;
      w.postMessage({ type: 'init', base } satisfies ToWorker);
    });
  }

  private people(n: number): void {
    if (this.ready) this.worker?.postMessage({ type: 'people', n } satisfies ToWorker);
  }

  private poll(): void {
    let alive = true;
    this.lastResult = performance.now();
    const watch = setInterval(() => {
      if (performance.now() - this.lastResult < STALL_MS) return;
      this.solver.lost(0.2);
      if (this.status === 'tracking') this.status = 'searching';
    }, 200);
    this.stopPoll = () => {
      alive = false;
      clearInterval(watch);
    };
    const v = this.video;
    const grab = () => {
      if (!alive) return;
      if (!this.busy && this.worker && v.videoWidth > 0) {
        this.busy = true;
        const t = performance.now();
        const k = DETECT_SIZE / Math.max(v.videoWidth, v.videoHeight);
        createImageBitmap(v, { resizeWidth: Math.round(v.videoWidth * k), resizeHeight: Math.round(v.videoHeight * k), resizeQuality: 'low' })
          .then((bitmap) => {
            if (alive && this.worker) this.worker.postMessage({ type: 'frame', bitmap, t } satisfies ToWorker, [bitmap]);
            else bitmap.close();
          })
          .catch(() => {
            this.busy = false;
          });
      }
      next();
    };
    const next = () => {
      if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(grab);
      else setTimeout(grab, 16);
    };
    next();
  }

  private receive(data: Float32Array | null, t: number): void {
    const now = performance.now();
    const dt = Math.min(0.2, Math.max(0.005, (t - this.lastT) / 1000));
    this.lastT = t;
    this.latencyMs += (now - t - this.latencyMs) * 0.1;
    const aspect = this.video.videoWidth / this.video.videoHeight || 4 / 3;
    this.tap?.(data, t, aspect);
    this.take(data, aspect, dt, now);
  }

  /** One result of the tracker. Public so that recordings can be played through the same path. */
  take(data: Float32Array | null, aspect: number, dt: number, now: number): void {
    const m = this.m;
    this.lastResult = now;
    this.sight.aspect = aspect;
    if (data) {
      this.lastSeen = now;
      for (let i = 0; i < LANDMARKS; i++) {
        this.landmarks[i * 3] = 1 - data[i * LM_STRIDE];
        this.landmarks[i * 3 + 1] = data[i * LM_STRIDE + 1];
        this.landmarks[i * 3 + 2] = data[i * LM_STRIDE + 2];
      }
      measure(data, aspect, m);
      if (this.confused(m, dt)) {
        turnRound(data);
        measure(data, aspect, m);
      }
      if (m.confidence > 0.35 && !m.reversed) this.lastGood = now;
      this.status = m.confidence > 0.4 ? 'tracking' : 'searching';
      this.solver.wary = this.hooded;
      this.solver.update(m, dt, this.latencyMs / 1000);
    } else {
      this.solver.lost(dt);
      if (now - this.lastSeen > 600) this.status = 'searching';
    }
    if (this.placing) this.place(data ? m : null, dt);
    else if (data && this.samples && m.confidence > 0.5) this.samples.push({ ...m });
    const n = this.solver.neutral;
    if (n && data && !this.placing && m.confidence > 0.5 && !m.reversed) {
      const p = this.pose;
      const busy = p.stop !== 0 || p.brake > 0 || p.wedge > 0.3 || p.flexion > 0.3 || m.left.up > -0.2 || m.right.up > -0.2;
      this.centre.update(n, m, this.rest, busy, p.turn, dt);
    }
    const hand = this.hands.update(data ? m : null, this.handsOn, dt, this.slowLeft);
    if (hand) this.onHand(hand);
  }

  /**
   * A scarf over the mouth, a hood or dark clothes make the tracker take the front of a body for its back.
   * Whoever turns round is seen from the side on the way; a mistake jumps from the front to the back at once.
   * And who has read for some time that they should face the screen and still seems to show the back does face it.
   */
  private confused(m: Measure, dt: number): boolean {
    const back = Math.abs(m.yaw) > 1.75;
    this.frontAge += dt;
    if (!this.hooded && m.confidence > 0.5) {
      if (this.placing) this.backFor = Math.max(0, this.backFor + (m.reversed ? dt : -dt));
      this.hooded = this.backFor > HOODED || (back && this.frontAge < 0.3);
    }
    if (back) return this.hooded;
    if (Math.abs(m.yaw) < 0.6) this.frontAge = 0;
    else if (Math.abs(m.yaw) > 0.9) this.frontAge = 9;
    return false;
  }

  /** Leads the player to the place and into the neutral stance, then reports `onReady`. */
  private place(m: Measure | null, dt: number): void {
    this.probeIn -= dt;
    if (this.probeIn <= 0) {
      this.look(m, PROBE_EVERY - this.probeIn);
      this.probeIn = PROBE_EVERY;
    }
    const advice = this.advisor.update(m, this.sight, this.whole, dt);
    if (!m || advice !== 'ok') return this.calibrator.miss(dt);
    const n = this.calibrator.update(m, this.whole, dt);
    if (!n) return;
    this.adopt(n);
  }

  /** Takes a stance as the neutral one and starts to steer. */
  adopt(n: Neutral): void {
    this.solver.begin(n);
    this.centre.reset();
    this.placing = false;
    this.people(1);
    this.onReady();
  }

  private look(m: Measure | null, dt: number): void {
    const g = this.stream ? this.probe.take(this.video) : null;
    if (!g) return;
    this.sight.light = this.probe.light;
    let x0 = 0, x1 = 0, y0 = 0, y1 = 0;
    if (m && m.confidence > 0.4) {
      x0 = y0 = 1;
      for (let i = 0; i < LANDMARKS; i++) {
        const x = 1 - this.landmarks[i * 3], y = this.landmarks[i * 3 + 1];
        x0 = Math.min(x0, x - 0.05);
        x1 = Math.max(x1, x + 0.05);
        y0 = Math.min(y0, y - 0.08);
        y1 = Math.max(y1, y + 0.05);
      }
      this.watch.update(g, { x0, y0, x1, y1 }, Math.max(m.left.up, m.right.up) < -0.3 && Math.max(m.left.elbow, m.right.elbow) < -0.2, dt);
    }
    this.sight.follows = this.watch.follows;
    this.sight.followed = this.watch.followed;
  }

  /** Starts to look for the neutral stance. The old one is gone. */
  findPlace(whole = this.whole): void {
    this.whole = whole;
    this.solver.neutral = null;
    this.calibrator.reset();
    this.advisor.reset();
    this.watch.reset();
    this.probeIn = 0;
    if (!this.placing) this.people(2);
    this.placing = true;
  }

  /** Takes the way the player stands now, for those who want to press a button. False when nobody stands still in the picture. */
  async calibrate(): Promise<boolean> {
    this.placing = false;
    this.samples = [];
    await new Promise((r) => setTimeout(r, 1800));
    const s = this.samples;
    this.samples = null;
    const spread = (k: 'lean' | 'x') => Math.max(...s.map((f) => f[k])) - Math.min(...s.map((f) => f[k]));
    if (s.length < 15 || spread('lean') > 0.14 || spread('x') > 0.12) {
      this.findPlace();
      return false;
    }
    this.adopt(neutralFrom(s));
    return true;
  }

  stop(): void {
    this.session++;
    this.stopPoll();
    this.cancel();
    if (this.worker) {
      // A result still on its way must not bring the tracker back to life.
      this.worker.onmessage = this.worker.onerror = null;
      this.worker.postMessage({ type: 'close' } satisfies ToWorker);
    }
    this.worker = null;
    this.ready = false;
    this.busy = false;
    this.placing = this.hooded = false;
    this.backFor = 0;
    this.frontAge = 9;
    this.solver.neutral = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.solver.pose.confidence = 0;
    this.status = 'off';
  }
}
