import type { RaceCourse, ResortMeta, V3 } from '../core/types';
import type { GameMode, HudData, LessonView, RaceView, Settings } from '../core/ui';
import { layout } from './device';
import { h, ico } from './dom';
import { formatDelta, formatDistance, formatHeight, formatRemaining, formatSpeed, formatTime, heightFactor, heightUnit, intStr, ordinal, PAD2, speedFactor, speedUnit } from './format';
import { translate } from './i18n';
import type { IconName } from './icons';
import { Instrument } from './instruments';
import { LESSONS, type InstrumentId } from './lessons';
import { pisteName } from './map';
import { Minimap } from './minimap';
import { FAST, type Notices, type Shown as OnLine } from './notices';
import { drawTracker } from './pose';
import type { SplitMark } from './profile';
import { sign } from './signs';
import { thumbSign, type ThumbSign } from './thumb';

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

/** Seconds of standing after which height and slope take the place of the speed, and after which a run is summed up. */
const RESTS = 0.8;
const SUMS_UP = 4;
/** A run shorter than this is only a stop, m. */
const A_RUN = 600;
/** Seconds for which a piste has to stay the same before its sign is shown: a crossing is no change of piste. */
const ENTERED = 1;
/** The same for the snow between the runs, which also lies around every station. */
const LEFT = 3;
/** Seconds for which the gap and the place stay after they have changed. */
const GAP_FOR = 3;
/** Seconds for which a hint that asks for nothing at once stays. */
const HINT_FOR = 8;
/** Seconds for which the step of a lesson is shown to somebody who skis. */
const STEP_FOR = 6;

/** One line for everything that passes by, a dark plate as on the boards of a lift. */
export class Line {
  readonly el = h('div', { class: 'hud-notice away', role: 'status' });
  private last: OnLine | null = null;

  show(n: OnLine | null): void {
    if (n === this.last) return;
    this.last = n;
    if (!n) {
      this.el.classList.add('away');
      return;
    }
    this.el.dataset.kind = n.kind;
    this.el.dataset.tone = n.tone;
    this.el.classList.toggle('done', n.done);
    const mark = markOf(n);
    this.el.replaceChildren(...(mark ? [mark] : []), h('p', null, ...promptParts(n.text)));
    this.el.classList.remove('away');
  }
}

function markOf(n: OnLine): HTMLElement | null {
  if (n.done) return ico('check');
  if (n.mark.startsWith('disc:')) {
    const [, grade, ref] = n.mark.split(':');
    return h('i', { class: `disc d-${grade}${ref.length > 2 ? ' disc-long' : ''}` }, ref.slice(0, 4));
  }
  if (n.mark.startsWith('thumb:')) return thumbSign(n.mark.slice(6) as ThumbSign);
  const name = n.mark || (n.tone === 'bad' ? 'warn' : n.kind === 'info' || n.kind === 'rule' ? (n.tone === 'good' ? 'check' : 'info') : '');
  return name ? ico(name as IconName) : null;
}

/** Heads-up display: a few white numbers with a dark edge at the rim of the picture, and one line for the rest. */
export class Hud {
  readonly el: HTMLElement;
  readonly mini = new Minimap();
  /** Splits seen in this race, for the results sheet. */
  readonly splits: SplitMark[] = [];

  private readonly speed = new Cell();
  private readonly altitude = new Cell();
  private readonly slope = new Cell();
  private readonly slopeMark = h('i', { class: 'slope-mark' }, h('i'));
  private readonly going: Shown;
  private readonly resting: Shown;
  private readonly clock: Shown;
  private readonly min = new Cell();
  private readonly sec = new Cell();
  private readonly cen = new Cell();
  private readonly gap: Shown;
  private readonly gapText = new Cell();
  private readonly gapPlace = new Cell();
  private readonly count: Shown;
  private readonly countText = new Cell();
  private readonly ride: Shown;
  private readonly rideCar = h('i', { class: 'ride-car' }, h('i'));
  private readonly rideFill = h('i', { class: 'ride-fill' });
  private readonly map: Shown;
  private readonly mapFaint: Flag;
  private readonly panel = h('div', { class: 'hud-panel' });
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
  private pisteKey = '';
  private pisteSaid = '';
  private pisteAt = 0;
  private lastSplit = -1;
  private lastDelta = NaN;
  private gapUntil = -1e9;
  private lastMissed = 0;
  private lastPhase = '';
  private lastSection = '';
  private goAt = -1e9;
  private liftSaid = '';
  private lastRide = -1;
  private stillAt = 0;
  private stood = 0;
  private summed = 0;
  private counting = false;
  private lastPrompt: string | null | undefined;
  private lastUrgent = false;
  private stepKey = '';
  private stepAt = 0;
  private stepDone = 0;
  private tipKey = '';
  private tipUntil = 0;
  private frame = 0;
  private readonly speedK: number;
  private readonly heightK: number;

