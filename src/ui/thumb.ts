import { h } from './dom';

/** Movements of a thumb that a hint can show. */
export type ThumbSign = 'go' | 'turn' | 'stop' | 'look';

const svg = (body: string) => `<svg viewBox="0 0 96 72" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** A thumb seen from above, its tip at 0, 0. */
const THUMB = '<path class="hint-thumb" d="M-8 80C-9 40-13 12-10.500 2-8.500-6-4-9 0-9s8.500 3 10.500 11c2.500 10-1.500 38-2.500 78"/><path class="hint-nail" d="M-4.500-1.500c.8-2.700 2.500-4 4.500-4s3.700 1.300 4.500 4"/>';
const SIDEWAYS = `<path class="hint-way" d="M9 14h78M18 4L8 14l10 10M78 4l10 10-10 10"/><g class="hint-hand side"><g transform="translate(48 38)">${THUMB}</g></g>`;
const DRAWN: Record<ThumbSign, string> = {
  go: svg(`<path class="hint-way" d="M48 30V7M38 16L48 6l10 10"/><g class="hint-hand up"><g transform="translate(48 56)">${THUMB}</g></g>`),
  turn: svg(SIDEWAYS),
  stop: svg(`<path class="hint-way" d="M68 8v50M58 49l10 10 10-10"/><g class="hint-hand down"><g transform="translate(34 18)">${THUMB}</g></g>`),
  look: svg(SIDEWAYS),
};

export function thumbSign(name: ThumbSign): HTMLElement {
  return h('i', { class: 'hint-drawing', html: DRAWN[name] });
}
