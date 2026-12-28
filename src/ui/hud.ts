import type { RaceCourse, ResortMeta, V3 } from '../core/types';
import type { GameMode, HudData, LessonView, RaceView, Settings } from '../core/ui';
import { layout } from './device';
import { h, ico } from './dom';
import { formatDelta, formatDistance, formatHeight, formatRemaining, formatSpeed, formatTime, heightFactor, heightUnit, intStr, PAD2, speedFactor, speedUnit } from './format';
import { translate } from './i18n';
import { Instrument } from './instruments';
import { LESSONS, type InstrumentId } from './lessons';
import { pisteName } from './map';
import { Minimap } from './minimap';
import { drawTracker } from './pose';
import { sign } from './signs';
import type { SplitMark } from './profile';

const ALL: InstrumentId[] = ['edge', 'outside', 'skid', 'foreaft', 'radius', 'g'];
const FORCES = ['gravity', 'snowNormal', 'snowLateral', 'friction', 'drag'] as const;
const FORCE_NAMES: Record<(typeof FORCES)[number], [string, string]> = {
  gravity: ['Tiaž', 'Gravity'],
  snowNormal: ['Sneh zdola', 'Snow, upward'],
  snowLateral: ['Sneh zboku', 'Snow, sideways'],
  friction: ['Trenie', 'Friction'],
  drag: ['Odpor vzduchu', 'Air drag'],
};
const SLOPE = Array.from({ length: 91 }, (_, i) => `rotate(${i}deg)`);
const FILL = Array.from({ length: 201 }, (_, i) => `scaleX(${i / 200})`);
const RIDE = Array.from({ length: 201 }, (_, i) => `translateX(${i / 2}%)`);

/** Text node that is only touched when its content changes. */
class Cell {
  readonly node = document.createTextNode('');
  private last = '';
  set(s: string): void {
    if (s !== this.last) {
      this.last = s;
      this.node.data = s;
    }
  }
}

/** Class flag that is only touched when it changes. */
class Flag {
  private last: boolean | null = null;
  constructor(
    private readonly el: HTMLElement,
    private readonly name: string,
  ) {}
  set(v: boolean): void {
    if (v !== this.last) {
      this.last = v;
      this.el.classList.toggle(this.name, v);
    }
  }
}

class Shown {
  private readonly flag: Flag;
  constructor(readonly el: HTMLElement) {
    this.flag = new Flag(el, 'away');
    this.flag.set(true);
  }
  set(v: boolean): void {
    this.flag.set(!v);
  }
}

/** Heads-up display: ink lettering with a white casing, as map names are printed over any ground. */
export class Hud {
  readonly el: HTMLElement;
  readonly mini = new Minimap();
  /** Splits seen in this race, for the results sheet. */
  readonly splits: SplitMark[] = [];

  private readonly speed = new Cell();
  private readonly altitude = new Cell();
  private readonly slope = new Cell();
  private readonly slopeMark: HTMLElement;
  private readonly sign: Shown;
  private readonly signDisc: HTMLElement;
  private readonly signName = new Cell();
  private readonly signDim: Flag;
  private readonly race: Shown;
  private readonly min = new Cell();
  private readonly sec = new Cell();
  private readonly cen = new Cell();
  private readonly gate = new Cell();
  private readonly gates = new Cell();
  private readonly pos = new Cell();
  private readonly racers = new Cell();
  private readonly posRow: Shown;
  private readonly section = new Cell();
  private readonly split: Shown;
  private readonly splitText = new Cell();
  private readonly splitAhead: Flag;
  private readonly missed: Shown;
  private readonly missedText = new Cell();
  private readonly count: Shown;
  private readonly countText = new Cell();
  private readonly message: Shown;
  private readonly messageHead = new Cell();
  private readonly messageText = new Cell();
  private readonly prompt: Shown;
  private readonly coach: Shown;
  private readonly coachText = new Cell();
  private readonly lift: Shown;
  private readonly lifting: Flag;
  private readonly liftName = new Cell();
  private readonly liftLeft = new Cell();
  private readonly liftCar: HTMLElement;
  private readonly skip: Shown;
  private readonly skipText = new Cell();
  private lastSkip: 'queue' | 'ride' | null = null;
  private readonly skipKey = new Cell();
  private readonly liftFill: HTMLElement;
  private readonly summary: Shown;
  private readonly lesson: Shown;
  private readonly panel: HTMLElement;
  private readonly speedBox: Shown;
  private readonly pip: Shown;
  private readonly pipCanvas = h('canvas', { width: 320, height: 240, 'aria-hidden': 'true' });
  private readonly pipCtx: CanvasRenderingContext2D;
  private readonly pipState = new Cell();
  private readonly fps = new Cell();
  private readonly forceCells = FORCES.map(() => new Cell());
  private instruments: Instrument[] = [];

