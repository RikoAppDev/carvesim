import type { LiftCue } from '../lifts';
import { FirstRide, HINTS, nextMove, OneButton, type TouchHint, type TouchHold, type TouchMove, type TouchScene, type TouchState } from '../game/touch';
import { h, ico } from './dom';
import type { IconName } from './icons';
import { translate } from './i18n';
import type { LiftType } from '../core/types';
import type { Standing } from './notices';

const STORE = 'skier.touch.v1';

/** Buttons that work for as long as they are held; the others act when the finger leaves them. */
const HOLDS: Partial<Record<TouchMove, TouchHold>> = { go: 'go', off: 'go', wedge: 'wedge' };
export const SIGNS: Record<TouchMove, IconName> = {
  go: 'up', off: 'up', fast: 'fast', leave: 'exit', skipqueue: 'skip', skipride: 'skip', skipwalk: 'skip', board: 'chair_lift', feetoff: 'skis', feeton: 'skis', way: 'way',
  wedge: 'wedge', map: 'map', camera: 'eye', restart: 'restart',
};

/** Seconds for which a learned movement is ticked off. */
const PRAISE = 1.1;

/** Arrows at the edge of the stick. */
const WAYS =
  '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 28l-4 4 4 4M55 28l4 4-4 4M28 9l4-4 4 4M28 55l4 4 4-4"/></svg>';

/* Every string that moves something on the picture exists once, so that a moving thumb leaves no garbage behind. */
const shiftX: string[] = [];
const shiftY: string[] = [];
const toX = (px: number) => (shiftX[px + 2000] ??= `translateX(${px}px)`);
const toY = (px: number) => (shiftY[px + 2000] ??= `translateY(${px}px)`);

/** Moves an element on both axes, whole pixels, and only when it has moved. */
class Mover {
  readonly el: HTMLElement;
  private readonly inner: HTMLElement;
  private x = NaN;
  private y = NaN;
  constructor(cls: string, ...children: (Node | string)[]) {
    this.inner = h('i', null, ...children);
    this.el = h('i', { class: cls }, this.inner);
  }
  to(x: number, y: number): void {
    x = Math.round(x);
    y = Math.round(y);
    if (x !== this.x) this.el.style.transform = toX((this.x = x));
    if (y !== this.y) this.inner.style.transform = toY((this.y = y));
  }
}

export interface TouchHost {
  /** The run is on and no menu covers it. */
  live(): boolean;
  act(m: TouchMove): void;
  pause(): void;
  /** A finger has come to the picture for the first time, or a key has taken over. */
  used(touch: boolean): void;
  /** Shows how a movement goes, or takes the hint away. */
  hint(s: Standing | null): void;
}

/**
 * Everything that fingers find on the picture: the stick in its corner, the pause, the small map, and one place at the
 * other thumb that holds the jump or the one thing that is done next here.
 */
export class TouchLayer {
  readonly el: HTMLElement;
  private readonly knob: Mover;
  private readonly stick: HTMLElement;
  private readonly jump: HTMLButtonElement;
  private readonly jumpWord = h('span');
  private readonly halt: HTMLButtonElement;
  private readonly chart: HTMLButtonElement;
  private readonly act: HTMLButtonElement;
  private readonly actWord = h('span');
  private actSign = ico('up');
  private readonly one = new OneButton();
  private readonly first: FirstRide;
  private shown = false;
  private stickOn = false;
  private stickHeld = false;
  private jumpOn = true;
  private chartOn = true;
  private hintOn: TouchHint | null = null;
  private praise = 0;
  private lang: 'sk' | 'en' = 'sk';
  private cue: LiftCue | null = null;
  private type: LiftType | null = null;
  private wide = false;
  /** Pointers that hold the jump and the other button. */
  private jumper = -1;
  private actor = -1;

  constructor(
    private view: HTMLElement,
    private readonly state: TouchState,
    private readonly host: TouchHost,
  ) {
    this.knob = new Mover('touch-knob', h('i'));
    this.stick = h('div', { class: 'touch-stick away' }, h('i', { class: 'touch-ring', html: WAYS }), this.knob.el);
    this.jump = h('button', { type: 'button', class: 'touch-disc touch-jump', tabindex: '-1' }, ico('jump'), this.jumpWord);
    this.halt = h('button', { type: 'button', class: 'touch-disc touch-pause', tabindex: '-1' }, ico('pause'));
    this.chart = h('button', { type: 'button', class: 'touch-map', tabindex: '-1' });
    this.act = h('button', { type: 'button', class: 'touch-move away', tabindex: '-1' }, this.actSign, this.actWord);
    this.el = h('div', { class: 'touch-layer', hidden: true }, this.stick, h('div', { class: 'touch-side' }, this.jump, this.act), this.chart, this.halt);
    this.press(this.jump, () => 'jump', null, (id) => (this.jumper = id), () => this.one.ready);
    this.press(this.halt, () => null, () => this.host.pause());
    this.press(this.chart, () => null, () => this.host.act('map'));
    this.press(
      this.act,
      () => HOLDS[this.one.shown!] ?? null,
      () => this.one.shown && this.host.act(this.one.shown),
      (id) => (this.actor = id),
      () => this.one.shown !== null && this.one.ready,
    );
    this.first = new FirstRide(remembered());
    this.bind();
    this.size();
  }

