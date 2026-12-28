import type { Lift, Piste, RaceCourse, ResortMeta } from '../core/types';
import { fetchImage, files } from '../core/files';
import type { UIResorts } from '../core/ui';
import { h, ico, uiScale } from './dom';
import { formatDistance, formatHeight, formatRemaining, num, type Lang, type Units } from './format';
import { bounds, distanceTo, lineLength, pointAt, toPath, type Box } from './geometry';
import { startName, translate } from './i18n';
import { iconImage, liftIcon } from './icons';
import { C, DIFF, DIFF_ORDER, FONT } from './theme';

export interface MapTarget {
  kind: 'spawn' | 'lift_bottom' | 'lift_top';
  /** Index into spawns or lifts. */
  index: number;
  x: number;
  z: number;
}

export interface MapPlayer {
  x: number;
  z: number;
  heading: number;
  others: Float32Array | null;
  othersCount: number;
}

interface PisteShape {
  piste: Piste;
  path: Path2D;
  box: Box;
}
interface LiftShape {
  lift: Lift;
  path: Path2D;
  box: Box;
  length: number;
}

export interface MapGeometry {
  meta: ResortMeta;
  pistes: PisteShape[];
  lifts: LiftShape[];
  box: Box;
}

/** Label positions around a point, best first: side, vertical shift, gap. Beyond the first ring the name gets a leader. */
const NEAR = [13, 28, 46, 68].flatMap((gap, ring) => {
  const s = ring * 15;
  return [1, 0, gap, -1, 0, gap, 1, 11 + s, gap, -1, 11 + s, gap, 1, -11 - s, gap, -1, -11 - s, gap, 0, 20 + s, 0, 0, -20 - s, 0];
});

const geometryCache = new WeakMap<ResortMeta, MapGeometry>();

/** Paths in world metres, shared by the big map and the minimap. */
export function mapGeometry(meta: ResortMeta): MapGeometry {
  let g = geometryCache.get(meta);
  if (g) return g;
  const box: Box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  const pistes = meta.pistes
    .filter((p) => p.line.length >= 4)
    .map((piste) => ({ piste, path: toPath(piste.line), box: bounds(piste.line) }))
    .sort((a, b) => DIFF_ORDER.indexOf(a.piste.difficulty) - DIFF_ORDER.indexOf(b.piste.difficulty));
  const lifts = meta.lifts.filter((l) => l.line.length >= 4).map((lift) => ({ lift, path: toPath(lift.line), box: bounds(lift.line), length: lineLength(lift.line) }));
  for (const p of pistes) bounds(p.piste.line, box);
  for (const l of lifts) bounds(l.lift.line, box);
  for (const s of meta.spawns) bounds([s.x, s.z], box);
  if (!Number.isFinite(box.x0)) {
    const c = meta.core;
    box.x0 = c.x0;
    box.z0 = c.z0;
    box.x1 = c.x0 + c.cols * c.cell;
    box.z1 = c.z0 + c.rows * c.cell;
  }
  g = { meta, pistes, lifts, box };
  geometryCache.set(meta, g);
  return g;
}

type Hit = { type: 'target'; target: MapTarget } | { type: 'piste'; shape: PisteShape } | { type: 'lift'; shape: LiftShape } | null;

/** Printed piste map: north up, pan and zoom, one canvas. */
export class PisteMap {
  readonly el: HTMLElement;
  private readonly canvas = h('canvas', { tabindex: '0', role: 'application' });
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly tip = h('div', { class: 'map-tip', hidden: true });
  private readonly credit = h('p', { class: 'map-credit' });
  private readonly legend = h('div', { class: 'map-legend' });
  private readonly tools: HTMLElement;
  private geo: MapGeometry | null = null;
  private paper: HTMLCanvasElement | null = null;
  private cx = 0;
  private cz = 0;
  private k = 0.1;
  private kFit = 0.1;
  private w = 0;
  private hgt = 0;
  /** Canvas pixels per drawing unit; a drawing unit is `u` CSS pixels. */
  private dpr = 1;
  private u = 1;
  private frame = 0;
  private tween = 0;
  private hover: Hit = null;
  private selected: MapTarget | null = null;
  private course: RaceCourse | null = null;
  private targets: MapTarget[] = [];
  private player: MapPlayer | null = null;
  private readonly labels: number[] = [];
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private moved = 0;
  private readonly watcher: ResizeObserver;
  private readonly redraw = (): void => this.invalidate();

  constructor(
    private lang: Lang,
    private units: Units,
    private readonly o: { onPick: (t: MapTarget) => void; reducedMotion: () => boolean },
  ) {
    this.canvas.setAttribute('aria-label', this.t('map_label'));
    const tool = (name: 'plus' | 'minus' | 'target', key: string, fn: () => void): HTMLElement =>
      h('button', { type: 'button', class: 'map-tool', 'aria-label': this.t(key), title: this.t(key), onclick: fn }, ico(name));
    this.tools = h(
      'div',
      { class: 'map-tools' },
      tool('plus', 'zoom_in', () => this.zoomBy(1.7)),
      tool('minus', 'zoom_out', () => this.zoomBy(1 / 1.7)),
      tool('target', 'zoom_fit', () => (this.player ? this.focus(this.player.x, this.player.z, Math.max(this.k, 0.35)) : this.fit(true))),
    );
    this.el = h('div', { class: 'map' }, this.canvas, this.legend, this.tools, this.credit, this.tip);
    this.watcher = new ResizeObserver(() => this.resize());
    this.watcher.observe(this.el);
    this.el.addEventListener('pad', (e) => this.padMove((e as CustomEvent<{ x: number; y: number; zoom: number; dt: number }>).detail));
    this.bind();
  }

