/** Phones and tablets: there is nothing to steer with, so the game does not download a resort before it is asked to. */
export const touchOnly = (): boolean => matchMedia('(hover: none) and (pointer: coarse)').matches;

declare const __HOSTED__: boolean | undefined;
/** Built for the public page, which counts visits. */
export const hosted = typeof __HOSTED__ !== 'undefined' && __HOSTED__ === true;
