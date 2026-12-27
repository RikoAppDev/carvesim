import { buildTree, TREES } from './tree-mesh';

const LARCH = TREES.length - 1;
/** Bands of the outline: from the snow to half of the height. */
const BANDS = 48;
const REACH = 0.5;

function hash(i: number): number {
  let h = Math.imul(i ^ 0x5bd1e995, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

/** Smallest height at which a tree is drawn, m. */
export const treeHeight = (h: number) => Math.max(1.5, h);

/** Look of tree `i` of a resort: hash for yaw, tint and width. */
export const treeSeed = (seed: number, i: number) => hash((Math.floor(seed * 65535) >>> 0) + i * 7919);

/** Shape of a tree; larch grows in patches and gains ground towards the tree line. */
export function treeVariant(a: number, x: number, z: number, h: number, altitude: number): number {
  const patch = Math.sin(x * 0.0091 + 1.7) * Math.sin(z * 0.0077 - 0.6) + Math.sin(x * 0.031 + z * 0.023) * 0.35;
  const larch = 0.05 + 0.25 * Math.max(0, patch) * Math.min(1, Math.max(0.15, (altitude - 1100) / 700));
  const pick = (a & 1023) / 1023;
  let v = h < 9 ? 0 : pick < 0.36 ? 1 : pick < 0.72 ? 2 : 3;
  if (h > 21 && v === 1) v = 2;
  if (h > 6 && ((a >>> 10) & 1023) / 1023 < larch) v = LARCH;
  return v;
}

/** Width of a tree against its height, as the vertex shader stretches it. */
export const treeWidth = (a: number) => 0.82 + (0.36 * ((a >>> 13) & 63)) / 63;

/** Radius of the boughs over the height, measured on the meshes that are drawn; reference size of each shape. */
const outlines: Float32Array[] = [];

function outline(v: number): Float32Array {
  if (outlines[v]) return outlines[v];
  const s = TREES[v];
  const g = buildTree(s, 0);
  const p = g.getAttribute('position');
  const kind = g.getAttribute('aKind');
  const found: number[][] = Array.from({ length: BANDS }, () => []);
  for (let i = 0; i < p.count; i++) {
    const b = Math.floor((p.getY(i) / s.size / REACH) * BANDS);
    if (kind.getY(i) > 0.1 && b >= 0 && b < BANDS) found[b].push(Math.hypot(p.getX(i), p.getZ(i)));
  }
  const out = new Float32Array(BANDS);
  for (let b = 0; b < BANDS; b++) {
    const l = found[b].sort((x, y) => x - y);
    out[b] = l.length > 6 ? l[Math.floor(l.length * 0.92)] : 0;
  }
  g.dispose();
  return (outlines[v] = out);
}

/** Radius of the boughs between two heights over the snow, m; 0 where a tree has none so low. */
export function boughs(v: number, h: number, width: number, from: number, to: number): number {
  const s = h / TREES[v].size;
  const o = outline(v);
  let r = 0;
  const a = Math.max(0, Math.floor((from / h / REACH) * BANDS));
  const b = Math.min(BANDS - 1, Math.floor((to / h / REACH) * BANDS));
  for (let k = a; k <= b; k++) r = Math.max(r, o[k]);
  return r * s * width;
}

/** Radius of the trunk at a height over the snow, m, as `trunk` in tree-mesh.ts tapers it. */
export function trunkRadius(v: number, h: number, width: number, y: number): number {
  const H = TREES[v].size;
  const s = h / H;
  const t = Math.min(1, (y / s + 0.9) / (H * 0.97 + 0.9));
  return ((0.0075 * H + 0.03) * (1 - t) ** 0.8 + 0.008) * s * width;
}
