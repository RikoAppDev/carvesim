import type { TrackerView } from '../core/ui';
import { C } from './theme';

/** MediaPipe pose indices, drawn as one figure: limbs, shoulders, hips. */
const BONES = [11, 12, 11, 23, 12, 24, 23, 24, 11, 13, 13, 15, 12, 14, 14, 16, 23, 25, 25, 27, 24, 26, 26, 28, 27, 31, 28, 32];
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

/** Mirrored video, cropped to fill, with the skeleton on top. Landmarks are already mirrored. */
export function drawTracker(ctx: CanvasRenderingContext2D, w: number, h: number, v: TrackerView, line: number): void {
  const video = v.video;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const ready = video !== null && video.readyState >= 2 && video.videoWidth > 0;
  let sw = w;
  let sh = h;
  let ox = 0;
  let oy = 0;
  if (ready) {
    const s = Math.max(w / video.videoWidth, h / video.videoHeight);
    sw = video.videoWidth * s;
    sh = video.videoHeight * s;
    ox = (w - sw) / 2;
    oy = (h - sh) / 2;
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, -ox - sw, oy, sw, sh);
    ctx.restore();
  } else {
    ctx.fillStyle = C.ink;
    ctx.fillRect(0, 0, w, h);
  }
  const p = v.landmarks;
  if (!p || p.length < 99 || v.status !== 'tracking') return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let pass = 0; pass < 2; pass++) {
    ctx.strokeStyle = pass ? C.orange : C.white;
    ctx.lineWidth = pass ? line : line * 2;
    ctx.beginPath();
    for (let i = 0; i < BONES.length; i += 2) {
      const a = BONES[i] * 3;
      const b = BONES[i + 1] * 3;
      if (p[a + 2] < 0.4 || p[b + 2] < 0.4) continue;
      ctx.moveTo(ox + p[a] * sw, oy + p[a + 1] * sh);
      ctx.lineTo(ox + p[b] * sw, oy + p[b + 1] * sh);
    }
    ctx.stroke();
  }
  ctx.fillStyle = C.white;
  for (let i = 0; i < JOINTS.length; i++) {
    const a = JOINTS[i] * 3;
    if (p[a + 2] < 0.4) continue;
    ctx.beginPath();
    ctx.arc(ox + p[a] * sw, oy + p[a + 1] * sh, line * 0.9, 0, 7);
    ctx.fill();
  }
}

export type Check = 'wait' | 'ok' | string;

export interface FrameChecks {
  body: Check;
  distance: Check;
  light: Check;
  ready: boolean;
}

/** Judges the camera frame at a few hertz; values other than wait and ok are translation keys of the remedy. */
export class FrameCheck {
  private readonly probe = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  readonly result: FrameChecks = { body: 'wait', distance: 'wait', light: 'wait', ready: false };

  constructor() {
    this.probe.width = 32;
    this.probe.height = 24;
    this.ctx = this.probe.getContext('2d', { willReadFrequently: true })!;
  }

  run(v: TrackerView): FrameChecks {
    const r = this.result;
    if (v.video && v.video.readyState >= 2 && v.video.videoWidth > 0) {
      this.ctx.drawImage(v.video, 0, 0, 32, 24);
      const d = this.ctx.getImageData(0, 0, 32, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722;
      const mean = sum / (d.length / 4);
      r.light = mean < 38 ? 'tr_light_dark' : mean > 228 ? 'tr_light_bright' : 'ok';
    } else r.light = 'wait';
    const p = v.landmarks;
    if (v.status !== 'tracking' || !p || p.length < 99) {
      r.body = 'wait';
      r.distance = 'wait';
    } else {
      const seen = (i: number): boolean => p[i * 3 + 2] > 0.5 && p[i * 3 + 1] > 0.01 && p[i * 3 + 1] < 0.995;
      r.body = seen(0) && seen(11) && seen(12) && seen(23) && seen(24) && seen(27) && seen(28) ? 'ok' : 'tr_body_bad';
      const tall = Math.max(p[27 * 3 + 1], p[28 * 3 + 1]) - p[1];
      const shoulders = Math.abs(p[11 * 3] - p[12 * 3]);
      if (r.body === 'ok') r.distance = tall < 0.45 ? 'tr_dist_far' : tall > 0.88 ? 'tr_dist_near' : 'ok';
      else r.distance = shoulders > 0.2 ? 'tr_dist_near' : 'wait';
    }
    r.ready = r.body === 'ok' && r.distance === 'ok' && r.light === 'ok';
    return r;
  }
}
