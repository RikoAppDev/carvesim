import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RGFormat,
  NearestMipmapNearestFilter, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, UnsignedByteType,
} from 'three';
import { fetchFile, fetchImage } from '../core/files';
import { letGo, onlyOnCard, PICTURES } from '../core/pictures';
import { unpackMesh } from '../core/mesh-pack';

interface MeshHeader {
  verts: number; tris: number; scale: number; origin: [number, number, number]; ranges: Record<string, [number, number]>;
  position: number; normal: number; uv: number; bones: number; weights: number; zone: number; index: number;
  /** Offset and vertex count of the skirt data: place along the hip chain, share of the right leg. */
  drape?: [number, number];
}
export type MeshName = 'cloth' | 'gear' | 'lens' | 'face' | 'bib' | 'lod1' | 'lod2' | 'lod3';

export interface PartMesh {
  attributes: Record<string, BufferAttribute>;
  index: Uint16Array;
  ranges: Record<string, [number, number]>;
}

export interface CharacterModel {
  meshes: Record<MeshName, PartMesh>;
  zones: Texture;
  normal: Texture;
  weave: Texture;
  face: Texture;
}

export const ATLAS = 2048;

let model: CharacterModel | null = null;
let pending: Promise<CharacterModel> | null = null;

export function getModel(): CharacterModel {
  if (!model) throw new Error('SkierAvatar.load() has not finished');
  return model;
}

export const SKIER_FILES = ['models/skier.bin', 'models/skier-zones.webp', 'models/skier-normal.jpg', 'models/skier-weave.jpg', 'models/skier-face.jpg'] as const;

export function loadModel(): Promise<CharacterModel> {
  pending ??= (async () => {
    const [bin, zones, normal, weave, face] = await Promise.all([
      fetchFile(SKIER_FILES[0]).then(unpackMesh),
      zoneTexture(SKIER_FILES[1]),
      picture(SKIER_FILES[2], false, false),
      picture(SKIER_FILES[3], true, false),
      picture(SKIER_FILES[4], false, true),
    ]);
    model = {
      meshes: parse(bin),
      zones,
      normal,
      weave,
      face,
    };
    return model;
  })().catch((e) => {
    pending = null;
    throw e;
  });
  return pending;
}

/** Unpacks a file with its rows upside down, as the coordinates want it. */
async function unpacked(file: string, share = 1): Promise<ImageBitmap> {
  const options: ImageBitmapOptions = { imageOrientation: 'flipY', premultiplyAlpha: 'none' };
  const img = await fetchImage(file, options);
  if (share === 1) return img;
  const small = await createImageBitmap(img, { resizeWidth: img.width * share, resizeHeight: img.height * share, resizeQuality: 'high', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  img.close();
  return small;
}

async function picture(file: string, repeat: boolean, colour: boolean): Promise<Texture> {
  const load = () => unpacked(file, PICTURES.share) as Promise<unknown> as Promise<HTMLImageElement>;
  const t = new Texture(await load());
  t.flipY = false;
  t.wrapS = t.wrapT = repeat ? RepeatWrapping : ClampToEdgeWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = 8;
  t.colorSpace = colour ? SRGBColorSpace : NoColorSpace;
  return onlyOnCard(t, async () => {
    t.image = await load();
  });
}

/**
 * r = palette index, g = index of the neighbouring panel * 16 + distance to it.
 * Indices cannot be averaged: every mip level takes the most common index of its four parents and the mean of their
 * signed edge distances, so that panel edges stay smooth lines at every level.
 */
async function zoneLevels(file: string): Promise<{ data: Uint8Array<ArrayBuffer>; width: number; height: number }[]> {
  const img = await unpacked(file);
  const n = img.width;
  const c = new OffscreenCanvas(n, n);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  img.close();
  const px = g.getImageData(0, 0, n, n).data;
  const top = new Uint8Array(n * n * 2);
  for (let i = 0; i < n * n; i++) { top[i * 2] = px[i * 4]; top[i * 2 + 1] = px[i * 4 + 1]; }
  const mipmaps = [{ data: top, width: n, height: n }];
  let level = top;
  for (let s = n / 2; s >= 8; s /= 2) {
    const o = new Uint8Array(s * s * 2), w = s * 2, q = [0, 0, 0, 0];
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const i = y * 2 * w + x * 2;
        q[0] = i; q[1] = i + 1; q[2] = i + w; q[3] = i + w + 1;
        const [a, b, d, e] = q.map((k) => level[k * 2]);
        const z = a === b || a === d || a === e ? a : b === d || b === e ? b : d;
        let m = 0;
        for (const k of q) m += ((level[k * 2 + 1] & 15) + 0.5) * (level[k * 2] === z ? 0.25 : -0.25);
        o[(y * s + x) * 2] = z;
        o[(y * s + x) * 2 + 1] = Math.max(0, Math.min(15, Math.floor(m)));
      }
    }
    mipmaps.push({ data: o, width: s, height: s });
    level = o;
  }
  return mipmaps.slice(-Math.log2(PICTURES.share));
}

