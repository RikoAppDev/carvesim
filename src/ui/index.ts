import './style.css';
import './phone.css';
import './hud.css';
import './camera.css';
import type { RaceCourse } from '../core/types';
import type { Trouble } from '../core/download';
import { RESORTS } from '../core/files';
import type { GameMode, HudData, HurtReport, LessonView, LoadView, ResultRow, Settings, TrackerView, UIHandlers, UIResorts } from '../core/ui';
import type { Entry } from '../game/conduct';
import { conductScreen, dayOverScreen, hurtScreen } from './conduct-screens';
import { layout, touchOnly } from './device';
import { h, ico } from './dom';
import { translate } from './i18n';
import { Hud, Line } from './hud';
import { LESSONS } from './lessons';
import type { MapPlayer } from './map';
import { focusOn, Nav } from './nav';
import { Notices, type Notice, type NoticeTone, type Standing } from './notices';
import { defaultPlan, defaultSpawn, load, repair, store, toRequest, type Plan } from './plan';
import type { SplitMark } from './profile';
import { rescueLooks } from './rescue';
import {
  aboutScreen,
  conditionsScreen,
  controlsScreen,
  lessonDoneScreen,
  loadingScreen,
  mapScreen,
  pauseScreen,
  planScreen,
  resultsScreen,
  settingsScreen,
  titleScreen,
  type App,
  type Screen,
  type ScreenName,
} from './screens';
import type { TouchLayer } from './touch';
import type { ThumbSign } from './thumb';

import { StageLayer } from './stage';
import { trackerScreen } from './tracker';

export { formatTime } from './format';
export { CONDITIONS, FAULTS, LESSONS, ZONES, type FaultId, type InstrumentId, type L10n, type Lesson, type LessonCondition, type LessonStep } from './lessons';
export { CONTROLS } from './screens';
export { courseProfile, type CourseWithProfile } from './profile';

const SETTINGS_KEY = 'skier.settings.v1';
const PLAN_KEY = 'skier.plan.v1';
const STARS_KEY = 'skier.stars.v1';
const CAMERA_KEY = 'skier.camera.v1';

const IDS = RESORTS.map((r) => r.id);
/** Screens that show nothing of a resort. */
const NEUTRAL: readonly ScreenName[] = ['loading', 'tracker', 'settings', 'controls', 'about'];

export class GameUI implements App {
  readonly settings: Settings;
  readonly plan: Plan;
  readonly stars: number[];
  playing: GameMode | null = null;
  hasPlayed: boolean;
  player: MapPlayer | null = null;
  readonly runStats = { distance: 0, drop: 0, top: 0, time: 0, altitude: 0, slope: 0 };
  lesson: LessonView | null = null;

  private readonly ui: HTMLElement;
  private readonly hudSlot = h('div', { class: 'hud-slot' });
  private readonly layer = h('div', { class: 'layer' });
  private readonly toasts = h('div', { class: 'toasts', role: 'status' });
  /** The large layer for whoever stands away from the screen. */
  readonly stage: StageLayer;
  readonly stageMemory = load(CAMERA_KEY, { practised: false, whole: true });
  private readonly nav: Nav;
  private hud: Hud | null = null;
  private readonly notices = new Notices();
  private readonly line = new Line();
  private lastTime = 0;
  private list: UIResorts[] = [];
  private current: UIResorts | null = null;
  private stack: ScreenName[] = [];
  private screen: Screen | null = null;
  private loadingName = '';
  private load: LoadView | null = null;
  trouble: Trouble | null = null;
  private results: { rows: ResultRow[]; course: RaceCourse; splits: SplitMark[] } | null = null;
  private lessonResult = { index: 0, stars: 0 };
  private day: readonly Entry[] = [];
  private hurt: HurtReport = { kind: 'tree', speed: 0 };
  private rem = 16;
  private lastHud: HudData | null = null;
  private touch: TouchLayer | null = null;
  private lifting = false;

