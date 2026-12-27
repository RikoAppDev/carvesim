import { existsSync, readFileSync } from 'node:fs';
import type { Resort, ResortId, ResortMeta } from '../../src/core/types';
import { decodeResort, RESORT_FILES } from '../../src/world/codec';

const DIR = new URL('../../public/resorts/', import.meta.url);

export function resortIds(): ResortId[] {
  const only = process.env.RESORT;
  return (JSON.parse(readFileSync(new URL('index.json', DIR), 'utf8')) as ResortId[]).filter(
    (id) => (!only || only === id) && existsSync(new URL(`${id}/meta.json`, DIR)) && existsSync(new URL(`${id}/core.bin`, DIR)),
  );
}

export async function readResort(id: ResortId): Promise<Resort> {
  const meta = JSON.parse(readFileSync(new URL(`${id}/meta.json`, DIR), 'utf8')) as ResortMeta;
  const files = Object.fromEntries(
    RESORT_FILES.map((f) => {
      const b = readFileSync(new URL(`${id}/${f}`, DIR));
      return [f, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)];
    }),
  ) as Record<(typeof RESORT_FILES)[number], ArrayBuffer>;
  return decodeResort(meta, files);
}
