const TURN = 2 * Math.PI;
/** As far as the look over the shoulder goes by itself, rad. */
const MOST = 1.9;
/** What is looked at stands so far inside the edge of the picture, rad. */
const INSIDE = 0.14;

/** Turn of the view between straight ahead and something at `bearing`, over the shoulder on `side`, no further than it takes to see it in a picture 2 `half` wide. */
export function overShoulder(bearing: number, side: 1 | -1, half: number): number {
  const way = (((side * bearing) % TURN) + TURN) % TURN;
  return side * Math.max(0, Math.min(MOST, way - half + INSIDE));
}
