import { h, ico } from './dom';

/** A round piece of glass with what the thumb does on it. */
const glass = (body: string) =>
  `<svg viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle class="fg-ring" cx="32" cy="32" r="29"/>${body}<circle class="fg-tip" cx="32" cy="32" r="6.500"/></svg>`;
const way = (d: string) => `<path class="fg-way" d="${d}"/>`;

const DRAWN = {
  side: glass(way('M20 32H9M14 27l-5 5 5 5M44 32h11M50 27l5 5-5 5')),
  up: glass(way('M32 20V9M27 14l5-5 5 5')),
  down: glass(way('M32 44v11M27 50l5 5 5-5')),
  both: glass(way('M32 20V9M27 14l5-5 5 5M32 44v11M27 50l5 5 5-5')),
  look: glass(way('M19 24q13-10 26 0M23 17.500L18.500 24l7.500 1.500M41 17.500l4.500 6.500-7.500 1.500')),
};

/** What fingers do, with a drawing for each movement. */
export function fingerTable(t: (k: string) => string): HTMLElement {
  const row = (sign: HTMLElement, what: string): HTMLElement => h('li', null, sign, h('div', null, h('b', null, t(what)), h('p', null, t(`${what}_how`))));
  const drawn = (k: keyof typeof DRAWN) => h('i', { class: 'finger-sign', html: DRAWN[k] });
  const button = (icon: Parameters<typeof ico>[0]) => h('i', { class: 'finger-sign finger-button' }, ico(icon));
  return h(
    'ul',
    { class: 'finger-help' },
    row(drawn('side'), 'fg_turn'),
    row(drawn('up'), 'fg_go'),
    row(drawn('down'), 'fg_stop'),
    row(button('jump'), 'fg_jump'),
    row(button('wedge'), 'fg_wedge'),
    row(drawn('both'), 'fg_second'),
    row(drawn('look'), 'fg_look'),
    row(button('chair_lift'), 'fg_more'),
  );
}
