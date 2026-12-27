import { centred } from '../core/stance';
import type { SkierState } from '../core/types';
import { h } from './dom';
import { intStr, num, type Lang } from './format';
import { translate } from './i18n';
import { ZONES, type InstrumentId } from './lessons';

const DEG = 180 / Math.PI;

function table(n: number, f: (i: number) => string): string[] {
  return Array.from({ length: n }, (_, i) => f(i));
}
/** Transforms are written from tables: no strings are built while skiing. */
const SHIFT = table(201, (i) => `translateX(${i / 2}%)`);
const ROT = table(181, (i) => `rotate(${i - 90}deg)`);
const GROW = table(101, (i) => `scaleY(${i / 100})`);
const SLIDE = table(41, (i) => `translateX(${(i - 20) * 0.6}px)`);
const SIZE = table(36, (i) => `scale(${0.62 + i * 0.018})`);
const TENTHS = table(101, (i) => (i / 10).toFixed(1));
const TENTHS_SK = TENTHS.map((s) => s.replace('.', ','));

type Kind = InstrumentId | 'balance';

/** Small drawings, 48 x 48; `mv` and `mw` are the moving parts. */
const PICTURES: Record<Kind, string> = {
  edge: '<path class="p-snow" d="M2 38h44"/><g class="mv" style="transform-origin:24px 37px"><path class="p-ink" d="M12 36h24"/><path class="p-body" d="M18 34V22c0-6 3-9 6-9s6 3 6 9v12z"/></g>',
  outside: '<path class="p-snow" d="M4 42h40"/><g class="mv" style="transform-origin:15px 40px"><path class="p-body" d="M9 40V10h12v30z"/></g><g class="mw" style="transform-origin:33px 40px"><path class="p-body" d="M27 40V10h12v30z"/></g>',
  balance: '<path class="p-snow" d="M4 42h40"/><g class="mv" style="transform-origin:15px 40px"><path class="p-body" d="M9 40V10h12v30z"/></g><g class="mw" style="transform-origin:33px 40px"><path class="p-body" d="M27 40V10h12v30z"/></g>',
  skid: '<path class="p-snow" d="M24 46V4M18 10l6-6 6 6"/><g class="mv" style="transform-origin:24px 27px"><path class="p-body" d="M20.500 42V16c0-4 1.500-6 3.500-6s3.500 2 3.500 6v26z"/></g>',
  foreaft: '<path class="p-snow" d="M2 42h44"/><path class="p-ink" d="M4 38h36l5-3"/><path class="p-boot" d="M16 37V21h10v8l8 4v4z"/><g class="mv"><path class="p-mark" d="M22 6v12M17.500 13.500L22 18l4.500-4.500"/></g>',
  radius: '<g class="mv" style="transform-origin:24px 24px"><path class="p-snow" d="M40 40L12 40"/><path class="p-ink" d="M12 40A28 28 0 0 1 40 12"/><circle class="p-dot" cx="40" cy="40" r="3"/></g>',
  g: '<path class="p-snow" d="M4 42h40"/><g class="mv" style="transform-origin:24px 41px"><path class="p-body" d="M10 41l4-20h20l4 20z"/><path class="p-ink" d="M19 20a5 5 0 1 1 10 0"/></g>',
};

const UNITS: Record<Kind, string> = { edge: '°', outside: '\u00a0%', balance: '\u00a0%', skid: '\u00a0%', foreaft: '\u00a0cm', radius: '\u00a0m', g: '\u00a0g' };

/** Position on the scale, 0..1. */
function place(kind: Kind, v: number): number {
  switch (kind) {
    case 'edge':
      return v / 70;
    case 'foreaft':
      return (v + 20) / 40;
    case 'radius':
      return Math.log(Math.max(5, v) / 5) / Math.log(20);
    case 'g':
      return v / 3.5;
    default:
      return v / 100;
  }
}

export class Instrument {
  readonly el: HTMLElement;
  readonly kind: Kind;
  private readonly value = document.createTextNode('');
  private readonly unit = document.createTextNode('');
  private readonly mark = h('i', { class: 'ins-mark' });
  private readonly mv: SVGElement | null;
  private readonly mw: SVGElement | null;
  private lastText = '';
  private lastUnit = '';
  private lastPos = -1;
  private lastA = -1;
  private lastB = -1;
  private lastOk = -1;
  private smooth = 0;
  private turning = false;
  private readonly lo: number;
  private readonly hi: number;
  private readonly tenths: string[];
  private readonly straight: string;

