import type { Difficulty } from '../core/types';

/** Mirrors the custom properties in style.css for everything drawn on canvas. */
export const C = {
  ink: '#0c1c2b',
  ink2: '#44566a',
  white: '#ffffff',
  frost: '#e9f0f6',
  line: '#c2cfdb',
  blue: '#0a56a3',
  red: '#c3122f',
  black: '#14181d',
  green: '#157a3c',
  yellow: '#f4b400',
  orange: '#ff6a13',
} as const;

export const DIFF: Record<Difficulty, string> = {
  novice: C.green,
  easy: C.blue,
  intermediate: C.red,
  advanced: C.black,
  expert: C.black,
  freeride: C.yellow,
};

export const FONT = '"Zjazd Sans", system-ui, sans-serif';

/** Drawing order: easier pistes on top, they are the ones people look for. */
export const DIFF_ORDER: Difficulty[] = ['freeride', 'expert', 'advanced', 'intermediate', 'easy', 'novice'];
