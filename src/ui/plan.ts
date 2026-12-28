import type { Environment, ResortId } from '../core/types';
import type { GameMode, SkiType, StartRequest, UIResorts } from '../core/ui';

export type Weather = 'clear' | 'partly' | 'overcast' | 'snow' | 'fog';
export type PresetId = 'corduroy' | 'powder' | 'ice' | 'spring';

export interface Conditions {
  preset: PresetId | 'custom';
  hour: number;
  day: number;
  weather: Weather;
  /** Centimetres. */
  fresh: number;
  temperature: number;
  hardness: number;
}

export interface Plan {
  resort: ResortId | null;
  mode: GameMode;
  spawn: number;
  course: string | null;
  lesson: number;
  opponents: number;
  traffic: number;
  ski: SkiType;
  conditions: Conditions;
}

export const PRESETS: Record<PresetId, { ski: SkiType; conditions: Conditions }> = {
  corduroy: { ski: 'allmountain', conditions: { preset: 'corduroy', hour: 10.5, day: 60, weather: 'clear', fresh: 5, temperature: -6, hardness: 0.4 } },
  powder: { ski: 'freeride', conditions: { preset: 'powder', hour: 10.5, day: 25, weather: 'partly', fresh: 50, temperature: -11, hardness: 0.2 } },
  ice: { ski: 'giant', conditions: { preset: 'ice', hour: 12.5, day: 17, weather: 'clear', fresh: 0, temperature: -9, hardness: 0.95 } },
  spring: { ski: 'allmountain', conditions: { preset: 'spring', hour: 13, day: 95, weather: 'clear', fresh: 0, temperature: 6, hardness: 0.1 } },
};

export const SKIS: SkiType[] = ['allmountain', 'slalom', 'giant', 'downhill', 'freeride'];
export const WEATHERS: Weather[] = ['clear', 'partly', 'overcast', 'snow', 'fog'];

const SKY: Record<Weather, { clouds: number; snowfall: number; visibility: number; wind: number }> = {
  clear: { clouds: 0.05, snowfall: 0, visibility: 45000, wind: 2 },
  partly: { clouds: 0.45, snowfall: 0, visibility: 25000, wind: 4 },
  overcast: { clouds: 0.95, snowfall: 0, visibility: 9000, wind: 5 },
  snow: { clouds: 1, snowfall: 0.6, visibility: 900, wind: 6 },
  fog: { clouds: 1, snowfall: 0, visibility: 160, wind: 1 },
};

export function toEnvironment(c: Conditions): Environment {
  const sky = SKY[c.weather];
  return {
    hour: c.hour,
    day: c.day,
    clouds: sky.clouds,
    snowfall: sky.snowfall,
    visibility: sky.visibility,
    // north-westerly, the usual side of alpine fronts: blows towards south-east
    wind: { x: sky.wind * 0.7, y: 0, z: sky.wind * 0.7 },
    snow: { freshDepth: c.fresh / 100, temperature: c.temperature, pisteHardness: c.hardness },
  };
}

export function defaultPlan(): Plan {
  return { resort: null, mode: 'free', spawn: 0, course: null, lesson: 0, opponents: 3, traffic: 20, ski: 'allmountain', conditions: { ...PRESETS.corduroy.conditions } };
}

/** Keeps a stored plan valid for the resorts that exist. Null while the description of the chosen one is on its way. */
export function repair(p: Plan, list: readonly UIResorts[], ids: readonly ResortId[]): UIResorts | null {
  if (!p.resort || !ids.includes(p.resort)) {
    p.resort = ids[0] ?? null;
    p.spawn = -1;
    p.course = null;
  }
  let r = list.find((x) => x.meta.id === p.resort);
  if (!r) return null;
  if (p.mode === 'race' && !r.meta.courses.length) {
    const other = list.find((x) => x.meta.courses.length);
    if (other) {
      r = other;
      p.resort = r.meta.id;
      p.spawn = 0;
    }
  }
  if (!r.meta.spawns[p.spawn]) p.spawn = defaultSpawn(r, p.mode);
  if (!r.meta.courses.some((c) => c.id === p.course)) p.course = r.meta.courses[0]?.id ?? null;
  return r;
}

export function defaultSpawn(r: UIResorts, mode: GameMode): number {
  const kind = mode === 'school' ? 'school' : 'piste';
  return Math.max(0, r.meta.spawns.findIndex((s) => s.kind === kind));
}

/** Every discipline has its own race ski. */
const RACE_SKI: Record<string, SkiType> = { DH: 'downhill', SG: 'giant', GS: 'giant', SL: 'slalom' };

export function toRequest(p: Plan, r: UIResorts): StartRequest {
  const course = p.mode === 'race' ? r.meta.courses.find((c) => c.id === p.course) : undefined;
  return {
    resort: r.meta.id,
    mode: p.mode,
    spawn: p.mode === 'school' ? defaultSpawn(r, 'school') : p.spawn,
    course: p.mode === 'race' ? p.course : null,
    lesson: p.lesson,
    opponents: p.mode === 'race' ? p.opponents : 0,
    traffic: p.mode === 'race' ? 0 : p.traffic,
    ski: course ? RACE_SKI[course.discipline] : p.ski,
    env: toEnvironment(p.conditions),
  };
}

/* ------------------------------------------------------------- storage */

export function load<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<T>;
    const out = { ...fallback };
    for (const k in fallback) if (v[k] !== undefined && (fallback[k] === null || typeof v[k] === typeof fallback[k])) out[k] = v[k] as T[typeof k];
    return out;
  } catch {
    return fallback;
  }
}

export function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private browsing: the choice lives for this visit only
  }
}
