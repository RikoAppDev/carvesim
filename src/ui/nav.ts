/** The map canvas is left out: it uses the arrows itself and is reached with Tab. */
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), a[href]';

/** Moves focus by direction for arrow keys and gamepad. Tab order stays native. */
export class Nav {
  private raf = 0;
  private held = 0;
  private repeatAt = 0;
  private last = 0;
  private then = 0;

  constructor(
    /** The open screen, or null while skiing. */
    private readonly scope: () => HTMLElement | null,
    private readonly onBack: () => void,
    private readonly onPadUse: () => void,
    /** View or Menu button pressed while a screen is open. */
    private readonly onPadMenu: (button: 'view' | 'menu') => void = () => {},
  ) {
    addEventListener('keydown', this.onKey);
  }

  destroy(): void {
    removeEventListener('keydown', this.onKey);
    cancelAnimationFrame(this.raf);
  }

  /** Starts or stops gamepad polling with the open screen. */
  sync(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.scope()) {
      // buttons still held from skiing must not click anything
      this.last = 0xffff;
      this.raf = requestAnimationFrame(this.poll);
    }
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const s = this.scope();
    if (!s || e.altKey || e.metaKey || e.ctrlKey) return;
    const dir = e.key === 'ArrowUp' ? 'u' : e.key === 'ArrowDown' ? 'd' : e.key === 'ArrowLeft' ? 'l' : e.key === 'ArrowRight' ? 'r' : '';
    if (!dir) return;
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && a.type === 'range' && (dir === 'l' || dir === 'r')) return;
    e.preventDefault();
    this.move(s, dir);
  };

  private readonly poll = (now: number): void => {
    this.raf = 0;
    const s = this.scope();
    if (!s) return;
    this.raf = requestAnimationFrame(this.poll);
    const dt = Math.min(0.05, Math.max(0, (now - this.then) / 1000));
    this.then = now;
    let bits = 0;
    let ax = 0;
    let ay = 0;
    let zoom = 0;
    for (const p of navigator.getGamepads?.() ?? []) {
      if (!p || !p.connected) continue;
      const b = (i: number): boolean => p.buttons[i]?.pressed ?? false;
      const x = p.axes[0] ?? 0;
      const y = p.axes[1] ?? 0;
      if (b(12) || y < -0.6) bits |= 1;
      if (b(13) || y > 0.6) bits |= 2;
      if (b(14) || x < -0.6) bits |= 4;
      if (b(15) || x > 0.6) bits |= 8;
      if (b(0)) bits |= 16;
      if (b(1)) bits |= 32;
      if (b(8)) bits |= 64;
      if (b(9)) bits |= 128;
      if (p.mapping !== 'standard') continue;
      if (Math.abs(p.axes[2] ?? 0) > 0.2) ax = p.axes[2];
      if (Math.abs(p.axes[3] ?? 0) > 0.2) ay = p.axes[3];
      zoom += (p.buttons[7]?.value ?? 0) - (p.buttons[6]?.value ?? 0);
    }
    if (ax || ay || zoom) this.analog(s, ax, ay, zoom, dt);
    const fresh = bits & ~this.last;
    const dirs = bits & 15;
    if (fresh) this.onPadUse();
    if (dirs && dirs === this.held ? now > this.repeatAt : fresh & 15) {
      this.repeatAt = now + (dirs === this.held ? 90 : 380);
      this.held = dirs;
      const d = dirs & 1 ? 'u' : dirs & 2 ? 'd' : dirs & 4 ? 'l' : 'r';
      const a = document.activeElement;
      if (a instanceof HTMLInputElement && a.type === 'range' && (d === 'l' || d === 'r')) {
        if (d === 'r') a.stepUp();
        else a.stepDown();
        a.dispatchEvent(new Event('input', { bubbles: true }));
      } else this.move(s, d);
    }
    if (!dirs) this.held = 0;
    this.last = bits;
    if (fresh & 16 && document.activeElement instanceof HTMLElement && s.contains(document.activeElement)) document.activeElement.click();
    else if (fresh & 32) this.onBack();
    else if (fresh & 192) this.onPadMenu(fresh & 64 ? 'view' : 'menu');
  };

  /** Right stick and triggers: they move a map if the screen has one, otherwise the stick scrolls. */
  private analog(scope: HTMLElement, x: number, y: number, zoom: number, dt: number): void {
    const map = scope.querySelector('.map');
    if (map) {
      map.dispatchEvent(new CustomEvent('pad', { detail: { x, y, zoom, dt } }));
      return;
    }
    if (!y) return;
    let box: HTMLElement | null = null;
    let hidden = 1;
    for (const el of scope.querySelectorAll<HTMLElement>('*')) {
      const more = el.scrollHeight - el.clientHeight;
      if (more > hidden && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
        hidden = more;
        box = el;
      }
    }
    if (box) box.scrollTop += Math.sign(y) * Math.max(1, Math.abs(y) * 900 * dt);
  }

  private move(scope: HTMLElement, dir: string): void {
    const now = document.activeElement;
    const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null && !el.closest('[inert]'));
    if (!all.length) return;
    if (!(now instanceof HTMLElement) || !scope.contains(now) || now === scope) {
      focusOn(all.find((e) => e.dataset.first !== undefined) ?? all[0]);
      return;
    }
    const r = now.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let score = Infinity;
    for (const el of all) {
      if (el === now) continue;
      const q = el.getBoundingClientRect();
      const dx = q.left + q.width / 2 - (r.left + r.width / 2);
      const dy = q.top + q.height / 2 - (r.top + r.height / 2);
      const along = dir === 'u' ? r.top - q.bottom : dir === 'd' ? q.top - r.bottom : dir === 'l' ? r.left - q.right : q.left - r.right;
      if (along < -4) continue;
      const vertical = dir === 'u' || dir === 'd';
      const overlap = vertical ? Math.min(r.right, q.right) - Math.max(r.left, q.left) : Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      const off = overlap > 0 ? 0 : -overlap;
      const sc = Math.max(0, along) + off * 3 + Math.abs(vertical ? dx : dy) * 0.08;
      if (sc < score) {
        score = sc;
        best = el;
      }
    }
    if (best) focusOn(best);
  }
}

export function focusOn(el: HTMLElement): void {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