  constructor(id: InstrumentId, lang: Lang, zone?: readonly [number, number]) {
    [this.lo, this.hi] = zone ?? ZONES[id];
    this.kind = id === 'outside' && this.hi <= 65 ? 'balance' : id;
    this.tenths = lang === 'sk' ? TENTHS_SK : TENTHS;
    this.straight = translate('ins_straight', lang);
    const t = (k: string): string => translate(`ins_${this.kind}${k}`, lang);
    const a = clamp01(place(this.kind, this.lo));
    const b = clamp01(place(this.kind, this.hi));
    const pic = h('div', { class: 'ins-pic', 'aria-hidden': 'true', html: `<svg viewBox="0 0 48 48">${PICTURES[this.kind]}</svg>` });
    this.mv = pic.querySelector('.mv');
    this.mw = pic.querySelector('.mw');
    this.el = h(
      'div',
      { class: `ins ins-${this.kind}` },
      pic,
      h(
        'div',
        { class: 'ins-body' },
        h('div', { class: 'ins-top' }, h('span', null, t('')), h('b', null, this.value, this.unit)),
        h('div', { class: 'ins-scale' }, h('i', { class: 'ins-zone', '--a': a, '--b': b }), this.mark),
        h('div', { class: 'ins-ends' }, h('span', null, t('_lo')), h('span', null, t('_hi'))),
      ),
    );
  }

  /** Demonstration in the lesson overview: marker in the middle of the good field. */
  showExample(lang: Lang): void {
    const v = this.kind === 'radius' ? Math.sqrt(this.lo * this.hi) : (this.lo + this.hi) / 2;
    this.paint(v);
    this.write(this.kind === 'g' ? num(v, 1, lang) : intStr(v), UNITS[this.kind]);
    if (this.kind === 'outside') this.bars(100 - v);
  }

  update(s: SkierState): void {
    const l = s.skis[0].load;
    const r = s.skis[1].load;
    const sum = l + r;
    const main = l > r ? s.skis[0] : s.skis[1];
    const curve = Math.abs(s.curvature);
    this.turning = curve > (this.turning ? 0.008 : 0.015);
    let v = 0;
    let text = '';
    switch (this.kind) {
      case 'edge':
        v = this.ease(sum > 50 ? Math.abs(main.edge) * DEG : 0);
        text = intStr(v);
        break;
      case 'outside': {
        const outer = s.curvature > 0 ? l : r;
        if (!this.turning || sum < 50) {
          this.write(this.straight, '');
          this.move(0.5);
          this.ok(-1);
          this.bars(sum > 50 ? (r / sum) * 100 : 50);
          this.smooth = 50;
          return;
        }
        v = this.ease((outer / sum) * 100);
        this.bars((r / sum) * 100);
        text = intStr(v);
        break;
      }
      case 'balance':
        v = this.ease(sum > 50 ? (r / sum) * 100 : 50);
        this.bars(v);
        text = intStr(v >= 50 ? v : 100 - v);
        break;
      case 'skid':
        v = this.ease(s.skid * 100);
        text = intStr(v);
        break;
      case 'foreaft':
        v = this.ease(centred(s) * 100);
        text = intStr(v);
        break;
      case 'radius':
        if (!this.turning) {
          this.write(this.straight, '');
          this.move(1);
          this.ok(-1);
          return;
        }
        // smoothing in curvature: the radius itself runs to infinity between turns
        v = 1 / Math.max(0.004, this.ease(curve));
        text = intStr(v);
        break;
      case 'g':
        v = this.ease(s.g);
        text = this.tenths[Math.min(100, Math.max(0, Math.round(v * 10)))];
        break;
    }
    this.write(text, UNITS[this.kind]);
    this.paint(v, s.curvature);
  }

  private paint(v: number, curvature = 1): void {
    this.move(place(this.kind, v));
    this.ok(v >= this.lo && v <= this.hi ? 1 : 0);
    let a = -1;
    let t: string[] = ROT;
    if (this.kind === 'edge') a = 90 + clamp(Math.round(v), 0, 75);
    else if (this.kind === 'skid') a = 90 + clamp(Math.round(v * 0.7), 0, 75);
    else if (this.kind === 'foreaft') {
      a = clamp(Math.round(v) + 20, 0, 40);
      t = SLIDE;
    } else if (this.kind === 'g') {
      a = clamp(Math.round(v * 10), 0, 35);
      t = SIZE;
    } else if (this.kind === 'radius') {
      a = curvature >= 0 ? 90 : 0;
    }
    if (a >= 0 && a !== this.lastA && this.mv) {
      this.lastA = a;
      this.mv.style.transform = t[a];
    }
  }

  private bars(right: number): void {
    const r = clamp(Math.round(right), 0, 100);
    if (r === this.lastB) return;
    this.lastB = r;
    if (this.mv) this.mv.style.transform = GROW[100 - r];
    if (this.mw) this.mw.style.transform = GROW[r];
  }

  private move(f: number): void {
    const p = Math.round(clamp01(f) * 200);
    if (p === this.lastPos) return;
    this.lastPos = p;
    this.mark.style.transform = SHIFT[p];
  }

  private ok(v: number): void {
    if (v === this.lastOk) return;
    this.lastOk = v;
    this.el.classList.toggle('good', v === 1);
  }

  private write(text: string, unit: string): void {
    if (text !== this.lastText) {
      this.lastText = text;
      this.value.data = text;
    }
    if (unit !== this.lastUnit) {
      this.lastUnit = unit;
      this.unit.data = unit;
    }
  }

  /** Readable, not twitchy: about 0.15 s time constant at the 20 Hz update rate. */
  private ease(v: number): number {
    this.smooth += (v - this.smooth) * 0.3;
    return this.smooth;
  }
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const clamp01 = (v: number): number => clamp(v, 0, 1);
