/**
 * Rearranges public/models/skier.bin so that gzip finds more in it: every component of every attribute becomes the
 * difference to the vertex before, sorted into byte planes. Undone without any loss after the download.
 */

interface Section {
  at: number;
  count: number;
  /** Components per element and bytes per component. */
  stride: number;
  size: 1 | 2;
}

function sections(head: Uint8Array): Section[] {
  const { meshes } = JSON.parse(new TextDecoder().decode(head)) as { meshes: Record<string, Record<string, number> & { drape?: [number, number] }> };
  const out: Section[] = [];
  for (const m of Object.values(meshes)) {
    const v = m.verts;
    out.push(
      { at: m.position, count: v, stride: 3, size: 2 },
      { at: m.normal, count: v, stride: 4, size: 1 },
      { at: m.uv, count: v, stride: 2, size: 2 },
      { at: m.bones, count: v, stride: 4, size: 1 },
      { at: m.weights, count: v, stride: 4, size: 1 },
      { at: m.zone, count: v, stride: 1, size: 1 },
      { at: m.index, count: m.tris * 3, stride: 1, size: 2 },
    );
    if (m.drape) out.push({ at: m.drape[0], count: m.drape[1], stride: 2, size: 1 });
  }
  return out;
}

function convert(from: Uint8Array, to: Uint8Array, head: number, packs: boolean): void {
  let o = head;
  for (const { at, count, stride, size } of sections(from.subarray(4, head))) {
    const base = head + at;
    for (let k = 0; k < stride; k++, o += count * size) {
      let last = 0;
      for (let i = 0; i < count; i++) {
        const a = base + (i * stride + k) * size;
        const lo = o + i;
        const hi = lo + count;
        if (packs) {
          const v = size === 2 ? from[a] | (from[a + 1] << 8) : from[a];
          const d = size === 2 ? ((v - last) << 16) >> 16 : ((v - last) << 24) >> 24;
          const z = (d << 1) ^ (d >> 31);
          to[lo] = z;
          if (size === 2) to[hi] = z >> 8;
          last = v;
        } else {
          const z = size === 2 ? from[lo] | (from[hi] << 8) : from[lo];
          last = (last + ((z >>> 1) ^ -(z & 1))) & (size === 2 ? 0xffff : 0xff);
          to[a] = last;
          if (size === 2) to[a + 1] = last >> 8;
        }
      }
    }
  }
}

const headOf = (b: Uint8Array) => 4 + new DataView(b.buffer, b.byteOffset).getUint32(0, true);

function turn(b: Uint8Array, length: number, packs: boolean): Uint8Array<ArrayBuffer> {
  const head = headOf(b);
  const out = new Uint8Array(length);
  out.set(b.subarray(0, head));
  convert(b, out, head, packs);
  return out;
}

const used = (b: Uint8Array): number => {
  const head = headOf(b);
  return head + sections(b.subarray(4, head)).reduce((n, s) => n + s.count * s.stride * s.size, 0);
};

/** Contents to be compressed with gzip. */
export const packMesh = (raw: Uint8Array): Uint8Array => turn(raw, used(raw), true);

/** Takes the file as it is in public/ or as the build has packed it. */
export async function unpackMesh(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  const packed = new Uint8Array(await new Response(stream).arrayBuffer());
  const head = headOf(packed);
  const end = sections(packed.subarray(4, head)).reduce((n, s) => Math.max(n, s.at + s.count * s.stride * s.size), 0);
  return turn(packed, head + end, false).buffer;
}
