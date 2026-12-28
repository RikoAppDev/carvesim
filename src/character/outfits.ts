import { Color } from 'three';

/** Palette slots; 0..15 cloth panels, 16..31 hard parts, then lens, ski top, skin, ski base, sidewall. */
export const Z = {
  jacket: 0, yoke: 1, side: 2, hem: 3, trim: 4, zip: 5, trousers: 6, trousersSide: 7, trousersTrim: 8, glove: 9, palm: 10,
  gloveAccent: 11, neck: 12, print: 13, stripe: 14,
  helmet: 16, helmetDark: 17, goggleFrame: 18, goggleStrap: 19, bootMain: 20, bootSecond: 21, sole: 22, metal: 23, liner: 24,
  binding: 25, bindingAccent: 26, steel: 27, poleShaft: 28, poleGrip: 29, poleBasket: 30, foam: 31,
  lens: 32, skiTop: 33, skin: 34, skiBase: 35, sidewall: 36,
} as const;
export const PALETTE = 40;

export type SkiGraphic = 'peaks' | 'split' | 'bands' | 'fade';

export interface Outfit {
  name: string;
  jacket: string; yoke: string; side: string; hem: string; zip: string; print: string;
  trousers: string; trousersSide: string; trousersTrim: string;
  glove: string; gloveAccent: string; neck: string; neckHigh: boolean;
  helmet: string; gloss: boolean; frame: string; strap: string;
  /** Colour of the mirror coating seen head-on. */
  lens: string;
  boot: string; bootSecond: string; accent: string; pole: string;
  ski: [string, string, string]; graphic: SkiGraphic;
}

