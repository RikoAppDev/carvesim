import type { StageMove, StageView, TrackerView } from '../core/ui';
import { h, plate } from './dom';
import { translate } from './i18n';
import { drawTracker } from './pose';
import { drawGate, drawMove, drawSetup } from './setup';
import { sign } from './signs';
import type { App } from './screens';

/** Somebody who has just touched the mouse or a key sits at the computer and gets the normal screens, ms. */
const NEAR = 6000;
/** Heights of the canvases, px. */
const PICTURE = 720;

/** Writes to the page only when something has changed. */
function once<T>(write: (v: T) => void): (v: T) => void {
  let last: T | undefined;
  return (v) => {
    if (v === last) return;
    last = v;
    write(v);
  };
}

interface HandBoard {
  el: HTMLElement;
  text(key: string): void;
  fill(k: number): void;
}

/**
 * The layer for a player who stands away from the screen: one sentence at a time, letters of 6 % of the picture height,
 * a drawn sign beside it, and direction boards that are answered with a raised hand.
 */
export class StageLayer {
  readonly el: HTMLElement;
  private readonly plan = h('canvas', { class: 'st-plan', 'aria-hidden': 'true' });
  private readonly live = h('canvas', { class: 'st-live', 'aria-hidden': 'true' });
  private readonly planCtx = this.plan.getContext('2d')!;
  private readonly liveCtx = this.live.getContext('2d')!;
  private readonly ring: SVGCircleElement;
  private readonly right: HandBoard;
  private readonly left: HandBoard;
  private readonly tools: Record<'calibrate' | 'skip' | 'retry', HTMLElement>;
  private readonly words: HTMLElement;
  private readonly marks = h('ol', { class: 'st-marks', 'aria-hidden': 'true' });

  private readonly act: (v: string) => void;
  private readonly tone: (v: string) => void;
  private readonly face: (v: string) => void;
  private readonly say: (v: string) => void;
  private readonly hint: (v: string) => void;
  private readonly count: (v: string) => void;
  private readonly title: (v: string) => void;
  private readonly sub: (v: string) => void;
  private readonly progress: (v: number) => void;
  private readonly far: (v: boolean) => void;
  private readonly hidden: (v: boolean) => void;
  private readonly liveOn: (v: boolean) => void;
  private readonly offers: (v: boolean) => void;
  private readonly byHand: (v: boolean) => void;
  private readonly language: (v: string) => void;
  private readonly atDesk: (v: boolean) => void;

  private touched = -NEAR;
  private moves: readonly StageMove[] | null = null;
  private done = -1;
  private move = -1;
  private moveAt = 0;
  private wide = 0;

