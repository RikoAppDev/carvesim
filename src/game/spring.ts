/** Exact critically damped spring, stable at any frame rate. */
export class Spring {
  v = 0;
  constructor(public x = 0) {}
  to(target: number, omega: number, dt: number): number {
    const e = Math.exp(-omega * dt);
    const d = this.x - target;
    const c = this.v + omega * d;
    this.x = target + (d + c * dt) * e;
    this.v = (c - omega * (d + c * dt)) * e;
    return this.x;
  }
  /** The same, never faster than `most` per second. */
  within(target: number, omega: number, most: number, dt: number): number {
    const from = this.x;
    this.to(target, omega, dt);
    const way = most * dt;
    if (Math.abs(this.x - from) > way) {
      this.v = Math.sign(this.x - from) * most;
      this.x = from + this.v * dt;
    }
    return this.x;
  }
  set(x: number): void {
    this.x = x;
    this.v = 0;
  }
}