  constructor(
    private readonly s: Settings,
    private readonly mode: GameMode,
    meta: ResortMeta | null,
    course: RaceCourse | null,
    private readonly notices: Notices,
  ) {
    const lang = s.language;
    this.speedK = speedFactor(s.units);
    this.heightK = heightFactor(s.units);
    this.mini.setResort(meta, course);

    this.going = new Shown(h('div', { class: 'meter-go' }, h('b', null, this.speed.node), h('span', null, speedUnit(s.units))));
    this.resting = new Shown(h('div', { class: 'meter-rest' }, h('b', null, this.altitude.node), h('span', null, heightUnit(s.units)), this.slopeMark, h('b', null, this.slope.node, '°')));
    this.clock = new Shown(h('div', { class: 'meter-clock' }, this.min.node, ':', this.sec.node, lang === 'sk' ? ',' : '.', this.cen.node));
    this.gap = new Shown(h('div', { class: 'hud-gap' }, h('b', null, this.gapText.node), h('span', null, this.gapPlace.node)));
    this.count = new Shown(h('div', { class: 'hud-count' }, this.countText.node));
    this.ride = new Shown(h('div', { class: 'hud-ride' }, h('div', { class: 'ride-rope' }, this.rideFill, this.rideCar)));
    this.map = new Shown(h('div', { class: 'hud-map' }, this.mini.canvas));
    this.mapFaint = new Flag(this.map.el, 'faint');
    this.pipCtx = this.pipCanvas.getContext('2d')!;
    this.pip = new Shown(h('div', { class: 'hud-pip' }, this.pipCanvas, h('span', null, this.pipState.node)));

    this.el = h(
      'div',
      { class: `hud hud-${mode}` },
      h('div', { class: 'hud-meter' }, this.going.el, this.resting.el, this.clock.el),
      this.gap.el,
      this.ride.el,
      this.map.el,
      this.panel,
      this.pip.el,
      this.count.el,
    );
  }

  resize(rem: number): void {
    this.mini.resize((layout(innerWidth, innerHeight) === 'large' ? 11 : 4.5) * rem);
  }

  /** The same run goes on after a menu: what was said is not said again. */
  take(old: Hud): void {
    this.splits.push(...old.splits);
    for (const k of ['lastSplit', 'lastDelta', 'lastMissed', 'summed'] as const) this[k] = old[k];
    for (const k of ['lastPhase', 'lastSection', 'pisteKey', 'pisteSaid', 'liftSaid', 'stepKey', 'tipKey'] as const) this[k] = old[k];
  }

  /** A number stands in the place of the line. */
  get counts(): boolean {
    return this.counting;
  }

  update(d: HudData): void {
    const now = performance.now();
    const f = this.frame++;
    if (d.race) this.updateRace(d.race, d.runDistance, now);
    if (d.prompt !== this.lastPrompt || d.urgent !== this.lastUrgent) {
      this.lastPrompt = d.prompt;
      this.lastUrgent = d.urgent;
      this.notices.hold('prompt', d.prompt === null ? null : { text: d.prompt, kind: d.urgent ? 'ask' : 'hint', for: d.urgent || d.prompt.includes('[hand]') ? undefined : HINT_FOR });
    }
    // the rest is spread over frames: people read at 10 to 20 Hz, not at 120
    if (f === 0) {
      this.updateMeter(d, now);
      this.updateSlow(d, now);
      this.updatePanel(d, true);
    }
    const phase = f % 6;
    if (phase === 0) this.updateMeter(d, now);
    else if (phase === 1 || phase === 4) {
      if (d.lift === null) this.mini.draw(d);
    } else if (phase === 2 || phase === 5) this.updatePanel(d, phase === 2);
    else this.updateSlow(d, now);
  }

