import type { LiftCue } from '../lifts';
import { FirstRide, HINTS, moves, type TouchHint, type TouchHold, type TouchMove, type TouchScene, type TouchState } from '../game/touch';
import { h, ico } from './dom';
import type { IconName } from './icons';
import { translate } from './i18n';
import type { LiftType } from '../core/types';

const STORE = 'skier.touch.v1';

/** Buttons that work for as long as they are held; the others act when the finger leaves them. */
const HOLDS: Partial<Record<TouchMove, TouchHold>> = { go: 'go', off: 'go', wedge: 'wedge' };
const SIGNS: Record<TouchMove, IconName> = {
  go: 'up', off: 'up', fast: 'fast', leave: 'exit', skipqueue: 'skip', skipride: 'skip', board: 'chair_lift', feetoff: 'skis', feeton: 'skis', way: 'way', lapse: 'skip',
  wedge: 'wedge', map: 'map', camera: 'eye', restart: 'restart',
};
const ORDER = Object.keys(SIGNS) as TouchMove[];

/** Seconds between two looks at what can be done here. */
const LOOK_AROUND = 0.15;
/** Seconds for which a learned movement is ticked off. */
const PRAISE = 1.1;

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
}

const svg = (body: string, box = '0 0 96 72') => `<svg viewBox="${box}" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** A thumb seen from above, its tip at 0, 0. */
const THUMB = '<path class="hint-thumb" d="M-8 80C-9 40-13 12-10.500 2-8.500-6-4-9 0-9s8.500 3 10.500 11c2.500 10-1.500 38-2.500 78"/><path class="hint-nail" d="M-4.500-1.500c.8-2.700 2.500-4 4.500-4s3.700 1.300 4.500 4"/>';
const DRAWN: Record<TouchHint, string> = {
  go: svg(`<path class="hint-way" d="M48 30V7M38 16L48 6l10 10"/><g class="hint-hand up"><g transform="translate(48 56)">${THUMB}</g></g>`),
  turn: svg(`<path class="hint-way" d="M9 14h78M18 4L8 14l10 10M78 4l10 10-10 10"/><g class="hint-hand side"><g transform="translate(48 38)">${THUMB}</g></g>`),
  stop: svg(`<path class="hint-way" d="M68 8v50M58 49l10 10 10-10"/><g class="hint-hand down"><g transform="translate(34 18)">${THUMB}</g></g>`),
};

/**
 * Everything that fingers find on the picture: the stick wherever a thumb comes down, the jump and the pause, buttons
 * for what can be done here, and on the first ride how it goes.
 */
export class TouchLayer {
  readonly el: HTMLElement;
  private readonly ring: Mover;
  private readonly knob: Mover;
  private readonly stick: HTMLElement;
  private readonly jump: HTMLButtonElement;
  private readonly jumpWord = h('span');
  private readonly halt: HTMLButtonElement;
  private readonly side: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly buttons = new Map<TouchMove, { el: HTMLButtonElement; word: HTMLElement; sign: HTMLElement; id: number }>();
  private readonly now: TouchMove[] = [];
  private readonly next: TouchMove[] = [];
  private readonly first: FirstRide;
  private shown = false;
  private stickOn = false;
  private jumpOn = true;
  private hintOn: TouchHint | null = null;
  private high = false;
  private praise = 0;
  private wait = 0;
  private lang: 'sk' | 'en' = 'sk';
  private cue: LiftCue | null = null;
  private type: LiftType | null = null;
  private wide = false;
  /** Pointer that holds the jump button. */
  private jumper = -1;

  constructor(
    private view: HTMLElement,
    private readonly state: TouchState,
    private readonly host: TouchHost,
  ) {
    this.ring = new Mover('touch-ring', h('i'));
    this.knob = new Mover('touch-knob', h('i'));
    this.stick = h('div', { class: 'touch-stick away' }, this.ring.el, this.knob.el);
    this.jump = h('button', { type: 'button', class: 'touch-disc touch-jump', tabindex: '-1' }, ico('jump'), this.jumpWord);
    this.halt = h('button', { type: 'button', class: 'touch-disc touch-pause', tabindex: '-1' }, ico('pause'));
    const list = h('div', { class: 'touch-moves' });
    for (const m of ORDER) {
      const word = h('span');
      const sign = ico(SIGNS[m]);
      const el = h('button', { type: 'button', class: 'touch-move away', tabindex: '-1', 'data-move': m }, sign, word);
      const b = { el, word, sign, id: -1 };
      this.buttons.set(m, b);
      this.press(el, HOLDS[m] ?? null, () => this.host.act(m), (id) => (b.id = id));
      list.append(el);
    }
    this.side = h('div', { class: 'touch-side' }, list, this.jump);
    this.hint = h('div', { class: 'touch-hint away', role: 'status' });
    this.el = h('div', { class: 'touch-layer', hidden: true }, this.stick, this.hint, this.side, this.halt);
    this.press(this.jump, 'jump', null, (id) => (this.jumper = id));
    this.press(this.halt, null, () => this.host.pause(), () => undefined);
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
    for (const [m, b] of this.buttons) b.word.textContent = t(this.wordFor(m));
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
    this.el.parentElement?.classList.toggle('hinting', on && this.hintOn !== null);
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
    this.ring.el.style.setProperty('--reach', `${Math.round(this.state.reach)}px`);
  }

  /** One picture. `s` tells what the player sees around him. */
  update(dt: number, s: TouchScene, cue: LiftCue | null, type: LiftType | null): void {
    if (!this.shown) return;
    const t = this.state;
    if (t.shown !== this.stickOn) {
      this.stickOn = t.shown;
      this.stick.classList.toggle('away', !t.shown);
    }
    if (t.shown) {
      this.ring.to(t.cx, t.cy);
      this.knob.to(t.x, t.y);
    }
    const skis = !s.riding && s.foot === 'skis';
    if (skis !== this.jumpOn && !(this.jumper >= 0)) {
      this.jumpOn = skis;
      this.jump.classList.toggle('away', !skis);
    }
    this.learn(dt, s, skis);
    this.raise();
    this.wait -= dt;
    if (this.wait > 0 && cue === this.cue) return;
    this.wait = LOOK_AROUND;
    s.fresh = !this.first.done.go;
    this.offer(s, cue, type);
  }

  private offer(s: TouchScene, cue: LiftCue | null, type: LiftType | null): void {
    moves(s, this.next);
    if (cue !== this.cue || type !== this.type) {
      this.cue = cue;
      this.type = type;
      for (const m of ['go', 'off'] as const) this.buttons.get(m)!.word.textContent = translate(this.wordFor(m), this.lang);
      const off = this.buttons.get('off')!.el;
      off.classList.toggle('soon', cue !== 'now' && cue !== 'letgo' && cue !== 'doors');
      if (type) this.buttons.get('board')!.sign.replaceWith((this.buttons.get('board')!.sign = ico(type)));
    }
    for (let i = this.now.length - 1; i >= 0; i--) {
      const b = this.buttons.get(this.now[i])!;
      // A button does not vanish under the finger that holds it.
      if (this.next.includes(this.now[i]) || b.id >= 0) continue;
      b.el.classList.add('away');
      this.now.splice(i, 1);
    }
    for (let i = 0; i < this.next.length; i++) {
      const m = this.next[i];
      const { el } = this.buttons.get(m)!;
      if (!this.now.includes(m)) {
        this.now.push(m);
        el.classList.remove('away');
      }
      if (el.dataset.at !== String(i)) {
        el.dataset.at = String(i);
        el.style.order = String(-i);
      }
    }
  }

  /** The first hint lies where the thumb goes. With the thumb on the glass it would cover the stick, so all stand where the skier looks. */
  private raise(): void {
    if (this.hintOn === null) return;
    const high = this.hintOn !== 'go' || this.state.shown;
    if (high === this.high) return;
    this.high = high;
    this.hint.classList.toggle('high', high);
    this.el.parentElement?.classList.toggle('hint-high', high);
  }

  private learn(dt: number, s: TouchScene, skis: boolean): void {
    const f = this.first;
    if (f.over && this.praise <= 0 && this.hintOn === null) return;
    const was = this.hintOn;
    const learned = f.update(dt, skis && s.mode !== 'crash' && !s.waiting && s.foot === 'skis', s.speed, this.state);
    if (learned) {
      remember(f.done);
      if (was && f.done[was]) {
        this.praise = PRAISE;
        this.hint.classList.add('done');
      }
    }
    if (this.praise > 0) {
      this.praise -= dt;
      if (this.praise > 0) return;
      this.hint.classList.remove('done');
    }
    if (f.hint === this.hintOn) return;
    this.hintOn = f.hint;
    this.hint.classList.toggle('away', f.hint === null);
    this.hint.classList.toggle('race', s.game === 'race');
    this.el.parentElement?.classList.toggle('hinting', f.hint !== null);
    if (f.hint) this.hint.replaceChildren(h('i', { class: 'hint-drawing', html: DRAWN[f.hint] }), h('span', null, translate(`th_${f.hint}`, this.lang)), ico('check'));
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
    this.jumper = -1;
    this.jump.classList.remove('held');
    this.halt.classList.remove('held');
    for (const b of this.buttons.values()) {
      b.id = -1;
      b.el.classList.remove('held');
    }
  }

  /**
   * A button under a finger. Clicks are no use here: browsers send none for a second finger while the first one steers.
   * Only those of a keyboard or a screen reader count, which come without a pointer.
   */
  private press(el: HTMLButtonElement, hold: TouchHold | null, act: (() => void) | null, mine: (id: number) => void): void {
    let id = -1;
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
      if (!this.host.live()) return;
      id = e.pointerId;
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