  private panelKey = '';
  private lastAlt = NaN;
  private lastSlope = -1;
  private lastPiste: HudData['piste'] | undefined = undefined;
  private pisteKey = '';
  private pisteAt = 0;
  private lastPrompt: string | null = null;
  private lastSplit = -1;
  private lastDelta = NaN;
  private splitAt = -1e9;
  private lastMissed = 0;
  private missedAt = -1e9;
  private lastPhase = '';
  private goAt = -1e9;
  private lastRemaining = -1;
  private lastRide = -1;
  private stillSince = 0;
  private lessonSteps: HTMLElement[] = [];
  private lessonKey = '';
  private lessonDone = -1;
  private lessonAt = 0;
  private readonly lessonCompact: Flag;
  private lastTone = '';
  private frame = 0;
  private readonly speedK: number;
  private readonly heightK: number;

  constructor(
    private readonly s: Settings,
    private readonly mode: GameMode,
    meta: ResortMeta | null,
    course: RaceCourse | null,
    onSkipLift: () => void,
  ) {
    const lang = s.language;
    const t = (k: string): string => translate(k, lang);
    this.speedK = speedFactor(s.units);
    this.heightK = heightFactor(s.units);
    this.mini.setResort(meta, course);

    this.slopeMark = h('i', { class: 'slope-mark' }, h('i'));
    const speed = h(
      'div',
      { class: 'hud-speed' },
      h('div', { class: 'speed-main cased' }, h('b', { class: 'big' }, this.speed.node), h('span', null, speedUnit(s.units))),
      h(
        'div',
        { class: 'speed-sub cased' },
        h('span', null, this.altitude.node, `\u00a0${heightUnit(s.units)}${lang === 'sk' && s.units === 'metric' ? ' n.\u00a0m.' : ''}`),
        h('span', { class: 'slope' }, this.slopeMark, h('span', null, this.slope.node, '°')),
      ),
    );
    this.speedBox = new Shown(speed);

    this.signDisc = h('i', { class: 'disc' });
    const signName = h('span', { class: 'cased sign-name' }, this.signName.node);
    this.signDim = new Flag(signName, 'away');
    this.sign = new Shown(h('div', { class: 'hud-sign' }, this.signDisc, signName));

    const split = h('div', { class: 'race-split' }, h('span', null, t('split')), h('b', null, this.splitText.node));
    this.split = new Shown(split);
    this.splitAhead = new Flag(split, 'ahead');
    this.missed = new Shown(h('div', { class: 'race-missed' }, ico('warn'), h('b', null, this.missedText.node)));
    this.posRow = new Shown(h('span', null, t('place'), '\u00a0', h('b', null, this.pos.node, '/', this.racers.node)));
    this.race = new Shown(
      h(
        'div',
        { class: 'hud-race' },
        h('div', { class: 'race-clock cased big' }, this.min.node, ':', this.sec.node, lang === 'sk' ? ',' : '.', this.cen.node),
        h('div', { class: 'race-facts cased' }, h('span', null, t('gate'), '\u00a0', h('b', null, this.gate.node, '/', this.gates.node)), this.posRow.el),
        h('div', { class: 'race-section cased' }, this.section.node),
        split,
        this.missed.el,
      ),
    );

    this.count = new Shown(h('div', { class: 'hud-count cased big' }, this.countText.node));
    this.message = new Shown(h('div', { class: 'hud-message' }, h('strong', { class: 'cased big' }, this.messageHead.node), h('span', { class: 'cased' }, this.messageText.node)));
    this.prompt = new Shown(h('div', { class: 'hud-prompt cased' }));
    this.coach = new Shown(h('div', { class: 'hud-coach', role: 'status' }, ico('check', 'ico tone-good'), ico('up', 'ico tone-fix'), h('span', { class: 'cased' }, this.coachText.node)));
    this.liftCar = h('i', { class: 'ride-car' }, h('i'));
    this.liftFill = h('i', { class: 'ride-fill' });
    this.skip = new Shown(h('button', { type: 'button', class: 'plate', tabindex: '-1', onclick: onSkipLift }, s.control === 'camera' ? h('i', { class: 'hand', html: sign('raise') }) : h('kbd', null, this.skipKey.node), h('span', null, this.skipText.node)));
    this.lift = new Shown(
      h(
        'div',
        { class: 'hud-lift' },
        h('div', { class: 'ride-text cased' }, h('b', null, this.liftName.node), h('span', null, this.liftLeft.node)),
        h('div', { class: 'ride-rope' }, this.liftFill, this.liftCar),
        this.skip.el,
      ),
    );
    this.summary = new Shown(h('div', { class: 'hud-summary cased' }));
    this.lesson = new Shown(h('div', { class: 'hud-lesson' }));
    this.lessonCompact = new Flag(this.lesson.el, 'compact');
    this.panel = h('div', { class: 'hud-panel' });
    this.pipCtx = this.pipCanvas.getContext('2d')!;
    this.pip = new Shown(h('div', { class: 'hud-pip' }, this.pipCanvas, h('span', null, this.pipState.node)));

    this.el = h(
      'div',
      { class: `hud hud-${mode}` },
      h('div', { class: 'hud-tl' }, this.sign.el, this.race.el, this.lesson.el),
      h('div', { class: 'hud-tr' }, this.panel),
      h('div', { class: 'hud-bl' }, speed),
      h('div', { class: 'hud-br' }, this.pip.el, this.mini.canvas),
      h('div', { class: 'hud-bc' }, this.message.el, this.summary.el, this.coach.el, this.prompt.el, this.lift.el),
      this.count.el,
    );
    this.lifting = new Flag(this.el, 'lifting');
  }

