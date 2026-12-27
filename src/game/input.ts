import type { ControlInput } from '../core/types';

export type Action = 'pause' | 'map' | 'camera' | 'interact' | 'restart' | 'telemetry' | 'feet' | 'way';

const KEYS: Record<string, Action> = {
  Escape: 'pause',
  KeyP: 'pause',
  KeyM: 'map',
  KeyC: 'camera',
  KeyE: 'interact',
  Enter: 'interact',
  KeyR: 'restart',
  KeyT: 'telemetry',
};

/** Seconds for a held key to reach full deflection; a short tap gives a small correction. */
const ATTACK = 0.16;
const RELEASE = 0.1;
/** Seconds after which a pressed key counts as held. */
const HOLD = 0.45;

/** Keyboard and gamepad to normalised controls. */
export class Input {
  usingGamepad = false;
  private readonly down = new Set<string>();
  private readonly padPrev: boolean[] = [];
  private steer = 0;
  /** Seconds the key for the skis has been down; -1 after it has done its work. */
  private feet = 0;

  constructor(private readonly onAction: (a: Action) => void) {
    addEventListener('keydown', this.keyDown);
    addEventListener('keyup', this.keyUp);
    addEventListener('blur', this.clear);
  }

  dispose(): void {
    removeEventListener('keydown', this.keyDown);
    removeEventListener('keyup', this.keyUp);
    removeEventListener('blur', this.clear);
  }

  private readonly keyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.down.add(e.code);
    this.usingGamepad = false;
    const a = KEYS[e.code];
    if (a) this.onAction(a);
  };

  private readonly keyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
  };

  readonly clear = () => {
    this.down.clear();
    this.steer = 0;
    this.feet = 0;
  };

  /** Short press: skis off or on. Long press: back to the run. */
  private feetKey(down: boolean, dt: number): void {
    if (!down) {
      if (this.feet > 0) this.onAction('feet');
      this.feet = 0;
    } else if (this.feet >= 0) {
      this.feet += dt;
      if (this.feet > HOLD) {
        this.feet = -1;
        this.onAction('way');
      }
    }
  }

  private key(...codes: string[]): number {
    for (const c of codes) if (this.down.has(c)) return 1;
    return 0;
  }

  read(dt: number, out: ControlInput): void {
    const dir = this.key('ArrowRight', 'KeyD') - this.key('ArrowLeft', 'KeyA');
    // Opposite key snaps through the centre at once, so a turn change never feels delayed.
    if (dir !== 0 && this.steer * dir < 0) this.steer = 0;
    const rate = dt / (dir === 0 ? RELEASE : ATTACK);
    this.steer += Math.max(-rate, Math.min(rate, dir - this.steer));

    out.steer = this.steer;
    out.tuck = this.key('ArrowUp', 'KeyW');
    out.brake = this.key('ArrowDown', 'KeyS');
    out.wedge = this.key('ShiftLeft', 'ShiftRight', 'KeyQ');
    out.jump = this.down.has('Space');
    out.push = this.key('ArrowUp', 'KeyW') > 0;
    out.airYaw = dir;
    out.airPitch = this.key('ArrowUp', 'KeyW') - this.key('ArrowDown', 'KeyS');
    this.padFeet = false;
    this.pad(out);
    out.back = out.brake > 0.5;
    this.feetKey(this.padFeet || this.down.has('KeyF'), dt);
  }
  private padFeet = false;

  private pad(out: ControlInput): void {
    const pads = navigator.getGamepads?.() ?? [];
    let p: Gamepad | null = null;
    for (const g of pads) if (g?.connected && g.mapping === 'standard') p = g;
    if (!p) return;
    const axis = (i: number) => {
      const v = p.axes[i] ?? 0;
      const a = Math.abs(v);
      return a < 0.12 ? 0 : Math.sign(v) * Math.pow((a - 0.12) / 0.88, 1.4);
    };
    const btn = (i: number) => p.buttons[i]?.value ?? 0;
    const active = Math.abs(axis(0)) > 0 || p.buttons.some((b) => b.pressed);
    if (active) this.usingGamepad = true;
    const map: [number, Action][] = [
      [9, 'pause'],
      [8, 'map'],
      [3, 'camera'],
      [2, 'interact'],
    ];
    for (const [i, a] of map) {
      const now = btn(i) > 0.5;
      if (now && !this.padPrev[i]) this.onAction(a);
      this.padPrev[i] = now;
    }
    this.padFeet = btn(1) > 0.5;
    if (!this.usingGamepad) return;
    out.steer = axis(0);
    out.tuck = btn(7);
    out.brake = btn(6);
    out.wedge = btn(4);
    out.jump = btn(0) > 0.5;
    out.push = btn(7) > 0.3;
    out.airYaw = axis(0);
    out.airPitch = -axis(1);
  }
}
