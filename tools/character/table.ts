/*
 * What a trained skier looks like: permitted ranges for every situation, with their sources in docs/STANCE.md.
 * Joint angles in degrees with 0 = straight, distances in centimetres. "Outside" is the leg on the outside of a turn, the
 * lower one across a slope; "to the outside" is the same direction, that is to the valley across a slope.
 */
import type { Stance } from './angles';

const side = (s: Stance): number => (s.lean >= 0 ? 1 : -1);
const out = (s: Stance): 0 | 1 => (s.lean >= 0 ? 0 : 1);
const mean = (p: [number, number]): number => (p[0] + p[1]) / 2;

/** What is measured on the drawn skeleton. */
export const EYE = {
  kneeOut: ['knee bend, outside', (s: Stance) => s.knee[out(s)]],
  kneeIn: ['knee bend, inside', (s: Stance) => s.knee[1 - out(s)]],
  kneeLong: ['knee bend, straighter leg', (s: Stance) => Math.min(s.knee[0], s.knee[1])],
  hipOut: ['hip bend, outside', (s: Stance) => s.hip[out(s)]],
  hipIn: ['hip bend, inside', (s: Stance) => s.hip[1 - out(s)]],
  shank: ['shin ahead of the square to the ski', (s: Stance) => s.shank[out(s)]],
  trunk: ['trunk ahead of the square to the snow', (s: Stance) => s.trunk],
  spine: ['trunk ahead of the shin', (s: Stance) => s.trunk - s.shank[out(s)]],
  plumb: ['trunk ahead of the plumb line', (s: Stance) => s.plumb],
  tilt: ['trunk to the outside of the plumb line', (s: Stance) => -side(s) * s.tilt],
  angulation: ['bend at the hips towards the outside', (s: Stance) => -side(s) * (s.hips - s.shoulders)],
  level: ['shoulders against the snow', (s: Stance) => Math.abs(s.level)],
  chest: ['chest turned to the outside', (s: Stance) => -side(s) * s.chestYaw],
  lead: ['inside boot ahead, cm', (s: Stance) => side(s) * s.lead * 100],
  off: ['centre of mass beside the feet, cm', (s: Stance) => s.off * 100],
  hips: ['neck above the hips, cm', (s: Stance) => s.back * 100],
  elbow: ['elbow bend', (s: Stance) => mean(s.elbow)],
  reach: ['hands ahead of the shoulders, cm', (s: Stance) => mean(s.ahead) * 100],
  hands: ['hands above the hips, cm', (s: Stance) => mean(s.height) * 100],
  apart: ['between the hands, cm', (s: Stance) => s.apart * 100],
  gaze: ['eyes above the horizon', (s: Stance) => s.gaze],
  view: ['eyes above the slope', (s: Stance) => s.view],
} as const satisfies Record<string, readonly [string, (s: Stance) => number]>;
export type Eye = keyof typeof EYE;

/** Part of a ride: everything, or the frames of a turn by their share of the largest lean. */
export type Phase = 'all' | 'steer' | 'change';
type Range = [low: number, high: number];

export interface Row {
  /** Name in situations.ts, part of it and time from which it counts, s. */
  ride: string;
  phase: Phase;
  from: number;
  to?: number;
  label: string;
  /** Number of the source in docs/STANCE.md; J = judgement of teaching practice. */
  source: string;
  see: Partial<Record<Eye, Range>>;
}

const ready: Row['see'] = { reach: [20, 48], hands: [-6, 28], elbow: [50, 110], view: [-24, 12] };
const rest: Row['see'] = { kneeLong: [5, 25], shank: [5, 17], plumb: [-1, 16], off: [0, 3], gaze: [-26, 14] };
const across = (upper: Range, chest: Range, tilt: Range, lead: Range): Row['see'] => ({ ...rest, kneeOut: [5, 25], kneeIn: upper, chest, tilt, lead, reach: [10, 45], hands: [-12, 28] });
const apex = (o: Range, i: Range, hipOut: Range, hipIn: Range): Row['see'] => ({ kneeOut: o, kneeIn: i, hipOut, hipIn, shank: [8, 30], trunk: [12, 42], spine: [-10, 20], lead: [2, 28], angulation: [2, 30], ...ready });
const change = (knee: Range, trunk: Range = [15, 46]): Row['see'] => ({ kneeOut: knee, kneeIn: knee, shank: [10, 33], trunk, spine: [-8, 22], ...ready });

