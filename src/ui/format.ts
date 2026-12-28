export type Lang = 'sk' | 'en';
export type Units = 'metric' | 'imperial';

const NBSP = '\u00a0';

/** Lazily filled string table: the HUD writes numbers every frame and must not create garbage. */
const ints: string[] = [];
export function intStr(n: number): string {
  const i = Math.round(n);
  if (i < 0) return '\u2212' + intStr(-i);
  if (i > 99999) return String(i);
  let s = ints[i];
  if (s === undefined) {
    s = String(i);
    if (i >= 1000) s = s.slice(0, -3) + NBSP + s.slice(-3);
    ints[i] = s;
  }
  return s;
}

export const PAD2: string[] = Array.from({ length: 100 }, (_, i) => (i < 10 ? '0' + i : String(i)));

/** Seconds to `1:23,45` (sk) or `1:23.45` (en); `null` gives an en dash. */
export function formatTime(t: number | null, lang: Lang = 'sk'): string {
  if (t === null || !Number.isFinite(t)) return '\u2013';
  const c = Math.round(Math.abs(t) * 100);
  const m = Math.floor(c / 6000);
  const s = Math.floor(c / 100) % 60;
  return `${t < 0 ? '\u2212' : ''}${m}:${PAD2[s]}${lang === 'sk' ? ',' : '.'}${PAD2[c % 100]}`;
}

/** Signed difference with hundredths, e.g. `+0,34`. */
export function formatDelta(d: number, lang: Lang): string {
  const c = Math.round(Math.abs(d) * 100);
  const sign = c === 0 ? '\u00b1' : d < 0 ? '\u2212' : '+';
  const m = Math.floor(c / 6000);
  const rest = (c % 6000) / 100;
  const body = m > 0 ? `${m}:${PAD2[Math.floor(rest)]}.${PAD2[c % 100]}` : rest.toFixed(2);
  return sign + (lang === 'sk' ? body.replace('.', ',') : body);
}

/** Place in a ranking: `3rd` (en) or `3.` (sk). */
export function ordinal(n: number, lang: Lang): string {
  if (lang === 'sk') return `${n}.`;
  const tens = n % 100;
  return n + (tens > 10 && tens < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'));
}

export function num(n: number, digits: number, lang: Lang): string {
  const v = Math.abs(n).toFixed(digits);
  const [a, b] = v.split('.');
  const whole = a.length > 3 ? a.slice(0, -3) + NBSP + a.slice(-3) : a;
  const zero = Number(v) === 0;
  return (n < 0 && !zero ? '\u2212' : '') + whole + (b ? (lang === 'sk' ? ',' : '.') + b : '');
}

export const speedFactor = (u: Units): number => (u === 'metric' ? 3.6 : 2.2369363);
export const speedUnit = (u: Units): string => (u === 'metric' ? 'km/h' : 'mph');
export const heightFactor = (u: Units): number => (u === 'metric' ? 1 : 3.2808399);
export const heightUnit = (u: Units): string => (u === 'metric' ? 'm' : 'ft');

export function formatSpeed(ms: number, u: Units, lang: Lang, digits = 1): string {
  return `${num(ms * speedFactor(u), digits, lang)}${NBSP}${speedUnit(u)}`;
}
export function formatHeight(m: number, u: Units): string {
  return `${intStr(m * heightFactor(u))}${NBSP}${heightUnit(u)}`;
}
/** Metres up to a kilometre, then kilometres with one decimal. */
export function formatDistance(m: number, u: Units, lang: Lang): string {
  if (u === 'imperial') {
    const mi = m / 1609.344;
    return mi < 0.2 ? `${intStr(m * 3.2808399)}${NBSP}ft` : `${num(mi, 1, lang)}${NBSP}mi`;
  }
  return m < 995 ? `${intStr(m)}${NBSP}m` : `${num(m / 1000, 1, lang)}${NBSP}km`;
}
export function formatTemp(c: number, u: Units): string {
  return u === 'metric' ? `${intStr(c)}${NBSP}°C` : `${intStr(c * 1.8 + 32)}${NBSP}°F`;
}
/** Remaining time in words short enough for the HUD: `3 min 20 s`. */
export function formatRemaining(s: number): string {
  const n = Math.max(0, Math.round(s));
  const m = Math.floor(n / 60);
  return m > 0 ? `${m}${NBSP}min ${n % 60}${NBSP}s` : `${n}${NBSP}s`;
}
export function formatHour(h: number): string {
  const min = Math.round(h * 60);
  return `${Math.floor(min / 60) % 24}:${PAD2[min % 60]}`;
}