  destroy(): void {
    this.watcher.disconnect();
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.tween);
  }

  private t(k: string): string {
    return translate(k, this.lang);
  }

  setResort(r: UIResorts, targets: MapTarget[]): void {
    this.geo = mapGeometry(r.meta);
    this.targets = targets;
    this.selected = null;
    this.course = null;
    this.hover = null;
    this.paper = null;
    this.credit.textContent = shortCredits(r.meta.attribution);
    this.credit.title = r.meta.attribution.join('\n');
    this.buildLegend(r.meta);
    if (r.preview) {
      const { meta, preview } = r;
      fetchImage(preview, {}, 40).then(
        (img) => {
          files.drop([preview]);
          if (this.geo?.meta !== meta) return;
          this.paper = printPaper(img);
          this.invalidate();
        },
        () => undefined,
      );
    }
    this.fit(false);
  }

  setPlayer(p: MapPlayer | null): void {
    this.player = p;
    this.invalidate();
  }

  select(t: MapTarget | null, reveal = true): void {
    this.selected = t;
    if (t && reveal && !this.visible(t.x, t.z)) this.focus(t.x, t.z, this.k);
    this.invalidate();
  }

  showCourse(c: RaceCourse | null): void {
    this.course = c;
    if (c && c.line.length >= 4) this.fitBox(bounds(c.line), true);
    else this.invalidate();
  }

  fit(animated: boolean): void {
    if (this.geo) this.fitBox(this.geo.box, animated);
  }

  focus(x: number, z: number, k: number): void {
    this.animate(x, z, Math.min(k, 1.4));
  }

  private visible(x: number, z: number): boolean {
    const sx = (x - this.cx) * this.k;
    const sy = (z - this.cz) * this.k;
    return Math.abs(sx) < this.w / 2 - 60 && Math.abs(sy) < this.hgt / 2 - 60;
  }

  private fitBox(b: Box, animated: boolean): void {
    if (!this.w) return;
    const k = Math.min((this.w - Math.min(150, this.w * 0.3)) / Math.max(200, b.x1 - b.x0), (this.hgt - Math.min(130, this.hgt * 0.28)) / Math.max(200, b.z1 - b.z0));
    if (this.geo && b === this.geo.box) this.kFit = k;
    const x = (b.x0 + b.x1) / 2;
    const z = (b.z0 + b.z1) / 2;
    if (animated) this.animate(x, z, k);
    else {
      this.cx = x;
      this.cz = z;
      this.k = k;
      this.invalidate();
    }
  }

  private animate(x: number, z: number, k: number): void {
    cancelAnimationFrame(this.tween);
    if (this.o.reducedMotion()) {
      this.cx = x;
      this.cz = z;
      this.k = k;
      this.invalidate();
      return;
    }
    const x0 = this.cx;
    const z0 = this.cz;
    const k0 = this.k;
    const t0 = performance.now();
    const step = (now: number): void => {
      const f = Math.min(1, (now - t0) / 240);
      const e = 1 - (1 - f) ** 4;
      this.cx = x0 + (x - x0) * e;
      this.cz = z0 + (z - z0) * e;
      this.k = k0 * (k / k0) ** e;
      this.invalidate();
      if (f < 1) this.tween = requestAnimationFrame(step);
    };
    this.tween = requestAnimationFrame(step);
  }

  private zoomBy(f: number): void {
    this.animate(this.cx, this.cz, this.clampZoom(this.k * f));
  }

  private clampZoom(k: number): number {
    return Math.max(this.kFit * 0.8, Math.min(1.6, k));
  }

  private zoomAt(px: number, py: number, f: number): void {
    cancelAnimationFrame(this.tween);
    const wx = this.cx + (px - this.w / 2) / this.k;
    const wz = this.cz + (py - this.hgt / 2) / this.k;
    this.k = this.clampZoom(this.k * f);
    this.cx = wx - (px - this.w / 2) / this.k;
    this.cz = wz - (py - this.hgt / 2) / this.k;
    this.invalidate();
  }

  private bind(): void {
    const c = this.canvas;
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        this.zoomAt((e.clientX - r.left) / this.u, (e.clientY - r.top) / this.u, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
      },
      { passive: false },
    );
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) this.moved = 0;
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      const r = c.getBoundingClientRect();
      if (!p) {
        this.setHover(this.hit((e.clientX - r.left) / this.u, (e.clientY - r.top) / this.u), e.clientX - r.left, e.clientY - r.top);
        return;
      }
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (this.pointers.size === 2) {
        let other = p;
        for (const [id, q] of this.pointers) if (id !== e.pointerId) other = q;
        const d0 = Math.hypot(p.x - other.x, p.y - other.y);
        const d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        if (d0 > 0) this.zoomAt(((e.clientX + other.x) / 2 - r.left) / this.u, ((e.clientY + other.y) / 2 - r.top) / this.u, d1 / d0);
        this.moved += 10;
      }
      this.cx -= dx / this.u / this.k / this.pointers.size;
      this.cz -= dy / this.u / this.k / this.pointers.size;
      this.moved += Math.hypot(dx, dy);
      p.x = e.clientX;
      p.y = e.clientY;
      if (this.moved > 5) {
        cancelAnimationFrame(this.tween);
        this.setHover(null, 0, 0);
        c.style.cursor = 'grabbing';
      }
      this.clampCentre();
      this.invalidate();
    });
    const up = (e: PointerEvent): void => {
      if (!this.pointers.delete(e.pointerId)) return;
      c.style.cursor = '';
      if (e.type === 'pointerup' && this.moved <= (e.pointerType === 'mouse' ? 5 : 12) && this.pointers.size === 0) {
        const r = c.getBoundingClientRect();
        this.click(e.clientX - r.left, e.clientY - r.top, e.pointerType !== 'mouse');
      }
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => this.setHover(null, 0, 0));
    c.addEventListener('keydown', (e) => {
      const step = 90 / this.k;
      if (e.key === '+' || e.key === '=') this.zoomBy(1.5);
      else if (e.key === '-') this.zoomBy(1 / 1.5);
      else if (e.key === '0') this.fit(true);
      else if (e.key.startsWith('Arrow') && !e.shiftKey) {
        if (e.key === 'ArrowLeft') this.cx -= step;
        if (e.key === 'ArrowRight') this.cx += step;
        if (e.key === 'ArrowUp') this.cz -= step;
        if (e.key === 'ArrowDown') this.cz += step;
        this.clampCentre();
        this.invalidate();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  /** Right stick pans, the triggers zoom. */
  private padMove(m: { x: number; y: number; zoom: number; dt: number }): void {
    cancelAnimationFrame(this.tween);
    this.cx += (m.x * 700 * m.dt) / this.k;
    this.cz += (m.y * 700 * m.dt) / this.k;
    this.clampCentre();
    if (m.zoom) this.zoomAt(this.w / 2, this.hgt / 2, Math.exp(1.8 * m.zoom * m.dt));
    this.invalidate();
  }

  private clampCentre(): void {
    const b = this.geo?.box;
    if (!b) return;
    this.cx = Math.max(b.x0, Math.min(b.x1, this.cx));
    this.cz = Math.max(b.z0, Math.min(b.z1, this.cz));
  }

  private hit(px: number, py: number, reach = 1): Hit {
    const g = this.geo;
    if (!g) return null;
    const x = this.cx + (px - this.w / 2) / this.k;
    const z = this.cz + (py - this.hgt / 2) / this.k;
    let best = (15 * reach) / this.k;
    let hit: Hit = null;
    for (const t of this.targets) {
      // the marker is a pole, its body sits above the point
      const d = Math.min(Math.hypot(t.x - x, t.z - z), t.kind === 'spawn' ? Math.hypot(t.x - x, t.z - 14 / this.k - z) : Infinity);
      if (d < best) {
        best = d;
        hit = { type: 'target', target: t };
      }
    }
    if (hit) return hit;
    const near = (7 * reach) / this.k;
    best = Infinity;
    for (const s of g.lifts) {
      if (!inside(s.box, x, z, near)) continue;
      const d = distanceTo(s.lift.line, x, z);
      if (d < near * 0.8 && d < best) {
        best = d;
        hit = { type: 'lift', shape: s };
      }
    }
    for (const s of g.pistes) {
      const r = Math.max(near, s.piste.width / 2);
      if (!inside(s.box, x, z, r)) continue;
      const d = distanceTo(s.piste.line, x, z);
      if (d < r && d < best) {
        best = d;
        hit = { type: 'piste', shape: s };
      }
    }
    return hit;
  }

  /** Position in CSS pixels, as for `setHover`. */
  private click(px: number, py: number, touch: boolean): void {
    const hit = this.hit(px / this.u, py / this.u, touch ? 1.8 : 1);
    if (touch) this.setHover(hit, px, py);
    if (!hit || !this.targets.length) return;
    let t: MapTarget | null = hit.type === 'target' ? hit.target : null;
    if (hit.type === 'piste') t = this.nearest(hit.shape.piste.line[0], hit.shape.piste.line[1], 'spawn');
    if (hit.type === 'lift') {
      const l = hit.shape.lift.line;
      t = this.nearest(l[l.length - 2], l[l.length - 1], null);
    }
    if (!t) return;
    this.select(t, false);
    this.o.onPick(t);
  }

  private nearest(x: number, z: number, kind: MapTarget['kind'] | null): MapTarget | null {
    let best = Infinity;
    let out: MapTarget | null = null;
    for (const t of this.targets) {
      if (kind && t.kind !== kind) continue;
      const d = Math.hypot(t.x - x, t.z - z);
      if (d < best) {
        best = d;
        out = t;
      }
    }
    return out;
  }

  private setHover(hit: Hit, px: number, py: number): void {
    const same = sameHit(hit, this.hover);
    this.hover = hit;
    if (!hit) {
      this.tip.hidden = true;
      this.canvas.style.cursor = '';
      if (!same) this.invalidate();
      return;
    }
    if (!same) {
      this.tip.replaceChildren(...this.describe(hit));
      this.canvas.style.cursor = this.targets.length ? 'pointer' : '';
      this.invalidate();
    }
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    const th = this.tip.offsetHeight;
    const x = Math.min(this.w * this.u - tw - 12, px + 18);
    const y = py + 20 + th > this.hgt * this.u ? py - th - 14 : py + 20;
    this.tip.style.transform = `translate(${Math.max(12, x)}px, ${y}px)`;
  }

  private describe(hit: NonNullable<Hit>): Node[] {
    const { meta } = this.geo!;
    if (hit.type === 'target') {
      const t = hit.target;
      return [h('b', null, targetName(meta, t, this.lang)), h('span', null, targetSub(meta, t, this.lang))];
    }
    if (hit.type === 'lift') {
      const l = hit.shape.lift;
      const ride = l.speed > 0 ? `, ${this.t('lift_ride')} ${formatRemaining(hit.shape.length / l.speed)}` : '';
      return [
        h('div', { class: 'tip-head' }, ico(liftIcon(l.type)), h('b', null, l.name || this.t('unnamed_lift'))),
        h('span', null, `${this.t('lift_' + l.type)}, ${formatDistance(hit.shape.length, this.units, this.lang)}${ride}`),
      ];
    }
    const p = hit.shape.piste;
    const grade = p.length > 0 ? `, ${num((p.drop / p.length) * 100, 0, this.lang)}\u00a0%` : '';
    return [
      h('div', { class: 'tip-head' }, disc(p.difficulty, p.ref), h('b', null, pisteName(p, this.lang))),
      h('span', null, `${this.t('diff_' + p.difficulty)}, ${formatDistance(p.length, this.units, this.lang)}, ${this.t('drop')} ${formatHeight(p.drop, this.units)}${grade}`),
    ];
  }

  private buildLegend(meta: ResortMeta): void {
    const present = new Set(meta.pistes.map((p) => p.difficulty));
    const items: HTMLElement[] = [];
    for (const d of ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride'] as const) {
      if (d === 'expert' && present.has('advanced')) continue;
      if (present.has(d)) items.push(h('span', null, h('i', { class: `sw d-${d}` }), this.t('diff_' + d)));
    }
    this.legend.replaceChildren(...items);
  }

  private resize(): void {
    const w = this.el.clientWidth;
    const hh = this.el.clientHeight;
    if (!w || !hh) return;
    const first = !this.w;
    const real = Math.min(2, devicePixelRatio || 1);
    this.u = uiScale();
    this.w = w / this.u;
    this.hgt = hh / this.u;
    this.dpr = real * this.u;
    this.canvas.width = Math.round(w * real);
    this.canvas.height = Math.round(hh * real);
    if (first && this.geo) {
      this.fit(false);
      if (this.course) this.fitBox(bounds(this.course.line), false);
      else if (this.player) {
        this.cx = this.player.x;
        this.cz = this.player.z;
        this.k = Math.max(this.k, 0.22);
      } else if (this.selected && this.w < 480) {
        // On a phone a whole resort is a knot of lines, so the map opens around the start.
        this.cx = this.selected.x;
        this.cz = this.selected.z;
        this.k = Math.max(this.k, 0.12);
      }
    }
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
  }

  invalidate(): void {
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
  }

  /* ------------------------------------------------------------ drawing */

  private sx(x: number): number {
    return (x - this.cx) * this.k + this.w / 2;
  }
  private sy(z: number): number {
    return (z - this.cz) * this.k + this.hgt / 2;
  }

  private draw(): void {
    const g = this.geo;
    const { ctx, w, hgt, dpr, k } = this;
    if (!g || !w) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#d5e2ee';
    ctx.fillRect(0, 0, w, hgt);
    const m = g.meta.core;
    if (this.paper) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.paper, this.sx(m.x0), this.sy(m.z0), m.cols * m.cell * k, m.rows * m.cell * k);
    }
    this.labels.length = 0;
    // printed furniture and markers come first, names give way to them
    this.claimBox(this.legend);
    this.claimBox(this.tools);
    this.claimBox(this.credit);
    this.labels.push(w - 190, hgt - 112, 190, 112);
    if (!this.course) {
      for (const t of this.targets) if (t.kind === 'spawn') this.labels.push(this.sx(t.x) - 5, this.sy(t.z) - 22, 10, 26);
      const s = this.selected;
      if (s) this.labels.push(this.sx(s.x) - 70, this.sy(s.z) - 58, 140, 62);
    }
    const world = (): void => ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 - this.cx * k), dpr * (hgt / 2 - this.cz * k));
    const flat = (): void => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const base = Math.max(3, Math.min(9, 2.2 + k * 9));
    const quiet = this.course !== null;

    // casing first for all pistes, then the colours, so junctions read as one network
    world();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.white;
    ctx.lineWidth = (base + 3) / k;
    for (const s of g.pistes) if (s.piste.difficulty !== 'freeride') ctx.stroke(s.path);
    ctx.globalAlpha = quiet ? 0.4 : 1;
    for (const s of g.pistes) {
      const free = s.piste.difficulty === 'freeride';
      const hot = this.hover?.type === 'piste' && this.hover.shape === s;
      if (free) {
        ctx.setLineDash([(base * 1.8) / k, (base * 1.9) / k]);
        ctx.strokeStyle = C.ink;
        ctx.lineWidth = (base + 1.6) / k;
        ctx.stroke(s.path);
      }
      ctx.strokeStyle = DIFF[s.piste.difficulty];
      ctx.lineWidth = (base * (free ? 0.75 : 1) + (hot ? 2.5 : 0)) / k;
      ctx.stroke(s.path);
      if (free) ctx.setLineDash([]);
    }
    ctx.globalAlpha = quiet ? 0.5 : 1;

    ctx.lineCap = 'butt';
    for (const s of g.lifts) {
      const hot = this.hover?.type === 'lift' && this.hover.shape === s;
      ctx.strokeStyle = C.white;
      ctx.lineWidth = 5 / k;
      ctx.stroke(s.path);
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = (hot ? 3.2 : 1.8) / k;
      ctx.stroke(s.path);
    }
    flat();
    if (!quiet && k > 0.16) this.drawArrows(g, base);
    this.drawStations(g);
    ctx.globalAlpha = 1;
    if (this.course) this.drawCourse(this.course);
    this.drawPlaces(g.meta);
    ctx.globalAlpha = quiet ? 0.5 : 1;
    this.drawLiftSigns(g);
    ctx.globalAlpha = 1;
    if (!quiet) this.drawRefs(g, base);
    if (!quiet) this.drawTargets(g.meta);
    if (!quiet) this.drawNames(g, base);
    if (this.player) this.drawPlayer(this.player);
    this.drawScale();
  }

  private drawArrows(g: MapGeometry, base: number): void {
    const { ctx, k } = this;
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    const gap = 130 / k;
    const r = base * 0.36;
    for (const s of g.pistes) {
      if (!this.boxVisible(s.box)) continue;
      const len = s.piste.length || lineLength(s.piste.line);
      for (let d = gap * 0.5; d < len; d += gap) {
        const p = pointAt(s.piste.line, d);
        const x = this.sx(p.x);
        const y = this.sy(p.z);
        const c = Math.cos(p.a);
        const n = Math.sin(p.a);
        if (s.piste.difficulty === 'freeride') continue;
        ctx.beginPath();
        ctx.moveTo(x - c * r + n * r, y - n * r - c * r);
        ctx.lineTo(x + c * r * 0.6, y + n * r * 0.6);
        ctx.lineTo(x - c * r - n * r, y - n * r + c * r);
        ctx.stroke();
      }
    }
  }

  private drawStations(g: MapGeometry): void {
    const { ctx, k } = this;
    for (const s of g.lifts) {
      if (!this.boxVisible(s.box)) continue;
      const l = s.lift.line;
      ctx.fillStyle = C.ink;
      if (k > 0.13) {
        for (let i = 2; i < l.length - 2; i += 2) {
          const a = Math.atan2(l[i + 3] - l[i - 1], l[i + 2] - l[i - 2]);
          const x = this.sx(l[i]);
          const y = this.sy(l[i + 1]);
          ctx.strokeStyle = C.ink;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(x - Math.sin(a) * 4, y + Math.cos(a) * 4);
          ctx.lineTo(x + Math.sin(a) * 4, y - Math.cos(a) * 4);
          ctx.stroke();
        }
      }
      for (const i of [0, l.length - 2]) {
        const x = this.sx(l[i]);
        const y = this.sy(l[i + 1]);
        ctx.fillStyle = C.white;
        ctx.fillRect(x - 5, y - 5, 10, 10);
        ctx.fillStyle = C.ink;
        ctx.fillRect(x - 3.2, y - 3.2, 6.4, 6.4);
        this.claim(x - 5, y - 5, 10, 10);
      }
    }
  }

  private drawLiftSigns(g: MapGeometry): void {
    const { ctx, k } = this;
    for (const s of g.lifts) {
      if (s.length * k < 80 || !this.boxVisible(s.box)) continue;
      const l = s.lift.line;
      const mid = pointAt(l, s.length * 0.5);
      const x = this.sx(mid.x);
      const y = this.sy(mid.z);
      if (!this.claim(x - 13, y - 13, 26, 26)) continue;
      ctx.beginPath();
      ctx.arc(x, y, 12.5, 0, 7);
      ctx.fillStyle = C.white;
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      const img = iconImage(liftIcon(s.lift.type), C.ink, this.redraw);
      if (img.complete) ctx.drawImage(img, x - 9, y - 9, 18, 18);
    }
  }

  private drawRefs(g: MapGeometry, base: number): void {
    const { ctx, k } = this;
    const r = Math.max(8, base + 2.5);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const placed: { ref: string; x: number; y: number }[] = [];
    for (let i = g.pistes.length - 1; i >= 0; i--) {
      const s = g.pistes[i];
      const p = s.piste;
      if (!p.ref || p.length * k < 34 || !this.boxVisible(s.box)) continue;
      const label = p.ref.length > 4 ? p.ref.slice(0, 4) : p.ref;
      ctx.font = `700 ${label.length > 2 ? r * 0.95 : r * 1.2}px ${FONT}`;
      for (const f of [0.4, 0.62, 0.22]) {
        const q = pointAt(p.line, p.length * f);
        const x = this.sx(q.x);
        const y = this.sy(q.z);
        if (placed.some((o) => o.ref === p.ref && Math.hypot(o.x - x, o.y - y) < 170) || !this.claim(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2)) continue;
        placed.push({ ref: p.ref, x, y });
        ctx.beginPath();
        ctx.arc(x, y, r, 0, 7);
        ctx.fillStyle = DIFF[p.difficulty];
        ctx.fill();
        ctx.strokeStyle = C.white;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = p.difficulty === 'freeride' ? C.ink : C.white;
        ctx.fillText(label, x, y + 0.5);
        break;
      }
    }
  }

  private drawNames(g: MapGeometry, base: number): void {
    const { ctx, k } = this;
    const size = k > 0.4 ? 13.5 : 12;
    ctx.font = `600 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const drawn = new Set<string>();
    const byLength = [...g.pistes].sort((a, b) => b.piste.length - a.piste.length);
    for (const s of byLength) {
      const p = s.piste;
      if (!p.name || isGeneric(p) || drawn.has(p.name) || !this.boxVisible(s.box)) continue;
      const tw = ctx.measureText(p.name).width;
      if (p.length * k < tw * 1.25) continue;
      for (const f of [0.55, 0.75, 0.3]) {
        const a = pointAt(p.line, p.length * f - tw / 2 / k);
        const b = pointAt(p.line, p.length * f + tw / 2 / k);
        const chord = Math.hypot(b.x - a.x, b.z - a.z) * k;
        if (chord < tw * 0.93) continue;
        let ang = Math.atan2(b.z - a.z, b.x - a.x);
        if (Math.abs(ang) > Math.PI / 2) ang += Math.PI;
        const x = this.sx((a.x + b.x) / 2);
        const y = this.sy((a.z + b.z) / 2);
        const c = Math.abs(Math.cos(ang));
        const n = Math.abs(Math.sin(ang));
        const bw = tw * c + size * n;
        const bh = tw * n + size * c;
        const off = base / 2 + 5;
        const ox = Math.sin(ang) * off;
        const oy = -Math.cos(ang) * off;
        if (!this.claim(x + ox - bw / 2, y + oy - bh / 2, bw, bh)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(ang);
        this.halo(p.name, 0, -off, p.difficulty === 'freeride' ? C.ink : DIFF[p.difficulty]);
        ctx.restore();
        drawn.add(p.name);
        break;
      }
    }
    if (k < 0.24) return;
    ctx.font = `500 ${size - 1}px ${FONT}`;
    ctx.textAlign = 'left';
    for (const s of g.lifts) {
      const l = s.lift.line;
      const x = this.sx(l[l.length - 2]) + 9;
      const y = this.sy(l[l.length - 1]) + 4;
      if (!s.lift.name) continue;
      const tw = ctx.measureText(s.lift.name).width;
      if (this.claim(x, y - 11, tw, 14)) this.halo(s.lift.name, x, y, C.ink);
    }
  }

  private drawPlaces(meta: ResortMeta): void {
    const { ctx, k } = this;
    const order = { peak: 0, village: 1, pass: 2, hut: 3 } as const;
    const places = [...meta.places].sort((a, b) => order[a.kind] - order[b.kind] || (b.altitude ?? 0) - (a.altitude ?? 0));
    ctx.textBaseline = 'alphabetic';
    for (const p of places) {
      const x = this.sx(p.x);
      const y = this.sy(p.z);
      if (x < -80 || y < -20 || x > this.w + 80 || y > this.hgt + 20) continue;
      if (p.kind === 'hut') {
        if (k < 0.2 || !this.claim(x - 9, y - 9, 18, 18)) continue;
        ctx.fillStyle = C.white;
        ctx.fillRect(x - 9, y - 9, 18, 18);
        const img = iconImage('hut', C.ink, this.redraw);
        if (img.complete) ctx.drawImage(img, x - 7, y - 7, 14, 14);
        ctx.font = `500 11.5px ${FONT}`;
        ctx.textAlign = 'left';
        if (this.claim(x + 12, y - 7, ctx.measureText(p.name).width, 13)) this.halo(p.name, x + 12, y + 4, C.ink);
        continue;
      }
      ctx.textAlign = 'center';
      if (p.kind === 'village') {
        ctx.font = `700 15px ${FONT}`;
        const tw = ctx.measureText(p.name).width;
        // the stations stand in the village, so its name may have to move aside
        for (const [ox, oy] of [[0, 0], [0, 26], [0, -26], [-tw * 0.7, 0], [tw * 0.7, 0], [-tw * 0.6, 28], [-tw * 0.8, -28], [0, 44], [-tw - 14, 6]]) {
          if (!this.claim(x + ox - tw / 2, y + oy - 12, tw, 16)) continue;
          this.halo(p.name, x + ox, y + oy, C.ink);
          break;
        }
        continue;
      }
      ctx.font = `700 13px ${FONT}`;
      const tw = Math.max(ctx.measureText(p.name).width, 40);
      if (!this.claim(x - tw / 2, y - 24, tw, 42)) continue;
      ctx.beginPath();
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y + 4);
      ctx.lineTo(x - 6, y + 4);
      ctx.closePath();
      ctx.lineJoin = 'round';
      ctx.lineWidth = 4;
      ctx.strokeStyle = C.white;
      ctx.stroke();
      ctx.fillStyle = C.ink;
      ctx.fill();
      this.halo(p.name, x, y - 11, C.ink);
      if (p.altitude) {
        ctx.font = `500 11.5px ${FONT}`;
        this.halo(formatHeight(p.altitude, this.units), x, y + 16, C.ink);
      }
    }
  }

  private drawCourse(c: RaceCourse): void {
    const { ctx, dpr, k, w, hgt } = this;
    const path = toPath(c.line);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 - this.cx * k), dpr * (hgt / 2 - this.cz * k));
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 11 / k;
    ctx.stroke(path);
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 7.5 / k;
    ctx.stroke(path);
    ctx.strokeStyle = C.orange;
    ctx.lineWidth = 4.5 / k;
    ctx.stroke(path);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const total = lineLength(c.line);
    const scale = c.length > 0 ? total / c.length : 1;
    const marks = [{ name: this.t('start'), at: 0, end: true }, { name: this.t('finish'), at: c.length, end: true }, ...innerSections(c).map((s) => ({ ...s, end: false }))];
    ctx.textBaseline = 'middle';
    // names must not cross the line itself
    for (let d = 0; d < total; d += 9 / k) {
      const p = pointAt(c.line, d);
      this.labels.push(this.sx(p.x) - 5, this.sy(p.z) - 5, 10, 10);
    }
    for (const m of marks) {
      const p = pointAt(c.line, m.at * scale);
      const x = this.sx(p.x);
      const y = this.sy(p.z);
      ctx.beginPath();
      ctx.arc(x, y, m.end ? 6.5 : 4.5, 0, 7);
      ctx.fillStyle = m.end ? C.ink : C.white;
      ctx.fill();
      ctx.strokeStyle = m.end ? C.white : C.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = `${m.end ? 700 : 600} ${m.end ? 14 : 13}px ${FONT}`;
      const tw = ctx.measureText(m.name).width;
      for (let i = 0; i < NEAR.length; i += 3) {
        const gap = NEAR[i + 2];
        const lx = NEAR[i] > 0 ? x + gap : NEAR[i] < 0 ? x - gap - tw : x - tw / 2;
        const ly = y + NEAR[i + 1];
        if (!this.claim(lx, ly - 8, tw, 16)) continue;
        if (i >= 24) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(NEAR[i] > 0 ? lx - 3 : NEAR[i] < 0 ? lx + tw + 3 : x, NEAR[i] ? ly : ly - Math.sign(NEAR[i + 1]) * 9);
          ctx.strokeStyle = C.ink;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.textAlign = 'left';
        this.halo(m.name, lx, ly, C.ink);
        break;
      }
    }
  }

  private drawTargets(meta: ResortMeta): void {
    const { ctx } = this;
    for (const t of this.targets) {
      const line = t.kind === 'spawn' && t !== this.selected ? meta.spawns[t.index].line : null;
      if (line) this.descent(line, false);
    }
    const chosen = this.selected?.kind === 'spawn' ? meta.spawns[this.selected.index].line : null;
    if (chosen) this.descent(chosen, true);
    let top: MapTarget | null = this.selected;
    if (this.hover?.type === 'target') top = this.hover.target;
    for (const t of this.targets) if (t.kind === 'spawn' && t !== this.selected) this.pole(this.sx(t.x), this.sy(t.z), 18);
    const s = this.selected;
    if (s) {
      const x = this.sx(s.x);
      const y = this.sy(s.z);
      if (s.kind === 'spawn') this.pole(x, y, 30);
      else {
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, 7);
        ctx.strokeStyle = C.orange;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    }
    if (top) {
      const name = targetName(meta, top, this.lang);
      const x = this.sx(top.x);
      const y = this.sy(top.z) - (top.kind === 'spawn' ? 30 : 16);
      ctx.font = `700 14px ${FONT}`;
      const tw = ctx.measureText(name).width + 18;
      const lx = Math.max(6, Math.min(this.w - tw - 6, x - tw / 2));
      ctx.fillStyle = C.ink;
      ctx.fillRect(lx, y - 27, tw, 24);
      ctx.fillStyle = C.white;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, lx + 9, y - 14.5);
      this.labels.push(lx, y - 27, tw, 24);
    }
  }

  /** Line of a freeride descent: thin and dashed, because nothing marks it on the mountain. */
  private descent(line: number[], chosen: boolean): void {
    const { ctx } = this;
    ctx.beginPath();
    for (let i = 0; i < line.length; i += 2) ctx.lineTo(this.sx(line[i]), this.sy(line[i + 1]));
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = C.white;
    ctx.lineWidth = chosen ? 6 : 4;
    ctx.stroke();
    ctx.setLineDash(chosen ? [7, 5] : [4, 5]);
    ctx.strokeStyle = chosen ? C.orange : C.ink;
    ctx.lineWidth = chosen ? 3 : 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
  }

  /** Piste-edge pole, orange top as on the mountain. */
  private pole(x: number, y: number, len: number): void {
    const { ctx } = this;
    ctx.lineCap = 'round';
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - len);
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.lineWidth = 4;
    ctx.strokeStyle = C.ink;
    ctx.beginPath();
    ctx.moveTo(x, y + 1);
    ctx.lineTo(x, y - len * 0.55);
    ctx.stroke();
    ctx.strokeStyle = C.orange;
    ctx.beginPath();
    ctx.moveTo(x, y - len * 0.55);
    ctx.lineTo(x, y - len - 1);
    ctx.stroke();
  }

  private drawPlayer(p: MapPlayer): void {
    const { ctx } = this;
    if (p.others) {
      ctx.fillStyle = C.ink;
      ctx.strokeStyle = C.white;
      ctx.lineWidth = 2;
      for (let i = 0; i < p.othersCount; i++) {
        ctx.beginPath();
        ctx.arc(this.sx(p.others[i * 2]), this.sy(p.others[i * 2 + 1]), 3, 0, 7);
        ctx.stroke();
        ctx.fill();
      }
    }
    ctx.save();
    ctx.translate(this.sx(p.x), this.sy(p.z));
    ctx.rotate(p.heading);
    playerArrow(ctx, 13);
    ctx.restore();
  }

  private drawScale(): void {
    const { ctx, k, w, hgt } = this;
    const imperial = this.units === 'imperial';
    const unit = imperial ? 1609.344 : 1000;
    const steps = [0.05, 0.1, 0.2, 0.5, 1, 2, 5];
    let v = steps[0];
    for (const s of steps) if (s * unit * k <= 150) v = s;
    const px = v * unit * k;
    const x = w - 24 - px;
    const y = hgt - 38;
    ctx.fillStyle = C.white;
    ctx.fillRect(x - 2, y - 2, px + 4, 9);
    ctx.fillStyle = C.ink;
    ctx.fillRect(x, y, px, 5);
    ctx.fillStyle = C.white;
    ctx.fillRect(x + px / 4, y + 1.5, px / 4, 2);
    ctx.fillRect(x + (px * 3) / 4 - 1.5, y + 1.5, px / 4, 2);
    ctx.font = `600 12px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    this.halo(imperial ? `${num(v, v < 1 ? 2 : 0, this.lang)}\u00a0mi` : formatDistance(v * 1000, 'metric', this.lang), w - 24, y - 7, C.ink);
    ctx.textAlign = 'center';
    this.halo('N', w - 32, y - 52, C.ink);
    ctx.beginPath();
    ctx.moveTo(w - 32, y - 48);
    ctx.lineTo(w - 26, y - 28);
    ctx.lineTo(w - 32, y - 32);
    ctx.lineTo(w - 38, y - 28);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = C.ink;
    ctx.fill();
  }

  private halo(text: string, x: number, y: number, colour: string): void {
    const { ctx } = this;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.lineWidth = 4;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = colour;
    ctx.fillText(text, x, y);
  }

  private claimBox(el: HTMLElement): void {
    const { u } = this;
    if (el.offsetWidth) this.labels.push(el.offsetLeft / u, el.offsetTop / u, el.offsetWidth / u, el.offsetHeight / u);
  }

  private boxVisible(b: Box): boolean {
    return this.sx(b.x1) > -20 && this.sx(b.x0) < this.w + 20 && this.sy(b.z1) > -20 && this.sy(b.z0) < this.hgt + 20;
  }

  /** Reserves a label rectangle, false if it leaves the sheet or something is already printed there. */
  private claim(x: number, y: number, w: number, hh: number): boolean {
    const l = this.labels;
    if (x < 4 || y < 4 || x + w > this.w - 4 || y + hh > this.hgt - 4) return false;
    for (let i = 0; i < l.length; i += 4) if (x < l[i] + l[i + 2] && x + w > l[i] && y < l[i + 1] + l[i + 3] && y + hh > l[i + 1]) return false;
    l.push(x, y, w, hh);
    return true;
  }
}

