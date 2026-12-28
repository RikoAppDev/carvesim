import type { Hand, Measure } from './solve';

/** Hand above the head: held this long it presses, s. */
export const HAND_HOLD = 1;
/** The same for a hand that has left the picture and is only guessed. */
const HOLD_CUT = 1.3;
/** Losing the hand for a moment does not start again, s. */
const FORGIVE = 0.3;

const up = (h: Hand) => h.seen > 0.4 && h.up > 0.55 && h.elbow > 0;
const down = (h: Hand) => h.up < 0.1;
/** At 2.5 m a stretched arm leaves the picture at its top; the tracker then bends it and puts the hand in front of the shoulder. */
const cut = (m: Measure) => m.noseY < 0.8 * m.trunk + 0.02;
const upCut = (h: Hand, other: Hand) => h.seen > 0.4 && h.up > -0.08 && h.up - h.elbow > 0.33 && other.up < -0.3;

/** A sign that has to be held. Fires once, and again only after it has been let go. */
export class Hold {
  /** 0..1 */
  progress = 0;
  private gap = 0;
  private free = 0;
  private used = false;

  constructor(private readonly time: number) {}

  update(on: boolean, dt: number, time = this.time): boolean {
    if (this.used) {
      this.free = on ? 0 : this.free + dt;
      this.progress = Math.max(0, this.progress - dt * 4);
      if (this.free > 0.25) this.used = false;
      return false;
    }
    if (on) {
      this.gap = 0;
      this.progress += dt / time;
    } else {
      this.gap += dt;
      if (this.gap > FORGIVE) this.progress = Math.max(0, this.progress - dt * 4);
    }
    if (this.progress < 1) return false;
    this.progress = 1;
    this.used = true;
    this.free = 0;
    return true;
  }

  /** Whatever is held now does not count; it has to be let go first. */
  block(): void {
    this.used = true;
    this.free = this.progress = 0;
  }
}

/** The raised hands. Left and right are the sides of the player, which are also the sides of the screen. */
export class Hands {
  readonly left = new Hold(HAND_HOLD);
  readonly right = new Hold(HAND_HOLD);

  /** Which hand has pressed in this frame. */
  update(m: Measure | null, allowed: boolean, dt: number, slow = 1): 'left' | 'right' | '' {
    const ok = allowed && !!m && !m.reversed;
    const near = ok && cut(m);
    const lu = ok && up(m.left) && down(m.right), ru = ok && up(m.right) && down(m.left);
    const l = lu || (near && upCut(m.left, m.right));
    const r = ru || (near && upCut(m.right, m.left));
    if (!allowed) {
      this.block();
      return '';
    }
    const pl = this.left.update(l, dt, (lu ? HAND_HOLD : HOLD_CUT) * slow);
    const pr = this.right.update(r, dt, ru ? HAND_HOLD : HOLD_CUT);
    return pl ? 'left' : pr ? 'right' : '';
  }

  block(): void {
    this.left.block();
    this.right.block();
  }
}
