import { icon, type IconName } from './icons';

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string };

/** Scale of canvas drawings that carry lettering: follows the interface on large screens, never below 1. */
export function uiScale(): number {
  return Math.max(1, parseFloat(getComputedStyle(document.documentElement).fontSize) / 16);
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const k in props) {
      const v = props[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v as string;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'html') el.innerHTML = v as string;
      else if (k.startsWith('--')) el.style.setProperty(k, String(v));
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export function ico(name: IconName, cls = 'ico'): HTMLElement {
  return h('i', { class: cls, 'aria-hidden': 'true', html: icon(name) });
}

export type BoardTone = 'go' | 'blue' | 'red' | 'green' | 'black' | 'plain';

/** A direction board: the only shape in the interface that means "this takes you somewhere". */
export function board(tone: BoardTone, title: string, sub: string | null, onclick: () => void, extra?: Props): HTMLButtonElement {
  return h(
    'button',
    { type: 'button', class: `board board-${tone}`, ...extra, onclick },
    h('span', { class: 'board-ring' }),
    h('span', { class: 'board-face' }),
    h('span', { class: 'board-text' }, h('strong', null, title), sub ? h('span', null, sub) : null),
  );
}

export function plate(label: string, iconName: IconName | null, onclick: () => void, extra?: Props): HTMLButtonElement {
  const { class: cls, ...rest } = extra ?? {};
  return h('button', { type: 'button', class: `plate ${cls ?? ''}`, ...rest, onclick }, iconName ? ico(iconName) : null, h('span', null, label));
}

export interface SegOption<T> {
  value: T;
  label: string;
}

/** One-of-many choice; every option is its own focus stop so arrow keys and a gamepad work the same way. */
export function segmented<T extends string | number>(label: string, options: SegOption<T>[], value: T, onchange: (v: T) => void): HTMLElement {
  const root = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  options.forEach((o) => {
    const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(o.value === value) }, o.label);
    b.addEventListener('click', () => {
      for (const c of root.children) c.setAttribute('aria-checked', String(c === b));
      onchange(o.value);
    });
    root.append(b);
  });
  return root;
}

export function slider(
  label: string,
  o: { min: number; max: number; step: number; value: number; format: (v: number) => string },
  onchange: (v: number) => void,
): HTMLElement {
  const out = h('output', null, o.format(o.value));
  const input = h('input', { type: 'range', min: o.min, max: o.max, step: o.step, value: o.value, 'aria-label': label, 'aria-valuetext': o.format(o.value) });
  const paint = (): void => {
    const v = Number(input.value);
    input.style.setProperty('--f', String((v - o.min) / (o.max - o.min)));
    out.textContent = o.format(v);
    input.setAttribute('aria-valuetext', o.format(v));
  };
  paint();
  input.addEventListener('input', () => {
    paint();
    onchange(Number(input.value));
  });
  return h('div', { class: 'slider' }, input, out);
}

export function toggle(label: string, value: boolean, onchange: (v: boolean) => void): HTMLElement {
  const b = h('button', { type: 'button', class: 'toggle', role: 'switch', 'aria-checked': String(value), 'aria-label': label }, h('i'));
  b.addEventListener('click', () => {
    const v = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(v));
    onchange(v);
  });
  return b;
}

/** Label, plain explanation and a control. */
export function field(label: string, help: string | null, control: HTMLElement, cls = ''): HTMLElement {
  return h('div', { class: `field ${cls}` }, h('div', { class: 'field-label' }, h('b', null, label), help ? h('p', null, help) : null), control);
}