  /** The picture of the page in front of the 3D scene. */
  backdrop(on: boolean, atOnce = false): void {
    const el = document.getElementById('backdrop');
    if (!el) return;
    el.style.transition = atOnce || this.settings.reducedMotion ? 'none' : '';
    el.classList.toggle('away', !on);
  }

  constructor(
    root: HTMLElement,
    readonly handlers: UIHandlers,
    settings: Settings,
  ) {
    this.settings = load(SETTINGS_KEY, settings);
    const stored = load<Plan & { played: boolean }>(PLAN_KEY, { ...defaultPlan(), played: false });
    const { played, ...plan } = stored;
    this.plan = plan;
    if (!LESSONS[this.plan.lesson]) this.plan.lesson = 0;
    repair(this.plan, [], IDS);
    this.hasPlayed = played;
    this.stars = load<{ s: number[] }>(STARS_KEY, { s: [] }).s;
    this.ui = h('div', { class: 'ui' }, this.hudSlot, this.layer);
    this.stage = new StageLayer(this, this.ui, () => this.trouble !== null && this.top === 'loading', () => this.leaveStage());
    this.ui.append(this.stage.el, this.toasts);
    root.append(this.ui);
    this.nav = new Nav(
      () => (this.stack.length ? this.layer : null),
      () => this.back(),
      () => this.ui.classList.add('pad'),
      (b) => {
        // As the keys do: M closes the map, Esc or P resume.
        if (this.top === 'map' || (b === 'menu' && (this.top === 'pause' || this.top === 'hurt'))) this.back();
      },
    );
    addEventListener('keydown', this.onKey, true);
    addEventListener('pointerdown', () => this.ui.classList.remove('pad'));
    addEventListener('resize', () => this.scale());
    this.ui.addEventListener('click', (e) => {
      if ((e.target as Element).closest('button')) this.handlers.onSound('click');
    });
    this.scale();
    this.applySettings();
    rescueLooks();
  }

  /* ---------------------------------------------------------- public API */

  /** Takes the controls for fingers onto the picture, below the menus. */
  host(touch: TouchLayer): void {
    this.touch = touch;
    this.hudSlot.after(touch.el);
    this.applySettings();
  }

  /** Fingers have begun or stopped to steer. */
  touchUsed(on: boolean): void {
    this.ui.classList.toggle('fingers', on);
    this.hud?.resize(this.rem);
  }

  t(key: string): string {
    return translate(key, this.settings.language);
  }

  get mapOpen(): boolean {
    return this.top === 'map';
  }

  /** True while any menu covers the game; the game should ignore its own keys then. */
  get menuOpen(): boolean {
    return this.stack.length > 0;
  }

  get resorts(): readonly UIResorts[] {
    return this.list;
  }

  get resort(): UIResorts | null {
    return this.current;
  }

  setResorts(list: UIResorts[]): void {
    this.list = list;
    const before = this.current;
    this.current = repair(this.plan, list, IDS);
    if (this.current !== before && this.top && !NEUTRAL.includes(this.top)) this.refresh();
  }

  showTitle(): void {
    this.leaveGame();
    this.stack = ['title'];
    this.render();
  }

  showLoading(name: string): void {
    if (this.top === 'loading' && this.loadingName === name) return;
    this.loadingName = name;
    this.stack = ['loading'];
    this.render();
  }

  /** How far the next resort is, null when nothing is on its way, and whether the line has failed. */
  setLoad(v: LoadView | null, trouble: Trouble | null): void {
    const turned = trouble !== this.trouble;
    this.load = v;
    this.trouble = trouble;
    if (turned && this.top === 'plan' && !this.current) this.refresh();
    this.screen?.progress?.(v, trouble);
  }

  enterGame(mode: GameMode): void {
    this.playing = mode;
    this.hud = null;
    this.notices.clear();
    this.toasts.replaceChildren();
    this.stack = [];
    this.render();
    this.buildHud();
  }

  showPause(): void {
    if (this.playing === null || this.stack.length) return;
    this.stack = ['pause'];
    this.render();
  }

