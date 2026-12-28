import type { SnowSample, SurfaceSample, TerrainSampler } from '../core/types';
import type { Envelope } from '../lifts/envelope';
import { boughs, treeHeight, treeSeed, treeVariant, treeWidth } from '../render/tree-outline';
import type { Terrain } from '../world/terrain';

const CELL = 16;
/** Half step of the slope measurement on station snow, metres. */
const H = 0.12;
/** Depth of made snow in which no tree stands, metres. */
const FELL = 0.5;

/** Levelled snow around lift stations: footprint circles and the walkable height there. */
export interface Mounds {
  readonly footprints: readonly { x: number; z: number; r: number }[];
  groundAt(x: number, z: number): number;
  /** 0..1: how far the snow is groomed there although no piste is near. */
  packed?(x: number, z: number): number;
}

/** A snow surface that knows where the pistes are. */
export type Slope = TerrainSampler & Pick<Terrain, 'pisteDistance'>;

/** The snow surface that skiers and cameras touch: the mountain plus the levelled snow around lift stations. */
export class Ground implements Slope {
  private readonly near = new Set<number>();

  constructor(
    readonly terrain: Terrain,
    private readonly mounds: Mounds,
  ) {
    for (const f of mounds.footprints) {
      for (let i = Math.floor((f.x - f.r) / CELL); i <= Math.floor((f.x + f.r) / CELL); i++)
        for (let j = Math.floor((f.z - f.r) / CELL); j <= Math.floor((f.z + f.r) / CELL); j++) this.near.add(key(i, j));
    }
  }

  private station(x: number, z: number): boolean {
    return this.near.has(key(Math.floor(x / CELL), Math.floor(z / CELL)));
  }

  height(x: number, z: number): number {
    return this.station(x, z) ? this.mounds.groundAt(x, z) : this.terrain.height(x, z);
  }

  pisteDistance(x: number, z: number): number {
    return this.terrain.pisteDistance(x, z);
  }

  surface(x: number, z: number, out: SurfaceSample): SurfaceSample {
    this.terrain.surface(x, z, out);
    if (!this.station(x, z)) return out;
    const h = this.mounds.groundAt(x, z);
    if (h <= out.h + 1e-4) return out;
    const dx = (this.mounds.groundAt(x + H, z) - this.mounds.groundAt(x - H, z)) / (2 * H);
    const dz = (this.mounds.groundAt(x, z + H) - this.mounds.groundAt(x, z - H)) / (2 * H);
    const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
    out.h = h;
    out.nx = -dx * inv;
    out.ny = inv;
    out.nz = -dz * inv;
    return out;
  }

  snow(x: number, z: number, out: SnowSample): SnowSample {
    if (!this.station(x, z)) return this.terrain.snow(x, z, out);
    const made = this.mounds.groundAt(x, z) > this.terrain.height(x, z) + 0.02;
    return this.terrain.snow(x, z, out, made ? 1 : (this.mounds.packed?.(x, z) ?? 0));
  }
}

/** Height of the pieces in which a tree is held against the way of the carriers, metres. */
const PIECE = 0.5;

/** The trees (x, z, height, seed each) without those that were felled where snow is heaped up for a station or for the aisle of a lift. */
export function felled(trees: Float32Array, ground: Ground, envelope?: Envelope, altitude = 0): Float32Array {
  // The look of a tree depends on its place in the list.
  const reaches = (x: number, z: number, height: number, seed: number, i: number): boolean => {
    if (!envelope?.blocked(x, z, x, z, 4.5, -1e4, 1e4)) return false;
    const h = treeHeight(height);
    const a = treeSeed(seed, i);
    const y = ground.height(x, z);
    const v = treeVariant(a, x, z, h, altitude + y);
    for (let e = 0; e < h; e += PIECE) if (envelope.blocked(x, z, x, z, boughs(v, h, treeWidth(a), e, e + PIECE), y + e, y + e + PIECE)) return true;
    return false;
  };
  const out: number[] = [];
  for (let i = 0; i < trees.length; i += 4) {
    const x = trees[i];
    const z = trees[i + 1];
    if (ground.height(x, z) - ground.terrain.height(x, z) < FELL && !reaches(x, z, trees[i + 2], trees[i + 3], out.length / 4)) out.push(x, z, trees[i + 2], trees[i + 3]);
  }
  return out.length === trees.length ? trees : new Float32Array(out);
}

function key(i: number, j: number): number {
  return (i + 4096) * 8192 + (j + 4096);
}