  resize(rem: number): void {
    this.mini.resize((layout(innerWidth, innerHeight) === 'large' ? 11 : 6.5) * rem);
  }

  update(d: HudData): void {
    const now = performance.now();
    const f = this.frame++;
    if (d.race) this.updateRace(d.race, d.runDistance, now);
    // the rest is spread over frames: people read at 10 to 20 Hz, not at 120
    if (f === 0) {
      this.updateSpeed(d);
      this.updateSlow(d, now);
      this.updatePanel(d, true);
    }
    const phase = f % 6;
    if (phase === 0) this.updateSpeed(d);
    else if (phase === 1 || phase === 4) this.mini.draw(d);
    else if (phase === 2 || phase === 5) this.updatePanel(d, phase === 2);
    else this.updateSlow(d, now);
  }

  private updateSpeed(d: HudData): void {
    this.speed.set(intStr(d.state.speed * this.speedK));
    const a = Math.round(d.altitude * this.heightK);
    if (a !== this.lastAlt) {
      this.lastAlt = a;
      this.altitude.set(intStr(a));
    }
    const s = Math.max(0, Math.min(90, Math.round(d.slopeDeg)));
    if (s !== this.lastSlope) {
      this.lastSlope = s;
      this.slope.set(intStr(s));
      (this.slopeMark.firstChild as HTMLElement).style.transform = SLOPE[s];
    }
  }

  private updateSlow(d: HudData, now: number): void {
    const t = this.s.language;
    const lifting = d.lift !== null;
    this.race.set(d.race !== null);
    this.speedBox.set(!lifting);

    // piste sign: the name shows for a while after a change, the disc stays
    if (d.piste !== this.lastPiste) {
      this.lastPiste = d.piste;
      const key = d.piste ? d.piste.ref + d.piste.name + d.piste.difficulty : '-';
      if (key !== this.pisteKey) {
        this.pisteKey = key;
        this.pisteAt = now;
        const p = d.piste;
        this.signDisc.className = `disc d-${p ? p.difficulty : 'freeride'}${p && p.ref.length > 2 ? ' disc-long' : ''}`;
        this.signDisc.textContent = p ? p.ref.slice(0, 4) : '';
        this.signName.set(p ? pisteName(p, t) : translate('offpiste', t));
      }
    }
    this.sign.set(d.race === null && d.lesson === null && !lifting);
    this.signDim.set(now - this.pisteAt > 7000 && d.state.speed > 1);

    if (d.prompt !== this.lastPrompt) {
      this.lastPrompt = d.prompt;
      if (d.prompt) this.prompt.el.replaceChildren(...promptParts(d.prompt));
    }
    this.prompt.set(d.prompt !== null);
    this.skipKey.set(d.pad ? 'X' : 'E');
    if (this.lastSkip !== (d.lift?.skip ?? null)) {
      this.lastSkip = d.lift?.skip ?? null;
      if (this.lastSkip) this.skipText.set(translate(this.lastSkip === 'queue' ? 'skip_queue' : 'skip_lift', t));
    }
    this.skip.set(this.lastSkip !== null && !d.touch);
    this.prompt.el.classList.toggle('over', lifting);
    this.prompt.el.classList.toggle('urgent', d.lift?.urgent === true);

    this.lift.set(lifting);
    this.lifting.set(lifting);
    if (d.lift) {
      this.liftName.set(d.lift.name || translate('unnamed_lift', t));
      const r = Math.round(d.lift.remaining);
      if (r !== this.lastRemaining) {
        this.lastRemaining = r;
        this.liftLeft.set(formatRemaining(r));
      }
      const p = Math.round(Math.max(0, Math.min(1, d.lift.progress)) * 200);
      if (p !== this.lastRide) {
        this.lastRide = p;
        this.liftCar.style.transform = RIDE[p];
        this.liftFill.style.transform = FILL[p];
      }
    }

    this.updateLesson(d.lesson, now);
    this.updateSummary(d, now, lifting);

    const tr = d.tracker;
    this.pip.set(tr !== null && tr.status !== 'off');
    if (tr && tr.status !== 'off') {
      drawTracker(this.pipCtx, 320, 240, tr, 5, this.s.cameraPicture === 'figure');
      this.pipState.set(tr.status === 'tracking' ? '' : translate('tr_' + tr.status, t));
    }
  }

