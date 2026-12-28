/** Pictograms for reading from three metres: 48 px grid, few strokes 4 px wide. */
const MAN = '<circle cx="24" cy="9" r="4.500" fill="currentColor" stroke="none"/>';
/** Somebody in front of a screen seen from the side, as in the drawing of the place. */
const before = (x: number) => `<path d="M5 9v19M${x} 17v12M${x - 6} 42l6-13 6 13"/><circle cx="${x}" cy="9" r="4.500" fill="currentColor" stroke="none"/>`;

const SIGNS: Record<string, string> = {
  nobody: '<circle cx="35" cy="9" r="4" fill="currentColor" stroke="none"/><path d="M35 17v11M29 18.500h12M30 39l5-11 5 11M9 11v18M9 44h26M14 39.500L9 44l5 4.500"/>',
  back: `${before(20)}<path d="M30 23h14M37.500 16l7 7-7 7"/>`,
  closer: `${before(39)}<path d="M29 23H14M20.500 16l-7 7 7 7"/>`,
  left: '<path d="M40 24H10M21 12L9 24l12 12"/>',
  right: '<path d="M8 24h30M27 12l12 12-12 12"/>',
  tilt_front: '<path d="M42 38H16L10 14"/><path d="M20 9c7-1 13 2 16 8M37 8.500L36.500 18l-8.500-3"/>',
  tilt_back: '<path d="M42 38H16l5-25"/><path d="M34 11C28 6 19 6 12 11M12.500 2.500L11 12l9 1.500"/>',
  table: '<path d="M5 26h38M10 26v16M38 26v16M22 20h16V8"/><path d="M6 14h9M11 9l5 5-5 5"/>',
  dark: '<path d="M17 34h14M19 40h10M17 34c0-5-6-7-6-15a13 13 0 0 1 26 0c0 8-6 10-6 15"/>',
  bright: '<circle cx="24" cy="24" r="8"/><path d="M24 5v5M24 38v5M5 24h5M38 24h5M10.500 10.500l3.500 3.500M34 34l3.500 3.500M37.500 10.500L34 14M14 34l-3.500 3.500"/>',
  two: '<circle cx="14" cy="11" r="4" fill="currentColor" stroke="none"/><path d="M14 19v11M8 21h12M9 41l5-11 5 11M30 16l12 14M42 16L30 30"/>',
  follow: '<path d="M7 16V8h8M41 16V8h-8M7 32v8h8M41 32v8h-8M17 17l14 14M31 17L17 31"/>',
  face: `${MAN}<path d="M24 17v13M17 19h14M18 43l6-13 6 13"/><path d="M39 20c4 6 3 13-2 18M36 31l.500 8.500 8-2"/>`,
  hand: `${MAN}<path d="M24 17v13M18 43l6-13 6 13M24 18l-9 2-1 11M24 18l9 2 1 11"/><path d="M6 22v13M2 31l4 5 4-5M42 22v13M38 31l4 5 4-5"/>`,
  bend: `${MAN}<path d="M24 17v26M17 19h14M8 42V16M3 22l5-6 5 6"/>`,
  lean: `${MAN}<path d="M24 17v13M17 19h14M18 43l6-13 6 13"/><path d="M8 6v37" stroke-dasharray="1 7"/><path d="M40 6v37" stroke-dasharray="1 7"/>`,
  wide: '<path d="M18 6v26l-5 4M30 6v26l5 4"/><path d="M3 43h9M8 38.500l5 4.500-5 4.500M45 43h-9M40 38.500L35 43l5 4.500"/>',
  hold: `${MAN}<path d="M24 17v13M17 19l-2 11M31 19l2 11M17 19h14M19 43l5-13 5 13"/>`,
  ok: '<path d="M10 25l10 10 19-21"/>',
  warn: '<path d="M24 7l19 34H5zM24 20v9M24 35v.500"/>',
  push: '<path d="M14 6v26M7 25l7 8 7-8M34 6v26M27 25l7 8 7-8M8 42h32"/>',
  crouch: '<circle cx="19" cy="16" r="4.500" fill="currentColor" stroke="none"/><path d="M34 26L20 25l3 9-8 9M20 25l-6 9"/><path d="M42 6v14M37.500 15.500L42 20l4-4.500"/>',
  plough: '<path d="M21 8L8 41M27 8l13 33"/><path d="M4 33l4 8 7-3M44 33l-4 8-7-3"/>',
  stop: '<path d="M16.500 5h15L43 16.500v15L31.500 43h-15L5 31.500v-15z"/><path d="M15 24h18" stroke-width="6"/>',
  spread: `${MAN}<path d="M4 19h40M24 19v12M18 43l6-12 6 12"/>`,
  /* An open hand held up. */
  raise: '<path d="M15 28V13.500a2.700 2.700 0 0 1 5.400 0V24M20.400 23V9a2.700 2.700 0 0 1 5.400 0v14M25.800 23V11a2.700 2.700 0 0 1 5.400 0v13M31.200 25v-8a2.700 2.700 0 0 1 5.400 0v13c0 8-5 13-11.500 13-6 0-8.500-3-11.500-8l-4.500-7.500c-1.500-3 2-5 4-2.700l3 3.200"/>',
};
SIGNS.turn = SIGNS.face;
SIGNS.still = SIGNS.hold;

export function sign(name: string): string {
  return `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SIGNS[name] ?? SIGNS.ok}</svg>`;
}
