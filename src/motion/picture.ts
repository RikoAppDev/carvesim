/** What the camera picture itself tells: brightness, how much of the room it shows, and whether it moves by itself. */

export interface Grey {
  w: number;
  h: number;
  d: Uint8Array;
}

const W = 96;

/** Draws the video small and grey. One canvas is reused. */
export class Probe {
  private ctx: CanvasRenderingContext2D | null = null;
  light = 128;

  take(v: HTMLVideoElement): Grey | null {
    if (!v.videoWidth) return null;
    const tall = v.videoHeight > v.videoWidth;
    const w = tall ? Math.round((W * v.videoWidth) / v.videoHeight) : W;
    const h = tall ? W : Math.round((W * v.videoHeight) / v.videoWidth);
    if (!this.ctx) this.ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const c = this.ctx;
    if (!c) return null;
    if (c.canvas.width !== w || c.canvas.height !== h) {
      c.canvas.width = w;
      c.canvas.height = h;
    }
    c.drawImage(v, 0, 0, w, h);
    const p = c.getImageData(0, 0, w, h).data;
    const d = new Uint8Array(w * h);
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += d[i] = (p[i * 4] * 77 + p[i * 4 + 1] * 150 + p[i * 4 + 2] * 29) >> 8;
    this.light = sum / d.length;
    return { w, h, d };
  }
}

/** Correlation of two pictures of the same scene, the first one shown `s` times as high as the second, both centred. */
function match(a: Grey, b: Grey, s: number): number {
  let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
  for (let y = 1; y < a.h; y += 2)
    for (let x = 1; x < a.w; x += 2) {
      const u = Math.round(b.w / 2 + ((x - a.w / 2) * s * b.h) / a.h);
      const v = Math.round(b.h / 2 + ((y - a.h / 2) * s * b.h) / a.h);
      if (u < 0 || v < 0 || u >= b.w || v >= b.h) continue;
      const p = a.d[y * a.w + x], q = b.d[v * b.w + u];
      n++;
      sa += p;
      sb += q;
      aa += p * p;
      bb += q * q;
      ab += p * q;
    }
  if (n < 200) return 0;
  const va = aa / n - (sa / n) ** 2, vb = bb / n - (sb / n) ** 2;
  return va < 20 || vb < 20 ? 0 : (ab / n - (sa / n) * (sb / n)) / Math.sqrt(va * vb);
}