  constructor(
    private readonly app: App,
    private readonly root: HTMLElement,
    private readonly shut: () => boolean,
    menu: () => void,
  ) {
    const t = (k: string): string => translate(k, app.settings.language);
    const disc = h('div', { class: 'st-disc' });
    disc.innerHTML = '<svg class="st-ring" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46"/><circle class="st-ring-on" cx="50" cy="50" r="46" pathLength="100"/></svg><span></span>';
    this.ring = disc.querySelector('.st-ring-on')!;
    const pictogram = disc.querySelector('span')!;
    const say = h('p');
    this.words = say;
    const hint = h('small');
    const band = h('div', { class: 'st-band', role: 'status', 'aria-live': 'polite' }, disc, h('div', { class: 'st-say' }, say, hint), this.marks);
    const count = h('div', { class: 'st-count cased big' });
    const title = h('strong', { class: 'cased big' });
    const sub = h('span', { class: 'cased big' });
    const head = h('div', { class: 'st-head' }, title, sub);
    this.right = this.handBoard('right');
    this.left = this.handBoard('left');
    this.tools = {
      calibrate: plate(t('tr_cal_now'), 'target', () => void app.handlers.onCalibrate()),
      skip: plate(t('tr_skip'), 'check', () => app.handlers.onPractice(false)),
      retry: plate(t('tr_retry'), 'restart', () => void app.handlers.onTrackerStart().catch(() => {}), { class: 'strong' }),
    };
    const without = plate(t('tr_without'), 'keys', () => app.change({ control: 'keys' }));
    const pause = plate(t('act_pause'), 'exit', menu);
    const near = h('div', { class: 'st-near' }, this.tools.retry, this.tools.calibrate, this.tools.skip, without, pause);
    const labels: [HTMLElement, string][] = [[this.tools.retry, 'tr_retry'], [this.tools.calibrate, 'tr_cal_now'], [this.tools.skip, 'tr_skip'], [without, 'tr_without'], [pause, 'act_pause']];
    this.language = once(() => labels.forEach(([el, k]) => (el.querySelector('span')!.textContent = t(k))));
    this.el = h('section', { class: 'stage', hidden: true }, h('div', { class: 'st-top' }, this.plan, this.live), head, count, band, h('div', { class: 'st-hands' }, this.left.el, this.right.el), near);

    this.act = once((v) => {
      this.el.dataset.act = v;
      this.words.classList.toggle('cased', v === 'play');
    });
    this.tone = once((v) => (this.el.dataset.tone = v));
    this.face = once((v) => (pictogram.innerHTML = sign(v)));
    this.say = once((v) => (say.textContent = v));
    this.hint = once((v) => (hint.textContent = v));
    this.count = once((v) => (count.textContent = v));
    this.title = once((v) => (title.textContent = v));
    this.sub = once((v) => (sub.textContent = v));
    this.progress = once((v) => {
      this.ring.style.strokeDashoffset = String(100 - v);
      band.style.setProperty('--ring', String(v / 100));
    });
    this.far = once((v) => root.classList.toggle('far', v));
    this.hidden = once((v) => (this.el.hidden = v));
    this.liveOn = once((v) => this.el.classList.toggle('with-picture', v));
    this.offers = once((v) => this.el.classList.toggle('offers', v));
    this.byHand = once((v) => this.el.classList.toggle('near', v));
    this.atDesk = once((v) => hint.classList.toggle('desk', v));
    const touch = (e: Event): void => {
      if (e.isTrusted || (e as CustomEvent).detail === 'near') this.touched = performance.now();
    };
    for (const e of ['pointermove', 'pointerdown', 'keydown', 'wheel']) addEventListener(e, touch, { capture: true, passive: true });
  }

  /** K takes the stance of now, Enter ends the practice. */
  key(e: KeyboardEvent): boolean {
    const a = this.el.dataset.act;
    if (this.el.hidden || (a !== 'place' && a !== 'practice') || e.repeat) return false;
    if (e.code === 'KeyK' && a === 'place') void this.app.handlers.onCalibrate();
    else if (e.key === 'Enter' && a === 'practice' && !(e.target instanceof HTMLButtonElement)) this.app.handlers.onPractice(false);
    else return false;
    return true;
  }

  private handBoard(side: 'left' | 'right'): HandBoard {
    const name = h('strong');
    const fill = h('i', { class: 'st-fill' });
    const icon = h('span', { class: 'st-raise', html: sign('raise') });
    const el = h('div', { class: `st-hand st-${side}`, hidden: true }, h('div', { class: 'st-board' }, fill, icon, name));
    return {
      el,
      text: once((v: string) => {
        el.hidden = v === '';
        name.textContent = v;
      }),
      fill: once((k: number) => (fill.style.transform = `scaleX(${k})`)),
    };
  }

