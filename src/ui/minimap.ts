import type { RaceCourse, ResortMeta } from '../core/types';
import type { HudData } from '../core/ui';
import { h } from './dom';
import { toPath } from './geometry';
import { mapGeometry, playerArrow, type MapGeometry } from './map';
import { C, DIFF } from './theme';

const TAU = Math.PI * 2;
const AHEAD = 1.3;

/** Heading-up disc in the corner. Vector drawing, so it stays sharp at any scale. */
export class Minimap {
  readonly canvas = h('canvas', { class: 'mini', 'aria-hidden': 'true' });
  private readonly ctx = this.canvas.getContext('2d')!;
  private geo: MapGeometry | null = null;
  private course: Path2D | null = null;
  private size = 0;
  /** Metres from the centre to the rim. */
  private range = 260;

  setResort(meta: ResortMeta | null, course: RaceCourse | null): void {
    this.geo = meta ? mapGeometry(meta) : null;
    this.course = course ? toPath(course.line) : null;
  }

  resize(cssPx: number): void {
    const px = Math.round(cssPx * Math.min(2, devicePixelRatio || 1));
    if (px === this.size) return;
    this.size = px;
    this.canvas.width = px;
    this.canvas.height = px;
  }

  draw(d: HudData): void {
    const { ctx, geo, size } = this;
    if (!size) return;
    const s = d.state;
    const px = s.com.x;
    const pz = s.com.z;
    // look further ahead when fast
    this.range += (220 + Math.min(35, s.speed) * 9 - this.range) * 0.06;
    const R = size / 2;
    const k = (R - 6) / this.range;
    const u = size / 176;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(R, R, R - 3 * u, 0, TAU);
    ctx.fillStyle = 'rgba(255,255,255,.86)';
    ctx.fill();
    ctx.clip();
    // the skier sits below the centre: what lies ahead matters more
    ctx.translate(R, R * AHEAD);
    ctx.rotate(-s.heading);
    ctx.scale(k, k);
    ctx.translate(-px, -pz);
    if (geo) {
      const reach = this.range * 1.35;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 0; i < geo.pistes.length; i++) {
        const p = geo.pistes[i];
        if (p.box.x1 < px - reach || p.box.x0 > px + reach || p.box.z1 < pz - reach || p.box.z0 > pz + reach) continue;
        ctx.strokeStyle = DIFF[p.piste.difficulty];
        ctx.lineWidth = (p.piste.difficulty === 'freeride' ? 2.5 * u : 5.5 * u) / k;
        ctx.stroke(p.path);
      }
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = (1.6 * u) / k;
      for (let i = 0; i < geo.lifts.length; i++) {
        const l = geo.lifts[i];
        if (l.box.x1 < px - reach || l.box.x0 > px + reach || l.box.z1 < pz - reach || l.box.z0 > pz + reach) continue;
        ctx.stroke(l.path);
      }
    }
    if (this.course) {
      ctx.strokeStyle = C.white;
      ctx.lineWidth = (11 * u) / k;
      ctx.stroke(this.course);
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = (8 * u) / k;
      ctx.stroke(this.course);
      ctx.strokeStyle = C.orange;
      ctx.lineWidth = (5 * u) / k;
      ctx.stroke(this.course);
    }
    if (d.guide) {
      const g = d.guide;
      ctx.beginPath();
      for (let i = 0; i < g.length; i += 2) ctx.lineTo(g[i], g[i + 1]);
      ctx.strokeStyle = C.white;
      ctx.lineWidth = (5 * u) / k;
      ctx.stroke();
      ctx.strokeStyle = C.orange;
      ctx.lineWidth = (2.4 * u) / k;
      ctx.stroke();
    }
    ctx.fillStyle = C.ink;
    const r = (2.6 * u) / k;
    for (let i = 0; i < d.othersCount; i++) {
      ctx.beginPath();
      ctx.arc(d.others[i * 2], d.others[i * 2 + 1], r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    ctx.lineWidth = 3 * u;
    ctx.strokeStyle = C.white;
    ctx.beginPath();
    ctx.arc(R, R, R - 1.6 * u, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = 2 * u;
    ctx.strokeStyle = C.ink;
    ctx.beginPath();
    ctx.arc(R, R, R - 4 * u, 0, TAU);
    ctx.stroke();
    // north tick on the rim
    ctx.translate(R, R);
    ctx.save();
    ctx.rotate(-s.heading);
    ctx.fillStyle = C.ink;
    ctx.beginPath();
    ctx.moveTo(0, -R + 5 * u);
    ctx.lineTo(6 * u, -R + 17 * u);
    ctx.lineTo(-6 * u, -R + 17 * u);
    ctx.fill();
    ctx.restore();
    ctx.translate(0, R * (AHEAD - 1));
    playerArrow(ctx, 10 * u);
  }
}
