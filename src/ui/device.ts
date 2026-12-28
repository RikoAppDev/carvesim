/** Phones and tablets: fingers are all there is, and often data that cost money, so no resort is downloaded before it is asked for. */
export const touchOnly = (): boolean => matchMedia('(hover: none) and (pointer: coarse)').matches;

/** Shape of the picture for the interface: a phone upright, a phone on its side, or anything larger. */
export const layout = (w: number, h: number): 'tall' | 'wide' | 'large' => (w <= 640 && h > w ? 'tall' : h <= 520 ? 'wide' : 'large');

declare const __HOSTED__: boolean | undefined;
/** Built for the public page, which counts visits. */
export const hosted = typeof __HOSTED__ !== 'undefined' && __HOSTED__ === true;