  private updateSummary(d: HudData, now: number, lifting: boolean): void {
    const still = d.state.speed < 0.4 && !lifting && this.mode === 'free' && d.runDistance > 150 && d.prompt === null;
    if (!still) {
      this.stillSince = 0;
      this.summary.set(false);
      return;
    }
    if (this.stillSince === 0) this.stillSince = now;
    if (this.stillSince > 0 && now - this.stillSince > 1800) {
      this.stillSince = -1;
      const { language: l, units: u } = this.s;
      this.summary.el.replaceChildren(
        h('b', null, `${translate('run', l)} ${formatDistance(d.runDistance, u, l)}`),
        h('span', null, `${translate('drop', l)} ${formatHeight(d.runDrop, u)}`),
        h('span', null, formatTime(d.runTime, l)),
        h('span', null, `max ${formatSpeed(d.topSpeed, u, l, 0)}`),
      );
      this.summary.set(true);
    }
  }

  private updateRace(r: RaceView, distance: number, now: number): void {
    if (r.phase !== this.lastPhase) {
      if (r.phase === 'running' && this.lastPhase === 'countdown') this.goAt = now;
      if (r.phase === 'countdown') {
        this.splits.length = 0;
        this.lastSplit = -1;
        this.lastMissed = 0;
      }
      this.lastPhase = r.phase;
      this.message.set(r.phase === 'dsq' || r.phase === 'finished');
      if (r.phase === 'dsq') {
        this.messageHead.set(translate('dsq', this.s.language));
        this.messageText.set(translate('dsq_help', this.s.language));
      } else if (r.phase === 'finished') {
        this.messageHead.set(translate('in_finish', this.s.language));
        this.messageText.set(formatTime(r.time, this.s.language));
      }
    }
    const c = Math.max(0, Math.floor(r.time * 100 + 1e-6));
    this.min.set(intStr(Math.floor(c / 6000)));
    this.sec.set(PAD2[Math.floor(c / 100) % 60]);
    this.cen.set(PAD2[c % 100]);
    this.gate.set(intStr(r.gate));
    this.gates.set(intStr(r.gates));
    this.pos.set(intStr(r.position));
    this.racers.set(intStr(r.racers));
    this.posRow.set(r.racers > 1);
    this.section.set(r.section === 'Start' ? translate('start', this.s.language) : r.section === 'Finish' ? translate('finish', this.s.language) : r.section);
    if (r.split && (r.split.index !== this.lastSplit || r.split.delta !== this.lastDelta)) {
      this.lastSplit = r.split.index;
      this.lastDelta = r.split.delta;
      this.splitAt = now;
      this.splits.push({ at: distance, delta: r.split.delta });
      this.splitText.set(`${formatDelta(r.split.delta, this.s.language)}\u00a0s`);
      this.splitAhead.set(r.split.delta <= 0);
    }
    this.split.set(now - this.splitAt < 4000);
    if (r.missed !== this.lastMissed) {
      if (r.missed > this.lastMissed) {
        this.missedAt = now;
        this.missedText.set(translate('missed', this.s.language));
      }
      this.lastMissed = r.missed;
    }
    this.missed.set(now - this.missedAt < 3000);
    const go = now - this.goAt < 900;
    if (r.phase === 'countdown') this.countText.set(intStr(Math.max(1, Math.ceil(r.countdown))));
    else if (go) this.countText.set(translate('go', this.s.language));
    this.count.set(r.phase === 'countdown' || go);
  }

