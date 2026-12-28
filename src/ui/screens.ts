import type { RaceCourse, ResortMeta } from '../core/types';
import type { Trouble } from '../core/download';
import { RESORTS } from '../core/files';
import type { CameraMode, GameMode, LoadView, ResultRow, Settings, TrackerView, UIHandlers, UIResorts } from '../core/ui';
import { board, field, h, ico, plate, segmented, slider, toggle } from './dom';
import { lessonDiagram, showsLoad } from './diagram';
import { formatDelta, formatDistance, formatHeight, formatHour, formatSpeed, formatTemp, formatTime, intStr, num, type Lang } from './format';
import { lineLength } from './geometry';
import { startName, translate } from './i18n';
import { Instrument } from './instruments';
import { LESSONS } from './lessons';
import { disc, liftTargets, PisteMap, spawnPiste, spawnTargets, targetName, targetSub, type MapPlayer, type MapTarget } from './map';
import { PRESETS, SKIS, WEATHERS, defaultSpawn, type Plan, type PresetId } from './plan';
import { hosted, touchOnly } from './device';
import { fingerTable } from './touch-help';
import { drawTracker, FrameCheck, type Check } from './pose';
import { ProfileView, steepest, type SplitMark } from './profile';

export type ScreenName = 'title' | 'plan' | 'conditions' | 'settings' | 'controls' | 'about' | 'tracker' | 'loading' | 'pause' | 'map' | 'results' | 'lessonDone' | 'dayOver' | 'hurt';

export interface App {
  readonly settings: Settings;
  readonly handlers: UIHandlers;
  readonly plan: Plan;
  readonly resorts: readonly UIResorts[];
  /** Resort of the current plan, null until data arrive. */
  readonly resort: UIResorts | null;
  readonly hasPlayed: boolean;
  readonly playing: GameMode | null;
  readonly stars: number[];
  readonly player: MapPlayer | null;
  readonly runStats: { distance: number; drop: number; top: number; time: number };
  /** The download has given up. */
  readonly trouble: Trouble | null;
  open(s: ScreenName, replace?: boolean): void;
  back(): void;
  start(): void;
  resume(): void;
  restart(): void;
  quit(): void;
  quitTo(s: ScreenName, mode?: GameMode): void;
  savePlan(): void;
  change(patch: Partial<Settings>): void;
  /** Rebuilds the open screen after a change of language or resort. */
  refresh(): void;
}

export interface Screen {
  el: HTMLElement;
  dispose?: () => void;
  tracker?: (v: TrackerView) => void;
  progress?: (v: LoadView | null, trouble: Trouble | null) => void;
}

const lang = (a: App): Lang => a.settings.language;
const tr = (a: App) => (k: string): string => translate(k, a.settings.language);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------ building blocks */

/** Full-screen working surface: header, a column with choices, a stage. */
function frame(a: App, title: string, o: { tools?: Node | null; side: (Node | null)[]; foot?: (Node | null)[]; stage: Node; cls?: string }): HTMLElement {
  const t = tr(a);
  return h(
    'section',
    { class: `screen frame ${o.cls ?? ''}`, 'aria-label': title },
    h('header', { class: 'frame-head' }, plate(t('back'), 'back', () => a.back(), { class: 'quiet' }), h('h1', null, title), o.tools),
    h('div', { class: 'frame-side' }, h('div', { class: 'side-scroll' }, ...o.side), o.foot ? h('div', { class: 'side-foot' }, ...o.foot) : null),
    h('div', { class: 'frame-stage' }, o.stage),
  );
}

function resortTabs(a: App): HTMLElement {
  const root = h('div', { class: 'tabs', role: 'radiogroup', 'aria-label': tr(a)('resort') });
  for (const { id, name, country } of RESORTS) {
    root.append(
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(id === a.plan.resort),
          onclick: () => {
            if (id === a.plan.resort) return;
            a.plan.resort = id;
            a.plan.spawn = -1;
            a.plan.course = null;
            a.savePlan();
            a.refresh();
          },
        },
        h('b', null, name),
        h('span', null, country),
      ),
    );
  }
  return root;
}

function row(o: { lead?: Node | null; title: string; sub: string; checked: boolean; trail?: Node | null }, onclick: () => void): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: 'row', role: 'radio', 'aria-checked': String(o.checked), 'data-first': o.checked, onclick },
    o.lead ?? null,
    h('span', { class: 'row-text' }, h('b', null, o.title), h('span', null, o.sub)),
    o.trail ?? null,
  );
}

function check(list: HTMLElement, el: HTMLElement | undefined): void {
  for (const c of list.querySelectorAll('[role=radio]')) c.setAttribute('aria-checked', String(c === el));
}

export function presetName(a: App): string {
  return tr(a)('preset_' + a.plan.conditions.preset);
}

function footer(a: App): (Node | null)[] {
  const t = tr(a);
  const c = a.plan.conditions;
  return [
    h(
      'button',
      { type: 'button', class: 'summary', onclick: () => a.open('conditions') },
      h('span', null, h('b', null, presetName(a)), `${formatTemp(c.temperature, a.settings.units)}, ${t('w_' + c.weather).toLowerCase()}, ${a.plan.mode === 'race' ? t('race_skis') : `${t('ski_' + a.plan.ski).toLowerCase()} ${t('skis').toLowerCase()}`}`),
      ico('sliders'),
      h('span', { class: 'sr' }, t('change_conditions')),
    ),
    goBoard(a),
  ];
}

function goBoard(a: App): HTMLElement {
  return board('go', tr(a)('go_ski'), weight(a), () => a.start(), { 'data-go': true, disabled: !a.resort });
}

/** On a phone the start says how much it downloads. */
function weight(a: App): string | null {
  if (!touchOnly() || !a.plan.resort) return null;
  const mb = Math.round(a.handlers.weight(a.plan.resort) / 1e6);
  return mb > 0 ? tr(a)('go_weight').replace('{mb}', String(mb)) : null;
}

/* ------------------------------------------------------------------- title */

export function titleScreen(a: App): Screen {
  const t = tr(a);
  const r = a.resort;
  const go = (mode: GameMode) => (): void => {
    if (a.plan.mode !== mode && r) a.plan.spawn = defaultSpawn(r, mode);
    a.plan.mode = mode;
    a.savePlan();
    a.open('plan');
  };
  const where = r ? `${r.meta.name}, ${planPlace(a, r)}` : (RESORTS.find((x) => x.id === a.plan.resort)?.name ?? '');
  const status = loadStatus(a);
  const start = board('go', t('go_ski'), where, () => a.start(), { 'data-first': true, disabled: !r });
  const mb = weight(a);
  if (mb) start.lastElementChild!.append(h('span', null, mb));
  const post = h(
    'nav',
    { class: 'signpost', 'aria-label': 'CarveSim' },
    h('i', { class: 'post' }),
    start,
    board('blue', t('mode_free'), t('mode_free_sub'), go('free')),
    board('red', t('mode_race'), t('mode_race_sub'), go('race')),
    board('green', t('mode_school'), t('mode_school_sub'), go('school')),
  );
  return {
    el: h(
      'section',
      { class: 'screen title' },
      h('h1', { class: 'wordmark cased big' }, 'CarveSim'),
      post,
      h(
        'div',
        { class: 'title-foot' },
        touchOnly() ? null : plate(t('webcam'), 'camera', () => a.open('tracker')),
        plate(t('settings'), 'sliders', () => a.open('settings')),
        plate(t('controls'), touchOnly() ? 'thumb' : 'keys', () => a.open('controls')),
        plate(t('about'), 'info', () => a.open('about')),
      ),
      h('div', { class: 'title-lang' }, languageSwitch(a)),
      status.el,
    ),
    progress: status.show,
  };
}

