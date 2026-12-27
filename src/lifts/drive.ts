/** Deceleration of a stop, m/s2 at the rope: inside the band of 0.5 to 1.25 m/s2 for circulating ropeways. */
export const BRAKE = 1;
/** Soft start of the electric drive, m/s2. */
const START = 0.55;

/**
 * Drive of one lift. Everything that hangs on the rope shares one clock, so slowing the clock slows the rope, all
 * carriers and the conveyors of the stations together and without a jump.
 */
export class Drive {
  /** Rope speed as a part of the rated speed. */
  rate = 1;
  /** Rope acceleration, m/s2. */
  acc = 0;
  private hold = 0;
  private cap = 1;

  /** `speed`: rated speed, m/s. */
  constructor(readonly speed: number) {}

  /** Presses the stop button; the lift stands still for at least `seconds`. */
  stop(seconds: number): void {
    this.hold = Math.max(this.hold, seconds);
  }

  /** Limits the speed until the next step. */
  slow(to: number): void {
    this.cap = Math.min(this.cap, Math.max(0, to));
  }

  get stopping(): boolean {
    return this.hold > 0;
  }

  /** Lift seconds that pass in `dt` seconds. */
  advance(dt: number): number {
    if (dt <= 0) return 0;
    const from = this.rate;
    const target = this.hold > 0 ? 0 : this.cap;
    this.cap = 1;
    if (from === target) {
      this.acc = 0;
      if (target === 0 && this.hold > 0) this.hold = Math.max(0, this.hold - dt);
      return from * dt;
    }
    const step = ((target < from ? -BRAKE : START) * dt) / this.speed;
    this.rate = target < from ? Math.max(target, from + step) : Math.min(target, from + step);
    this.acc = ((this.rate - from) * this.speed) / dt;
    return ((from + this.rate) / 2) * dt;
  }
}

/** Damped pendulum below the grip, driven by the acceleration of the rope. */
export class Pendulum {
  angle = 0;
  private v = 0;

  constructor(private readonly length: number) {}

  step(dt: number, acc: number): number {
    const L = this.length;
    this.v += (-(9.81 / L) * this.angle - 0.55 * this.v - acc / L) * dt;
    this.angle = Math.max(-0.22, Math.min(0.22, this.angle + this.v * dt));
    return this.angle;
  }

  rest(): void {
    this.angle = this.v = 0;
  }
}
