import type { RaceCourse } from '../core/types';
import { h, uiScale } from './dom';
import { formatDistance, formatHeight, num, type Lang, type Units } from './format';
import { lineLength, pointAt } from './geometry';
import { translate } from './i18n';
import { innerSections } from './map';
import { C, FONT } from './theme';

/** `profile`: snow altitude above sea level at equal steps from start to finish. */
export type CourseWithProfile = RaceCourse & { profile?: number[] };

export interface SplitMark {
  /** Distance from the start, metres. */
  at: number;
  delta: number;
}

/** Course sheet as printed for races: altitude against distance with the section names above. */
export class ProfileView {
  readonly el: HTMLElement;
  private readonly canvas = h('canvas');
  private readonly watcher: ResizeObserver;

  constructor(
    private readonly course: CourseWithProfile,
    private readonly lang: Lang,
    private readonly units: Units,
  ) {
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', `${course.name}, ${course.sections.map((s) => s.name).join(', ')}`);
    this.el = h('div', { class: 'profile' }, this.canvas);
    this.watcher = new ResizeObserver(() => this.draw());
    this.watcher.observe(this.el);
  }

  destroy(): void {
    this.watcher.disconnect();
  }

  private draw(): void {
    const u = uiScale();
    const w = this.el.clientWidth / u;
    const hh = this.el.clientHeight / u;
    if (!w || !hh) return;
    const dpr = Math.min(2, devicePixelRatio || 1) * u;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(hh * dpr);
    const ctx = this.canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const c = this.course;
    const real = hasProfile(c);
    const alt = real ? c.profile! : [0, 0];
    const top = Math.max(...alt);
    const low = Math.min(...alt);
    const fs = Math.max(12, Math.min(15, w / 75));
    const left = real ? fs * 5.2 : fs * 1.5;
    const right = w - fs * 5.2;
    const head = fs * 6.2;
    const base = hh - fs * 2.2;
    const x = (d: number): number => left + ((right - left) * d) / c.length;
    const height = base - head - 8;
    const y = (a: number): number => (real ? head + ((top - a) / Math.max(1, top - low)) * height : base - fs * 2);
    const at = (d: number): number => {
      const f = (Math.max(0, Math.min(c.length, d)) / c.length) * (alt.length - 1);
      const i = Math.min(alt.length - 2, Math.floor(f));
      return alt[i] + (alt[i + 1] - alt[i]) * (f - i);
    };

    // the ground
    ctx.beginPath();
    ctx.moveTo(left, base);
    for (let i = 0; i < alt.length; i++) ctx.lineTo(x((c.length * i) / (alt.length - 1)), y(alt[i]));
    ctx.lineTo(right, base);
    ctx.closePath();
    ctx.fillStyle = '#d5e2ee';
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < alt.length; i++) ctx.lineTo(x((c.length * i) / (alt.length - 1)), y(alt[i]));
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.stroke();

    if (!real) {
      ctx.font = `500 ${fs * 0.93}px ${FONT}`;
      ctx.fillStyle = C.ink2;
      ctx.textBaseline = 'middle';
      ctx.fillText(translate('no_profile', this.lang), left + fs, base - fs * 0.9);
    }

