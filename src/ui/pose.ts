import type { TrackerView } from '../core/ui';
import { C } from './theme';

/** MediaPipe pose indices, drawn as one figure: limbs, shoulders, hips. */
const BONES = [11, 12, 11, 23, 12, 24, 23, 24, 11, 13, 13, 15, 12, 14, 14, 16, 23, 25, 25, 27, 24, 26, 26, 28, 27, 31, 28, 32];
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

/** Mirrored video, cropped to fill, with the skeleton on top, or only a drawn skier. Landmarks are already mirrored. */
export function drawTracker(ctx: CanvasRenderingContext2D, w: number, h: number, v: TrackerView, line: number, figure: boolean): void {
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
  }
  if (ready && !figure) {
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, -ox - sw, oy, sw, sh);
    ctx.restore();
  } else {
    ctx.fillStyle = figure ? C.blue : C.ink;
    ctx.fillRect(0, 0, w, h);
  }
  const p = v.landmarks;
  if (!p || p.length < 99 || v.status !== 'tracking') return;
  if (figure) {
    drawFigure(ctx, p, ox, oy, sw, sh);
    return;
  }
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

/** A skier in the manner of a piste sign: one silhouette, arms set off from the trunk by a gap in the ground colour. */
function drawFigure(ctx: CanvasRenderingContext2D, p: Float32Array, ox: number, oy: number, sw: number, sh: number): void {
  const X = (i: number): number => ox + p[i * 3] * sw;
  const Y = (i: number): number => oy + p[i * 3 + 1] * sh;
  const seen = (i: number): boolean => p[i * 3 + 2] >= 0.4;
  if (!seen(11) || !seen(12)) return;
  const nx = (X(11) + X(12)) / 2;
  const ny = (Y(11) + Y(12)) / 2;
  const wide = Math.hypot(X(11) - X(12), Y(11) - Y(12));
  const hips = seen(23) && seen(24);
  const hx = hips ? (X(23) + X(24)) / 2 : nx;
  const hy = hips ? (Y(23) + Y(24)) / 2 : ny + wide * 1.4;
  const u = Math.max(Math.hypot(nx - hx, ny - hy), wide);
  const ux = (nx - hx) / u;
  const uy = (ny - hy) / u;

  /** Tapered stroke through two or three points. */
  const limb = (x: readonly number[], y: readonly number[], r: readonly number[], fill: string): void => {
    ctx.fillStyle = fill;
    for (let i = 1; i < x.length; i++) {
      const t = Math.atan2(y[i] - y[i - 1], x[i] - x[i - 1]);
      ctx.beginPath();
      ctx.arc(x[i - 1], y[i - 1], r[i - 1], t + Math.PI / 2, t - Math.PI / 2);
      ctx.arc(x[i], y[i], r[i], t - Math.PI / 2, t + Math.PI / 2);
      ctx.fill();
    }
  };

  for (let k = 0; k < 2; k++) {
    if (seen(27 + k)) {
      const fx = X(27 + k);
      const fy = Y(27 + k);
      const out = Math.sign(fx - X(28 - k)) || 1;
      limb([fx, fx + out * u * 0.03, fx + out * u * 0.09], [fy, fy + u * 0.3, fy + u * 0.52], [u * 0.07, u * 0.1, u * 0.055], C.orange);
    }
    if (seen(15 + k)) {
      const side = Math.sign(X(15 + k) - nx) || 1;
      const wx = X(15 + k);
      const wy = Y(15 + k);
      limb([wx - side * u * 0.03, wx + side * u * 0.3], [wy - u * 0.16, wy + u * 1.35], [u * 0.026, u * 0.018], C.orange);
    }
  }

  for (let k = 0; k < 2; k++) {
    if (!hips || !seen(25 + k)) continue;
    const foot = seen(27 + k);
    const x = [X(23 + k), X(25 + k)];
    const y = [Y(23 + k), Y(25 + k)];
    const r = [u * 0.19, u * 0.145];
    if (foot) {
      x.push(X(27 + k));
      y.push(Y(27 + k) + u * 0.04);
      r.push(u * 0.125);
    }
    limb(x, y, r, C.white);
  }

  const lx = hips ? X(23) : hx + (X(11) - X(12)) * 0.3;
  const ly = hips ? Y(23) : hy;
  const rx = hips ? X(24) : hx - (X(11) - X(12)) * 0.3;
  const ry = hips ? Y(24) : hy;
  ctx.fillStyle = C.white;
  ctx.strokeStyle = C.white;
  ctx.lineJoin = 'round';
  ctx.lineWidth = u * 0.26;
  ctx.beginPath();
  ctx.moveTo(X(11) * 0.9 + nx * 0.1, Y(11) + u * 0.05);
  ctx.lineTo(X(12) * 0.9 + nx * 0.1, Y(12) + u * 0.05);
  ctx.lineTo(rx, ry);
  ctx.lineTo(lx, ly);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const ears = seen(7) && seen(8);
  const cx = ears ? (X(7) + X(8)) / 2 : nx + ux * u * 0.42;
  const cy = ears ? (Y(7) + Y(8)) / 2 : ny + uy * u * 0.42;
  limb([nx, cx], [ny, cy], [u * 0.15, u * 0.1], C.white);
  limb([cx, cx + ux * u * 0.08], [cy, cy + uy * u * 0.08], [u * 0.215, u * 0.225], C.orange);
  const look = ears && seen(0) ? Math.max(-0.09, Math.min(0.09, (X(0) - cx) / u)) * u : 0;
  limb([cx + look + uy * u * 0.12, cx + look - uy * u * 0.12], [cy - ux * u * 0.12, cy + ux * u * 0.12], [u * 0.075, u * 0.075], C.ink);

  for (let k = 0; k < 2; k++) {
    if (!seen(13 + k)) continue;
    const hand = seen(15 + k);
    const x = [X(11 + k), X(13 + k)];
    const y = [Y(11 + k), Y(13 + k)];
    const r = [u * 0.13, u * 0.11];
    if (hand) {
      x.push(X(15 + k));
      y.push(Y(15 + k));
      r.push(u * 0.09);
    }
    limb(x, y, r.map((v) => v + u * 0.045), C.blue);
    limb(x, y, r, C.white);
    /* The sleeve grows out of the shoulder: no gap there. */
    limb([X(11 + k), (X(11 + k) * 2 + nx) / 3], [Y(11 + k) + u * 0.01, (Y(11 + k) * 2 + ny) / 3 + u * 0.03], [u * 0.15, u * 0.17], C.white);
    if (hand) limb([X(15 + k), X(15 + k)], [Y(15 + k), Y(15 + k) + u * 0.03], [u * 0.1, u * 0.1], C.orange);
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