  update(v: StageView, tr: TrackerView): void {
    const { settings } = this.app;
    const now = performance.now();
    const place = v.act === 'place' || v.act === 'practice';
    const near = now - this.touched < NEAR;
    /* At the computer the ordinary screens answer; from afar the large boards lie over them. */
    const off = v.act === 'off' || (v.act === 'menu' && near) || (v.act !== 'menu' && this.shut());
    this.hidden(off);
    this.far(v.act !== 'off' && !(v.act === 'menu' && near));
    if (off) return;
    const t = (k: string): string => (k ? translate(k, settings.language) : '');
    this.language(settings.language);
    this.act(v.act);
    this.tone(v.tone);
    const raised = Math.max(v.holdLeft, v.holdRight) > 0.12;
    if (v.act === 'play') {
      this.say(t(v.say));
      this.el.classList.toggle('silent', !v.say || raised);
      if (v.say) this.face(v.sign);
      /* While skiing a board appears only with the hand that calls it. */
      this.right.text(v.holdRight > 0.12 ? t(v.right) : '');
      this.left.text(v.holdLeft > 0.12 ? t(v.left) : '');
    } else {
      this.el.classList.toggle('silent', v.act === 'menu');
      this.say(t(v.say));
      this.hint(v.say === 'tr_do_follow' ? t('tr_follow_how') : v.right === 'tr_near_go' ? t('tr_near_lost') : v.act === 'place' && !v.whole ? t('tr_near_lost') : v.fault ? t('tr_retry_how') : '');
      this.atDesk(v.say === 'tr_do_follow' || !!v.fault);
      this.right.text(t(v.right));
      this.left.text(t(v.left));
    }
    this.right.fill(Math.round(v.holdRight * 50) / 50);
    this.left.fill(Math.round(v.holdLeft * 50) / 50);
    this.count(v.count ? String(v.count) : v.act === 'count' && v.load < 1 ? `${Math.round(v.load * 100)}\u00a0%` : '');
    this.title(v.title);
    this.sub(v.sub);
    this.progress(Math.round(v.ring * 100));
    if (v.act === 'count') this.face(v.sign);
    if (!place) return;
    this.offers(v.right !== '');
    this.byHand(near || !!v.fault);
    this.face(v.tone === 'good' && v.act === 'practice' ? 'ok' : v.sign);
    this.tools.retry.hidden = !v.fault;
    this.tools.calibrate.hidden = v.act !== 'place' || !!v.fault;
    this.tools.skip.hidden = v.act !== 'practice';
    this.practice(v, now);
    this.draw(v, tr, now);
  }

  private practice(v: StageView, now: number): void {
    if (v.act !== 'practice') {
      this.move = -1;
      return;
    }
    if (this.moves !== v.moves) {
      this.moves = v.moves;
      this.done = -1;
      this.marks.replaceChildren(...v.moves.map(() => h('li', { html: sign('ok') })));
    }
    if (this.move === v.move && this.done === v.done) return;
    if (this.move !== v.move) this.moveAt = now;
    this.move = v.move;
    this.done = v.done;
    [...this.marks.children].forEach((li, i) => {
      li.className = v.done & (1 << i) ? 'ok' : i === v.move ? 'now' : '';
    });
  }

  private draw(v: StageView, tr: TrackerView, now: number): void {
    const { settings } = this.app;
    const lang = settings.language;
    const seen = !!tr.video?.videoWidth;
    this.liveOn(seen);
    if (seen) {
      const w = Math.round((PICTURE * tr.video!.videoWidth) / tr.video!.videoHeight);
      if (this.live.width !== w || this.live.height !== PICTURE) {
        this.live.width = w;
        this.live.height = PICTURE;
      }
      drawTracker(this.liveCtx, w, PICTURE, tr, 9, settings.cameraPicture === 'figure');
      if (v.act === 'place') drawGate(this.liveCtx, w, PICTURE, v.tone === 'good');
    }
    const box = this.plan;
    if (now - this.wide > 500 || !this.wide) {
      this.wide = now;
      const w = Math.max(200, Math.round((PICTURE * box.clientWidth) / Math.max(1, box.clientHeight)));
      if (box.height !== PICTURE || Math.abs(box.width - w) > 2) {
        box.width = w;
        box.height = PICTURE;
      }
    }
    if (v.act === 'practice') drawMove(this.planCtx, box.width, PICTURE, v.moves[v.move], (now - this.moveAt) / 1000);
    else {
      const hot = v.fault ? '' : tr.status === 'loading' ? 'nobody' : (tr.advice ?? '');
      drawSetup(this.planCtx, box.width, PICTURE, { hot, whole: v.whole, t: now / 1000, words: null, far: translate(v.whole ? 'tr_n_far' : 'tr_n_far_near', lang), tableHeight: translate('tr_n_table', lang) });
    }
  }
}