export const TABLE: Row[] = [
  { ride: 'rest', phase: 'all', from: 3, label: 'standing on the flat', source: 'J, 14', see: { ...rest, tilt: [-4, 4], reach: [10, 45], hands: [-12, 20] } },
  { ride: 'wait', phase: 'all', from: 3, label: 'waiting', source: 'J', see: { ...rest, tilt: [-5, 5] } },
  { ride: 'across6', phase: 'all', from: 4, label: 'standing across 6°', source: 'J', see: across([10, 38], [-6, 16], [-4, 8], [-3, 12]) },
  { ride: 'across12', phase: 'all', from: 4, label: 'standing across 12°', source: 'J, 13', see: across([15, 42], [0, 28], [0, 14], [2, 16]) },
  { ride: 'across25', phase: 'all', from: 4, label: 'standing across 25°', source: 'J, 12, 13', see: across([25, 55], [12, 42], [4, 20], [4, 18]) },
  { ride: 'across35', phase: 'all', from: 4, label: 'standing across 35°', source: 'J, 12, 13', see: across([30, 62], [12, 42], [4, 22], [4, 20]) },
  { ride: 'stopped', phase: 'all', from: 5.5, label: 'standing after a stop, 14°', source: 'J', see: across([20, 50], [2, 30], [0, 16], [2, 20]) },

  { ride: 'push', phase: 'all', from: 2, label: 'pushing with both poles', source: 'J', see: { kneeLong: [20, 80], shank: [8, 36], trunk: [30, 82], view: [-24, 12] } },
  { ride: 'slow', phase: 'all', from: 1.5, label: 'straight running, 20 km/h', source: 'J, 9, 10', see: { kneeOut: [28, 60], kneeIn: [28, 60], shank: [12, 27], trunk: [18, 38], spine: [-4, 14], level: [0, 4], ...ready } },
  { ride: 'fast', phase: 'all', from: 1.5, label: 'straight running, 70 km/h', source: 'J, 9, 10', see: { kneeOut: [32, 66], kneeIn: [32, 66], shank: [12, 28], trunk: [22, 44], spine: [-4, 16], level: [0, 4], ...ready } },
  { ride: 'dip', phase: 'all', from: 1, label: 'compression, 70 km/h', source: 'J', see: { kneeOut: [32, 85], kneeIn: [32, 85], shank: [12, 32], trunk: [20, 50], spine: [-4, 20], level: [0, 4], ...ready } },
  { ride: 'tuck', phase: 'all', from: 1.8, label: 'tuck', source: '8, J', see: { kneeOut: [80, 118], kneeIn: [80, 118], shank: [18, 35], trunk: [64, 88], hips: [2, 24], reach: [34, 60], apart: [0, 16], elbow: [40, 100], view: [-34, 6], level: [0, 4] } },
  { ride: 'tuckfast', phase: 'all', from: 1.8, label: 'low tuck, 110 km/h', source: '8, J', see: { kneeOut: [85, 120], kneeIn: [85, 120], shank: [18, 36], trunk: [68, 90], hips: [0, 20], reach: [34, 60], apart: [0, 14], elbow: [40, 100], view: [-34, 6], level: [0, 4] } },

  { ride: 'glide', phase: 'all', from: 1.5, label: 'gliding plough', source: 'J, 11', see: { kneeOut: [28, 58], kneeIn: [28, 58], shank: [10, 24], trunk: [14, 36], spine: [-4, 16], level: [0, 4], ...ready } },
  { ride: 'plough', phase: 'all', from: 0.8, to: 2.2, label: 'braking plough', source: 'J, 11', see: { kneeOut: [30, 60], kneeIn: [30, 60], shank: [8, 24], trunk: [12, 34], spine: [-4, 16], level: [0, 4], ...ready } },
  { ride: 'ploughturn', phase: 'steer', from: 1.8, label: 'plough turn, steering', source: 'J, 11', see: { kneeOut: [28, 60], kneeIn: [40, 82], shank: [8, 26], trunk: [14, 38], spine: [-4, 20], tilt: [-3, 28], ...ready } },
  { ride: 'traverse', phase: 'all', from: 1.2, label: 'traverse, 17°', source: '12, 13, J', see: { kneeOut: [28, 52], kneeIn: [42, 78], shank: [10, 24], trunk: [14, 36], spine: [-4, 18], chest: [8, 32], tilt: [4, 26], lead: [2, 18], ...ready } },
  { ride: 'sideslip', phase: 'all', from: 3, label: 'side slip, 22°', source: '12, 13, J', see: { kneeOut: [28, 56], kneeIn: [40, 75], shank: [10, 28], trunk: [12, 36], spine: [-6, 18], chest: [15, 48], tilt: [6, 34], lead: [2, 18], ...ready } },
  { ride: 'slip35', phase: 'all', from: 3, label: 'side slip, 35°', source: '12, 13, J', see: { kneeOut: [22, 60], kneeIn: [45, 90], shank: [8, 30], trunk: [10, 38], chest: [15, 50], tilt: [6, 44], lead: [2, 22], ...ready } },

  { ride: 'wide', phase: 'steer', from: 3, label: 'parallel turn, steering', source: '3, 4, 5', see: apex([15, 62], [35, 100], [24, 74], [40, 100]) },
  { ride: 'wide', phase: 'change', from: 3, label: 'parallel turn, edge change', source: '5, J', see: change([35, 78]) },
  { ride: 'short', phase: 'steer', from: 1.6, label: 'short turn, steering', source: '1, 2, 4', see: { ...apex([20, 70], [60, 112], [22, 88], [50, 112]), shank: [8, 32] } },
  { ride: 'short', phase: 'change', from: 1.6, label: 'short turn, edge change', source: '2, 5, J', see: change([45, 100], [15, 52]) },
  { ride: 'steep', phase: 'steer', from: 2, label: 'short turn on 32°, steering', source: '1, 4, J', see: { ...apex([20, 70], [60, 115], [20, 90], [45, 118]), trunk: [12, 48], angulation: [0, 30] } },
  { ride: 'carve40', phase: 'steer', from: 2.6, label: 'carved turn, 45 km/h, steering', source: '5, 4', see: apex([30, 66], [50, 100], [27, 74], [50, 100]) },
  { ride: 'carve40', phase: 'change', from: 2.6, label: 'carved turn, 45 km/h, edge change', source: '5', see: change([40, 78]) },
  { ride: 'carve60', phase: 'steer', from: 2.6, label: 'carved turn, 65 km/h, steering', source: '5, 4', see: apex([30, 66], [55, 108], [27, 80], [50, 108]) },
  { ride: 'carve60', phase: 'change', from: 2.6, label: 'carved turn, 65 km/h, edge change', source: '5', see: change([40, 80]) },
  { ride: 'carve80', phase: 'steer', from: 2.9, label: 'carved turn, 80 km/h, steering', source: '1, 5', see: apex([30, 68], [60, 116], [30, 85], [55, 115]) },
  { ride: 'carve80', phase: 'change', from: 2.9, label: 'carved turn, 80 km/h, edge change', source: '1, 5', see: change([40, 85]) },
  { ride: 'sl', phase: 'steer', from: 1.8, label: 'slalom, steering', source: '1, 2', see: apex([29, 75], [60, 125], [24, 84], [45, 120]) },
  { ride: 'sl', phase: 'change', from: 1.8, label: 'slalom, edge change', source: '1, 2', see: change([42, 100]) },
  { ride: 'gs', phase: 'steer', from: 2.7, label: 'giant slalom, steering', source: '1, 2, 6', see: { ...apex([30, 72], [66, 125], [30, 90], [55, 122]), trunk: [18, 54], spine: [-6, 30], shank: [8, 34], hands: [-10, 28] } },
  { ride: 'gs', phase: 'change', from: 2.7, label: 'giant slalom, edge change', source: '1, 2', see: change([42, 100]) },
  { ride: 'dh', phase: 'steer', from: 3.9, label: 'downhill turn, steering', source: '1', see: { ...apex([28, 80], [66, 135], [60, 110], [70, 125]), trunk: [28, 66], spine: [-4, 40], shank: [8, 34], hands: [-10, 28] } },
  { ride: 'dh', phase: 'change', from: 3.9, label: 'downhill turn, edge change', source: '1', see: { ...change([40, 100], [22, 66]), spine: [-4, 40] } },
  { ride: 'deep', phase: 'steer', from: 2.7, label: 'deep snow, steering', source: 'J', see: { ...apex([25, 75], [45, 105], [20, 85], [35, 105]), lead: [0, 28], angulation: [0, 30] } },
  { ride: 'deep', phase: 'change', from: 2.7, label: 'deep snow, edge change', source: 'J', see: change([40, 100]) },

  { ride: 'stop', phase: 'all', from: 0.9, to: 2, label: 'hockey stop, braking', source: '12, J', see: { kneeOut: [20, 85], kneeIn: [45, 118], shank: [5, 34], trunk: [8, 48], view: [-24, 12] } },
  { ride: 'stop', phase: 'all', from: 4, label: 'hockey stop, at rest', source: 'J', see: across([20, 50], [0, 30], [0, 16], [2, 22]) },
  { ride: 'jump', phase: 'all', from: 0.8, to: 1.1, label: 'crouch before a jump', source: 'J', see: { kneeOut: [55, 120], kneeIn: [55, 120], shank: [15, 41], trunk: [25, 76], level: [0, 4], view: [-28, 12] } },
  { ride: 'drop', phase: 'all', from: 1.6, to: 2, label: 'flight', source: 'J', see: { kneeOut: [25, 100], kneeIn: [25, 100], shank: [5, 32], trunk: [18, 55], reach: [15, 50], level: [0, 8], view: [-28, 12] } },
  { ride: 'drop', phase: 'all', from: 2, to: 3.2, label: 'landing', source: 'J', see: { kneeOut: [25, 118], kneeIn: [25, 118], shank: [8, 40], trunk: [16, 66], level: [0, 8], view: [-28, 12] } },
  { ride: 'bumps', phase: 'all', from: 1, label: 'small bumps', source: 'J', see: { kneeOut: [20, 80], kneeIn: [20, 80], shank: [8, 32], trunk: [12, 46], spine: [-6, 20], level: [0, 6], ...ready } },
  { ride: 'shoved', phase: 'all', from: 2.2, label: 'balance regained after a knock', source: 'J', see: { kneeOut: [25, 65], kneeIn: [25, 65], shank: [8, 30], trunk: [14, 42], level: [0, 8], view: [-24, 12] } },
  { ride: 'novice', phase: 'steer', from: 1.8, label: 'first day, plough turn', source: 'J, 11', see: { kneeOut: [18, 60], kneeIn: [30, 82], shank: [4, 22], trunk: [14, 46], reach: [10, 48], hands: [-10, 30], view: [-40, 8] } },
  { ride: 'novicerun', phase: 'all', from: 1.5, label: 'first day, running', source: 'J', see: { kneeOut: [18, 55], kneeIn: [18, 55], shank: [5, 20], trunk: [16, 44], spine: [4, 28], view: [-40, 2] } },
];