export const OUTFITS: readonly Outfit[] = [
  { name: 'rust and navy', jacket: '#a8442a', yoke: '#a8442a', side: '#8e3722', hem: '#7f301e', zip: '#e6d8bd', print: '#efe6d6',
    trousers: '#232c3a', trousersSide: '#1b222d', trousersTrim: '#14181f', glove: '#26231f', gloveAccent: '#a8442a', neck: '#26303c', neckHigh: true,
    helmet: '#dcd9d1', gloss: false, frame: '#1b1c1f', strap: '#a8442a', lens: '#e0793a', boot: '#3c424a', bootSecond: '#c4502c', accent: '#c4502c', pole: '#2b2d31',
    ski: ['#1d2a3a', '#c65a32', '#e9e2d3'], graphic: 'peaks' },
  { name: 'pine and sand', jacket: '#2f4a3e', yoke: '#b7a37f', side: '#2f4a3e', hem: '#263c33', zip: '#d98a2b', print: '#efe8d6',
    trousers: '#a08e6d', trousersSide: '#917f60', trousersTrim: '#2a2c2a', glove: '#8a6a43', gloveAccent: '#2a2c2a', neck: '#c08a3a', neckHigh: false,
    helmet: '#2b332f', gloss: false, frame: '#d8d2c4', strap: '#2f4a3e', lens: '#7fae4a', boot: '#2c2f31', bootSecond: '#4a4f50', accent: '#d98a2b', pole: '#b7a37f',
    ski: ['#e4dcc8', '#2f4a3e', '#d98a2b'], graphic: 'bands' },
  { name: 'glacier blue', jacket: '#4f7f9e', yoke: '#1f3a55', side: '#1f3a55', hem: '#1a3047', zip: '#e8e24a', print: '#f0f3f4',
    trousers: '#1d2126', trousersSide: '#262c33', trousersTrim: '#121417', glove: '#1c1e21', gloveAccent: '#4f7f9e', neck: '#1f3a55', neckHigh: false,
    helmet: '#1f3a55', gloss: true, frame: '#eceff0', strap: '#4f7f9e', lens: '#4c8fe0', boot: '#23415e', bootSecond: '#e2e4e4', accent: '#e8e24a', pole: '#dfe3e4',
    ski: ['#0f2437', '#4f9ec2', '#e8e24a'], graphic: 'split' },
  { name: 'mustard and black', jacket: '#c4952a', yoke: '#c4952a', side: '#24262a', hem: '#24262a', zip: '#24262a', print: '#24262a',
    trousers: '#24262a', trousersSide: '#1c1e21', trousersTrim: '#141517', glove: '#1f2022', gloveAccent: '#c4952a', neck: '#6b6d70', neckHigh: true,
    helmet: '#222426', gloss: false, frame: '#222426', strap: '#c4952a', lens: '#d6a63a', boot: '#1f2123', bootSecond: '#3a3d40', accent: '#c4952a', pole: '#1f2123',
    ski: ['#17191b', '#c4952a', '#8d9092'], graphic: 'fade' },
  { name: 'off-white and slate', jacket: '#d5d2c8', yoke: '#d5d2c8', side: '#5d6a74', hem: '#5d6a74', zip: '#c9552f', print: '#3b454d',
    trousers: '#4d5962', trousersSide: '#414b53', trousersTrim: '#23282c', glove: '#cfc9ba', gloveAccent: '#5d6a74', neck: '#c9552f', neckHigh: false,
    helmet: '#efefec', gloss: true, frame: '#c9c6bd', strap: '#3b454d', lens: '#c56a9a', boot: '#e6e4de', bootSecond: '#8a8f92', accent: '#c9552f', pole: '#8a9299',
    ski: ['#ece9e1', '#5d6a74', '#c9552f'], graphic: 'peaks' },
  { name: 'burgundy and stone', jacket: '#5f1f2c', yoke: '#8c857a', side: '#5f1f2c', hem: '#4b1822', zip: '#d9d2c5', print: '#d9d2c5',
    trousers: '#8c857a', trousersSide: '#7b7469', trousersTrim: '#33302c', glove: '#2b2624', gloveAccent: '#5f1f2c', neck: '#37393d', neckHigh: true,
    helmet: '#5f1f2c', gloss: false, frame: '#2a2725', strap: '#8c857a', lens: '#d88a4e', boot: '#3a3634', bootSecond: '#8c857a', accent: '#5f1f2c', pole: '#5f1f2c',
    ski: ['#3a141c', '#a59d90', '#d9b27a'], graphic: 'bands' },
  { name: 'teal and orange', jacket: '#1d6166', yoke: '#1d6166', side: '#154a4e', hem: '#154a4e', zip: '#df6a2c', print: '#e9efec',
    trousers: '#cf5f2a', trousersSide: '#b95223', trousersTrim: '#26292b', glove: '#222628', gloveAccent: '#df6a2c', neck: '#df6a2c', neckHigh: false,
    helmet: '#e4e6e3', gloss: false, frame: '#1d6166', strap: '#df6a2c', lens: '#3fae9a', boot: '#df6a2c', bootSecond: '#26292b', accent: '#1d6166', pole: '#1d6166',
    ski: ['#12393c', '#df6a2c', '#e9efec'], graphic: 'split' },
  { name: 'graphite tonal', jacket: '#3a3f45', yoke: '#4a5057', side: '#33383d', hem: '#2b2f33', zip: '#8fb7c9', print: '#a9b1b7',
    trousers: '#2b2f33', trousersSide: '#33383d', trousersTrim: '#191b1d', glove: '#2b2f33', gloveAccent: '#8fb7c9', neck: '#6e777e', neckHigh: true,
    helmet: '#3a3f45', gloss: false, frame: '#191b1d', strap: '#4a5057', lens: '#8b9aa8', boot: '#d4d6d6', bootSecond: '#3a3f45', accent: '#8fb7c9', pole: '#3a3f45',
    ski: ['#24282c', '#6e777e', '#8fb7c9'], graphic: 'fade' },
  { name: 'dusty lilac', jacket: '#8d7a9c', yoke: '#8d7a9c', side: '#5e4f6d', hem: '#5e4f6d', zip: '#efe3c0', print: '#efe9f0',
    trousers: '#d8d2c4', trousersSide: '#c7c0b0', trousersTrim: '#5b564d', glove: '#d8d2c4', gloveAccent: '#5e4f6d', neck: '#efe3c0', neckHigh: false,
    helmet: '#e9e5dc', gloss: true, frame: '#d8d2c4', strap: '#5e4f6d', lens: '#a66ac0', boot: '#e9e5dc', bootSecond: '#8d7a9c', accent: '#5e4f6d', pole: '#d8d2c4',
    ski: ['#ded7e2', '#5e4f6d', '#e0b04c'], graphic: 'peaks' },
  { name: 'patrol red', jacket: '#b3202a', yoke: '#b3202a', side: '#1e2023', hem: '#1e2023', zip: '#f0f0ee', print: '#f0f0ee',
    trousers: '#1e2023', trousersSide: '#2a2d31', trousersTrim: '#131416', glove: '#1e2023', gloveAccent: '#b3202a', neck: '#1e2023', neckHigh: true,
    helmet: '#f0f0ee', gloss: true, frame: '#1e2023', strap: '#1e2023', lens: '#c8503c', boot: '#b3202a', bootSecond: '#1e2023', accent: '#f0f0ee', pole: '#b3202a',
    ski: ['#a01c25', '#1e2023', '#f0f0ee'], graphic: 'bands' },
];

/** Clothes of the player and of the piste patrol; nobody else on the slope wears them. */
export const PLAYER_OUTFIT = 0;
export const PATROL_OUTFIT = OUTFITS.findIndex((o) => o.name === 'patrol red');
const LEISURE = OUTFITS.map((_, i) => i).filter((i) => i !== PLAYER_OUTFIT && i !== PATROL_OUTFIT);
/** Clothes of leisure skier number i. */
export const crowdOutfit = (i: number): number => LEISURE[(i * 3 + 2) % LEISURE.length];

