/** Length of a vector. Math.hypot is a call into the engine that puts its arguments and its result on the heap; here it runs thousands of times per frame. */
export const hypot2 = (x: number, z: number): number => Math.sqrt(x * x + z * z);
