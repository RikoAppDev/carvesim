import './lost.css';
import { board, h } from './dom';
import { translate } from './i18n';
import type { Settings } from '../core/ui';

/** Message over everything while the graphics card has let go of the game. */
export class LostCard {
  private el: HTMLElement | null = null;

  constructor(private readonly root: HTMLElement) {}

  get open(): boolean {
    return this.el !== null;
  }

  show(l: Settings['language'], restore: () => void): void {
    if (this.el) return;
    const t = (k: string) => translate(k, l);
    const go = board('go', t('lost_go'), null, () => {
      go.disabled = true;
      restore();
    });
    this.el = h(
      'section',
      { class: 'lost', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': t('lost_title') },
      h('div', null, h('h1', null, t('lost_title')), h('p', null, t('lost_text')), h('p', null, t('lost_note')), go),
    );
    this.root.append(this.el);
    go.focus();
  }

  close(): void {
    this.el?.remove();
    this.el = null;
  }
}

/** Message in place of the game where it cannot be drawn. */
export function cannotDraw(root: HTMLElement): void {
  let l: Settings['language'] = 'sk';
  try {
    l = (JSON.parse(localStorage.getItem('skier.settings.v1') ?? '{}') as Partial<Settings>).language ?? l;
  } catch {
    // The usual language will do.
  }
  (root.firstElementChild ?? root).append(h('section', { class: 'lost', role: 'alert' }, h('div', null, h('h1', null, translate('none_title', l)), h('p', null, translate('none_text', l)))));
}

/** Numbers of the running game for a test on a real device, shown with ?debug. */
export class Readout {
  private readonly el = h('pre', {
    'aria-hidden': 'true',
    style:
      'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 0.25rem);transform:translateX(-50%);margin:0;padding:0.25rem 0.5rem;background:rgb(0 0 0/0.55);color:#fff;font:0.625rem/1.35 ui-monospace,monospace;pointer-events:none',
  });
  private next = 0;

  constructor(root: HTMLElement) {
    root.append(this.el);
  }

  update(now: number, lines: () => string[]): void {
    if (now < this.next) return;
    this.next = now + 500;
    this.el.textContent = lines().join('\n');
  }
}