/** Race suits: jacket/yoke = body, side = sleeves and legs, stripe and print as accents. */
const SUITS: readonly { body: string; yoke: string; side: string; stripe: string; bib: string; ink: string }[] = [
  { body: '#1b3f8c', yoke: '#0f2350', side: '#c9d2dc', stripe: '#d63a2e', bib: '#f2f2ee', ink: '#16181c' },
  { body: '#b3202a', yoke: '#e8e8e4', side: '#1c1d20', stripe: '#f1c232', bib: '#f1c232', ink: '#16181c' },
  { body: '#e2e4e6', yoke: '#1f7a5a', side: '#14342a', stripe: '#1f7a5a', bib: '#1f7a5a', ink: '#f4f4f0' },
  { body: '#1b1d21', yoke: '#d9632a', side: '#33373d', stripe: '#d9632a', bib: '#d9632a', ink: '#f4f4f0' },
  { body: '#57a3cc', yoke: '#12304a', side: '#12304a', stripe: '#f0f0ec', bib: '#f2f2ee', ink: '#12304a' },
  { body: '#5a2d82', yoke: '#5a2d82', side: '#d9d4e2', stripe: '#36c2b0', bib: '#36c2b0', ink: '#16181c' },
];

export const outfitOf = (i: number): Outfit => OUTFITS[((i % OUTFITS.length) + OUTFITS.length) % OUTFITS.length];
export const suitOf = (i: number) => SUITS[((i % SUITS.length) + SUITS.length) % SUITS.length];

/** Fills rgb (linear) + roughness and metalness + clear coat for one skier. */
export function fillPalette(i: number, race: boolean, pal: Float32Array, mat: Float32Array, at = 0): void {
  const o = outfitOf(i), s = suitOf(i);
  const c = new Color();
  const put = (z: number, hex: string, rough: number, metal = 0, coat = 0) => {
    c.set(hex);
    pal.set([c.r, c.g, c.b, rough], (at + z) * 4);
    mat.set([metal, coat], (at + z) * 2);
  };
  const cloth = race ? 0.62 : 0.80;
  put(Z.jacket, race ? s.body : o.jacket, cloth);
  put(Z.yoke, race ? s.yoke : o.yoke, cloth);
  put(Z.side, race ? s.side : o.side, cloth);
  put(Z.hem, o.hem, cloth);
  put(Z.trim, '#17181a', 0.68);
  put(Z.zip, race ? '#2a2c2f' : o.zip, 0.55);
  put(Z.trousers, o.trousers, 0.82);
  put(Z.trousersSide, o.trousersSide, 0.82);
  put(Z.trousersTrim, o.trousersTrim, 0.72);
  put(Z.glove, race ? '#1d1f22' : o.glove, 0.58);
  put(Z.palm, '#1c1b1a', 0.66);
  put(Z.gloveAccent, race ? s.stripe : o.gloveAccent, 0.6);
  put(Z.neck, race ? '#1b1d20' : o.neck, 0.92);
  put(Z.print, race ? s.stripe : o.print, 0.5);
  put(Z.stripe, s.stripe, 0.5);
  put(15, '#c58c6d', 0.6);
  const gloss = race || o.gloss;
  put(Z.helmet, race ? s.body : o.helmet, gloss ? 0.35 : 0.56, 0, gloss ? 1 : 0.05);
  put(Z.helmetDark, '#141517', 0.6);
  put(Z.goggleFrame, race ? s.yoke : o.frame, 0.42, 0, 0.25);
  put(Z.goggleStrap, race ? s.stripe : o.strap, 0.85);
  put(Z.bootMain, race ? '#e9e9e5' : o.boot, 0.38, 0, 0.35);
  put(Z.bootSecond, race ? s.stripe : o.bootSecond, 0.42, 0, 0.25);
  put(Z.sole, '#191a1b', 0.8);
  put(Z.metal, '#a9acb0', 0.34, 1);
  put(Z.liner, '#17181a', 0.92);
  put(Z.binding, '#1a1b1d', 0.44, 0, 0.2);
  put(Z.bindingAccent, race ? s.stripe : o.accent, 0.42, 0, 0.2);
  put(Z.steel, '#b4b8bd', 0.30, 1);
  put(Z.poleShaft, race ? s.yoke : o.pole, 0.34, 0.35, 0.6);
  put(Z.poleGrip, '#161718', 0.76);
  put(Z.poleBasket, '#1d1f21', 0.55);
  put(Z.foam, '#101112', 0.95);
  put(Z.lens, o.lens, 0.08, 0.92);
  put(Z.skiTop, race ? s.body : o.ski[0], 0.3, 0, 0.8);
  put(Z.skin, '#b57f63', 0.55);
  put(Z.skiBase, '#101114', 0.45);
  put(Z.sidewall, race ? '#1a1b1d' : o.ski[0], 0.5);
}