export function playerArrow(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r * 0.72, r * 0.8);
  ctx.lineTo(0, r * 0.42);
  ctx.lineTo(-r * 0.72, r * 0.8);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = C.white;
  ctx.lineWidth = r * 0.62;
  ctx.stroke();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = r * 0.26;
  ctx.stroke();
  ctx.fillStyle = C.orange;
  ctx.fill();
}

export function disc(difficulty: string, ref?: string): HTMLElement {
  return h('i', { class: `disc d-${difficulty}${ref && ref.length > 2 ? ' disc-long' : ''}` }, ref ? ref.slice(0, 4) : '');
}

export function spawnTargets(meta: ResortMeta): MapTarget[] {
  return meta.spawns.map((s, index) => ({ kind: 'spawn' as const, index, x: s.x, z: s.z }));
}

export function liftTargets(meta: ResortMeta): MapTarget[] {
  return meta.lifts.flatMap((l, index) => {
    const n = l.line.length;
    if (n < 4) return [];
    return [
      { kind: 'lift_top' as const, index, x: l.line[n - 2], z: l.line[n - 1] },
      { kind: 'lift_bottom' as const, index, x: l.line[0], z: l.line[1] },
    ];
  });
}

/** Data call an unnamed piste "Piste 12"; its number is already on the disc. */
function isGeneric(p: { name: string; ref?: string }): boolean {
  return p.name === 'Piste' || p.name === `Piste ${p.ref}`;
}

