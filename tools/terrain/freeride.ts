/*
 * Moves the freeride starts of the shipped resorts to the nearest place with a skiable line and stores the line.
 * Last step after build.py and install.py; a start that already has a faultless line stays as it is.
 * Run: pnpm data:freeride [resort...]  (force: search again from the present place)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { ResortMeta } from '../../src/core/types';
import { Obstacles } from '../../src/game/obstacles';
import { findFreeride, lineFaults, lineLength, slopeAt, START_SLOPE } from '../../src/game/spawns';
import { decodeResort, RESORT_FILES } from '../../src/world/codec';
import { Terrain } from '../../src/world/terrain';
import { ride } from '../check/leisure';

const root = (globalThis as unknown as { PROJECT_ROOT: string }).PROJECT_ROOT;
const words = process.argv.slice(2);
const force = words.includes('force');
const wanted = words.filter((w) => w !== 'force');
/** Rides of a leisure skier that a line must allow without a contact. */
const RIDES = 16;
const round = (v: number) => Math.round(v * 10) / 10;

for (const id of JSON.parse(readFileSync(`${root}/public/resorts/index.json`, 'utf8')) as string[]) {
  if (wanted.length && !wanted.includes(id)) continue;
  const dir = `${root}/public/resorts/${id}/`;
  const text = readFileSync(`${dir}meta.json`, 'utf8');
  const meta = JSON.parse(text) as ResortMeta;
  const files = Object.fromEntries(
    RESORT_FILES.map((f) => {
      const b = readFileSync(dir + f);
      return [f, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)];
    }),
  ) as Parameters<typeof decodeResort>[1];
  const resort = await decodeResort(meta, files);
  const terrain = new Terrain(resort);
  const obstacles = new Obstacles(resort, (x, z) => terrain.height(x, z));
  const site = { terrain, ground: terrain, solid: (x: number, z: number, r: number) => obstacles.query(x, z, r) };
  const skied = (exact: number[], length: number) => {
    /* The line as it is stored: a decimetre can change where a turn ends. */
    const line = exact.map(round);
    let falls = 0;
    for (let seed = 1; seed <= RIDES; seed++) {
      const r = ride(terrain, obstacles, line, length, seed);
      if (r.fell) falls++;
      if (r.contact || falls > 1 || (!r.fell && r.way < r.wanted)) return false;
    }
    return true;
  };
  const keep: ResortMeta['spawns'] = [];
  for (const s of meta.spawns) {
    if (s.kind !== 'freeride') {
      keep.push(s);
      continue;
    }
    const slope = slopeAt(terrain, s.x, s.z);
    if (!force && s.line && slope >= START_SLOPE[0] && slope <= START_SLOPE[1] && lineFaults(site, s.line, Infinity).length === 0 && skied(s.line, lineLength(terrain, s.line))) {
      console.log(`${id}: ${s.name} stays, ${slope.toFixed(0)} degrees`);
      keep.push(s);
      continue;
    }
    /* Further away only when nobody comes down near the wanted place without touching rock. */
    const seek = (within: number, reach: number, accept?: typeof skied) => findFreeride(site, s.x, s.z, s.heading, within, reach, accept);
    const f = seek(260, 1000, skied) ?? seek(450, 900, skied) ?? seek(260, 1000) ?? seek(600, 700);
    if (!f) {
      console.log(`${id}: ${s.name} has no skiable line on its face within 600 m and is left out`);
      continue;
    }
    const line = f.line.map(round);
    const heading = Math.atan2(line[4] - line[0], -(line[5] - line[1]));
    keep.push({ name: s.name, x: line[0], z: line[1], heading: Math.round((heading < 0 ? heading + 2 * Math.PI : heading) * 1000) / 1000, kind: s.kind, slope: Math.round(f.slope), line });
    const e = line.length - 2;
    console.log(
      `${id}: ${s.name} moved ${f.moved.toFixed(0)} m, ${f.slope.toFixed(0)} degrees, line ${f.length.toFixed(0)} m, drop ${(terrain.height(line[0], line[1]) - terrain.height(line[e], line[e + 1])).toFixed(0)} m, ends on ${slopeAt(terrain, line[e], line[e + 1]).toFixed(0)} degrees`,
    );
  }
  /* Only this list changes, so that the other numbers keep the notation of the pipeline. */
  const from = text.indexOf('"spawns":') + 9;
  const to = text.indexOf(',"attribution"', from);
  if (from < 9 || to < 0) throw new Error(`${id}: unexpected layout of meta.json`);
  writeFileSync(`${dir}meta.json`, text.slice(0, from) + JSON.stringify(keep) + text.slice(to));
}
