import { type BufferGeometry, CanvasTexture, SRGBColorSpace, type Texture } from 'three';

/** Side of the pictures on the graphics card as a share of what the files hold; a power of two. Follows the level. */
export const PICTURES = { share: 1 };

/** Puts the contents into a texture again, in the present share. */
type Fill = () => void | Promise<void>;

const held = new Map<Texture, Fill>();
const apart = new Set<Texture | BufferGeometry>();
let refilling = false;

/** The page needs no copy of what the graphics card holds. */
function release(t: Texture): void {
  const img = t.image as (Partial<HTMLCanvasElement & ImageBitmap> & { width: number; height: number; depth?: number }) | null;
  if (!img) return;
  const { width, height, depth } = img;
  if (img.close) img.close();
  else if (img.getContext) img.width = img.height = 0;
  t.image = { data: null, width, height, depth };
  t.mipmaps = [];
}

/** Gives the page copy of a texture back after the upload. `fill` makes the contents again when they are needed once more. */
export function onlyOnCard<T extends Texture>(t: T, fill: Fill): T {
  held.set(t, fill);
  t.onUpdate = () => release(t);
  t.addEventListener('dispose', () => {
    if (!refilling) held.delete(t);
  });
  t.needsUpdate = true;
  return t;
}

/** For what a walk through the scene does not find, such as a body nobody wears: `forgetting` lets go of it too. */
export function letGo<T extends Texture | BufferGeometry>(x: T): T {
  apart.add(x);
  (x as Texture).addEventListener('dispose', () => {
    if (!refilling) apart.delete(x);
  });
  return x;
}

/** Runs something that disposes textures which are to be filled again later, and disposes all that live on the card only. */
export function forgetting(what: () => void): void {
  refilling = true;
  what();
  for (const t of held.keys()) t.dispose();
  for (const x of apart) x.dispose();
  refilling = false;
}

/** Makes the contents of all such textures again: the graphics card has lost them, or the level wants another size. */
export async function refill(): Promise<void> {
  await Promise.all(
    [...held].map(async ([t, fill]) => {
      await fill();
      if (!held.has(t)) return release(t);
      refilling = true;
      t.dispose();
      refilling = false;
      t.needsUpdate = true;
    }),
  );
}

/** A picture drawn by the program itself, `w` x `h` units. */
export function painted(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): CanvasTexture {
  const paint = () => {
    const c = document.createElement('canvas');
    c.width = w * PICTURES.share;
    c.height = h * PICTURES.share;
    const g = c.getContext('2d')!;
    g.scale(PICTURES.share, PICTURES.share);
    draw(g);
    return c;
  };
  const t = new CanvasTexture(paint());
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return onlyOnCard(t, () => {
    t.image = paint();
  });
}