  hidePause(): void {
    if (!this.stack.length || this.playing === null) return;
    this.stack = [];
    this.render();
  }

  toggleMap(): void {
    if (this.playing === null) return;
    if (this.mapOpen) this.back();
    else if (!this.stack.length) {
      this.open('map');
      this.handlers.onPause();
    }
  }

  showResults(rows: ResultRow[], course: RaceCourse): void {
    this.results = { rows, course, splits: this.hud ? [...this.hud.splits] : [] };
    this.stack = ['results'];
    this.render();
  }

  showLessonDone(index: number, stars: number): void {
    this.lessonResult = { index, stars };
    this.stars[index] = Math.max(this.stars[index] ?? 0, stars);
    store(STARS_KEY, { s: Array.from(this.stars, (v) => v ?? 0) });
    this.stack = ['lessonDone'];
    this.render();
  }

  /** The lift pass is gone. */
  showDayOver(entries: readonly Entry[]): void {
    this.day = entries;
    this.stack = ['dayOver'];
    this.render();
  }

  /** Report after a hard hit; `resume` closes it. */
  showHurt(r: HurtReport): void {
    this.hurt = r;
    this.stack = ['hurt'];
    this.render();
  }

  /** A message on the line of the run. The most important one is shown, one at a time; see `Notices`. */
  say(n: Notice): void {
    this.notices.say(n);
  }

  /**
   * The one way to show how something is done: stands on the line of the run until it is taken back with null, which
   * belongs to the moment in which the player has done it. `draw` shows the movement of the thumb, `done` ticks it off,
   * `for` ends it after some seconds.
   */
  hint(name: string, text: string | null, o: { draw?: ThumbSign; done?: boolean; for?: number } = {}): void {
    this.notices.hold(name, text === null ? null : { text, kind: 'hint', mark: o.draw && `thumb:${o.draw}`, done: o.done, for: o.for });
  }

  /** The hint of the first ride. */
  teach(s: Standing | null): void {
    this.notices.hold('first', s);
  }

  /** A word to the player: on the line during a run, above the menus otherwise. */
  toast(text: string, tone: NoticeTone = 'info'): void {
    if (this.playing !== null && !this.stack.length) return this.say({ key: text, text, kind: tone === 'bad' ? 'danger' : 'info', tone });
    const el = h('div', { class: `toast ${tone}` }, ico(tone === 'good' ? 'check' : tone === 'bad' ? 'warn' : 'info'), h('span', null, text));
    this.toasts.replaceChildren(el);
    setTimeout(() => {
      el.classList.add('away');
      setTimeout(() => el.remove(), 250);
    }, Math.max(3400, text.length * 62));
  }

  /** Darkens the game, 0 clear .. 1 dark, with a line of text in the middle. */
  curtain(alpha: number, text: string): void {
    const el = (this.dark ??= this.ui.insertBefore(h('div', { class: 'curtain', role: 'status' }, h('p')), this.layer));
    if (el.firstElementChild!.textContent !== text) el.firstElementChild!.textContent = text;
    el.style.opacity = String(alpha);
    el.style.visibility = alpha > 0 ? 'visible' : 'hidden';
  }
  private dark: HTMLElement | null = null;

  updateTracker(view: TrackerView): void {
    this.screen?.tracker?.(view);
  }

  get practises(): boolean {
    return !this.stageMemory.practised;
  }

  keepStage(m: { practised: boolean; whole: boolean }): void {
    store(CAMERA_KEY, m);
  }

  /** From the large layer to the ordinary menus: the pause of a run, or the title while the resort is still on its way. */
  private leaveStage(): void {
    if (this.playing === null) this.quit();
    else this.handlers.onPause();
  }

  /** Starts without a click: the next lesson, a free run in the same resort, or the same run once more. */
  go(what: 'next' | 'free' | 'same'): void {
    const p = this.plan;
    if (what === 'next') p.lesson++;
    else if (what === 'free') {
      p.mode = 'free';
      if (this.current) p.spawn = defaultSpawn(this.current, 'free');
    }
    this.savePlan();
    this.start();
  }

