import { BufferAttribute, BufferGeometry, CanvasTexture, SRGBColorSpace } from 'three';
import { Z, outfitOf, suitOf } from './outfits';
import { B, SKI_BONES, SKI_S } from './solver';
import type { PoseSolver } from './solver';

export interface SkiShape {
  length: number;
  /** Width under the boot and sidecut radius, m. */
  waist: number;
  radius: number;
  /** Rise of the tip and tail above the flat base, m. */
  tip: number;
  tail: number;
}

/** Dimensions of real ski classes by length; race skis are narrow, long recreational ones wide. */
export function shapeFor(length: number, race: boolean): SkiShape {
  if (race) {
    if (length < 1.75) return { length, waist: 0.067, radius: 13, tip: 0.062, tail: 0.012 };
    return { length, waist: length > 2.05 ? 0.069 : 0.066, radius: length > 2.05 ? 50 : 30, tip: 0.058, tail: 0.008 };
  }
  if (length < 1.685) return { length, waist: 0.068, radius: 13, tip: 0.062, tail: 0.018 };
  if (length > 1.81 && length < 1.88) return { length, waist: 0.108, radius: 20, tip: 0.080, tail: 0.040 };
  if (length >= 1.88) return { length, waist: 0.067, radius: 32, tip: 0.058, tail: 0.010 };
  return { length, waist: 0.077, radius: 15.5, tip: 0.068, tail: 0.022 };
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Half width at station z (metres in front of the boot centre). */
export function halfWidth(s: SkiShape, z: number): number {
  const h = s.length / 2;
  const nose = 0.125, heel = 0.05;
  const zc = Math.min(Math.max(z, -(h - heel)), h - nose);
  let w = s.waist / 2 + (zc * zc) / (2 * s.radius);
  if (zc < 0) w -= 0.004 * smooth(0.2, 1, -zc / h);
  if (z > h - nose) {
    const t = (z - (h - nose)) / nose;
    w *= Math.pow(Math.max(0, 1 - Math.pow(t, 2.3)), 0.5);
  } else if (z < -(h - heel)) {
    const t = (-(h - heel) - z) / heel;
    w *= Math.pow(Math.max(0, 1 - 0.42 * Math.pow(t, 3)), 0.5);
  }
  return Math.max(w, 0.0015);
}

export function rise(s: SkiShape, z: number): number {
  const h = s.length / 2;
  const a = Math.max(0, (z - h * 0.80) / (h * 0.20)), b = Math.max(0, (-z - h * 0.86) / (h * 0.14));
  return s.tip * Math.pow(a, 1.9) + s.tail * Math.pow(b, 1.8);
}

const thickness = (s: SkiShape, z: number): number => {
  const t = Math.abs(z) / (s.length / 2);
  return 0.0195 - 0.0135 * smooth(0.18, 0.92, t) - 0.0012 * smooth(0.92, 1, t);
};

/**
 * Both skis in bind space. Section: base with steel edges flush at its rims, slanted sidewall, bevelled top sheet.
 * The top is mapped to the upper half of the texture for the left ski and the lower half for the right one.
 */
export function skiGeometry(shape: SkiShape, bind: PoseSolver): BufferGeometry {
  const h = shape.length / 2;
  const st: number[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) st.push(-h + 0.05 + (2 * h - 0.175) * (i / n));
  for (let i = 1; i <= 4; i++) st.unshift(-h + 0.05 * Math.cos((i / 4) * Math.PI * 0.5));
  for (let i = 1; i <= 12; i++) st.push(h - 0.125 + 0.125 * Math.sin((i / 12) * Math.PI * 0.5));
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], aux: number[] = [], idx: number[] = [], si: number[] = [], sw: number[] = [];
  // strips across the section: [offset inwards from the edge, height fraction] pairs, normal, zone
  const E = 0.0021;
  for (let side = 0; side < 2; side++) {
    const k = bind.skis[side], m = k.B;
    const strips: { z: number; pts: (w: number, t: number) => [number, number][] }[] = [
      { z: Z.skiBase, pts: (w) => [[w - E, 0], [0, 0], [-(w - E), 0]] },
      { z: Z.steel, pts: (w) => [[w, 0], [Math.max(w - E, 0), 0]] },
      { z: Z.steel, pts: (w) => [[Math.min(-(w - E), 0), 0], [-w, 0]] },
      { z: Z.steel, pts: (w) => [[w, E], [w, 0]] },
      { z: Z.steel, pts: (w) => [[-w, 0], [-w, E]] },
      { z: Z.sidewall, pts: (w, t) => [[Math.max(w - 0.0035, w * 0.5), t - 0.0022], [w - 0.0002, E]] },
      { z: Z.sidewall, pts: (w, t) => [[-(w - 0.0002), E], [-Math.max(w - 0.0035, w * 0.5), t - 0.0022]] },
      { z: Z.skiTop, pts: (w, t) => {
        const a = Math.max(w - 0.0035, w * 0.5), b = Math.max(w - 0.0075, w * 0.35);
        return [[-a, t - 0.0022], [-b, t - 0.0002], [0, t], [b, t - 0.0002], [a, t - 0.0022]];
      } },
    ];
    for (const s of strips) {
      const o = pos.length / 3;
      const cols = s.pts(0.05, 0.02).length;
      for (let i = 0; i < st.length; i++) {
        const z = st[i], w = halfWidth(shape, z), t = thickness(shape, z), y0 = rise(shape, z);
        const e = 0.004, slope = (rise(shape, Math.min(h, z + e)) - rise(shape, Math.max(-h, z - e))) / (Math.min(h, z + e) - Math.max(-h, z - e));
        const row = s.pts(w, t);
        for (let j = 0; j < cols; j++) {
          const x = row[j][0], y = y0 + row[j][1];
          // section normal from the neighbours, tilted by the slope of the tip
          const p = row[Math.max(0, j - 1)], q = row[Math.min(cols - 1, j + 1)];
          let nx = -(q[1] - p[1]), ny = q[0] - p[0];
          const l = Math.hypot(nx, ny) || 1;
          nx /= l; ny /= l;
          const nz = ny * slope, c = 1 / Math.hypot(nx, ny, nz);
          for (let a = 0; a < 3; a++) {
            pos.push(k.pos[a] + m[a] * x + m[3 + a] * y - m[6 + a] * z);
            nor.push((m[a] * nx + m[3 + a] * ny + m[6 + a] * nz) * c);
          }
          const u = 0.5 + x / 0.16;
          uv.push((u + side) / 2, (z + h) / (2 * h));
          aux.push(s.z, 255, 0, 0);
          let b = 0;
          while (b < SKI_BONES - 2 && z / h > SKI_S[b + 1]) b++;
          const f = Math.min(1, Math.max(0, (z / h - SKI_S[b]) / (SKI_S[b + 1] - SKI_S[b])));
          const b0 = B.ski0 + side * 11 + b, w1 = Math.round(f * 255);
          si.push(b0, b0 + 1, 0, 0);
          sw.push(255 - w1, w1, 0, 0);
        }
      }
      for (let i = 0; i + 1 < st.length; i++) {
        for (let j = 0; j + 1 < cols; j++) {
          const a = o + i * cols + j, b = a + 1, c = a + cols, d = c + 1;
          idx.push(a, b, c, b, d, c);
        }
      }
    }
    // flat tail: closes the open end of the section
    const w = halfWidth(shape, -h), t = thickness(shape, -h), y0 = rise(shape, -h), o = pos.length / 3;
    for (const [x, y] of [[w, 0], [-w, 0], [w * 0.9, t], [-w * 0.9, t]]) {
      for (let a = 0; a < 3; a++) {
        pos.push(k.pos[a] + m[a] * x + m[3 + a] * (y0 + y) + m[6 + a] * h);
        nor.push(m[6 + a]);
      }
      uv.push(0, 0);
      aux.push(Z.steel, 255, 0, 0);
      si.push(B.ski0 + side * 11, 0, 0, 0);
      sw.push(255, 0, 0, 0);
    }
    idx.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aAux', new BufferAttribute(new Uint8Array(aux), 4));
  g.setAttribute('skinIndex', new BufferAttribute(new Uint8Array(si), 4));
  g.setAttribute('skinWeight', new BufferAttribute(new Uint8Array(sw), 4, true));
  g.setIndex(idx);
  orient(g);
  return g;
}

/** Flips triangles whose winding disagrees with the vertex normals. */
function orient(g: BufferGeometry): void {
  const i = g.index!.array as Uint16Array | Uint32Array, p = g.attributes.position.array, n = g.attributes.normal.array;
  for (let t = 0; t < i.length; t += 3) {
    const a = i[t] * 3, b = i[t + 1] * 3, c = i[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const d = (uy * vz - uz * vy) * (n[a] + n[b] + n[c]) + (uz * vx - ux * vz) * (n[a + 1] + n[b + 1] + n[c + 1])
      + (ux * vy - uy * vx) * (n[a + 2] + n[b + 2] + n[c + 2]);
    if (d < 0) {
      const q = i[t + 1];
      i[t + 1] = i[t + 2];
      i[t + 2] = q;
    }
  }
}

/** Invented mark: two offset peaks over a bar. */
export function mark(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  const peak = (cx: number, top: number, w: number, t: number) => {
    g.beginPath();
    g.moveTo(cx - w, s * 0.18);
    g.lineTo(cx, top);
    g.lineTo(cx + w, s * 0.18);
    g.lineTo(cx + w - t, s * 0.18);
    g.lineTo(cx, top + t * 1.35);
    g.lineTo(cx - w + t, s * 0.18);
    g.fill();
  };
  g.save();
  g.translate(x, y);
  peak(-s * 0.16, -s * 0.42, s * 0.44, s * 0.18);
  peak(s * 0.26, -s * 0.2, s * 0.28, s * 0.16);
  g.fillRect(-s * 0.57, s * 0.27, s * 1.2, s * 0.1);
  g.restore();
}

/** Top sheet of the pair: one graphic that runs across both skis. Canvas: x across (left ski, right ski), y tip at 0. */
export function topSheet(outfit: number, race: boolean, shape: SkiShape): CanvasTexture {
  const W = 512, H = 2048;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const o = outfitOf(outfit), s = suitOf(outfit);
  const [a, b, d] = race ? [s.body, s.yoke, s.stripe] : o.ski;
  g.fillStyle = a;
  g.fillRect(0, 0, W, H);
  // fine brushed grain below the lacquer
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},${0.012 + 0.02 * ((i * 37) % 10) / 10})`;
    g.fillRect((i * 97.3) % W, (i * 311.7) % H, 1, 60 + ((i * 53) % 260));
  }
  const kind = race ? 'split' : o.graphic;
  const poly = (col: string, p: number[]) => {
    g.fillStyle = col;
    g.beginPath();
    for (let i = 0; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
    g.fill();
  };
  if (kind === 'peaks') {
    poly(b, [0, 640, 90, 500, 170, 580, 270, 380, 350, 500, 430, 430, W, 560, W, 0, 0, 0]);
    poly(d, [0, 700, 90, 560, 170, 640, 270, 440, 350, 560, 430, 490, W, 620, W, 600, 430, 470, 350, 540, 270, 420, 170, 620, 90, 540, 0, 680]);
    poly(b, [0, H, 0, 1720, 130, 1640, 260, 1760, 390, 1610, W, 1700, W, H]);
  } else if (kind === 'split') {
    for (const x of [0, 256]) {
      const m = x ? -1 : 1, e = x ? W : 0;
      poly(b, [e, 0, e + m * 150, 0, e + m * 150, 620, e + m * 60, 860, e, 900]);
      poly(d, [e + m * 150, 0, e + m * 166, 0, e + m * 166, 626, e + m * 70, 884, e, 926, e, 900, e + m * 60, 860, e + m * 150, 620]);
      poly(b, [e, 1500, e + m * 130, 1640, e + m * 130, H, e, H]);
      poly(d, [e, 1470, e + m * 146, 1632, e + m * 146, H, e + m * 130, H, e + m * 130, 1640, e, 1500]);
    }
  } else if (kind === 'bands') {
    for (let i = 0; i < 9; i++) {
      const y = 150 + i * 62;
      poly(i % 3 === 2 ? d : b, [0, y + 90, W, y - 90, W, y - 90 + 40 - i * 3.4, 0, y + 90 + 40 - i * 3.4]);
    }
    poly(b, [0, 1740, W, 1600, W, H, 0, H]);
    poly(d, [0, 1716, W, 1576, W, 1588, 0, 1728]);
  } else {
    const f = g.createLinearGradient(0, 0, 0, 900);
    f.addColorStop(0, b);
    f.addColorStop(0.35, b);
    f.addColorStop(1, a);
    g.fillStyle = f;
    g.fillRect(0, 0, W, 900);
    for (let i = 0; i < 26; i++) {
      g.fillStyle = d;
      g.globalAlpha = 0.5 * (1 - i / 26);
      g.fillRect(0, 60 + i * 30, W, 7 - i * 0.25);
    }
    g.globalAlpha = 1;
    g.fillStyle = b;
    g.fillRect(0, 1780, W, H - 1780);
  }
  const light = (hex: string) => parseInt(hex.slice(1, 3), 16) * 0.3 + parseInt(hex.slice(3, 5), 16) * 0.59 + parseInt(hex.slice(5, 7), 16) * 0.11 > 120;
  const ink = light(a) ? '#17191c' : '#f1f0ea';
  g.fillStyle = kind === 'peaks' || kind === 'fade' ? (light(b) ? '#17191c' : '#f1f0ea') : ink;
  for (const x of [128, 384]) mark(g, x, 330, 74);
  g.fillStyle = ink;
  g.font = '700 34px "Helvetica Neue", Arial, sans-serif';
  for (const x of [128, 384]) {
    g.save();
    g.translate(x + 12, 1400);
    g.rotate(-Math.PI / 2);
    g.textAlign = 'center';
    g.fillText(`${Math.round(shape.length * 100)}`, 0, 0);
    g.font = '500 17px "Helvetica Neue", Arial, sans-serif';
    g.fillText(`${Math.round(halfWidth(shape, shape.length / 2 - 0.125) * 2000)}-${Math.round(shape.waist * 1000)}-${Math.round(halfWidth(shape, -shape.length / 2 + 0.05) * 2000)}  R${shape.radius}`, 0, 26);
    g.font = '700 34px "Helvetica Neue", Arial, sans-serif';
    g.restore();
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Start bib: front on the left half, back on the right half. */
export function bibSheet(outfit: number, number: number): CanvasTexture {
  const W = 1024, H = 512, s = suitOf(outfit);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = s.bib;
  g.fillRect(0, 0, W, H);
  for (const x of [0, 512]) {
    g.fillStyle = s.ink;
    g.fillRect(x, 0, 512, 26);
    g.fillRect(x, 452, 512, 60);
    g.fillStyle = s.bib;
    mark(g, x + 256, 484, 38);
    g.fillStyle = s.ink;
    g.font = '800 250px "Helvetica Neue", Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(`${number}`, x + 256, 262, 330);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