async function zoneTexture(file: string): Promise<Texture> {
  const t = new DataTexture(null, 1, 1, RGFormat, UnsignedByteType);
  const fill = async () => {
    const levels = await zoneLevels(file);
    t.image = levels[0];
    t.mipmaps = levels as unknown as typeof t.mipmaps;
  };
  await fill();
  t.generateMipmaps = false;
  t.minFilter = NearestMipmapNearestFilter;
  t.magFilter = NearestFilter;
  t.unpackAlignment = 1;
  return onlyOnCard(t, fill);
}

function parse(buf: ArrayBuffer): Record<MeshName, PartMesh> {
  const n = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as { meshes: Record<MeshName, MeshHeader> };
  const at = 4 + n;
  const out = {} as Record<MeshName, PartMesh>;
  for (const [name, m] of Object.entries(head.meshes) as [MeshName, MeshHeader][]) {
    const v = m.verts;
    const qp = new Int16Array(buf, at + m.position, v * 3), qn = new Int8Array(buf, at + m.normal, v * 4);
    const zone = new Uint8Array(buf, at + m.zone, v);
    const pos = new Float32Array(v * 3), nor = new Float32Array(v * 3), aux = new Uint8Array(v * 4);
    for (let i = 0; i < v; i++) {
      const l = 1 / (Math.hypot(qn[i * 4], qn[i * 4 + 1], qn[i * 4 + 2]) || 1);
      for (let k = 0; k < 3; k++) {
        pos[i * 3 + k] = qp[i * 3 + k] * m.scale + m.origin[k];
        nor[i * 3 + k] = qn[i * 4 + k] * l;
      }
      aux[i * 4] = zone[i];
      aux[i * 4 + 1] = qn[i * 4 + 3] & 255;
    }
    if (m.drape) {
      const d = new Uint8Array(buf, at + m.drape[0], m.drape[1] * 2);
      for (let i = 0; i < m.drape[1]; i++) { aux[i * 4 + 2] = d[i * 2]; aux[i * 4 + 3] = d[i * 2 + 1]; }
    }
    out[name] = {
      attributes: {
        position: new BufferAttribute(pos, 3),
        normal: new BufferAttribute(nor, 3),
        uv: new BufferAttribute(new Uint16Array(buf, at + m.uv, v * 2), 2, true),
        skinIndex: new BufferAttribute(new Uint8Array(buf, at + m.bones, v * 4), 4),
        skinWeight: new BufferAttribute(new Uint8Array(buf, at + m.weights, v * 4), 4, true),
        aAux: new BufferAttribute(aux, 4),
      },
      index: new Uint16Array(buf, at + m.index, m.tris * 3),
      ranges: m.ranges,
    };
  }
  return out;
}

const cache = new Map<string, BufferGeometry>();

/** Geometry with only the listed parts; vertex buffers are shared by all users. */
export function partGeometry(name: MeshName, parts?: readonly string[]): BufferGeometry {
  const key = `${name}:${parts?.join() ?? '*'}`;
  let g = cache.get(key);
  if (!g) {
    const m = getModel().meshes[name];
    g = new BufferGeometry();
    for (const [k, a] of Object.entries(m.attributes)) g.setAttribute(k, a);
    if (!parts) g.setIndex(new BufferAttribute(m.index, 1));
    else {
      const idx: number[] = [];
      for (const p of parts) {
        const r = m.ranges[p];
        if (!r) throw new Error(`no part ${p} in ${name}`);
        for (let i = 0; i < r[1]; i++) idx.push(m.index[r[0] + i]);
      }
      g.setIndex(new BufferAttribute(Uint16Array.from(idx), 1));
    }
    cache.set(key, letGo(g));
  }
  return g;
}
