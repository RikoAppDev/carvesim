import type { ControlInput } from '../core/types';
import { PadState } from './pad';
import { TouchState } from './touch';

export type Action = 'pause' | 'map' | 'camera' | 'interact' | 'restart' | 'telemetry' | 'feet' | 'way' | 'padlost';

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

const NO_PADS: readonly null[] = [];
const stronger = (a: number, b: number) => (Math.abs(b) > Math.abs(a) ? b : a);

/** Keyboard, gamepad and fingers to normalised controls. */
export class Input {
  usingGamepad = false;
  /** Fingers were used last, so the controls for them are on the picture. */
  usingTouch = false;
  readonly touch = new TouchState();
  /** Right stick of a gamepad, positive to the right and up. */
  lookX = 0;
  lookY = 0;
  /** The skier flies: set before `read`. */
  air = false;
  private readonly down = new Set<string>();
  private readonly pads = new PadState();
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
    this.usingGamepad = this.usingTouch = false;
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
    this.lookX = this.lookY = 0;
    this.pads.release();
    this.touch.release();
  };

  /** After a menu: buttons and fingers that closed it do nothing until they are let go. */
  releasePad(): void {
    this.pads.release();
    this.touch.release();
    this.feet = 0;
  }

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

    const pad = this.pads;
    pad.read(navigator.getGamepads?.() ?? NO_PADS, dt, this.onAction);
    if (pad.lost && this.usingGamepad) {
      this.usingGamepad = false;
      this.feet = 0;
      this.onAction('padlost');
    } else if (pad.active) {
      this.usingGamepad = true;
      this.usingTouch = false;
    }
    this.lookX = pad.lookX;
    this.lookY = pad.lookY;
    const t = this.touch;
    t.read(dt, this.air);

    /* All are read in every frame and the stronger one counts, so they can be used in turns or together. */
    const up = this.key('ArrowUp', 'KeyW');
    out.steer = stronger(stronger(this.steer, pad.steer), t.steer);
    out.tuck = Math.max(up, pad.tuck, t.tuck);
    out.brake = Math.max(this.key('ArrowDown', 'KeyS'), pad.brake, t.brake);
    out.wedge = Math.max(this.key('ShiftLeft', 'ShiftRight', 'KeyQ'), pad.wedge, t.wedge);
    out.jump = this.down.has('Space') || pad.jump || t.jump;
    out.push = up > 0 || pad.push || t.push;
    out.airYaw = stronger(stronger(dir, pad.steer), t.airYaw);
    out.airPitch = stronger(stronger(up - this.key('ArrowDown', 'KeyS'), pad.pitch), t.airPitch);
    out.back = out.brake > 0.5;
    this.feetKey(pad.feet || this.down.has('KeyF'), dt);
  }
}