function amount(a: App, v: LoadView): string {
  const t = tr(a);
  return `${num(v.got / 1e6, 1, lang(a))} ${t('load_of')} ${num(v.total / 1e6, 1, lang(a))}\u00a0MB`;
}

/** The line has failed: what happened and the way on. */
function troublePanel(a: App, why: Trouble, ...more: (Node | null)[]): HTMLElement {
  const t = tr(a);
  return h(
    'div',
    { class: 'trouble', role: 'alert' },
    h('h2', null, t(`trouble_${why}`)),
    h('p', null, t(`trouble_${why}_help`)),
    board('go', t(why === 'gone' ? 'reload' : 'tr_retry'), null, () => a.handlers.onRetry(), { 'data-retry': true }),
    ...more,
  );
}

/** The resort on its way behind the title. */
function loadStatus(a: App): { el: HTMLElement; show: NonNullable<Screen['progress']> } {
  const el = h('div', { class: 'on-its-way' });
  const name = h('b');
  const text = h('span');
  const bar = h('div', { class: 'way-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i'));
  const calm = h('div', { class: 'way' }, h('p', null, name, text), bar);
  let state: Trouble | 'way' | null = null;
  return {
    el,
    show(v, trouble) {
      const next = trouble && (v || !a.resort) ? trouble : v ? 'way' : null;
      if (next !== state) {
        state = next;
        el.replaceChildren(...(next === null ? [] : [next === 'way' ? calm : troublePanel(a, next)]));
      }
      if (next !== 'way' || !v) return;
      const pct = Math.floor(v.share * 100);
      name.textContent = v.name;
      text.textContent = v.building ? tr(a)('loading') : `${pct}\u00a0%, ${amount(a, v)}`;
      bar.setAttribute('aria-valuenow', String(pct));
      bar.setAttribute('aria-label', v.name);
      bar.style.setProperty('--f', v.share.toFixed(4));
    },
  };
}

function languageSwitch(a: App): HTMLElement {
  return segmented(
    tr(a)('language'),
    [
      { value: 'sk' as Lang, label: 'SK' },
      { value: 'en' as Lang, label: 'EN' },
    ],
    lang(a),
    (v) => {
      a.change({ language: v });
      a.refresh();
    },
  );
}

function planPlace(a: App, r: UIResorts): string {
  const p = a.plan;
  if (p.mode === 'race') return r.meta.courses.find((c) => c.id === p.course)?.name ?? tr(a)('mode_race').toLowerCase();
  if (p.mode === 'school') return LESSONS[p.lesson].title[lang(a)].toLowerCase();
  const s = r.meta.spawns[p.spawn];
  return s ? startName(s.name, lang(a)) : r.meta.region;
}

/* -------------------------------------------------------------------- plan */

export function planScreen(a: App): Screen {
  if (a.plan.mode === 'race') return raceScreen(a);
  if (a.plan.mode === 'school') return schoolScreen(a);
  return freeScreen(a);
}

function emptyScreen(a: App, title: string, text: string): Screen {
  return { el: frame(a, title, { tools: resortTabs(a), side: [h('p', { class: 'note' }, text)], stage: h('div') }) };
}

/** The description of the resort is not here yet. */
function waitingScreen(a: App, title: string): Screen {
  const what = a.trouble ? troublePanel(a, a.trouble) : h('p', { class: 'note', role: 'status' }, tr(a)('loading_resort'));
  return { el: frame(a, title, { tools: resortTabs(a), side: [what], stage: h('div') }) };
}

function newMap(a: App, onPick: (t: MapTarget) => void): PisteMap {
  return new PisteMap(lang(a), a.settings.units, { onPick, reducedMotion: () => a.settings.reducedMotion });
}

function freeScreen(a: App): Screen {
  const t = tr(a);
  const r = a.resort;
  if (!r) return waitingScreen(a, t('mode_free'));
  if (!r.meta.spawns.length) return emptyScreen(a, t('mode_free'), t('no_spawns'));
  const targets = spawnTargets(r.meta);
  const list = h('div', { class: 'rows', role: 'radiogroup', 'aria-label': t('where_start') });
  const rows = r.meta.spawns.map((s, i) =>
    row({ lead: spawnLead(r.meta, i), title: startName(s.name, lang(a)), sub: targetSub(r.meta, targets[i], lang(a)), checked: i === a.plan.spawn }, () => pick(i, true)),
  );
  for (const i of startOrder(r.meta)) {
    if (r.meta.spawns[i].kind === 'freeride' && !list.dataset.freeride) {
      list.dataset.freeride = '1';
      list.append(h('h2', null, t('freeride_head')), h('p', { class: 'note' }, t('freeride_warn')));
    }
    list.append(rows[i]);
  }
  const map = newMap(a, (m) => pick(m.index, false));
  const pick = (i: number, reveal: boolean): void => {
    a.plan.spawn = i;
    a.savePlan();
    check(list, rows[i]);
    map.select(targets[i], reveal);
    if (!reveal) rows[i].scrollIntoView({ block: 'nearest' });
  };
  map.setResort(r, targets);
  map.select(targets[a.plan.spawn] ?? null, false);
  return {
    el: frame(a, t('mode_free'), { tools: resortTabs(a), side: [h('h2', null, t('where_start')), h('p', { class: 'note' }, t(touchOnly() ? 'tap_on_map' : 'pick_on_map')), list], foot: footer(a), stage: map.el, cls: 'with-map' }),
    dispose: () => map.destroy(),
  };
}

/** Runs first, terrain without a run last. */
function startOrder(m: ResortMeta): number[] {
  const rank = { piste: 0, school: 1, race: 2, freeride: 3 };
  return m.spawns.map((_, i) => i).sort((a, b) => rank[m.spawns[a].kind] - rank[m.spawns[b].kind] || a - b);
}

/** The grade of the piste that starts here, or a pole where there is none. */
function spawnLead(m: ResortMeta, i: number): HTMLElement {
  const p = spawnPiste(m, i);
  return p ? disc(p.difficulty, p.ref) : h('i', { class: `pole-mark ${m.spawns[i].kind}` });
}

function courseSub(a: App, c: RaceCourse): string {
  const t = tr(a);
  return `${t('disc_' + c.discipline)}, ${formatDistance(c.length, a.settings.units, lang(a))}, ${t('drop')} ${formatHeight(c.drop, a.settings.units)}`;
}

