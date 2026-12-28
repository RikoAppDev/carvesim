import { Downloads } from './download';
import type { ResortId } from './types';

/** Filled in by tools/build/site.ts: hash of the contents and length of every file the game fetches. */
declare const __FILES__: Record<string, readonly [hash: string, size: number]> | undefined;
declare const __RESORTS__: readonly ResortName[] | undefined;

/** What the menu shows of a resort before its data are here. */
export interface ResortName {
  id: ResortId;
  name: string;
  country: string;
  attribution: string[];
}

const LIST = typeof __FILES__ === 'undefined' ? {} : __FILES__;
export const RESORTS: readonly ResortName[] = typeof __RESORTS__ === 'undefined' ? [] : __RESORTS__;

/** Address of a file in public/. The hash in it makes sure that a program never gets files of another version. */
export function fileUrl(path: string): string {
  const hash = LIST[path]?.[0];
  return (import.meta.env?.BASE_URL ?? '/') + (hash ? path.replace(/\.(\w+)$/, `.${hash}.$1`) : path);
}

/** Files that came in pieces: the browser would keep only the last one of them. */
const STORE = 'pieces';
let stored: Promise<boolean> | null = null;

async function look(url: string): Promise<Response | undefined> {
  try {
    stored ??= caches.has(STORE);
    return (await stored) ? await (await caches.open(STORE)).match(url) : undefined;
  } catch {
    return undefined;
  }
}

async function keep(url: string, data: ArrayBuffer): Promise<void> {
  // Without a hash in the name nobody could tell later whether it is still the same file.
  if (!/\.[0-9a-f]{8}\.\w+$/.test(url)) return;
  try {
    const store = await caches.open(STORE);
    const now = new Set(Object.keys(LIST).map((p) => new URL(fileUrl(p), location.href).href));
    for (const old of await store.keys()) if (!now.has(old.url)) await store.delete(old);
    await store.put(url, new Response(data));
    stored = Promise.resolve(true);
  } catch {
    // No room or not allowed: the next visit fetches it again.
  }
}

export const files = new Downloads({
  list: (path) => ({ url: fileUrl(path), size: LIST[path]?.[1] ?? 0 }),
  fetch: async (url, init) => (new Headers(init?.headers).has('range') ? undefined : await look(String(url))) ?? fetch(url, init),
  keep: (url, data) => void keep(url, data),
});

export const fetchFile = (path: string, rank?: number): Promise<ArrayBuffer> => files.get(path, rank);

export async function fetchJson<T>(path: string, rank?: number): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await files.get(path, rank))) as T;
}

/** Pictures as they came, some megabytes: whoever loses the unpacked ones gets them back without a connection. */
const pictures = new Map<string, Blob>();

/** A picture with the values it has in the file, without conversion for the screen. */
export async function fetchImage(path: string, options?: ImageBitmapOptions, rank?: number): Promise<ImageBitmap> {
  const blob = pictures.get(path) ?? new Blob([await files.get(path, rank)]);
  pictures.set(path, blob);
  return createImageBitmap(blob, { colorSpaceConversion: 'none', ...options });
}
