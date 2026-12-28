/** How fast the eye gets used to another brightness, 1/s. */
const SPEED = 1.8;
/** Pictures after a cut that are metered anew: shadows and carriers come in within a few. */
const FRESH = 6;

/** Weight with which each picture goes into the exposure. After a cut the exposure is that of the new picture, without a way there. */
export class Adaptation {
  private fresh = FRESH;

  cut(): void {
    this.fresh = FRESH;
  }

  /** Weight of the next picture, 0..1. */
  next(dt: number): number {
    if (this.fresh > 0) {
      this.fresh--;
      return 1;
    }
    return 1 - Math.exp(-dt * SPEED);
  }
}