function raceScreen(a: App): Screen {
  const t = tr(a);
  const r = a.resort;
  if (!r) return waitingScreen(a, t('mode_race'));
  if (!r.meta.courses.length) return emptyScreen(a, t('mode_race'), t('no_courses'));
  const map = newMap(a, () => {});
  map.setResort(r, []);
  const strip = h('div', { class: 'strip' });
  let profile: ProfileView | null = null;
  const list = h('div', { class: 'rows', role: 'radiogroup', 'aria-label': t('which_course') });
  const show = (c: RaceCourse): void => {
    a.plan.course = c.id;
    a.savePlan();
    check(list, rows[r.meta.courses.indexOf(c)]);
    map.showCourse(c);
    profile?.destroy();
    profile = new ProfileView(c, lang(a), a.settings.units);
    const s = steepest(c);
    const facts = [
      s ? `${t('steepest')} ${num(s.grade * 100, 0, lang(a))}\u00a0%` : `${t('avg_slope')} ${num((c.drop / c.length) * 100, 0, lang(a))}\u00a0%`,
    ];
    strip.replaceChildren(
      h(
        'div',
        { class: 'strip-head' },
        h('h2', null, c.name),
        h('span', null, cap(facts.join(', '))),
        c.reference ? h('span', { class: 'ref' }, `${t('real_time')} `, h('b', null, formatTime(c.reference.time, lang(a))), `, ${shortNote(c.reference.note, lang(a))}`) : null,
      ),
      profile.el,
    );
  };
  const rows = r.meta.courses.map((c) => row({ lead: h('i', { class: 'code' }, c.discipline), title: c.name, sub: courseSub(a, c), checked: c.id === a.plan.course }, () => show(c)));
  list.append(...rows);
  show(r.meta.courses.find((c) => c.id === a.plan.course) ?? r.meta.courses[0]);
  return {
    el: frame(a, t('mode_race'), {
      tools: resortTabs(a),
      side: [
        h('h2', null, t('which_course')),
        list,
        field(t('opponents'), t('opponents_help'), opponentSlider(a), 'stack'),
      ],
      foot: footer(a),
      stage: h('div', { class: 'stage-split' }, map.el, strip),
      cls: 'with-map flow',
    }),
    dispose: () => {
      map.destroy();
      profile?.destroy();
    },
  };
}

function opponentSlider(a: App): HTMLElement {
  const t = tr(a);
  return slider(t('opponents'), { min: 0, max: 5, step: 1, value: Math.min(5, a.plan.opponents), format: (v) => (v === 0 ? t('opponents_none') : intStr(v)) }, (v) => {
    a.plan.opponents = v;
    a.savePlan();
  });
}

const LESSON_LEVEL = ['novice', 'novice', 'novice', 'easy', 'easy', 'intermediate', 'intermediate', 'advanced'];

function stars(n: number, label: string): HTMLElement {
  return h('span', { class: 'stars', role: 'img', 'aria-label': `${n} ${label}` }, ...[1, 2, 3].map((i) => ico('star', i <= n ? 'ico lit' : 'ico')));
}

