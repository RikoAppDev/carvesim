import type { Action } from './input';

/** Indices of the standard mapping. */
export const BUTTON = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, view: 8, menu: 9, up: 12 } as const;

export interface PadLike {
  readonly connected: boolean;
  readonly mapping: string;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly value: number }[];
}

/** Play of a worn stick and of a resting trigger. */
const DEAD = 0.12;
const SLACK = 0.05;
/** Seconds for which the button for a restart is held, so that no run is lost by accident. */
export const RESTART_HOLD = 0.6;
/** Stick travel from which the player is taken to be using the pad. */
const USED = 0.3;
const BUTTONS = 17;

const PRESSES: readonly (readonly [number, Action])[] = [
  [BUTTON.menu, 'pause'],
  [BUTTON.view, 'map'],
  [BUTTON.y, 'camera'],
  [BUTTON.x, 'interact'],
  [BUTTON.up, 'telemetry'],
];

/** Stick with a dead zone and a curve that leaves room for fine steering around the middle. */
export function stick(v: number): number {
  const a = Math.min(1, Math.abs(v));
  return a < DEAD ? 0 : Math.sign(v) * Math.pow((a - DEAD) / (1 - DEAD), 1.4);
}

const trigger = (v: number): number => (v < SLACK ? 0 : Math.min(1, (v - SLACK) / (1 - SLACK)));

const KEY_ON_PAD: Record<string, string> = { W: 'RT', S: 'LT', A: 'L', D: 'L', E: 'X', F: 'B' };

/** A key hint such as `[E] Board` with the pad's button in place of the key. */
export function padPrompt(text: string): string {
  return text.replace('[A] [D]', '[L]').replace(/\[([^\]]* )?([WSADEF])\]/g, (_, lead: string | undefined, key: string) => `[${lead ?? ''}${KEY_ON_PAD[key]}]`);
}

/** All connected pads of the standard mapping, read as one. */
export class PadState {
  steer = 0;
  pitch = 0;
  /** Right stick, positive to the right and up. */
  lookX = 0;
  lookY = 0;
  tuck = 0;
  brake = 0;
  wedge = 0;
  jump = false;
  push = false;
  /** The button for the skis is down. */
  feet = false;
  /** Something on a pad is being used. */
  active = false;
  /** A pad was there at the last read and none is now. */
  lost = false;

  private readonly value = new Float32Array(BUTTONS);
  private present = false;
  private down = 0;
  private muted = 0;
  private mute = false;
  private restart = 0;

  /** What is down now does nothing until it is let go: it was meant for a menu. */
  release(): void {
    this.mute = true;
    this.present = false;
    this.restart = 0;
  }

  read(pads: ArrayLike<PadLike | null>, dt: number, act: (a: Action) => void): void {
    const { value } = this;
    value.fill(0);
    let found = false;
    let x = 0;
    let y = 0;
    let u = 0;
    let v = 0;
    for (let k = 0; k < pads.length; k++) {
      const p = pads[k];
      if (!p || !p.connected || p.mapping !== 'standard') continue;
      found = true;
      for (let i = 0; i < BUTTONS; i++) value[i] = Math.max(value[i], p.buttons[i]?.value ?? 0);
      if (Math.abs(p.axes[0] ?? 0) > Math.abs(x)) x = p.axes[0];
      if (Math.abs(p.axes[1] ?? 0) > Math.abs(y)) y = p.axes[1];
      if (Math.abs(p.axes[2] ?? 0) > Math.abs(u)) u = p.axes[2];
      if (Math.abs(p.axes[3] ?? 0) > Math.abs(v)) v = p.axes[3];
    }
    this.lost = this.present && !found;
    this.present = found;

    let held = 0;
    for (let i = 0; i < BUTTONS; i++) if (value[i] > 0.1) held |= 1 << i;
    if (this.mute) this.muted = held;
    else this.muted &= held;
    this.mute = false;
    let down = 0;
    for (let i = 0; i < BUTTONS; i++) {
      if (this.muted & (1 << i)) value[i] = 0;
      else if (value[i] > 0.5) down |= 1 << i;
    }
    const fresh = down & ~this.down;
    this.down = down;

    this.steer = stick(x);
    this.pitch = -stick(y);
    this.lookX = stick(u);
    this.lookY = -stick(v);
    this.tuck = trigger(value[BUTTON.rt]);
    this.brake = trigger(value[BUTTON.lt]);
    this.wedge = trigger(value[BUTTON.lb]);
    this.jump = value[BUTTON.a] > 0.5;
    this.push = value[BUTTON.rt] > 0.3;
    this.feet = value[BUTTON.b] > 0.5;
    this.active = down !== 0 || Math.abs(x) > USED || Math.abs(y) > USED || Math.abs(u) > USED || Math.abs(v) > USED || this.tuck > USED || this.brake > USED;

    for (let i = 0; i < PRESSES.length; i++) if (fresh & (1 << PRESSES[i][0])) act(PRESSES[i][1]);
    if (value[BUTTON.rb] <= 0.5) this.restart = 0;
    else if (this.restart >= 0 && (this.restart += dt) >= RESTART_HOLD) {
      this.restart = -1;
      act('restart');
    }
  }
}
