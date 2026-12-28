import type { QualityLevel } from '../core/types';

export interface QualitySettings {
  /** Internal resolution relative to the canvas, and a cap on the number of pixels. */
  scale: number;
  maxPixels: number;
  msaa: number;
  /** Tiles across per clipmap level (multiple of 4) and the finest cell, metres. */
  tiles: number;
  cell: number;
  anisotropy: number;
  /** Nodes of the height grid per texel of the piste masks and slopes, and cell of the open-sky and shape map, metres. */
  grain: number;
  auxCell: number;
  /** Track texture size per level and number of levels. */
  trackSize: number;
  trackLevels: number;
  shadowSize: number;
  /** Texels across the windows of the contact shade. */
  contactSize: number;
  /** Cell of the mountain shadow texture, metres. */
  visCell: number;
  /** Tree detail distances: full mesh, simple mesh, then impostors, metres. */
  treeNear: number;
  treeMid: number;
  /** Share of the trees that is still drawn at 1.6 km; the others become wider. */
  treeFar: number;
  /** Impostor frame height, pixels. */
  impostor: number;
  /** Distance from which trees inside a stand are drawn without their hidden lower half, metres. */
  treeInner: number;
  /** Spray: emission events kept alive and sprites per event. */
  sprayEvents: number;
  sprayGrains: number;
  sprayScale: number;
  flakes: number;
  glints: boolean;
  bloom: boolean;
  /** Side of all pictures as a share of what the files hold, and texels across the skylight over the land. */
  pictures: 1 | 0.5;
  skylight: number;
  /** Pieces of ski tracks that are remembered. */
  trackPieces: number;
  /** Cell of the shadow of far mountains, metres. */
  farCell: number;
  /** Refresh interval of each shadow cascade in frames. */
  shadowEvery: readonly [number, number, number];
  /**
   * For graphics chips that draw in tiles and share the memory with the processor: the picture has ten bits per colour
   * and the size of the canvas, only things that stand on the snow go into the shadow maps, and filters are smaller.
   */
  lean: boolean;
}

const FULL = { pictures: 1, trackPieces: 200_000, skylight: 400, farCell: 40, shadowEvery: [1, 2, 4], lean: false } as const;

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  mobile: {
    scale: 1, maxPixels: 700_000, msaa: 4, tiles: 4, cell: 3 / 32, anisotropy: 4,
    grain: 2, auxCell: 8, trackSize: 1024, trackLevels: 2, shadowSize: 768, contactSize: 256, visCell: 8, treeNear: 14, treeMid: 80, treeFar: 0.4, treeInner: 110, impostor: 128,
    sprayEvents: 1024, sprayGrains: 6, sprayScale: 0.5, flakes: 5000, glints: false, bloom: true,
    pictures: 0.5, trackPieces: 60_000, skylight: 256, farCell: 80, shadowEvery: [1, 2, 6], lean: true,
  },
  low: {
    scale: 0.7, maxPixels: 1280 * 800, msaa: 2, tiles: 4, cell: 3 / 32, anisotropy: 4,
    grain: 1, auxCell: 4, trackSize: 1024, trackLevels: 2, shadowSize: 1024, contactSize: 384, visCell: 12, treeNear: 18, treeMid: 60, treeFar: 0.45, treeInner: 1e6, impostor: 128,
    sprayEvents: 512, sprayGrains: 8, sprayScale: 0.5, flakes: 10000, glints: false, bloom: true, ...FULL,
  },
  medium: {
    scale: 0.85, maxPixels: 1920 * 1200, msaa: 4, tiles: 8, cell: 3 / 32, anisotropy: 8,
    grain: 1, auxCell: 4, trackSize: 1536, trackLevels: 3, shadowSize: 1536, contactSize: 512, visCell: 8, treeNear: 28, treeMid: 100, treeFar: 0.6, treeInner: 1e6, impostor: 160,
    sprayEvents: 1024, sprayGrains: 12, sprayScale: 0.5, flakes: 20000, glints: true, bloom: true, ...FULL,
  },
  high: {
    scale: 1, maxPixels: 2560 * 1600, msaa: 4, tiles: 16, cell: 3 / 64, anisotropy: 8,
    grain: 1, auxCell: 4, trackSize: 2048, trackLevels: 3, shadowSize: 2048, contactSize: 640, visCell: 6, treeNear: 40, treeMid: 150, treeFar: 1, treeInner: 1e6, impostor: 192,
    sprayEvents: 2048, sprayGrains: 16, sprayScale: 0.5, flakes: 32000, glints: true, bloom: true, ...FULL,
  },
  ultra: {
    scale: 1, maxPixels: 3840 * 2160, msaa: 4, tiles: 20, cell: 3 / 64, anisotropy: 16,
    grain: 1, auxCell: 4, trackSize: 2048, trackLevels: 3, shadowSize: 3072, contactSize: 1024, visCell: 4, treeNear: 60, treeMid: 220, treeFar: 1, treeInner: 1e6, impostor: 256,
    sprayEvents: 4096, sprayGrains: 16, sprayScale: 1, flakes: 48000, glints: true, bloom: true, ...FULL,
  },
};