  /** Texts in the language of the player. */
  words(lang: 'sk' | 'en'): void {
    this.lang = lang;
    const t = (k: string) => translate(k, lang);
    this.jumpWord.textContent = t('tm_jump');
    this.halt.setAttribute('aria-label', t('act_pause'));
    this.chart.setAttribute('aria-label', t('act_map'));
    if (this.one.shown) this.actWord.textContent = t(this.wordFor(this.one.shown));
    this.hintOn = null;
  }

  private wordFor(m: TouchMove): string {
    if (m === 'go') return this.cue === 'gate' ? 'tm_enter' : 'tm_go';
    if (m === 'off') return this.type === 'drag_lift' ? 'tm_letgo' : 'tm_off';
    return `tm_${m}`;
  }


  /** The controls come with the first finger and go with the first key. */
  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.el.hidden = !on;
    if (on) this.size();
    if (!on) {
      this.hintOn = null;
      this.host.hint(null);
    }
    this.host.used(on);
  }

  /** The picture has another size. A device that was turned round has other fingers on it. */
  size(): void {
    const w = this.view.clientWidth || innerWidth;
    const hh = this.view.clientHeight || innerHeight;
    const wide = w > hh;
    if (wide !== this.wide) this.state.release();
    this.wide = wide;
    this.state.size(w, hh);
    this.stick.style.setProperty('--reach', `${Math.round(this.state.reach)}px`);
    // The style sheet knows the corner and what of it belongs to the system.
    const r = this.stick.getBoundingClientRect();
    if (r.width > 0) this.state.place(r.left + r.width / 2, r.top + r.height / 2);
  }

  /** One picture. `s` tells what the player sees around him. */
  update(dt: number, s: TouchScene, cue: LiftCue | null, type: LiftType | null): void {
    if (!this.shown) return;
    const t = this.state;
    if (t.steers !== this.stickOn) {
      this.stickOn = t.steers;
      this.stick.classList.toggle('away', !t.steers);
    }
    if (t.held !== this.stickHeld) {
      this.stickHeld = t.held;
      this.stick.classList.toggle('held', t.held);
    }
    this.knob.to(t.x * t.reach, t.y * t.reach);
    const skis = !s.riding && s.foot === 'skis';
    this.learn(dt, s, skis);
    if (cue !== this.cue || type !== this.type) {
      this.cue = cue;
      this.type = type;
      if (this.one.shown) this.dress(this.one.shown);
    }
    if (this.one.update(dt, nextMove(s), this.jumper >= 0 || this.actor >= 0)) {
      const m = this.one.shown;
      this.drop();
      this.act.classList.toggle('away', m === null);
      if (m) this.dress(m);
    }
    const jump = skis && !s.waiting && this.one.shown === null;
    if (jump !== this.jumpOn) {
      this.jumpOn = jump;
      this.jump.classList.toggle('away', !jump);
    }
    const chart = !s.riding && s.game !== 'school' && !s.waiting;
    if (chart !== this.chartOn) {
      this.chartOn = chart;
      this.chart.classList.toggle('away', !chart);
    }
  }

  private dress(m: TouchMove): void {
    this.act.dataset.move = m;
    this.actWord.textContent = translate(this.wordFor(m), this.lang);
    const sign = ico(m === 'board' && this.type ? this.type : SIGNS[m]);
    this.actSign.replaceWith(sign);
    this.actSign = sign;
  }

  /** What the button did is over; the finger on it holds nothing any more. */
  private drop(): void {
    if (this.actor < 0) return;
    this.state.up(this.actor, true);
    this.actor = -1;
    this.act.classList.remove('held');
  }

  private learn(dt: number, s: TouchScene, skis: boolean): void {
    const f = this.first;
    if (f.over && this.praise <= 0 && this.hintOn === null) return;
    const was = this.hintOn;
    if (f.update(dt, s.game === 'school' && skis && s.mode !== 'crash' && !s.waiting, s.speed, this.state)) {
      remember(f.done);
      if (was && f.done[was]) {
        this.praise = PRAISE;
        this.host.hint({ text: translate(`th_${was}`, this.lang), kind: 'hint', done: true });
      }
    }
    if (this.praise > 0) {
      this.praise -= dt;
      if (this.praise > 0) return;
      this.hintOn = null;
      this.host.hint(null);
    }
    if (f.hint === this.hintOn) return;
    this.hintOn = f.hint;
    this.host.hint(f.hint && { text: translate(`th_${f.hint}`, this.lang), kind: 'hint', mark: `thumb:${f.hint}` });
  }

  /* ------------------------------------------------------------- fingers */

  /** Listens to the canvas the game is drawn on: it gets a new one when the browser does not give the old one back. */
  on(v: HTMLElement): void {
    const s = this.state;
    this.view = v;
    s.release();
    v.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || !this.host.live()) return;
      this.show(true);
      s.down(e.pointerId, e.clientX, e.clientY);
      v.setPointerCapture(e.pointerId);
    });
    v.addEventListener('pointermove', (e) => s.move(e.pointerId, e.clientX, e.clientY));
    const end = (e: PointerEvent) => s.up(e.pointerId, e.type !== 'pointerup');
    v.addEventListener('pointerup', end);
    v.addEventListener('pointercancel', end);
    v.addEventListener('lostpointercapture', end);
    this.calm(v);
  }

  /** No magnifier, no selection, no zoom by a double tap, no going back by a swipe from the edge while skiing. */
  private calm(el: HTMLElement): void {
    const own = (e: Event) => {
      if (e.cancelable && this.host.live()) e.preventDefault();
    };
    for (const type of ['touchstart', 'touchmove', 'touchend']) el.addEventListener(type, own, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private bind(): void {
    const s = this.state;
    this.calm(this.el);
    /* Browsers lose the end of a finger now and then; when none is left on the glass, none may steer. */
    const last = (e: TouchEvent) => {
      if (e.touches.length > 0) return;
      if (s.count > 0) s.release();
      this.let();
    };
    addEventListener('touchend', last);
    addEventListener('touchcancel', last);
    addEventListener('resize', () => this.size());
    addEventListener('keydown', () => this.show(false), true);
  }

  /** Lets go of every button. */
  let(): void {
    this.jumper = this.actor = -1;
    for (const b of [this.jump, this.halt, this.chart, this.act]) b.classList.remove('held');
  }

  /**
   * A button under a finger. Clicks are no use here: browsers send none for a second finger while the first one steers.
   * Only those of a keyboard or a screen reader count, which come without a pointer.
   */
  private press(el: HTMLButtonElement, holds: () => TouchHold | null, act: (() => void) | null, mine: (id: number) => void = () => undefined, ready: () => boolean = () => true): void {
    let id = -1;
    let hold: TouchHold | null = null;
    const end = (e: PointerEvent, cancelled: boolean) => {
      if (e.pointerId !== id) return;
      id = -1;
      mine(-1);
      const was = el.classList.contains('held');
      el.classList.remove('held');
      if (hold) this.state.up(e.pointerId, cancelled);
      else if (!cancelled && was && this.host.live()) act?.();
    };
    el.addEventListener('pointerdown', (e) => {
      if (!this.host.live() || !ready()) return;
      id = e.pointerId;
      hold = holds();
      mine(id);
      el.setPointerCapture(id);
      el.classList.add('held');
      if (hold) this.state.down(id, e.clientX, e.clientY, hold);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      if (hold) this.state.move(id, e.clientX, e.clientY);
      else {
        const r = el.getBoundingClientRect();
        el.classList.toggle('held', e.clientX > r.left - 16 && e.clientX < r.right + 16 && e.clientY > r.top - 16 && e.clientY < r.bottom + 16);
      }
    });
    el.addEventListener('pointerup', (e) => end(e, false));
    el.addEventListener('pointercancel', (e) => end(e, true));
    el.addEventListener('lostpointercapture', (e) => end(e, true));
    el.addEventListener('click', (e) => {
      if (e.detail === 0 && act && this.host.live()) act();
    });
  }
}

function remembered(): Record<TouchHint, boolean> {
  const done: Record<TouchHint, boolean> = { go: false, turn: false, stop: false };
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Record<string, unknown>;
    for (const k of HINTS) done[k] = s[k] === true;
  } catch {
    // Without a memory the hints come again.
  }
  return done;
}

function remember(done: Record<TouchHint, boolean>): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(done));
  } catch {
    // Not allowed here.
  }
}
