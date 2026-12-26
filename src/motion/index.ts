import type { BodyPose } from '../core/types';
import { emptyMeasure, LANDMARKS, LM_STRIDE, measure, neutralFrom, PoseSolver, type Neutral } from './solve';
import type { FromWorker, ToWorker } from './tracker.worker';

export type TrackerStatus = 'off' | 'loading' | 'searching' | 'tracking' | 'error';

/** Width of the picture handed to the detector; the network itself works on 256 x 256. */
const DETECT_WIDTH = 384;

/** Webcam body tracking. The picture never leaves this computer: detection runs in a local worker. */
export class BodyTracker {
  readonly video: HTMLVideoElement;
  /** 33 points as x, y (0..1, mirrored for display), visibility. */
  readonly landmarks = new Float32Array(LANDMARKS * 3);
  status: TrackerStatus = 'off';
  error = '';
  latencyMs = 0;

  private readonly solver = new PoseSolver();
  private readonly m = emptyMeasure();
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private busy = false;
  private ready = false;
  private lastT = 0;
  private lastSeen = 0;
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
    this.status = 'loading';
    this.error = '';
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60, min: 24 }, facingMode: 'user' },
        audio: false,
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      await this.startWorker();
      this.status = 'searching';
      this.poll();
    } catch (e) {
      const reason = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      this.stop();
      this.status = 'error';
      this.error = reason;
      throw e;
    }
  }

  private startWorker(): Promise<void> {
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL('./tracker.worker.ts', import.meta.url), { type: 'module' });
      this.worker = w;
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'ready') {
          this.ready = true;
          resolve();
        } else if (m.type === 'error') {
          this.busy = false;
          this.error = m.message;
          if (!this.ready) reject(new Error(m.message));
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
    this.stopPoll = () => {
      alive = false;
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
    this.stopPoll();
    this.worker?.postMessage({ type: 'close' } satisfies ToWorker);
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