export function pisteName(p: { name: string; ref?: string }, lang: Lang): string {
  if (!p.name) return translate('unnamed_piste', lang);
  return isGeneric(p) ? `${translate('piste', lang)} ${p.ref ?? ''}`.trim() : p.name;
}

const spawnCache = new WeakMap<ResortMeta, (Piste | null)[]>();

/** Piste that a start point leads onto. */
export function spawnPiste(meta: ResortMeta, index: number): Piste | null {
  let list = spawnCache.get(meta);
  if (!list) {
    list = meta.spawns.map((s) => {
      if (s.kind === 'freeride' || s.kind === 'race') return null;
      let best = 45;
      let out: Piste | null = null;
      for (const p of meta.pistes) {
        // the piste that starts here wins over one that only passes by
        const d = distanceTo(p.line, s.x, s.z) + 0.1 * Math.hypot(p.line[0] - s.x, p.line[1] - s.z);
        if (d < best) {
          best = d;
          out = p;
        }
      }
      return out;
    });
    spawnCache.set(meta, list);
  }
  return list[index] ?? null;
}

export function targetName(meta: ResortMeta, t: MapTarget, lang: Lang): string {
  return t.kind === 'spawn' ? startName(meta.spawns[t.index].name, lang) : meta.lifts[t.index].name || translate('unnamed_lift', lang);
}

