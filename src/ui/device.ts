/**
 * Phones and tablets: fingers are all there is, and often data that cost money, so no resort is downloaded before it is asked for.
 * The touch screens of Samsung phones call themselves touchpads, so that a browser may see a pointer that hovers there.
 */
export const touchOnly = (): boolean => matchMedia('(pointer: coarse)').matches || (/Android/.test(navigator.userAgent) && navigator.maxTouchPoints > 0);

/** Shape of the picture for the interface: a phone upright, a phone on its side, or anything larger. */
export const layout = (w: number, h: number): 'tall' | 'wide' | 'large' => (w <= 640 && h > w ? 'tall' : h <= 520 ? 'wide' : 'large');

declare const __HOSTED__: boolean | undefined;
/** Built for the public page, which counts visits. */
export const hosted = typeof __HOSTED__ !== 'undefined' && __HOSTED__ === true;