    // sections: leader up from the snow, slanted name
    ctx.font = `600 ${fs * 0.93}px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const sections = innerSections(c).sort((a, b) => a.at - b.at);
    const gap = Math.min(fs * 1.8, (right - left) / Math.max(1, sections.length));
    const lxs = sections.map((s) => x(s.at));
    for (let i = 1; i < lxs.length; i++) lxs[i] = Math.max(lxs[i], lxs[i - 1] + gap);
    for (let i = lxs.length - 1, max = right; i >= 0; i--) {
      lxs[i] = Math.min(lxs[i], max);
      max = lxs[i] - gap;
    }
    for (const [i, s] of sections.entries()) {
      const px = x(s.at);
      const lx = lxs[i];
      const py = y(at(s.at));
      ctx.strokeStyle = C.ink2;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py - 5);
      ctx.lineTo(px, head + 2 < py - 8 ? head + 8 : py - 6);
      ctx.lineTo(lx, head - 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 3.5, 0, 7);
      ctx.fillStyle = C.white;
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.save();
      ctx.translate(lx + 2, head - 6);
      ctx.rotate(-0.72);
      ctx.fillStyle = C.ink;
      ctx.fillText(s.name, 0, 0);
      ctx.restore();
    }

    // altitudes and distance axis
    ctx.fillStyle = C.ink;
    ctx.font = `600 ${fs}px ${FONT}`;
    if (real) {
      ctx.textAlign = 'right';
      ctx.fillText(formatHeight(alt[0], this.units), left - 10, y(alt[0]));
      ctx.textAlign = 'left';
      ctx.fillText(formatHeight(alt[alt.length - 1], this.units), right + 10, y(alt[alt.length - 1]));
      this.drawSteepest(ctx, alt, x, y, fs, base);
    }
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 ${fs * 0.9}px ${FONT}`;
    ctx.fillStyle = C.ink2;
    const unit = this.units === 'metric' ? 1000 : 1609.344;
    const step = c.length / unit > 1.4 ? unit : unit / 5;
    for (let d = 0; d <= c.length - step * 0.35; d += step) {
      ctx.fillRect(x(d) - 0.5, base, 1, 5);
      ctx.textAlign = 'center';
      ctx.fillText(d === 0 ? '0' : formatDistance(d, this.units, this.lang), x(d), base + fs * 1.45);
    }
    ctx.fillRect(right - 0.5, base, 1, 5);
    ctx.fillText(formatDistance(c.length, this.units, this.lang), right, base + fs * 1.45);
  }

  private drawSteepest(ctx: CanvasRenderingContext2D, alt: number[], x: (d: number) => number, y: (a: number) => number, fs: number, base: number): void {
    const s = steepest(this.course);
    if (!s) return;
    const n = alt.length - 1;
    ctx.beginPath();
    for (let i = s.from; i <= s.to; i++) ctx.lineTo(x((this.course.length * i) / n), y(alt[i]));
    ctx.strokeStyle = C.red;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = C.red;
    ctx.textAlign = 'left';
    const i = (s.from + s.to) >> 1;
    ctx.fillText(`${num(s.grade * 100, 0, this.lang)}\u00a0%`, x((this.course.length * i) / n) + (base - y(alt[i]) > fs * 2.4 ? -fs : fs * 0.5), y(alt[i]) + (base - y(alt[i]) > fs * 2.4 ? fs * 1.5 : -fs * 1.1));
  }
}

/** Fills `profile` from the terrain: `altitude(x, z)` returns metres above sea level. */
export function courseProfile(c: RaceCourse, altitude: (x: number, z: number) => number, step = 20): number[] {
  const total = lineLength(c.line);
  const n = Math.max(2, Math.round(total / step));
  return Array.from({ length: n + 1 }, (_, i) => {
    const p = pointAt(c.line, (total * i) / n);
    return altitude(p.x, p.z);
  });
}

export function hasProfile(c: CourseWithProfile): boolean {
  return Array.isArray(c.profile) && c.profile.length > 2;
}

/** Steepest stretch of about 60 m; null without a profile. */
export function steepest(c: CourseWithProfile): { grade: number; from: number; to: number } | null {
  if (!hasProfile(c)) return null;
  const p = c.profile!;
  const step = c.length / (p.length - 1);
  const n = Math.max(1, Math.round(60 / step));
  let grade = 0;
  let from = 0;
  for (let i = 0; i + n < p.length; i++) {
    const g = (p[i] - p[i + n]) / (n * step);
    if (g > grade) {
      grade = g;
      from = i;
    }
  }
  return { grade, from, to: from + n };
}