/** Holds for every drawn frame of every ride: joints in degrees, balance in metres. */
export const ALWAYS = {
  knee: [3, 125], shank: [-12, 46], valgus: [-13.5, 13.5], elbow: [5, 145], plumb: [-4, 112], nape: [-38, 100], error: [0, 0.025],
} as const satisfies Record<string, Range>;

/** Frames of a row within a ride. */
export function frames(row: Row, film: readonly Stance[]): Stance[] {
  const part = film.filter((s) => s.t >= row.from && s.t <= (row.to ?? 1e9));
  if (row.phase === 'all') return part;
  const top = Math.max(...part.map((s) => Math.abs(s.lean)));
  return part.filter((s) => (row.phase === 'steer' ? Math.abs(s.lean) > top * 0.8 : Math.abs(s.lean) < top * 0.15));
}

/** Share of the frames inside each range, and inside all of them. */
export function judge(row: Row, rows: readonly Stance[]): { all: number; each: { eye: Eye; share: number; low: number; mid: number; high: number }[] } {
  const each = (Object.entries(row.see) as [Eye, Range][]).map(([eye, [low, high]]) => {
    const v = rows.map((s) => EYE[eye][1](s)), sorted = [...v].sort((a, b) => a - b), at = (q: number) => sorted[Math.min(v.length - 1, Math.floor(q * v.length))];
    return { eye, share: v.filter((x) => x >= low && x <= high).length / v.length, low: at(0.025), mid: at(0.5), high: at(0.975) };
  });
  const good = rows.filter((s) => (Object.entries(row.see) as [Eye, Range][]).every(([eye, [low, high]]) => { const x = EYE[eye][1](s); return x >= low && x <= high; }));
  return { all: good.length / rows.length, each };
}

/** The rows of both tables in docs/STANCE.md. */
export function markdown(): string[] {
  const span = ([low, high]: readonly [number, number]) => `${low} … ${high}`.replaceAll('-', '−');
  return [
    ...(Object.entries(EYE) as [Eye, (typeof EYE)[Eye]][]).map(([eye, [text]]) => `| \`${eye}\` | ${text} |`),
    ...TABLE.map((r) => `| ${r.label} | ${(Object.entries(r.see) as [Eye, Range][]).map(([eye, range]) => `${eye} ${span(range)}`).join(' · ')} | ${r.source} |`),
  ];
}
