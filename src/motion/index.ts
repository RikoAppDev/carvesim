import type { BodyPose } from '../core/types';
import { emptyMeasure, LANDMARKS, LM_STRIDE, measure, neutralFrom, PoseSolver, type Neutral } from './solve';
import type { FromWorker, ToWorker } from './tracker.worker';

export type TrackerStatus = 'off' | 'loading' | 'searching' | 'tracking' | 'error';
/** Why the tracker stopped; the texts are `tr_err_<fault>`. */
export type TrackerFault = 'denied' | 'none' | 'busy' | 'lost' | 'tracker';

/** Width of the picture handed to the detector; the network itself works on 256 x 256. */
const DETECT_WIDTH = 384;
/** Without a new result for this long, the last pose no longer steers. */
const STALL_MS = 500;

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

  private readonly solver = new PoseSolver();
  private readonly m = emptyMeasure();
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private busy = false;
  private ready = false;
  private lastT = 0;
  private lastSeen = 0;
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

  get fullBody(): boolean {
    return this.m.fullBody;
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
      await this.startWorker();
      if (session !== this.session) return;
      this.status = 'searching';
      this.poll();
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
          this.receive(m.data, m.t);
        }
      };
      w.onerror = (e) => reject(new Error(e.message || 'tracker worker failed'));
      const base = new URL(import.meta.env.BASE_URL, location.href).href;
      w.postMessage({ type: 'init', base } satisfies ToWorker);
    });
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
        const h = Math.round((DETECT_WIDTH * v.videoHeight) / v.videoWidth);
        createImageBitmap(v, { resizeWidth: DETECT_WIDTH, resizeHeight: h, resizeQuality: 'low' })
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
    this.lastResult = now;
    this.latencyMs += (now - t - this.latencyMs) * 0.1;
    if (!data) {
      this.solver.lost(dt);
      if (now - this.lastSeen > 600) this.status = 'searching';
      return;
    }
    this.lastSeen = now;
    for (let i = 0; i < LANDMARKS; i++) {
      this.landmarks[i * 3] = 1 - data[i * LM_STRIDE];
      this.landmarks[i * 3 + 1] = data[i * LM_STRIDE + 1];
      this.landmarks[i * 3 + 2] = data[i * LM_STRIDE + 2];
    }
    measure(data, this.video.videoWidth / this.video.videoHeight, this.m);
    this.status = this.m.confidence > 0.4 ? 'tracking' : 'searching';
    if (this.samples && this.m.confidence > 0.5) this.samples.push({ ...this.m });
    this.solver.update(this.m, dt, this.latencyMs / 1000);
  }

  /** Records about 1.8 s of quiet standing. False when the person was not seen well enough or moved too much. */
  async calibrate(): Promise<boolean> {
    this.samples = [];
    await new Promise((r) => setTimeout(r, 1800));
    const s = this.samples;
    this.samples = null;
    if (s.length < 15) return false;
    const spread = (k: 'lean' | 'x') => Math.max(...s.map((f) => f[k])) - Math.min(...s.map((f) => f[k]));
    if (spread('lean') > 0.14 || spread('x') > 0.12) return false;
    this.solver.neutral = neutralFrom(s);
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
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.solver.pose.confidence = 0;
    this.status = 'off';
  }
}