  updateHud(d: HudData): void {
    this.lastHud = d;
    this.lifting = d.lift !== null;
    const now = performance.now();
    const dt = Math.max(0, Math.min(0.1, (now - this.lastTime) / 1000));
    this.lastTime = now;
    if (!this.hud || this.stack.length > 0) return;
    this.hud.update(d);
    this.line.show(this.notices.update(dt, d.lift ? 0 : d.state.speed, this.hud.counts));
  }

  /* ------------------------------------------------------------- for screens */

  open(s: ScreenName, replace = false): void {
    if (replace) this.stack.pop();
    this.stack.push(s);
    this.render();
  }

  back(): void {
    const from = this.top;
    if (from === null || from === 'title' || (from === 'loading' && !this.trouble)) return;
    if (from === 'pause' || from === 'hurt') {
      this.resume();
      return;
    }
    if (from === 'results' || from === 'lessonDone' || from === 'dayOver' || from === 'loading') {
      this.quit();
      return;
    }
    this.stack.pop();
    this.render(true);
    if (from === 'map' && !this.stack.length) this.handlers.onResume();
  }

  start(): void {
    const r = this.current;
    if (!r) return;
    this.hasPlayed = true;
    this.savePlan();
    const req = toRequest(this.plan, r);
    this.leaveGame();
    this.showLoading(r.meta.name);
    this.handlers.onStart(req);
  }

  resume(): void {
    this.hidePause();
    this.buildHud();
    this.handlers.onResume();
  }

  restart(): void {
    this.hud = null;
    this.stack = [];
    this.render();
    this.buildHud();
    this.handlers.onRestart();
  }

  quit(): void {
    this.handlers.onQuit();
    this.showTitle();
  }

  /** Leaves the run and opens a planning screen with the title below it. */
  quitTo(s: ScreenName, mode?: GameMode): void {
    this.handlers.onQuit();
    this.leaveGame();
    if (mode && mode !== this.plan.mode) {
      this.plan.mode = mode;
      if (this.current) this.plan.spawn = defaultSpawn(this.current, mode);
      this.savePlan();
    }
    this.stack = ['title', s];
    this.render();
  }

  savePlan(): void {
    this.current = repair(this.plan, this.list, IDS);
    store(PLAN_KEY, { ...this.plan, played: this.hasPlayed });
  }

  change(patch: Partial<Settings>): void {
    Object.assign(this.settings, patch);
    store(SETTINGS_KEY, this.settings);
    this.applySettings();
    this.handlers.onSettings(this.settings);
  }

  refresh(): void {
    this.render(true, true);
  }

  /* ---------------------------------------------------------------- inside */

  private get top(): ScreenName | null {
    return this.stack[this.stack.length - 1] ?? null;
  }

  private leaveGame(): void {
    this.playing = null;
    this.hud = null;
    this.notices.clear();
    this.line.show(null);
    this.hudSlot.replaceChildren();
    this.lastHud = null;
    this.lifting = false;
  }

  private buildHud(): void {
    if (this.playing === null) return;
    const old = this.hud;
    const meta = this.current?.meta ?? null;
    const course = (this.playing === 'race' && meta?.courses.find((c) => c.id === this.plan.course)) || null;
    this.hud = new Hud(this.settings, this.playing, meta, course, this.notices);
    if (old) this.hud.take(old);
    this.hudSlot.replaceChildren(this.hud.el, this.line.el);
    this.hud.resize(this.rem);
  }

  private make(s: ScreenName): Screen {
    switch (s) {
      case 'title':
        return titleScreen(this);
      case 'plan':
        return planScreen(this);
      case 'conditions':
        return conditionsScreen(this);
      case 'settings':
        return settingsScreen(this);
      case 'controls':
        return controlsScreen(this);
      case 'about':
        return aboutScreen(this);
      case 'tracker':
        return trackerScreen(this);
      case 'loading':
        return loadingScreen(this, this.loadingName);
      case 'pause':
        return pauseScreen(this);
      case 'map':
        return mapScreen(this);
      case 'results':
        return resultsScreen(this, this.results!.rows, this.results!.course, this.results!.splits);
      case 'lessonDone':
        return lessonDoneScreen(this, this.lessonResult.index, this.lessonResult.stars);
      case 'dayOver':
        return dayOverScreen(this, this.day);
      case 'conduct':
        return conductScreen(this);
      case 'hurt':
        return hurtScreen(this, this.hurt);
    }
  }