  /** How fast while something moves, how high and how steep while nothing does. */
  private updateMeter(d: HudData, now: number): void {
    const { speed, mode } = d.state;
    if (speed > 0.5 || this.stillAt === 0) this.stillAt = now;
    this.stood = (now - this.stillAt) / 1000;
    const on = d.lift === null && !this.counting;
    const rests = mode === 'walk' || this.stood > RESTS;
    this.going.set(on && !rests);
    this.resting.set(on && rests);
    if (!on) return;
    if (!rests) return this.speed.set(intStr(speed * this.speedK));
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
    const { language: t } = this.s;
    this.clock.set(d.race !== null && d.race.phase !== 'countdown');
    this.updatePlace(d, now);
    /* While skiing fast on a run only the way ahead counts; the map is there again where a choice has to be made. */
    this.map.set(d.lift === null && !this.counting && d.lesson === null);
    this.mapFaint.set(d.race !== null ? d.race.phase === 'running' : d.state.speed > FAST && d.piste !== null && !d.junction);

    this.updateRide(d);
    this.updateLesson(d.lesson, now);
    this.updateSummary(d);

    const tr = d.tracker;
    this.pip.set(tr !== null && tr.status !== 'off');
    if (tr && tr.status !== 'off') {
      drawTracker(this.pipCtx, 320, 240, tr, 5, this.s.cameraPicture === 'figure');
      this.pipState.set(tr.status === 'tracking' ? '' : translate('tr_' + tr.status, t));
    }
  }

  /** The sign of a piste is read when it is entered. */
  private updatePlace(d: HudData, now: number): void {
    if (d.race || d.lesson || d.lift) return;
    const p = d.piste;
    const key = p ? p.ref + p.name + p.difficulty : '-';
    if (key !== this.pisteKey) {
      this.pisteKey = key;
      this.pisteAt = now;
    }
    if (key === this.pisteSaid) return;
    if (p ? this.pisteSaid !== '' && now - this.pisteAt < ENTERED * 1000 : now - this.pisteAt < LEFT * 1000 || d.state.speed < 3) return;
    this.pisteSaid = key;
    const { language: l } = this.s;
    this.notices.say({ key: `piste ${key}`, kind: 'place', tone: 'info', text: p ? pisteName(p, l) : translate('offpiste', l), mark: `disc:${p ? p.difficulty : 'freeride'}:${p ? p.ref : ''}` });
  }

  private updateRide(d: HudData): void {
    const r = d.lift;
    this.ride.set(r !== null && r.seated);
    /* Fingers have a button for it. */
    this.notices.hold('skip', !r?.skip || d.touch || d.pad ? null : { text: `[E] ${translate(r.skip === 'ride' ? 'skip_lift' : 'skip_queue', this.s.language)}`, kind: 'hint', for: HINT_FOR });
    if (!r) {
      this.liftSaid = '';
      return;
    }
    if (this.liftSaid !== r.name) {
      this.liftSaid = r.name;
      this.notices.say({ key: `lift ${r.name}`, kind: 'place', tone: 'info', text: `${r.name || translate('unnamed_lift', this.s.language)} \u00b7 ${r.remaining > 90 ? `${Math.round(r.remaining / 60)}\u00a0min` : formatRemaining(r.remaining)}`, mark: r.type });
    }
    const p = Math.round(Math.max(0, Math.min(1, r.progress)) * 200);
    if (p === this.lastRide) return;
    this.lastRide = p;
    this.rideCar.style.transform = RIDE[p];
    this.rideFill.style.transform = FILL[p];
  }

  /** After a real run and a real stop, once: the pause has all the numbers at any time. */
  private updateSummary(d: HudData): void {
    if (d.runDistance < this.summed) this.summed = 0;
    if (this.mode !== 'free' || d.lift || d.urgent || this.stood < SUMS_UP || d.runDistance - this.summed < A_RUN) return;
    this.summed = d.runDistance;
    const { language: l, units: u } = this.s;
    this.notices.say({
      key: 'run', kind: 'info', tone: 'info', mark: 'flag',
      text: `${formatDistance(d.runDistance, u, l)} \u00b7 \u2193\u00a0${formatHeight(d.runDrop, u)} \u00b7 max ${formatSpeed(d.topSpeed, u, l, 0)}`,
    });
  }