export function targetSub(meta: ResortMeta, t: MapTarget, lang: Lang): string {
  if (t.kind === 'spawn') {
    const s = meta.spawns[t.index];
    const kind = translate('spawn_' + s.kind, lang);
    if (s.kind === 'freeride' && s.slope) return `${kind}, ${s.slope}°`;
    const p = spawnPiste(meta, t.index);
    return p ? `${kind}, ${translate('diff_' + p.difficulty, lang)}` : kind;
  }
  return translate(t.kind, lang);
}

function inside(b: Box, x: number, z: number, m: number): boolean {
  return x > b.x0 - m && x < b.x1 + m && z > b.z0 - m && z < b.z1 + m;
}

function sameHit(a: Hit, b: Hit): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'target') return a.target === (b as typeof a).target;
  return a.shape === (b as typeof a).shape;
}

const HOLDERS: [RegExp, string][] = [
  [/swisstopo/i, 'swisstopo'],
  [/tirol/i, 'Land Tirol'],
  [/ÚGKK|GKÚ|skgeodesy/i, 'ÚGKK SR'],
  [/copernicus/i, 'Copernicus'],
];

/** One line for the map edge; the full wording is on the credits sheet and in the tooltip. */
function shortCredits(list: string[]): string {
  const names = ['OpenStreetMap'];
  for (const a of list) for (const [re, n] of HOLDERS) if (re.test(a) && !names.includes(n)) names.push(n);
  return '© ' + names.join(', ');
}

