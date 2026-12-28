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
  /** Spray: emission events kept alive and sprites per event. */
  sprayEvents: number;
  sprayGrains: number;
  sprayScale: number;
  flakes: number;
  glints: boolean;
  bloom: boolean;
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  low: {
    scale: 0.7, maxPixels: 1280 * 800, msaa: 2, tiles: 4, cell: 3 / 32, anisotropy: 4,
    trackSize: 1024, trackLevels: 2, shadowSize: 1024, contactSize: 384, visCell: 12, treeNear: 18, treeMid: 60, treeFar: 0.45, impostor: 128,
    sprayEvents: 512, sprayGrains: 8, sprayScale: 0.5, flakes: 10000, glints: false, bloom: true,
  },
  medium: {
    scale: 0.85, maxPixels: 1920 * 1200, msaa: 4, tiles: 8, cell: 3 / 32, anisotropy: 8,
    trackSize: 1536, trackLevels: 3, shadowSize: 1536, contactSize: 512, visCell: 8, treeNear: 28, treeMid: 100, treeFar: 0.6, impostor: 160,
    sprayEvents: 1024, sprayGrains: 12, sprayScale: 0.5, flakes: 20000, glints: true, bloom: true,
  },
  high: {
    scale: 1, maxPixels: 2560 * 1600, msaa: 4, tiles: 16, cell: 3 / 64, anisotropy: 8,
    trackSize: 2048, trackLevels: 3, shadowSize: 2048, contactSize: 640, visCell: 6, treeNear: 40, treeMid: 150, treeFar: 1, impostor: 192,
    sprayEvents: 2048, sprayGrains: 16, sprayScale: 0.5, flakes: 32000, glints: true, bloom: true,
  },
  ultra: {
    scale: 1, maxPixels: 3840 * 2160, msaa: 4, tiles: 20, cell: 3 / 64, anisotropy: 16,
    trackSize: 2048, trackLevels: 3, shadowSize: 3072, contactSize: 1024, visCell: 4, treeNear: 60, treeMid: 220, treeFar: 1, impostor: 256,
    sprayEvents: 4096, sprayGrains: 16, sprayScale: 1, flakes: 48000, glints: true, bloom: true,
  },
};