  private updateRace(r: RaceView, distance: number, now: number): void {
    const { language: l } = this.s;
    const t = (k: string): string => translate(k, l);
    if (r.phase !== this.lastPhase) {
      if (r.phase === 'running' && this.lastPhase === 'countdown') this.goAt = now;
      if (r.phase === 'countdown') {
        this.splits.length = 0;
        this.lastSplit = -1;
        this.lastMissed = 0;
        this.gapUntil = -1e9;
      }
      this.lastPhase = r.phase;
      this.lastSection = r.section;
      if (r.phase === 'dsq') this.notices.say({ key: 'dsq', kind: 'race', tone: 'bad', text: t('dsq_gate') });
      else if (r.phase === 'finished') this.notices.say({ key: 'finish', kind: 'race', tone: 'good', text: `${t('in_finish')} ${formatTime(r.time, l)}`, mark: 'flag' });
    }
    const c = Math.max(0, Math.floor(r.time * 100 + 1e-6));
    this.min.set(intStr(Math.floor(c / 6000)));
    this.sec.set(PAD2[Math.floor(c / 100) % 60]);
    this.cen.set(PAD2[c % 100]);
    if (r.split && (r.split.index !== this.lastSplit || r.split.delta !== this.lastDelta)) {
      this.lastSplit = r.split.index;
      this.lastDelta = r.split.delta;
      this.splits.push({ at: distance, delta: r.split.delta });
      const place = r.split.place ?? (r.racers > 1 ? r.position : 0);
      /* Nobody has a time here yet: there is nothing to compare with. */
      this.gapText.set(r.split.delta === 0 ? '' : formatDelta(r.split.delta, l));
      this.gapPlace.set(place > 0 ? ordinal(place, l) : '');
      this.gap.el.dataset.gap = r.split.delta <= 0 ? 'ahead' : 'behind';
      if (r.split.delta !== 0 || place > 0) this.gapUntil = now + GAP_FOR * 1000;
    }
    this.gap.set(now < this.gapUntil);
    if (r.missed > this.lastMissed && r.phase === 'running') this.notices.say({ key: `missed ${r.missed}`, kind: 'race', tone: 'bad', text: `${t('missed')} ${r.gate}/${r.gates}` });
    this.lastMissed = r.missed;
    if (r.section !== this.lastSection) {
      this.lastSection = r.section;
      if (r.phase === 'running' && r.section !== 'Start' && r.section !== 'Finish') this.notices.say({ key: `section ${r.section}`, kind: 'place', tone: 'info', text: r.section });
    }
    const go = now - this.goAt < 900;
    if (r.phase === 'countdown') this.countText.set(intStr(Math.max(1, Math.ceil(r.countdown))));
    else if (go) this.countText.set(t('go'));
    this.counting = r.phase === 'countdown' || go;
    this.count.set(this.counting);
  }

  /** The step that is practised, and the advice of the teacher whenever it is a new one. */
  private updateLesson(l: LessonView | null, now: number): void {
    if (!l) return;
    const i = l.steps.findIndex((s) => !s.done);
    const step = l.steps[i];
    const key = l.title + i;
    if (key !== this.stepKey) {
      this.stepDone = this.stepKey !== '' ? now + 1200 : 0;
      this.stepKey = key;
      this.stepAt = now;
    }
    if (l.tip !== this.tipKey) {
      this.tipKey = l.tip;
      this.tipUntil = l.tip ? now + 1000 + l.tip.length * 50 : 0;
    }
    const { notices } = this;
    /* The reason for a lesson is too long for the line; it stands where the lesson is chosen. */
    const def = LESSONS[l.index];
    const tip = def && l.tip === def.why[this.s.language] ? def.goal[this.s.language] : l.tip;
    if (now < this.stepDone && i > 0) notices.hold('lesson', { text: l.steps[i - 1].text, kind: 'step', done: true });
    else if (now < this.tipUntil) notices.hold('lesson', { text: tip, kind: 'step', mark: l.tone === 'good' ? 'check' : l.tone === 'fix' ? 'up' : 'info' });
    else if (step && (this.stood > RESTS || now - Math.max(this.stepAt, this.tipUntil) < STEP_FOR * 1000)) notices.hold('lesson', { text: l.steps.length > 1 ? `${i + 1}/${l.steps.length} \u00b7 ${step.text}` : step.text, kind: 'step', mark: 'flag' });
    else notices.hold('lesson', null);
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