  private updateLesson(l: LessonView | null, now: number): void {
    this.lesson.set(l !== null);
    this.coach.set(l !== null && l.tip !== '');
    if (!l) return;
    this.coachText.set(l.tip);
    if (l.tone !== this.lastTone) {
      this.lastTone = l.tone;
      this.coach.el.dataset.tone = l.tone;
    }
    if (l.title !== this.lessonKey) {
      this.lessonKey = l.title;
      this.lessonDone = -1;
      this.lessonSteps = l.steps.map((s) => h('li', null, ico('check'), h('span', null, s.text)));
      this.lesson.el.replaceChildren(h('h2', null, l.title), h('p', null, l.goal), h('ol', null, ...this.lessonSteps));
    }
    let done = 0;
    for (let i = 0; i < l.steps.length; i++) if (l.steps[i].done) done++;
    if (done !== this.lessonDone) {
      this.lessonDone = done;
      this.lessonAt = now;
      let current = true;
      for (let i = 0; i < l.steps.length; i++) {
        const li = this.lessonSteps[i];
        if (!li) continue;
        li.classList.toggle('done', l.steps[i].done);
        li.classList.toggle('now', current && !l.steps[i].done);
        if (!l.steps[i].done) current = false;
      }
    }
    // after a while only the step being practised stays on screen
    this.lessonCompact.set(now - this.lessonAt > 9000);
  }

  private updatePanel(d: HudData, text: boolean): void {
    const lesson = d.lesson ? d.lesson.index : -1;
    const wantAll = this.s.telemetry;
    const key = wantAll ? (lesson >= 0 ? PANEL_ALL_LESSON[lesson] ?? 'all' : 'all') : lesson >= 0 ? PANEL_LESSON[lesson] ?? '' : '';
    if (key !== this.panelKey) {
      this.panelKey = key;
      const def = lesson >= 0 ? LESSONS[lesson] : undefined;
      const ids = wantAll ? ALL : (def?.instruments ?? []);
      this.instruments = ids.map((id) => new Instrument(id, this.s.language, def?.zones?.[id]));
      this.panel.replaceChildren(...this.instruments.map((i) => i.el));
      if (wantAll) {
        const sk = this.s.language === 'sk' ? 0 : 1;
        this.panel.append(
          h(
            'dl',
            { class: 'forces' },
            ...FORCES.flatMap((f, i) => [h('dt', null, FORCE_NAMES[f][sk]), h('dd', null, this.forceCells[i].node, '\u00a0N')]),
            h('dt', null, sk ? 'Frame rate' : 'Snímky'),
            h('dd', null, this.fps.node, '\u00a0fps'),
          ),
        );
      }
      this.panel.classList.toggle('dense', wantAll);
    }
    for (let i = 0; i < this.instruments.length; i++) this.instruments[i].update(d.state);
    if (wantAll && text) {
      const fc = d.state.forces;
      this.forceCells[0].set(newtons(fc.gravity));
      this.forceCells[1].set(newtons(fc.snowNormal));
      this.forceCells[2].set(newtons(fc.snowLateral));
      this.forceCells[3].set(newtons(fc.friction));
      this.forceCells[4].set(newtons(fc.drag));
      this.fps.set(intStr(d.fps));
    }
  }
}

const PANEL_LESSON = LESSONS.map((_, i) => 'lesson' + i);
const PANEL_ALL_LESSON = LESSONS.map((_, i) => 'all' + i);

/** Rounded to 5 N so the last digit can be read. */
function newtons(v: V3): string {
  return intStr(Math.round(Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) / 5) * 5);
}

/** `[E] Board the lift` becomes a key cap and text. */
export function promptParts(s: string): (Node | string)[] {
  return s
    .split(/(\[[^\]]+\])/)
    .filter((p) => p.trim())
    .map((p) => (p === '[hand]' ? h('i', { class: 'hand', html: sign('raise') }) : p.startsWith('[') ? h('kbd', null, p.slice(1, -1)) : h('span', null, p.trim())));
}