  private render(backwards = false, still = false): void {
    const focusKey = still ? indexOfFocus(this.layer) : -1;
    this.screen?.dispose?.();
    this.screen = null;
    const top = this.top;
    const d = this.lastHud;
    if (d) {
      const c = d.state.com;
      this.player = { x: c.x, z: c.z, heading: d.state.heading, others: d.others, othersCount: d.othersCount };
      this.runStats.distance = d.runDistance;
      this.runStats.drop = d.runDrop;
      this.runStats.top = d.topSpeed;
      this.runStats.time = d.runTime;
      this.runStats.altitude = d.altitude;
      this.runStats.slope = d.slopeDeg;
      this.lesson = d.lesson;
    } else {
      this.player = null;
      this.lesson = null;
      this.runStats.distance = 0;
    }
    if (!top) {
      this.layer.replaceChildren();
      (document.activeElement as HTMLElement | null)?.blur();
    } else {
      const s = this.make(top);
      this.screen = s;
      s.el.classList.add(still ? 'still' : backwards ? 'enter-back' : 'enter');
      this.layer.replaceChildren(s.el);
      s.progress?.(this.load, this.trouble);
      if (top === 'plan' && this.plan.resort) this.handlers.onBrowse(this.plan.resort);
      const all = focusables(s.el);
      const target = focusKey >= 0 ? all[focusKey] : (s.el.querySelector<HTMLElement>('[data-first]:not([disabled])') ?? s.el.querySelector<HTMLElement>('[data-go]:not([disabled])') ?? all[0]);
      if (target) focusOn(target);
    }
    this.hudSlot.classList.toggle('away', top !== null);
    this.nav.sync();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (touchOnly()) this.ui.classList.add('pad');
    if (this.stage.key(e)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!this.stack.length) {
      if (this.lifting && e.key === 'Enter' && !e.repeat) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.handlers.onSkipLift();
      }
      return;
    }
    const close = e.key === 'Escape' || (this.mapOpen && e.code === 'KeyM');
    if (!close) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) this.back();
  };

  private scale(): void {
    const w = innerWidth;
    const hh = innerHeight;
    const root = document.documentElement;
    const shape = layout(w, hh);
    root.classList.toggle('tall', shape === 'tall');
    root.classList.toggle('wide', shape === 'wide');
    root.classList.toggle('large', shape === 'large');
    root.classList.toggle('coarse', touchOnly());
    // one unit for everything: 16 px at 1440 x 900, never below readable size; phones and tablets are held closer
    this.rem =
      shape === 'tall' ? Math.max(14.5, Math.min(18, (16 * w) / 390))
      : shape === 'wide' ? Math.max(14.5, Math.min(18, (15.5 * hh) / 390))
      : touchOnly() ? Math.max(16, Math.min(22, (17 * Math.min(w, hh)) / 800))
      : Math.max(14.5, Math.min(38, 16 * Math.min(w / 1440, hh / 860)));
    document.documentElement.style.fontSize = `${this.rem}px`;
    this.hud?.resize(this.rem);
  }

  private applySettings(): void {
    document.documentElement.lang = this.settings.language;
    this.ui.classList.toggle('calm', this.settings.reducedMotion);
    this.ui.classList.toggle('stick-left', this.settings.steer === 'left');
    this.touch?.words(this.settings.language);
    this.touch?.size();
  }
}

function focusables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>('button:not([disabled]), input, a[href]')];
}

function indexOfFocus(el: HTMLElement): number {
  return document.activeElement instanceof HTMLElement ? focusables(el).indexOf(document.activeElement) : -1;
}