/** Section list without the start and finish entries, which the interface names itself. */
export function innerSections(c: RaceCourse): RaceCourse['sections'] {
  return c.sections.filter((s) => s.at > 1 && s.at < c.length - 1);
}

/** Turns a grey hillshade into the cool, light paper of a printed winter map. */
function printPaper(img: ImageBitmap): HTMLCanvasElement {
  const s = Math.min(1, 2048 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  const x = c.getContext('2d')!;
  x.drawImage(img, 0, 0, c.width, c.height);
  // screen lifts the shadows to a blue tint, multiply keeps the lit slopes off pure white
  x.globalCompositeOperation = 'screen';
  x.fillStyle = '#a4c0d9';
  x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'multiply';
  x.fillStyle = '#f4f8fc';
  x.fillRect(0, 0, c.width, c.height);
  // the sheet fades out at the edge of the surveyed area
  x.globalCompositeOperation = 'destination-out';
  const f = Math.round(c.width * 0.06);
  for (const [x0, y0, x1, y1] of [[0, 0, f, 0], [c.width, 0, c.width - f, 0], [0, 0, 0, f], [0, c.height, 0, c.height - f]]) {
    const g = x.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, '#000');
    g.addColorStop(1, 'transparent');
    x.fillStyle = g;
    x.fillRect(0, 0, c.width, c.height);
  }
  return c;
}