/** Height of the view of `a` as a share of the view of `b`; 0 when the pictures cannot be compared. */
export function viewShare(a: Grey, b: Grey): number {
  let best = 0.55, at = 0;
  for (let s = 0.45; s < 1.5; s += 0.025) {
    const c = match(a, b, s);
    if (c > best) {
      best = c;
      at = s;
    }
  }
  return at;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const REACH = 4;

/** How a block of the picture has moved: 0 not at all, 1 only up or down, 2 sideways too; null without enough texture to tell. */
function moved(a: Grey, b: Grey, bx: number, by: number, bw: number, bh: number): 0 | 1 | 2 | null {
  const cost = (dx: number, dy: number) => {
    let c = 0;
    for (let y = by; y < by + bh; y += 2) for (let x = bx; x < bx + bw; x += 2) c += Math.abs(a.d[y * a.w + x] - b.d[(y + dy) * b.w + x + dx]);
    return (c * 4) / (bw * bh);
  };
  const still = cost(0, 0);
  let best = still, upright = still, far = still;
  for (let dy = -REACH; dy <= REACH; dy++)
    for (let dx = -REACH; dx <= REACH; dx++) {
      const c = cost(dx, dy);
      if (c < best) best = c;
      if (dx === 0 && c < upright) upright = c;
      if (c > far) far = c;
    }
  if (far < 5) return null;
  if (still < 1.5 || best > still * 0.7) return 0;
  return upright > 1.5 && best < upright * 0.7 ? 2 : 1;
}

/**
 * Recognises a camera that follows the face by itself (Center Stage and the like): the room moves in the picture
 * while nobody has a hand on the computer.
 */
export class FollowWatch {
  private last: Grey | null = null;
  private box: Box | null = null;
  private moves = 0;
  /** Blocks of these moves that went sideways. */
  private sideways = 0;
  private left = 0;
  /** How long both arms have been hanging, s. A hand at the screen is lost from sight again and again. */
  private hung = 0;
  /** It has happened since the last `reset`. */
  followed = false;

  /** The picture has moved by itself a moment ago. */
  get follows(): boolean {
    return this.left > 0;
  }

  /** Every 0.25 s; `person` in shares of the picture. `free` = both arms hang down, so the player does not move the screen. */
  update(g: Grey, person: Box, free: boolean, dt: number): void {
    this.left = Math.max(0, this.left - dt);
    this.moves = Math.max(0, this.moves - dt * 0.35);
    if (!this.moves) this.sideways = 0;
    const a = this.last, p = this.box;
    this.last = g;
    this.box = person;
    this.hung = free ? this.hung + dt : 0;
    if (!free) this.moves = this.sideways = 0;
    if (this.hung < 0.9 || !a || !p || a.w !== g.w || a.h !== g.h) return;
    const x0 = Math.min(p.x0, person.x0) * g.w, x1 = Math.max(p.x1, person.x1) * g.w, y0 = Math.min(p.y0, person.y0) * g.h, y1 = Math.max(p.y1, person.y1) * g.h;
    const b = 12, m = REACH + 1;
    let seen = 0, n = 0, side = 0;
    for (let y = m; y + b + m <= g.h; y += b)
      for (let x = m; x + b + m <= g.w; x += b) {
        if (x + b > x0 && x < x1 && y + b > y0 && y < y1) continue;
        const s = moved(a, g, x, y, b, b);
        if (s === null) continue;
        seen++;
        if (s) n++;
        if (s === 2) side++;
      }
    if (n >= 2 && n >= seen * 0.5) {
      this.moves += 1;
      this.sideways += side;
    }
    // One jump can be a bump against the table, and a screen that somebody tilts moves the room only up and down.
    if (this.moves > 1.6 && this.sideways > 1) {
      this.left = 5;
      this.followed = true;
    }
  }

  reset(): void {
    this.last = this.box = null;
    this.moves = this.sideways = this.left = this.hung = 0;
    this.followed = false;
  }
}

type Caps = MediaTrackCapabilities & { resizeMode?: string[]; faceFraming?: boolean[] };

/**
 * Cameras with an upright or square sensor show up to 45 % more height in an upright picture. Whether the picture really
 * shows more of the room is compared in the picture itself: some cameras only cut off the sides.
 */
export async function widenView(track: MediaStreamTrack, video: HTMLVideoElement, probe: Probe): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as Caps;
  if (caps.faceFraming?.includes(false)) await track.applyConstraints({ faceFraming: { exact: false } } as MediaTrackConstraints).catch(() => {});
  const w = caps.width?.max ?? 0, h = caps.height?.max ?? 0;
  if (h < w * 0.9 || !caps.resizeMode?.includes('none')) return;
  const before = probe.take(video);
  const settled = async () => {
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const s = track.getSettings();
      if (s.width && video.videoWidth === s.width && video.videoHeight === s.height && i > 3) return;
    }
  };
  const usual = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 } };
  try {
    await track.applyConstraints({ width: { ideal: 960 }, height: { ideal: 1280 }, aspectRatio: { ideal: 0.75 }, frameRate: { ideal: 30 }, resizeMode: { exact: 'none' } } as MediaTrackConstraints);
    await settled();
    const after = probe.take(video);
    const share = before && after && after.h > after.w ? viewShare(before, after) : 0;
    if (share > 0 && share < 0.9) return;
  } catch {
    /* This camera does not offer it. */
  }
  await track.applyConstraints(usual).catch(() => {});
  await settled();
}
