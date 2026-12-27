/* Real resorts for the measurement scripts. */
import { existsSync, readFileSync } from 'node:fs';
import type { Resort, ResortMeta } from '../../src/core/types';
import { decodeResort, RESORT_FILES } from '../../src/world/codec';
import { Terrain } from '../../src/world/terrain';

const root = (globalThis as unknown as { PROJECT_ROOT: string }).PROJECT_ROOT;
export const RESORTS = ['wengen', 'kitzbuhel', 'verbier', 'stmoritz', 'jasna'].filter((id) => existsSync(`${root}/public/resorts/${id}/core.bin`));

export async function readResort(id: string): Promise<Resort> {
  const dir = `${root}/public/resorts/${id}/`;
  const meta = JSON.parse(readFileSync(`${dir}meta.json`, 'utf8')) as ResortMeta;
  const files = Object.fromEntries(
    RESORT_FILES.map((f) => {
      const b = readFileSync(dir + f);
      return [f, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)];
    }),
  ) as Parameters<typeof decodeResort>[1];
  return decodeResort(meta, files);
}

export async function loadResort(id: string): Promise<{ meta: ResortMeta; terrain: Terrain }> {
  const resort = await readResort(id);
  return { meta: resort.meta, terrain: new Terrain(resort) };
}

export function parseArgs(argv: string[]): { words: string[]; kv: Record<string, string>; num: (k: string, d: number) => number } {
  const words = argv.filter((a) => !a.includes('='));
  const kv = Object.fromEntries(argv.filter((a) => a.includes('=')).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
  return { words, kv, num: (k, d) => (k in kv ? Number(kv[k]) : d) };
}