function schoolScreen(a: App): Screen {
  const t = tr(a);
  const l = lang(a);
  const sheet = h('div', { class: 'lesson-sheet' });
  const show = (i: number): void => {
    const x = LESSONS[i];
    a.plan.lesson = i;
    a.savePlan();
    check(list, rows[i]);
    const tools = x.instruments.map((id) => {
      const ins = new Instrument(id, l, x.zones?.[id]);
      ins.showExample(l);
      return h('div', { class: 'explain' }, ins.el, h('p', null, t('exp_' + ins.kind)));
    });
    sheet.replaceChildren(
      h('div', { class: 'lesson-main' }, h('h2', null, x.title[l]), h('p', { class: 'lead' }, x.goal[l]), h('p', null, x.why[l]), h('h3', null, t('steps')), h('ol', { class: 'steps' }, ...x.steps.map((s) => h('li', null, s.text[l])))),
      h('div', { class: 'lesson-track' }, lessonDiagram(x.id, t('track')), h('p', { class: 'note' }, showsLoad(x.id) ? t('track_load') : t('track'))),
      h('div', { class: 'lesson-tools' }, h('h3', null, t('watch')), h('p', { class: 'note' }, t('zone_legend')), ...tools),
    );
  };
  const list = h('div', { class: 'rows lessons', role: 'radiogroup', 'aria-label': t('which_lesson') });
  const rows = LESSONS.map((x, i) =>
    row(
      { lead: disc(LESSON_LEVEL[i], String(i + 1)), title: x.title[l], sub: t('diff_' + LESSON_LEVEL[i]), checked: i === a.plan.lesson, trail: a.stars[i] ? stars(a.stars[i], t('stars_label')) : null },
      () => show(i),
    ),
  );
  list.append(...rows);
  show(a.plan.lesson);
  return { el: frame(a, t('mode_school'), { tools: resortTabs(a), side: [h('h2', null, t('which_lesson')), list], foot: footer(a), stage: sheet, cls: 'pupils' }) };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SK = ['januára', 'februára', 'marca', 'apríla', 'mája', 'júna', 'júla', 'augusta', 'septembra', 'októbra', 'novembra', 'decembra'];

/** Reference notes are English and carry their sources in brackets; the screen shows who and when. */
function shortNote(note: string, l: Lang): string {
  const s = note.split(/\s*\(/)[0].replace(/\.$/, '');
  if (l === 'en') return s;
  return s.replace(/(\d+) ([A-Z][a-z]+) (\d{4})/, (all, d: string, m: string, y: string) => (MONTHS.includes(m) ? `${d}. ${MONTHS_SK[MONTHS.indexOf(m)]} ${y}` : all)).replace('course record', 'rekord trate');
}

/* -------------------------------------------------------------- conditions */

export function conditionsScreen(a: App): Screen {
  const t = tr(a);
  const l = lang(a);
  const u = a.settings.units;
  const p = a.plan;
  const list = h('div', { class: 'rows presets', role: 'radiogroup', 'aria-label': t('presets_title') });
  const stage = h('div', { class: 'conditions' });
  const ids = Object.keys(PRESETS) as PresetId[];

  const touched = (): void => {
    p.conditions.preset = 'custom';
    a.savePlan();
    check(list, undefined);
    pit();
  };
  const pitBox = h('div', { class: 'pit' });
  const pit = (): void => {
    pitBox.replaceChildren(h('h3', null, t('pit_title')), snowPit(p.conditions.fresh, p.conditions.hardness, a));
  };
  const hardName = (v: number): string => t(v < 0.25 ? 'hard_soft' : v < 0.6 ? 'hard_groomed' : v < 0.85 ? 'hard_firm' : 'hard_ice');

  const details = (): void => {
    const c = p.conditions;
    const set = (k: 'hour' | 'fresh' | 'temperature' | 'hardness', scale = 1) => (v: number): void => {
      c[k] = v / scale;
      touched();
    };
    const skiHelp = h('p', null, t(`ski_${p.ski}_help`));
    const skiField = field(
      t('skis'),
      null,
      segmented(
        t('skis'),
        SKIS.map((s) => ({ value: s, label: t('ski_' + s) })),
        p.ski,
        (v) => {
          p.ski = v;
          a.savePlan();
          skiHelp.textContent = t(`ski_${v}_help`);
        },
      ),
      'stack',
    );
    skiField.firstElementChild!.append(skiHelp);
    pit();
    stage.replaceChildren(
      h(
        'div',
        { class: 'group' },
        h('h2', null, t('group_day')),
        field(t('time'), t('time_help'), slider(t('time'), { min: 7, max: 18, step: 0.25, value: c.hour, format: formatHour }, set('hour'))),
        field(
          t('weather'),
          t('weather_help'),
          segmented(
            t('weather'),
            WEATHERS.map((w) => ({ value: w, label: t('w_' + w) })),
            c.weather,
            (v) => {
              c.weather = v;
              touched();
            },
          ),
          'stack',
        ),
        h('h2', null, t('group_snow')),
        field(t('fresh'), t('fresh_help'), slider(t('fresh'), { min: 0, max: 100, step: 5, value: c.fresh, format: (v) => (u === 'metric' ? `${intStr(v)}\u00a0cm` : `${intStr(v / 2.54)}\u00a0in`) }, set('fresh'))),
        field(t('temperature'), t('temperature_help'), slider(t('temperature'), { min: -25, max: 10, step: 1, value: c.temperature, format: (v) => formatTemp(v, u) }, set('temperature'))),
        field(t('hardness'), t('hardness_help'), slider(t('hardness'), { min: 0, max: 100, step: 5, value: Math.round(c.hardness * 100), format: (v) => `${intStr(v)}\u00a0% ${hardName(v / 100)}` }, set('hardness', 100))),
      ),
      h(
        'div',
        { class: 'group' },
        pitBox,
        h('h2', null, t('group_you')),
        p.mode === 'race' ? null : skiField,
        p.mode === 'race'
          ? field(t('opponents'), t('opponents_help'), opponentSlider(a))
          : field(t('traffic'), t(touchOnly() ? 'traffic_help_touch' : 'traffic_help'), slider(t('traffic'), { min: 0, max: 60, step: 5, value: p.traffic, format: (v) => (v === 0 ? t('traffic_none') : intStr(v)) }, (v) => {
              p.traffic = v;
              a.savePlan();
            })),
        assistField(a),
      ),
    );
  };
  const rows = ids.map((id) =>
    row({ title: t('preset_' + id), sub: t(`preset_${id}_sub`), checked: p.conditions.preset === id }, () => {
      Object.assign(p.conditions, PRESETS[id].conditions);
      p.ski = PRESETS[id].ski;
      a.savePlan();
      check(list, rows[ids.indexOf(id)]);
      details();
    }),
  );
  list.append(...rows);
  details();
  return { el: frame(a, t('conditions'), { side: [h('h2', null, t('presets_title')), list], foot: [goBoard(a)], stage, cls: 'flow' }) };
}

function assistField(a: App): HTMLElement {
  const t = tr(a);
  const name = (v: number): string => t(v < 5 ? 'assist_0' : v < 40 ? 'assist_1' : v < 75 ? 'assist_2' : 'assist_3');
  return field(
    t('assist'),
    t('assist_help'),
    slider(t('assist'), { min: 0, max: 100, step: 5, value: Math.round(a.settings.assist * 100), format: (v) => (v < 5 ? name(v) : `${intStr(v)}\u00a0% ${name(v)}`) }, (v) => a.change({ assist: v / 100 })),
  );
}

/** Snow pit as observers draw it: layers against a depth scale; hatching tightens with hardness. */
function snowPit(fresh: number, hard: number, a: App): SVGSVGElement {
  const t = tr(a);
  const metric = a.settings.units === 'metric';
  const top = 16;
  const ground = 132;
  const px = 0.86;
  const base = ground - fresh * px;
  const lines: string[] = [];
  const gap = 15 - hard * 10;
  for (let y = base + gap; y < ground + 34; y += gap) lines.push(`M70 ${y.toFixed(1)}H300`);
  const ticks = [0, 25, 50, 75, 100].filter((v) => v <= 100).map((v) => `<path d="M62 ${ground - v * px}h8" class="pit-tick"/><text x="56" y="${ground - v * px + 4}" text-anchor="end">${metric ? v : Math.round(v / 2.54)}</text>`);
  const flakes: string[] = [];
  for (let i = 0; i < fresh * 0.9; i++) {
    const fx = 76 + ((i * 61.8) % 218);
    const fy = base + 4 + ((i * 37.7) % Math.max(1, fresh * px - 8));
    flakes.push(`<circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="1.2"/>`);
  }
  const box = document.createElement('div');
  box.innerHTML = `<svg viewBox="0 0 420 172" role="img" aria-label="${t('pit_fresh')} ${metric ? `${fresh} cm` : `${Math.round(fresh / 2.54)} in`}">
    <rect x="70" y="${base}" width="230" height="${fresh * px}" class="pit-fresh"/>
    <g class="pit-flake">${flakes.join('')}</g>
    <rect x="70" y="${ground}" width="230" height="36" class="pit-base"/>
    <path d="${lines.filter((s) => Number(s.slice(4, -4)) > ground).join('')}" class="pit-hatch"/>
    <path d="M70 ${top - 6}V168" class="pit-axis"/><path d="M70 ${base}H300" class="pit-top"/>
    ${ticks.join('')}<text x="56" y="168" text-anchor="end">${metric ? 'cm' : 'in'}</text>
    ${fresh >= 10 ? `<text x="312" y="${base + (fresh * px) / 2 + 4}">${t('pit_fresh')}</text>` : ''}
    <text x="312" y="${ground + 22}">${t('pit_base')}</text></svg>`;
  return box.firstElementChild as SVGSVGElement;
}

/* ------------------------------------------------- settings, controls, about */

function sheet(a: App, title: string, ...body: Node[]): HTMLElement {
  return h(
    'section',
    { class: 'screen sheet', 'aria-label': title },
    h('header', { class: 'frame-head' }, plate(tr(a)('back'), 'back', () => a.back(), { class: 'quiet', 'data-first': true }), h('h1', null, title)),
    h('div', { class: 'sheet-body' }, ...body),
  );
}

export function settingsScreen(a: App): Screen {
  const t = tr(a);
  const s = a.settings;
  const opt = <T extends string>(prefix: string, vs: readonly T[]): { value: T; label: string }[] => vs.map((v) => ({ value: v, label: t(prefix + v) }));
  const pct = (v: number): string => `${intStr(v)}\u00a0%`;
  const full = h('div');
  if (document.fullscreenEnabled)
    full.append(
      field(
        t('fullscreen'),
        null,
        // A browser may refuse: the switch then shows what is really the case.
        toggle(t('fullscreen'), document.fullscreenElement !== null, (v) => void (v ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => a.refresh())),
      ),
    );
  return {
    el: sheet(
      a,
      t('settings'),
      h('h2', null, t('set_game')),
      ...(touchOnly()
        ? [field(t('hand'), t('hand_help'), segmented(t('hand'), opt('hand_', ['right', 'left'] as const), s.hand, (v) => a.change({ hand: v })))]
        : [
            field(
              t('control'),
              t('control_help'),
              segmented(t('control'), opt('c_', ['keys', 'gamepad', 'camera'] as const), s.control, (v) => {
                a.change({ control: v });
                if (v === 'camera') a.open('tracker');
              }),
            ),
            figureField(a),
          ]),
      field(t('view'), t(touchOnly() ? 'view_help_touch' : 'view_help'), segmented(t('view'), opt('v_', ['chase', 'first', 'drone', 'side'] as const satisfies readonly CameraMode[]), s.camera, (v) => a.change({ camera: v }))),
      assistField(a),
      field(t('lift_mode'), t('lift_mode_help'), segmented(t('lift_mode'), opt('lm_', ['hand', 'auto'] as const), s.lifts, (v) => a.change({ lifts: v }))),
      field(t('rules'), t('rules_help'), toggle(t('rules'), s.rules, (v) => a.change({ rules: v }))),
      field(t('telemetry'), t('telemetry_help'), toggle(t('telemetry'), s.telemetry, (v) => a.change({ telemetry: v }))),
      h('h2', null, t('set_picture')),
      field(t('quality'), t(touchOnly() ? 'quality_help_touch' : 'quality_help'), segmented(t('quality'), opt('q_', ['low', 'medium', 'high', 'ultra'] as const), s.quality, (v) => a.change({ quality: v }))),
      field(t('resolution'), t('resolution_help'), slider(t('resolution'), { min: 50, max: 100, step: 5, value: Math.round(s.resolution * 100), format: pct }, (v) => a.change({ resolution: v / 100 }))),
      field(t('reduced'), t('reduced_help'), toggle(t('reduced'), s.reducedMotion, (v) => a.change({ reducedMotion: v }))),
      full,
      h('h2', null, t('set_general')),
      field(t('volume'), null, slider(t('volume'), { min: 0, max: 100, step: 5, value: Math.round(s.volume * 100), format: pct }, (v) => a.change({ volume: v / 100 }))),
      field(t('units'), null, segmented(t('units'), opt('u_', ['metric', 'imperial'] as const), s.units, (v) => a.change({ units: v }))),
      field(t('language'), null, segmentedLanguage(a)),
    ),
  };
}

function segmentedLanguage(a: App): HTMLElement {
  return segmented(
    tr(a)('language'),
    [
      { value: 'sk' as Lang, label: 'Slovenčina' },
      { value: 'en' as Lang, label: 'English' },
    ],
    lang(a),
    (v) => {
      a.change({ language: v });
      a.refresh();
    },
  );
}

/** Key and button labels; names starting with `k_` or `p_` are translated. */
export const CONTROLS: readonly { action: string; keys: readonly string[]; pad: readonly string[]; note?: string }[] = [
  { action: 'act_turn', keys: ['A', 'D', '←', '→'], pad: ['p_stick'] },
  { action: 'act_tuck', keys: ['W', '↑'], pad: ['RT'] },
  { action: 'act_brake', keys: ['S', '↓'], pad: ['LT'], note: 'act_brake_note' },
  { action: 'act_wedge', keys: ['Shift', 'Q'], pad: ['LB'], note: 'act_wedge_note' },
  { action: 'act_jump', keys: ['k_space'], pad: ['A'], note: 'act_jump_note' },
  { action: 'act_push', keys: ['W'], pad: ['RT'], note: 'act_push_note' },
  { action: 'act_air', keys: ['A', 'D', 'W', 'S'], pad: ['p_stick'] },
  { action: 'act_use', keys: ['E'], pad: ['X'] },
  { action: 'act_off', keys: ['W'], pad: ['RT'] },
  { action: 'act_skip', keys: ['E', 'Enter'], pad: ['X'] },
  { action: 'act_feet', keys: ['F'], pad: ['B'] },
  { action: 'act_way', keys: ['F'], pad: ['B'], note: 'act_way_note' },
  { action: 'act_view', keys: ['C'], pad: ['Y'] },
  { action: 'act_map', keys: ['M'], pad: ['View'] },
  { action: 'act_map_move', keys: ['←', '↑', '↓', '→', '+', '−'], pad: ['p_rstick', 'LT', 'RT'] },
  { action: 'act_restart', keys: ['R'], pad: ['RB'], note: 'act_restart_note' },
  { action: 'act_telemetry', keys: ['T'], pad: ['p_dup'] },
  { action: 'act_menu', keys: ['←', '↑', '↓', '→', 'Enter', 'Esc'], pad: ['p_dpad', 'A', 'B'] },
  { action: 'act_pause', keys: ['Esc', 'P'], pad: ['Menu'] },
];

export function controlsScreen(a: App): Screen {
  const t = tr(a);
  const caps = (list: readonly string[]): HTMLElement => h('span', { class: 'caps' }, ...list.map((k) => h('kbd', null, /^[kp]_/.test(k) ? t(k) : k)));
  if (touchOnly())
    return {
      el: sheet(
        a,
        t('controls'),
        fingerTable(t),
        h('h2', null, t('pad')),
        h('p', { class: 'note' }, t('pad_on_phone')),
        h('table', { class: 'keys' }, h('tbody', null, ...CONTROLS.map((c) => h('tr', null, h('th', { scope: 'row' }, t(c.action), c.note ? h('span', null, t(c.note)) : null), h('td', null, caps(c.pad)))))),
      ),
    };
  return {
    el: sheet(
      a,
      t('controls'),
      h(
        'table',
        { class: 'keys' },
        h('thead', null, h('tr', null, h('td'), h('th', { scope: 'col' }, t('key')), h('th', { scope: 'col' }, t('pad')))),
        h(
          'tbody',
          null,
          ...CONTROLS.map((c) => h('tr', null, h('th', { scope: 'row' }, t(c.action), c.note ? h('span', null, t(c.note)) : null), h('td', null, caps(c.keys)), h('td', null, caps(c.pad)))),
        ),
      ),
      h('p', { class: 'note' }, t('control_help')),
      h('div', { class: 'actions' }, plate(t('webcam'), 'camera', () => a.open('tracker'))),
    ),
  };
}

export function aboutScreen(a: App): Screen {
  const t = tr(a);
  const byResort = RESORTS.map((r) => h('li', null, h('b', null, r.name), h('span', null, r.attribution.join('; '))));
  return {
    el: sheet(
      a,
      t('about'),
      h('p', { class: 'lead' }, t('about_text')),
      h('h2', null, t('credits_maps')),
      h('p', null, t('credits_osm'), ' ', h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, 'openstreetmap.org/copyright')),
      h('ul', { class: 'credits' }, ...byResort),
      h('h2', null, t('credits_fonts')),
      h('p', null, t('credits_font_text')),
      h('h2', null, t('credits_code')),
      h('p', null, t('credits_code_text')),
      h('p', null, t('credits_source'), ' ', h('a', { href: 'https://github.com/RikoAppDev/carvesim', target: '_blank', rel: 'noopener' }, 'github.com/RikoAppDev/carvesim')),
      h('p', { class: 'note' }, t('about_note')),
      ...(hosted ? [h('p', { class: 'note' }, t('about_visits'))] : []),
    ),
  };
}

/* ----------------------------------------------------------------- loading */

const POLES = 25;

export function loadingScreen(a: App, name: string): Screen {
  const t = tr(a);
  const l = lang(a);
  const u = a.settings.units;
  const m = (a.resort?.meta.name === name ? a.resort : a.resorts.find((r) => r.meta.name === name))?.meta ?? null;
  const poles = Array.from({ length: POLES }, (_, i) => {
    const f = i / (POLES - 1);
    return h('i', { class: 'lp', '--x': f, '--y': slopeCurve(f) });
  });
  const label = h('span', null, t('loading'));
  const pct = h('b', null, '0\u00a0%');
  const bar = h('div', { class: 'load-slope', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 }, slopeShape(), ...poles, h('div', { class: 'load-text' }, pct, label));
  const el = h('section', { class: 'screen loading' }, h('h1', null, name), m ? h('p', { class: 'lead' }, `${m.region}, ${m.country}`) : null, m ? facts(m, l, u, t) : null, bar);
  let panel: HTMLElement | null = null;
  return {
    el,
    progress(v, trouble) {
      if (!trouble !== !panel) {
        panel?.remove();
        panel = trouble && troublePanel(a, trouble, plate(t('to_menu'), null, () => a.quit()));
        el.classList.toggle('stuck', panel !== null);
        if (panel) {
          bar.before(panel);
          panel.querySelector<HTMLElement>('[data-retry]')?.focus();
        }
      }
      if (!v) return;
      const f = v.share;
      poles.forEach((p, i) => p.classList.toggle('set', i / (POLES - 1) <= f));
      pct.textContent = `${intStr(Math.floor(f * 100))}\u00a0%`;
      bar.setAttribute('aria-valuenow', String(Math.floor(f * 100)));
      label.textContent = v.building ? t('loading') : `${t('load_got')} ${amount(a, v)}`;
    },
  };
}

/** Course-like descent, 0 at the top and 1 in the finish. */
function slopeCurve(f: number): number {
  return f + 0.085 * Math.sin(f * 9.5) * (1 - f) * 1.6;
}

function slopeShape(): SVGSVGElement {
  const pts: string[] = [];
  for (let i = 0; i <= 100; i++) pts.push(`${i},${(slopeCurve(i / 100) * 100).toFixed(2)}`);
  const box = document.createElement('div');
  box.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M${pts.join('L')}L100,220L0,220Z"/></svg>`;
  return box.firstElementChild as SVGSVGElement;
}

function facts(m: ResortMeta, l: Lang, u: Settings['units'], t: (k: string) => string): HTMLElement {
  const sum: Record<string, number> = {};
  let total = 0;
  let longest = m.pistes[0];
  for (const p of m.pistes) {
    const d = p.difficulty === 'expert' ? 'advanced' : p.difficulty;
    sum[d] = (sum[d] ?? 0) + p.length;
    total += p.length;
    if (p.length > longest.length) longest = p;
  }
  const kinds = ['novice', 'easy', 'intermediate', 'advanced', 'freeride'].filter((d) => sum[d]);
  const lift = m.lifts.map((x) => ({ x, len: lineLength(x.line) })).sort((a, b) => b.len - a.len)[0];
  const peak = m.places.filter((p) => p.kind === 'peak' && p.altitude).sort((a, b) => b.altitude! - a.altitude!)[0];
  const course = m.courses[0];
  const items: [string, string][] = [];
  if (longest?.name) items.push([t('fact_longest'), `${longest.name}, ${formatDistance(longest.length, u, l)}`]);
  if (lift) items.push([t('fact_fast'), `${lift.x.name || t('lift_' + lift.x.type)}, ${formatDistance(lift.len, u, l)}`]);
  items.push([t('fact_top'), peak && peak.altitude! >= m.maxAltitude - 5 ? `${peak.name}, ${formatHeight(peak.altitude!, u)}` : formatHeight(m.maxAltitude, u)]);
  if (course) items.push([t('fact_course'), `${course.name}, ${t('drop')} ${formatHeight(course.drop, u)}`]);
  return h(
    'div',
    { class: 'facts' },
    total
      ? h(
          'div',
          { class: 'km' },
          h('p', null, h('b', null, formatDistance(total, u, l)), ` ${t('fact_pistes')}`),
          h('div', { class: 'km-bar' }, ...kinds.map((d) => h('i', { class: `d-${d}`, '--w': sum[d] / total }))),
          h('p', { class: 'km-key' }, ...kinds.map((d) => h('span', null, h('i', { class: `sw d-${d}` }), `${t('diff_' + d)} ${formatDistance(sum[d], u, l)}`))),
        )
      : null,
    h('dl', null, ...items.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
  );
}

/* ----------------------------------------------------------- pause and map */

export function pauseScreen(a: App): Screen {
  const t = tr(a);
  const l = lang(a);
  const u = a.settings.units;
  const s = a.runStats;
  return {
    el: h(
      'section',
      { class: 'screen title pause' },
      h('h1', { class: 'wordmark cased big' }, t('paused')),
      h('nav', { class: 'signpost' }, h('i', { class: 'post' }), board('go', t('resume'), null, () => a.resume(), { 'data-first': true }), board('plain', t('map'), null, () => a.open('map')), board('plain', t('restart'), null, () => a.restart()), board('black', t('quit'), null, () => a.quit())),
      h(
        'div',
        { class: 'title-foot' },
        plate(t('settings'), 'sliders', () => a.open('settings')),
        plate(t('controls'), touchOnly() ? 'thumb' : 'keys', () => a.open('controls')),
        touchOnly() ? null : plate(t('webcam'), 'camera', () => a.open('tracker')),
        plate(t('about'), 'info', () => a.open('about')),
      ),
      s.distance > 0
        ? h(
            'dl',
            { class: 'run-stats' },
            ...(
              [
                [t('distance'), formatDistance(s.distance, u, l)],
                [t('drop'), formatHeight(s.drop, u)],
                [t('time_col'), formatTime(s.time, l)],
                [t('top_speed'), formatSpeed(s.top, u, l, 0)],
              ] as const
            ).flatMap(([k, v]) => [h('dt', { class: 'cased' }, cap(k)), h('dd', { class: 'cased' }, v)]),
          )
        : null,
    ),
  };
}

export function mapScreen(a: App): Screen {
  const t = tr(a);
  const r = a.resort;
  if (!r) return emptyScreen(a, t('map'), t('no_resorts'));
  const free = a.playing === 'free';
  const starts = spawnTargets(r.meta);
  const targets = free ? [...startOrder(r.meta).map((i) => starts[i]), ...liftTargets(r.meta)] : [];
  let chosen: MapTarget | null = null;
  const go = board(
    'go',
    t('teleport'),
    null,
    () => {
      if (!chosen) return;
      a.handlers.onTeleport(chosen.x, chosen.z);
      a.resume();
    },
    { disabled: true },
  );
  const buttons = new Map<MapTarget, HTMLButtonElement>();
  const list = h('div', { class: 'rows', role: 'radiogroup', 'aria-label': t('teleport_hint') });
  const map = newMap(a, (m) => pick(m, false));
  const pick = (m: MapTarget, reveal: boolean): void => {
    chosen = m;
    go.disabled = false;
    const b = buttons.get(m);
    check(list, b);
    if (!reveal) b?.scrollIntoView({ block: 'nearest' });
    map.select(m, reveal);
  };
  if (free) {
    list.append(h('h2', null, t('starts')));
    for (const m of targets) {
      if (m.kind === 'lift_top' && !list.dataset.lifts) {
        list.dataset.lifts = '1';
        list.append(h('h2', null, t('lifts')));
      }
      if (m.kind === 'spawn' && r.meta.spawns[m.index].kind === 'freeride' && !list.dataset.freeride) {
        list.dataset.freeride = '1';
        list.append(h('h2', null, t('freeride_head')), h('p', { class: 'note' }, t('freeride_warn')));
      }
      const lead = m.kind === 'spawn' ? spawnLead(r.meta, m.index) : ico(r.meta.lifts[m.index].type);
      const b = row({ lead, title: targetName(r.meta, m, lang(a)), sub: targetSub(r.meta, m, lang(a)), checked: false }, () => pick(m, true));
      buttons.set(m, b);
      list.append(b);
    }
  }
  map.setResort(r, targets);
  map.setPlayer(a.player);
  const course = a.playing === 'race' ? r.meta.courses.find((c) => c.id === a.plan.course) : null;
  if (course) map.showCourse(course);
  return {
    el: frame(a, t('map'), { side: [h('p', { class: 'note' }, t(free ? 'teleport_hint' : 'map_look')), list], foot: free ? [go] : undefined, stage: map.el, cls: `with-map ${free ? '' : 'only-map'}` }),
    dispose: () => map.destroy(),
  };
}

/* ----------------------------------------------------------------- results */

export function resultsScreen(a: App, rows: ResultRow[], course: RaceCourse, splits: SplitMark[]): Screen {
  const t = tr(a);
  const l = lang(a);
  const u = a.settings.units;
  const me = rows.find((r) => r.player);
  const profile = new ProfileView(course, l, u);
  const time = me?.time ?? null;
  const ref = course.reference;
  let versus: HTMLElement | null = null;
  if (ref && time !== null) {
    const max = Math.max(ref.time, time);
    const d = time - ref.time;
    versus = h(
      'div',
      { class: 'versus' },
      h('h3', null, t('versus_real')),
      h('div', { class: 'vs' }, h('span', null, t('you')), h('i', { class: 'me', '--w': time / max }), h('b', null, formatTime(time, l))),
      h('div', { class: 'vs' }, h('span', null, t('real_time')), h('i', { '--w': ref.time / max }), h('b', null, formatTime(ref.time, l))),
      h('p', { class: 'note' }, `${cap(t(d >= 0 ? 'slower_by' : 'faster_by'))} ${formatDelta(Math.abs(d), l).slice(1)}\u00a0s. ${cap(shortNote(ref.note, l))}.`),
    );
  }
  const table = h(
    'table',
    { class: 'board-table' },
    h('thead', null, h('tr', null, ...['rank', 'name', 'time_col', 'gap', 'top_col'].map((k) => h('th', { scope: 'col' }, t(k))))),
    h(
      'tbody',
      null,
      ...rows.map((r) =>
        h(
          'tr',
          { class: r.player ? 'player' : '' },
          h('td', null, r.time === null ? '\u2013' : intStr(r.rank)),
          h('th', { scope: 'row' }, r.name),
          h('td', null, r.time === null ? t('dnf') : formatTime(r.time, l)),
          h('td', null, r.time === null || r.gap <= 0 ? '\u2013' : `${formatDelta(r.gap, l)}\u00a0s`),
          h('td', null, formatSpeed(r.topSpeed, u, l)),
        ),
      ),
    ),
  );
  const el = frame(a, `${t('results')}: ${course.name}`, {
    side: [
      time !== null
        ? h('div', { class: 'finish' }, h('p', null, t('your_time')), h('strong', null, formatTime(time, l)), h('p', null, l === 'sk' ? `${me!.rank}. miesto z ${rows.length}` : `Place ${me!.rank} of ${rows.length}`))
        : h('div', { class: 'finish' }, h('strong', { class: 'none' }, t('no_finish'))),
      versus,
    ],
    foot: [board('go', t('again'), null, () => a.restart(), { 'data-first': true }), h('div', { class: 'actions' }, plate(t('other_course'), 'flag', () => a.quitTo('plan')), plate(t('to_menu'), 'exit', () => a.quit()))],
    stage: h(
      'div',
      { class: 'results' },
      table,
      h(
        'div',
        { class: 'strip' },
        splits.length
          ? h('p', { class: 'splits' }, h('b', null, t('split')), ...splits.map((s) => h('span', { class: s.delta <= 0 ? 'ahead' : 'behind' }, `${formatDistance(s.at, u, l)} ${formatDelta(s.delta, l)}\u00a0s`)))
          : null,
        profile.el,
      ),
    ),
    cls: 'flow finished',
  });
  return { el, dispose: () => profile.destroy() };
}

export function lessonDoneScreen(a: App, index: number, count: number): Screen {
  const t = tr(a);
  const l = lang(a);
  const x = LESSONS[index];
  const next = LESSONS[index + 1];
  const goTo = (i: number) => (): void => {
    a.plan.lesson = i;
    a.savePlan();
    a.start();
  };
  return {
    el: h(
      'section',
      { class: 'screen title done' },
      h('div', { class: 'done-sheet' }, stars(count, t('stars_label')), h('h1', null, x.title[l]), h('p', null, t(`stars_${Math.max(1, Math.min(3, count))}`))),
      h(
        'nav',
        { class: 'signpost' },
        h('i', { class: 'post' }),
        next ? board('go', t('next_lesson'), next.title[l], goTo(index + 1), { 'data-first': true }) : board('go', t('mode_free'), t('mode_free_sub'), () => a.quitTo('plan', 'free'), { 'data-first': true }),
        board('green', t('repeat_lesson'), null, goTo(index)),
        board('plain', t('mode_school'), null, () => a.quitTo('plan')),
      ),
    ),
  };
}

/* ----------------------------------------------------------------- tracker */

function figureField(a: App): HTMLElement {
  const t = tr(a);
  return field(t('figure'), t('figure_help'), toggle(t('figure'), a.settings.cameraPicture === 'figure', (v) => a.change({ cameraPicture: v ? 'figure' : 'video' })));
}

type CalState = 'idle' | 'count' | 'hold' | 'done' | 'fail';

export function trackerScreen(a: App): Screen {
  const t = tr(a);
  const canvas = h('canvas', { width: 1280, height: 720 });
  const ctx = canvas.getContext('2d')!;
  const checks = new FrameCheck();
  const overlay = h('div', { class: 'cam-over' });
  const status = h('p', { class: 'cam-status', role: 'status' });
  const stage = h('div', { class: 'cam' }, canvas, overlay, status);
  let cal: CalState = 'idle';
  let last = -1;
  let gone = false;
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  const checkRow = (key: string): { el: HTMLElement; set: (c: Check) => void } => {
    const text = h('span', null, t('tr_wait'));
    const el = h('li', null, ico('check'), h('b', null, t(key)), text);
    let prev: Check = 'wait';
    return {
      el,
      set(c) {
        if (c === prev) return;
        prev = c;
        el.className = c === 'ok' ? 'ok' : c === 'wait' ? '' : 'bad';
        text.textContent = c === 'ok' ? t('tr_ok') : c === 'wait' ? t('tr_wait') : t(c);
      },
    };
  };
  const body = checkRow('tr_body');
  const dist = checkRow('tr_dist');
  const light = checkRow('tr_light');

  const meter = (key: string, centre: boolean): { el: HTMLElement; set: (v: number) => void } => {
    const mark = h('i');
    if (centre) mark.style.transform = 'translateX(50%)';
    const out = h('b', null, centre ? '0°' : '0\u00a0%');
    return {
      el: h('div', { class: `meter ${centre ? 'centre' : ''}` }, h('span', null, t(key)), h('div', { class: 'meter-bar' }, mark), out),
      set(v) {
        const f = centre ? 0.5 + Math.max(-0.5, Math.min(0.5, v / 1.2)) : Math.max(0, Math.min(1, v));
        mark.style.transform = `translateX(${(f * 100).toFixed(1)}%)`;
        out.textContent = centre ? `${intStr(Math.abs(v) * 57.3)}°` : `${intStr(v * 100)}\u00a0%`;
      },
    };
  };
  const lean = meter('tr_lean', true);
  const flex = meter('tr_flex', false);
  const tasks = { l: h('li', null, ico('check'), h('span', null, t('tr_lean_l'))), r: h('li', null, ico('check'), h('span', null, t('tr_lean_r'))), c: h('li', null, ico('check'), h('span', null, t('tr_crouch'))) };

  const calText = h('p', null, t('tr_cal_text'));
  const calButton = plate(t('tr_cal_go'), 'target', () => void calibrate(), { class: 'strong', disabled: true });
  const calibrate = async (): Promise<void> => {
    if (cal === 'count' || cal === 'hold') return;
    cal = 'count';
    calButton.disabled = true;
    for (let i = 5; i > 0 && !gone; i--) {
      overlay.replaceChildren(h('strong', { class: 'cased big' }, String(i)), h('span', { class: 'cased' }, t('tr_cal_text')));
      a.handlers.onSound('beep');
      await wait(1000);
    }
    if (gone) return;
    cal = 'hold';
    overlay.replaceChildren(h('strong', { class: 'cased big hold' }, t('tr_cal_hold')));
    let ok = false;
    try {
      ok = await a.handlers.onCalibrate();
    } catch {
      ok = false;
    }
    if (gone) return;
    overlay.replaceChildren();
    cal = ok ? 'done' : 'fail';
    calText.textContent = t(ok ? 'tr_cal_done' : 'tr_cal_fail');
    calText.className = ok ? 'good-text' : 'bad-text';
    calButton.disabled = false;
    calButton.lastElementChild!.textContent = t('tr_cal_again');
    steps[1].classList.toggle('done', ok);
    steps[2].inert = !ok;
    use.disabled = !ok;
    if (ok) use.focus({ preventScroll: true });
  };

  const use = board(
    'go',
    t('tr_use'),
    null,
    () => {
      a.change({ control: 'camera' });
      a.back();
    },
    { disabled: true },
  );
  const steps = [
    h('div', { class: 'cam-step' }, h('h2', null, t('tr_step_place')), h('ul', { class: 'checks' }, body.el, dist.el, light.el)),
    h('div', { class: 'cam-step' }, h('h2', null, t('tr_step_cal')), calText, calButton),
    h('div', { class: 'cam-step', inert: true }, h('h2', null, t('tr_step_test')), h('ul', { class: 'checks' }, tasks.l, tasks.r, tasks.c), lean.el, flex.el),
  ];

  const enable = async (): Promise<void> => {
    try {
      await a.handlers.onTrackerStart();
    } catch {
      // the reason arrives through updateTracker with status 'error'
    }
  };
  const showGate = (v: TrackerView | null): void => {
    const s = v?.status ?? 'off';
    if (s === 'off') overlay.replaceChildren(h('p', null, t('tr_off')), board('go', t('tr_enable'), null, () => void enable(), { 'data-first': true }), h('span', null, t('tr_camera_off_hint')));
    else if (s === 'loading') overlay.replaceChildren(h('p', null, t('tr_loading')), h('i', { class: 'busy' }));
    else if (s === 'error') overlay.replaceChildren(h('p', null, t('tr_error')), h('span', null, t(v?.message ? `tr_err_${v.message}` : 'tr_error_help')), board('go', t('tr_retry'), null, () => void enable()));
    else if (cal !== 'count' && cal !== 'hold') overlay.replaceChildren();
  };
  showGate(null);
  let shown = 'off ';
  let tick = 0;

  return {
    el: frame(a, t('tr_title'), {
      side: [h('p', { class: 'note' }, t('tr_privacy')), figureField(a), ...steps],
      foot: [
        use,
        plate(t('tr_without'), 'keys', () => {
          a.handlers.onTrackerStop();
          if (a.settings.control === 'camera') a.change({ control: 'keys' });
          a.back();
        }),
      ],
      stage,
      cls: 'tracker',
    }),
    dispose: () => {
      gone = true;
      if (a.settings.control !== 'camera') a.handlers.onTrackerStop();
    },
    tracker(v) {
      if (`${v.status} ${v.message}` !== shown) {
        shown = `${v.status} ${v.message}`;
        showGate(v);
        stage.dataset.status = v.status;
      }
      // Drawn also when nothing runs: a canvas left alone would keep showing the last picture of the room.
      const w = v.video?.videoWidth ? Math.round((720 * v.video.videoWidth) / v.video.videoHeight) : canvas.width;
      if (canvas.width !== w) canvas.width = w;
      drawTracker(ctx, w, 720, v, 9, a.settings.cameraPicture === 'figure');
      const now = performance.now();
      if (now - tick < 160) return;
      tick = now;
      const c = checks.run(v);
      body.set(c.body);
      dist.set(c.distance);
      light.set(c.light);
      steps[0].classList.toggle('done', c.ready);
      if (cal !== 'count' && cal !== 'hold') calButton.disabled = !c.ready;
      const ms = Math.round(v.latencyMs);
      const text = v.status === 'searching' ? t('tr_searching') : v.status === 'tracking' ? `${t('tr_tracking')}, ${t('tr_latency')} ${ms}\u00a0ms` : '';
      if (ms !== last || status.textContent !== text) {
        last = ms;
        status.textContent = text;
      }
      if (v.pose && cal === 'done') {
        lean.set(v.pose.lean);
        flex.set(v.pose.flexion);
        if (v.pose.lean < -0.2) tasks.l.className = 'ok';
        if (v.pose.lean > 0.2) tasks.r.className = 'ok';
        if (v.pose.flexion > 0.5) tasks.c.className = 'ok';
        steps[2].classList.toggle('done', Boolean(tasks.l.className && tasks.r.className && tasks.c.className));
      }
    },
  };
}

