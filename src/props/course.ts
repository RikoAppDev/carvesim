import {
  BufferGeometry, CanvasTexture, DoubleSide, LinearMipmapLinearFilter, Material, Matrix4, Mesh, MeshStandardMaterial,
  Object3D, RepeatWrapping, SRGBColorSpace,
} from 'three';
import { letGo } from '../core/pictures';
import type { V3 } from '../core/types';
import { paintedLane, smoothLine, type CourseSetup } from '../game/gates';
import type { Slope } from '../game/ground';
import type { Envelope } from '../lifts/envelope';
import { COUNTDOWN } from '../game/race';
import { Bodies } from './bodies';
import { Geo, MATS, type Mat } from './kit/geo';
import { hook, type Patch, thinInSight } from './kit/material';
import { Lods, Pool, type View } from './kit/pool';
import { fitText, SignSheet } from './kit/signs';
import { fill, FINE, NetRun, Nets, ribbon, type Ribbon } from './nets';
import { random } from './plan';

const RED = [0.74, 0.014, 0.018] as const;
const BLUE = [0.01, 0.11, 0.8] as const;
/** Invented sponsors. */
const BRANDS: [string, string, string][] = [
  ['FIRNLINE', '#0b3a75', '#ffffff'],
  ['BERGLAUT', '#c8102e', '#ffffff'],
  ['KARVO SKI', '#f5c400', '#14181c'],
  ['NEVORA', '#ffffff', '#0b3a75'],
  ['HOLZWERK 77', '#1b5e3a', '#ffffff'],
  ['ALTIVIA', '#14181c', '#ffffff'],
];

/** Panel of the direction gates, 0.75 m wide and 0.5 m high, 1 m above the snow. */
const PANEL_W = 0.75;
const PANEL_H = 0.5;
const PANEL_Y = 1.05;

const TINT: Mat = { ...MATS.paint, snow: 0 };
/** Foot of the masts behind a high net and distance between rows of low nets, m. */
const MAST_BACK = 1.6;
const ROW_GAP = 2.2;
/** Roofs and beams lower than this over the snow can be run into, m. */
const HEAD = 2.1;

function gatePole(detail: boolean): Geo {
  const g = new Geo(200);
  const n = detail ? 9 : 3;
  g.use(TINT).cyl([0, 0.06, 0], [0, 1.8, 0], 0.0145, 0.0145, n, detail);
  if (detail) {
    // Spring hinge at the snow surface.
    g.use(MATS.black).cyl([0, -0.12, 0], [0, 0.07, 0], 0.021, 0.019, 9);
    g.use({ ...TINT, color: 0xb9b9b9 }).cyl([0, 1.79, 0], [0, 1.815, 0], 0.0165, 0.0165, 9);
  }
  return g;
}

function gatePanel(): Geo {
  const g = new Geo(300);
  g.use({ ...MATS.plaster, color: 0xffffff, snow: 0, tint: true, scale: 0.35 });
  const y0 = PANEL_Y;
  const n = 6;
  // Cloth stretched between two poles: slightly hollow, both faces.
  for (const s of [1, -1]) {
    const at = (u: number, v: number): [number, number, number] => [
      (u - 0.5) * PANEL_W * s, y0 + v * PANEL_H, s * 0.004 + 0.035 * Math.sin(u * Math.PI) * (0.6 + 0.4 * Math.sin(v * Math.PI)) * 1,
    ];
    g.sheet(n, 3, (u, v) => at(u, v));
  }
  g.use({ ...TINT, color: 0xf2f2f2 });
  for (const s of [-1, 1]) for (const v of [0.06, 0.94]) g.cyl([(s * PANEL_W) / 2, y0 + v * PANEL_H - 0.03, 0], [(s * PANEL_W) / 2, y0 + v * PANEL_H + 0.03, 0], 0.021, 0.021, 7, false);
  return g;
}

/** Standing person in winter clothes, 1.78 m; faces -Z. `cheer` lifts the arms. */
function spectator(detail: boolean, cheer: boolean): Geo {
  const g = new Geo(900);
  const n = detail ? 12 : 6;
  const cloth: Mat = { ...MATS.plaster, color: 0xffffff, snow: 0, tint: true, scale: 0.4 };
  const trousers: Mat = { ...MATS.cushion, color: 0xffffff, snow: 0, style: 201 };
  const hat: Mat = { ...MATS.cushion, color: 0xffffff, snow: 0, style: 202 };
  const skin: Mat = { ...MATS.cushion, color: 0xc48f72, snow: 0 };
  const boot: Mat = { ...MATS.black, color: 0x1a1a1c };
  for (const s of [-1, 1]) {
    // One knee is relaxed, feet slightly apart and turned out.
    const k = s > 0 ? -0.05 : 0;
    g.use(trousers).tube([[s * 0.13, 0.1, 0.02 + k], [s * 0.115, 0.48, -0.02 + k], [s * 0.095, 0.9, 0]], detail ? 0.082 : 0.09, detail ? 9 : 5, false);
    if (detail) {
      g.use(boot).push().move(s * 0.14, 0, k).ry(-s * 0.22);
      g.box(0, 0.09, 0.0, 0.12, 0.2, 0.15, 0.03).box(0, 0.05, -0.09, 0.115, 0.1, 0.22, 0.035);
      g.pop();
    }
  }
  // Quilted jacket: ribs, hem and collar.
  g.use(cloth).push().scale(1.2, 1, 0.84);
  const body: [number, number][] = [[0.14, 0.76], [0.168, 0.77]];
  const ribs = detail ? 6 : 2;
  for (let i = 0; i < ribs; i++) {
    const y = 0.79 + (i / ribs) * 0.58;
    const h = 0.58 / ribs;
    const w = 0.168 - 0.014 * Math.sin((i / ribs) * Math.PI) + (i / ribs) * 0.018;
    body.push([w - 0.004, y], [w + 0.006, y + h * 0.5], [w - 0.004, y + h]);
  }
  body.push([0.16, 1.415], [0.112, 1.465], [0.078, 1.49]);
  g.lathe(body, n).pop();
  g.push().move(0, 0, 0.012).lathe([[0.085, 1.45], [0.09, 1.5], [0.082, 1.555], [0.06, 1.56]], n).pop();
  const seg = detail ? 8 : 4;
  for (const s of [-1, 1]) {
    const up = cheer && (detail || s > 0);
    const path: [number, number, number][] = up
      ? [[s * 0.21, 1.4, 0], [s * 0.36, 1.5, -0.08], [s * 0.33, 1.8, -0.14]]
      : [[s * 0.21, 1.41, 0], [s * 0.285, 1.16, 0.03], [s * 0.2, 0.98, -0.14]];
    g.use(cloth).tube(path, 0.058, seg);
    const e = path[2];
    if (detail) g.use(boot).push().move(e[0], e[1] + (up ? 0.05 : 0), e[2] - (up ? 0.01 : 0.03)).lathe([[0.001, -0.06], [0.045, -0.04], [0.05, 0.02], [0.03, 0.07], [0.001, 0.085]], 8).pop();
  }
  g.push().move(0, 1.635, -0.012).scale(0.86, 1, 1);
  g.use(skin).lathe([[0.045, -0.125], [0.068, -0.1], [0.088, -0.045], [0.095, 0.02], [0.09, 0.06]], n);
  g.use(hat).lathe([[0.1, 0.02], [0.106, 0.045], [0.104, 0.075], [0.096, 0.1], [0.07, 0.137], [0.03, 0.155], [0.001, 0.158]], n);
  if (detail) {
    g.use(skin).box(0, -0.012, -0.095, 0.026, 0.045, 0.03, 0.008);
    // Sunglasses or goggles.
    g.use({ ...MATS.glass, color: 0x0b0d10 }).box(0, 0.012, -0.082, 0.15, 0.04, 0.03, 0.012);
    g.use(hat).push().move(0, 0.175, 0).lathe([[0.001, -0.03], [0.03, 0], [0.001, 0.03]], 7).pop();
  }
  g.pop();
  return g;
}

/** Diamond netting as a repeating texture, 0.5 m per tile. */
function netTexture(): CanvasTexture {
  const S = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d')!;
  const im = c.createImageData(S, S);
  const k = 6;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = ((x + y) / S) * k;
      const v = ((x - y) / S) * k;
      const d = Math.min(Math.abs(u - Math.round(u)), Math.abs(v - Math.round(v)));
      const knot = Math.hypot(u - Math.round(u), v - Math.round(v));
      const a = Math.max(0, Math.min(1, (0.11 - d) / 0.05 + 0.5), Math.min(1, (0.19 - knot) / 0.05 + 0.5));
      const o = (y * S + x) * 4;
      im.data[o] = im.data[o + 1] = im.data[o + 2] = 200 + 55 * Math.max(0, 1 - d * 9);
      im.data[o + 3] = a * 255;
    }
  c.putImageData(im, 0, 0);
  const t = new CanvasTexture(cv);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.anisotropy = 8;
  return letGo(t);
}

interface Gate {
  /** Foot of each pole and panel: x, y, z; pool offsets. */
  poles: { o: number; x: number; y: number; z: number }[];
  panels: { o: number; x: number; y: number; z: number; yaw: number }[];
  /** Axis of the bend, in plan. */
  ax: number;
  az: number;
  angle: number;
  speed: number;
  /** Which of the two sides was hit: only the inner one moves. */
  inner: number;
  live: boolean;
}

export class Course {
  readonly root = new Object3D();
  private readonly pole: Pool;
  private readonly panel: Pool;
  private readonly crowd: Pool[];
  private readonly lods: Lods[] = [];
  private readonly solid: Mesh;
  private readonly netMesh: Mesh;
  /** Safety nets and fences of the course that is shown. */
  readonly nets: Nets;
  private readonly dye: Mesh;
  private readonly banners: Mesh;
  private readonly signs: SignSheet;
  /** Everything solid of the course as it is drawn, without gates and nets. */
  bodies = new Bodies();
  private gates: Gate[] = [];
  private wand: { o: number; x: number; y: number; z: number; yaw: number; t: number } | null = null;
  private hard: Solid = () => false;
  private setup: CourseSetup | null = null;
  private readonly m = new Matrix4();
  private readonly q = new Matrix4();
  private time = 0;
  /** First vertex of the clock in the start house, -1 without one, and the second it shows. */
  private clockAt = -1;
  private clockShows = 0;

  constructor(parent: Object3D, kit: Material, patch: Patch | undefined, private readonly terrain: Slope, quality: number, private readonly blocked: (x: number, z: number) => boolean, private readonly envelope?: Envelope) {
    this.root.name = 'course';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);
    const lods = (name: string, levels: { g: Geo; to: number; cap: number; cast?: boolean }[]) => {
      const l = new Lods(this.root, kit, levels.map((v) => ({ geometry: v.g.build(), to: v.to, cap: v.cap, cast: v.cast })), name);
      this.lods.push(l);
      return new Pool(l);
    };
    this.pole = lods('gate-pole', [{ g: gatePole(true), to: 70, cap: 500 }, { g: gatePole(false), to: 800, cap: 2400, cast: false }]);
    this.panel = lods('gate-panel', [{ g: gatePanel(), to: 1100, cap: 260 }]);
    this.crowd = [false, true].map((cheer) =>
      lods(cheer ? 'fans' : 'spectators', [{ g: spectator(true, cheer), to: 45, cap: 180 }, { g: spectator(false, cheer), to: 420, cap: Math.round(300 * quality), cast: false }]));

    const net = new MeshStandardMaterial({ map: netTexture(), vertexColors: true, transparent: true, side: DoubleSide, forceSinglePass: true, roughness: 0.75, depthWrite: false });
    net.name = 'net';
    patch?.(net);
    thinInSight(net);
    this.netMesh = this.mesh(net, 'nets', false);
    const dye = new MeshStandardMaterial({ color: 0xffffff, vertexColors: true, transparent: true, depthWrite: false, roughness: 0.85 });
    dye.name = 'dye';
    hook(dye, 'kit-dye', (s) => {
      // Lifted towards the camera, so that the line stays on the snow at every distance.
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vDye;')
        .replace('#include <project_vertex>', `vec4 mvPosition = modelViewMatrix*vec4(transformed,1.0);
           vDye = vec3(uv, 0.0);
           mvPosition.xyz *= 1.0-0.0035-0.02/max(1.0,length(mvPosition.xyz));
           gl_Position = projectionMatrix*mvPosition;`);
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
           varying vec3 vDye;
           float dh(vec2 p){ p = fract(p*vec2(0.1031,0.1030)); p += dot(p,p.yx+33.33); return fract((p.x+p.y)*p.x); }
           float dn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
             return mix(mix(dh(i),dh(i+vec2(1,0)),f.x),mix(dh(i+vec2(0,1)),dh(i+vec2(1,1)),f.x),f.y); }`)
        .replace('#include <map_fragment>', `{
           // Sprayed by hand: soft edges, uneven pressure, droplets beside the line.
           float a = abs(vDye.x);
           float n = dn(vDye.yy*vec2(1.3,1.7)+3.0)*0.6 + dn(vec2(vDye.x*5.0,vDye.y*9.0))*0.4;
           float body = smoothstep(1.0,0.35,a+0.45*(n-0.5));
           float drops = step(0.86,dn(vec2(vDye.x*9.0,vDye.y*26.0)))*smoothstep(1.0,0.8,a);
           diffuseColor.a = clamp(body*(0.45+0.5*n)+0.35*drops,0.0,0.86);
         }`);
    }, patch);
    this.dye = this.mesh(dye, 'dye-lines', false);
    this.dye.renderOrder = -1;
    this.solid = this.mesh(kit, 'course-structures', true);
    this.solid.geometry = emptySolid();
    this.signs = new SignSheet(1024, 1024, true);
    BRANDS.forEach((b, i) => this.brand(i, b));
    const sm = this.signs.material(patch);
    thinInSight(sm);
    sm.side = DoubleSide;
    this.banners = this.mesh(sm, 'course-banners', false);
    this.nets = new Nets(this.netMesh, this.banners, this.pole, terrain);
    for (const m of [this.netMesh, this.dye, this.banners]) fill(m, ribbon());
    this.show(null);
  }

  /** True where something `r` thick and `up` metres high between two points would stand in the way of the carriers of a lift. */
  private inWay(ax: number, az: number, bx: number, bz: number, r: number, up: number): boolean {
    const { envelope: e, terrain: t } = this;
    if (!e) return false;
    const [ha, hb] = [t.height(ax, az), t.height(bx, bz)];
    return e.blocked(ax, az, bx, bz, r, Math.min(ha, hb) - 0.3, Math.max(ha, hb) + up);
  }

  private mesh(m: Material, name: string, cast: boolean): Mesh {
    const o = new Mesh(new BufferGeometry(), m);
    o.name = name;
    o.frustumCulled = false;
    o.matrixAutoUpdate = false;
    o.receiveShadow = true;
    if (cast) o.layers.enable(1);
    this.root.add(o);
    return o;
  }

  private brand(i: number, [name, bg, fg]: [string, string, string]) {
    return this.signs.label(`brand${i}`, 332, 66, (c, w, h) => {
      c.fillStyle = bg;
      c.fillRect(-2, -2, w + 4, h + 4);
      c.fillStyle = fg;
      const mark = i % 3;
      c.save();
      c.translate(36, h / 2);
      c.beginPath();
      if (mark === 0) for (const [x, y] of [[-20, 16], [-6, -14], [2, 2], [8, -8], [22, 16]]) c.lineTo(x, y);
      else if (mark === 1) c.arc(0, 0, 17, 0.6, 5.2);
      else c.rect(-15, -15, 30, 30);
      if (mark === 1) {
        c.lineWidth = 8;
        c.strokeStyle = fg;
        c.stroke();
      } else c.fill();
      c.restore();
      fitText(c, name, w / 2 + 26, h / 2 + 3, w - 90, 44, 800);
    });
  }

  /** `solid` tells whether something hard stands within r metres of a place; without it only buildings count. */
  show(setup: CourseSetup | null, solid: Solid = (x, z) => this.blocked(x, z)) {
    this.setup = setup;
    this.hard = solid;
    this.gates = [];
    this.bodies = new Bodies();
    this.nets.clear();
    this.wand = null;
    this.clockAt = -1;
    this.pole.clear();
    this.panel.clear();
    for (const c of this.crowd) c.clear();
    const s = new Geo(4000);
    const nets = ribbon();
    const dye = ribbon();
    const boards = ribbon();
    if (setup) {
      this.setGates(setup);
      const line = resample(rounded(setup.course.line), 2.5);
      this.setDye(setup, line, dye);
      this.setNets(setup, line, nets, boards, s);
      this.startHut(setup, s, boards);
      this.finishArea(setup, s, nets, boards, dye);
    }
    this.root.visible = true;
    this.pole.finish();
    this.panel.finish();
    for (const c of this.crowd) c.finish();
    fill(this.netMesh, nets);
    fill(this.dye, dye);
    fill(this.banners, boards);
    this.solid.geometry.dispose();
    this.solid.geometry = s.nv ? s.build() : emptySolid();
  }

  /* ----------------------------------------------------------------- gates */

  private setGates(setup: CourseSetup) {
    const t = this.terrain;
    const single = setup.course.discipline === 'SL';
    const m = this.m;
    for (const g of setup.gates) {
      const [r, gg, b] = g.color === 'red' ? RED : BLUE;
      const ux = g.outer.x - g.inner.x;
      const uz = g.outer.z - g.inner.z;
      const l = Math.hypot(ux, uz) || 1;
      const ex = ux / l;
      const ez = uz / l;
      const gate: Gate = {
        poles: [], panels: [], ax: 0, az: 0, angle: 0, speed: 0, inner: single ? 1 : 2, live: false,
      };
      // Poles fall down the course and a little to the inside of the turn.
      const fx = g.dx - ex * 0.3;
      const fz = g.dz - ez * 0.3;
      const fl = Math.hypot(fx, fz);
      gate.ax = fz / fl;
      gate.az = -fx / fl;
      const pole = (x: number, z: number) => {
        const y = t.height(x, z);
        m.makeRotationY(((x * 7.3) % 1) * 6).setPosition(x, y, z);
        gate.poles.push({ o: this.pole.add(m, r, gg, b), x, y, z });
      };
      const pair = (x: number, z: number, side: number) => {
        pole(x, z);
        if (single) return;
        const x1 = x + ex * PANEL_W * side;
        const z1 = z + ez * PANEL_W * side;
        pole(x1, z1);

        const px = (x + x1) / 2;
        const pz = (z + z1) / 2;
        const y = (gate.poles[gate.poles.length - 1].y + gate.poles[gate.poles.length - 2].y) / 2;
        const turn = Math.atan2(-(z1 - z), x1 - x);

        m.makeRotationY(turn).setPosition(px, y, pz);
        gate.panels.push({ o: this.panel.add(m, r, gg, b), x: px, y, z: pz, yaw: turn });
      };
      pair(g.inner.x, g.inner.z, -1);
      if (!single) pair(g.outer.x, g.outer.z, 1);
      this.gates.push(gate);
    }
  }

  /** Bends the inner pole down; strength 0..1. */
  hit(index: number, strength: number) {
    const g = this.gates[index];
    if (!g) return;
    g.speed = Math.max(g.speed, 6 + 20 * Math.min(1, Math.max(0, strength)));
    g.live = true;
  }

  private swing(dt: number) {
    for (const g of this.gates) {
      if (!g.live) continue;
      // Hinge spring: 2.4 Hz, damping ratio 0.16; the snow stops the pole short of flat.
      const w = 2 * Math.PI * 2.4;
      let left = Math.min(dt, 0.1);
      while (left > 1e-5) {
        const h = Math.min(left, 1 / 240);
        left -= h;
        g.speed += (-w * w * g.angle - 2 * 0.16 * w * g.speed) * h;
        g.angle += g.speed * h;
        if (g.angle > 1.5) {
          g.angle = 1.5;
          g.speed *= -0.15;
        }
      }
      if (Math.abs(g.angle) < 0.002 && Math.abs(g.speed) < 0.03) {
        g.angle = g.speed = 0;
        g.live = false;
      }
      this.pose(g);
    }
  }

  private pose(g: Gate) {
    const c = Math.cos(g.angle);
    const s = Math.sin(g.angle);
    const { ax, az } = g;
    const k = 1 - c;
    // Rotation about the horizontal axis (ax, 0, az).
    const r00 = c + ax * ax * k;
    const r01 = -az * s;
    const r02 = ax * az * k;
    const r10 = az * s;
    const r12 = -ax * s;
    const r20 = r02;
    const r21 = ax * s;
    const r22 = c + az * az * k;
    const put = (pool: Pool, i: number, x: number, y: number, z: number, yaw: number) => {
      const o = pool.matrixOffset(i);
      const e = pool.matrices;
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      e[o] = r00 * cy - r02 * sy;
      e[o + 1] = r10 * cy - r12 * sy;
      e[o + 2] = r20 * cy - r22 * sy;
      e[o + 4] = r01;
      e[o + 5] = c;
      e[o + 6] = r21;
      e[o + 8] = r00 * sy + r02 * cy;
      e[o + 9] = r10 * sy + r12 * cy;
      e[o + 10] = r20 * sy + r22 * cy;
      e[o + 12] = x;
      e[o + 13] = y;
      e[o + 14] = z;
    };
    for (let i = 0; i < g.inner; i++) put(this.pole, g.poles[i].o, g.poles[i].x, g.poles[i].y, g.poles[i].z, 0);
    if (g.panels.length) put(this.panel, g.panels[0].o, g.panels[0].x, g.panels[0].y, g.panels[0].z, g.panels[0].yaw);
  }

  /* ------------------------------------------------------------- dye lines */

  private strip(out: Ribbon, corners: { x: number; z: number }[], width: number, color: readonly [number, number, number], step = 2) {
    const t = this.terrain;
    const fine = smoothLine(corners.flatMap((p) => [p.x, p.z]), step);
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i < fine.length; i += 2) pts.push({ x: fine[i], z: fine[i + 1] });
    let run = 0;
    const base = out.pos.length / 3;
    pts.forEach((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const nx = -(b.z - a.z) / l;
      const nz = (b.x - a.x) / l;
      if (i) run += Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z);
      const h: number[] = [];
      for (const s of [-1, 0, 1]) h.push(t.height(p.x + nx * s * width * 0.5, p.z + nz * s * width * 0.5));
      const cross = (h[2] - h[0]) / width;
      const along = i ? (h[1] - this.lastH) / (Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) || 1) : 0;
      this.lastH = h[1];
      const fx = nz;
      const fz = -nx;
      for (const s of [-1, 0, 1]) {
        out.pos.push(p.x + nx * s * width * 0.5, h[s + 1] + 0.012, p.z + nz * s * width * 0.5);
        out.nor.push(-(nx * cross + fx * along), 1, -(nz * cross + fz * along));
        out.uv.push(s, run);
        out.col.push(...color);
      }
      if (i) {
        const o = base + i * 3;
        for (const k of [0, 1]) out.idx.push(o - 3 + k, o - 3 + k + 1, o + k + 1, o - 3 + k, o + k + 1, o + k);
      }
    });
  }
  private lastH = 0;

  private setDye(setup: CourseSetup, line: Line, out: Ribbon) {
    const d = setup.course.discipline;
    const color = [0.01, 0.12, 0.55] as const;
    if (d === 'SL') {
      // Short arcs on the outside of every turn.
      const p = resample(setup.raceLine, 0.6);
      for (const g of setup.gates) {
        let best = 0;
        let e = Infinity;
        for (let i = 0; i < p.x.length; i++) {
          const q = (p.x[i] - g.inner.x) ** 2 + (p.z[i] - g.inner.z) ** 2;
          if (q < e) {
            e = q;
            best = i;
          }
        }
        const pts: { x: number; z: number }[] = [];
        for (let i = Math.max(0, best - 8); i <= Math.min(p.x.length - 1, best + 8); i++)
          pts.push({ x: p.x[i] + p.dz[i] * g.turn * 1.5, z: p.z[i] - p.dx[i] * g.turn * 1.5 });
        // The offset of a tight turn has a cusp: round it off.
        for (let pass = 0; pass < 10; pass++)
          for (let i = 1; i + 1 < pts.length; i++) {
            pts[i].x = (pts[i - 1].x + 2 * pts[i].x + pts[i + 1].x) / 4;
            pts[i].z = (pts[i - 1].z + 2 * pts[i].z + pts[i + 1].z) / 4;
          }
        if (pts.length > 2) this.strip(out, pts, 0.22, color, 0.6);
      }
      return;
    }
    for (const side of paintedLane(setup)) {
      const pts: { x: number; z: number }[] = [];
      for (let i = 0; i < side.length; i += 2) pts.push({ x: side[i], z: side[i + 1] });
      // On the inner side of a bend the offset points crowd together: even them out.
      for (let pass = 0; pass < (d === 'DH' ? 45 : 3); pass++)
        for (let i = 1; i + 1 < pts.length; i++) {
          pts[i].x = (pts[i - 1].x + 2 * pts[i].x + pts[i + 1].x) / 4;
          pts[i].z = (pts[i - 1].z + 2 * pts[i].z + pts[i + 1].z) / 4;
        }
      this.strip(out, pts, 0.32, color, 1.25);
    }
    if (d === 'GS') return;
    // Lines across the piste show rolls and jumps in flat light.
    for (let i = 24; i < line.x.length - 20; i++) {
      const y = (k: number) => this.terrain.height(line.x[k], line.z[k]);
      if (i % 4 || y(i - 4) + y(i + 4) - 2 * y(i) > -1.3) continue;
      const pts: { x: number; z: number }[] = [];
      for (let k = -8; k <= 8; k++) pts.push({ x: line.x[i] - line.dz[i] * k, z: line.z[i] + line.dx[i] * k });
      this.strip(out, pts, 0.28, color, 1);
      i += 14;
    }
  }

  /* ------------------------------------------------------------------ nets */

  private setNets(setup: CourseSetup, line: Line, nets: Ribbon, boards: Ribbon, g: Geo) {
    const d = setup.course.discipline;
    if (d === 'SL') return;
    const t = this.terrain;
    const n = line.x.length;
    const speed = d === 'DH' || d === 'SG';
    // Free width beside the line that is driven. It holds for the whole line, which may bend towards a net further down.
    const room = speed ? 8 : 7;
    const drive = resample(setup.raceLine, 2.5);
    const free = (x: number, z: number) => {
      for (let j = 0; j < drive.x.length; ) {
        const q = Math.hypot(drive.x[j] - x, drive.z[j] - z);
        if (q < room) return false;
        j += Math.max(1, Math.floor((q - room) / 2.5));
      }
      return true;
    };
    for (const side of [1, -1]) {
      // Distance of the net from the line, 0 where there is none.
      const off = new Float32Array(n);
      const kind = new Uint8Array(n);
      for (let i = 10; i < n - 10; i++) {
        const a = Math.max(0, i - 14);
        const b = Math.min(n - 1, i + 14);
        const turn = line.dx[a] * line.dz[b] - line.dz[a] * line.dx[b];
        const outside = turn * side < 0 ? Math.abs(turn) : 0;
        const drop = t.height(line.x[a], line.z[a]) - t.height(line.x[b], line.z[b]);
        const steep = drop / ((b - a) * 2.5);
        const need = outside > (speed ? 0.16 : 0.2) ? (speed && steep > 0.22 ? 2 : 1) : 0;
        if (!need) continue;
        for (let k = Math.max(0, i - 8); k <= Math.min(n - 1, i + 8); k++) kind[k] = Math.max(kind[k], need);
      }
      for (let i = 0; i < n; i++) {
        if (!kind[i]) continue;
        let w = speed ? 12 : 11;
        const at = (r: number) => t.pisteDistance(line.x[i] - line.dz[i] * r * side, line.z[i] + line.dx[i] * r * side);
        while (w < 34 && at(w) > 1) w += 1;
        off[i] = w;
      }
      // The net with its back rows, masts and guys, from the front to 6 m behind it.
      const clear = (i: number) => {
        for (let r = off[i]; r <= off[i] + 6; r += 2) if (!free(line.x[i] - line.dz[i] * r * side, line.z[i] + line.dx[i] * r * side)) return false;
        return true;
      };
      for (let i = 0; i < n; i++) while (off[i] && !clear(i)) off[i] = off[i] - 1 >= room ? off[i] - 1 : 0;
      // It draws in towards such a place gradually.
      for (let i = 1; i < n; i++) if (off[i] && off[i - 1]) off[i] = Math.min(off[i], off[i - 1] + 1.2);
      for (let i = n - 2; i >= 0; i--) if (off[i] && off[i + 1]) off[i] = Math.min(off[i], off[i + 1] + 1.2);
      // Even out the distance so that the net runs in long curves.
      for (let pass = 0; pass < 14; pass++)
        for (let i = 1; i + 1 < n; i++) if (off[i] && off[i - 1] && off[i + 1]) off[i] = Math.max(Math.min(off[i], speed ? 11 : 9.5), (off[i - 1] + off[i] * 2 + off[i + 1]) / 4);
      // Nets pass in front of buildings and end where there is no room for them.
      for (let i = 0; i < n; i++) {
        const hit = (r: number) => {
          const [px, pz] = [line.x[i] - line.dz[i] * r * side, line.z[i] + line.dx[i] * r * side];
          return this.blocked(px, pz) || this.inWay(px, pz, px, pz, kind[i] === 2 ? 2.2 : 1.8, kind[i] === 2 ? 4.6 : 2.5);
        };
        for (let r = room; off[i] && r <= off[i] + 6; r += 1.5)
          if (hit(r)) off[i] = r - 7 >= room ? r - 7 : 0;
        if (off[i] && !clear(i)) off[i] = 0;
      }
      let from = -1;
      let runs = 0;
      for (let i = 0; i <= n; i++) {
        const on = i < n && off[i] > 0 && (from < 0 || kind[i] === kind[from]);
        if (on && from < 0) from = i;
        else if (!on && from >= 0) {
          const at = (k: number, extra: number) => ({
            x: line.x[k] - line.dz[k] * (off[k] + extra) * side, z: line.z[k] + line.dx[k] * (off[k] + extra) * side,
          });
          const pts = (extra: number) => Array.from({ length: i - from }, (_, k) => at(from + k, extra));
          if (i - from > 5) {
            if (kind[from] === 2) this.aNet(nets, g, pts(1.5), side, boards, runs);
            else {
              const run = this.bNet(nets, pts(0), side, speed ? 3 : 2, runs);
              if (runs % 2 === 0) this.fenceBoards(boards, run, side, 0.35, 1.15, 7, runs);
            }
            runs++;
          }
          from = i < n && off[i] > 0 ? i : -1;
        }
      }
    }
  }

  /** Body of a straight cable where it is low enough to run into. */
  private wire(p: readonly [number, number, number], q: readonly [number, number, number]) {
    const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / 0.15);
    const at = (k: number, i: number) => p[i] + ((q[i] - p[i]) * k) / n;
    for (let k = 0; k < n; k++) {
      const snow = this.terrain.height(at(k + 0.5, 0), at(k + 0.5, 2));
      const low = Math.min(at(k, 1), at(k + 1, 1)) - snow;
      if (low < HEAD) this.bodies.bar(at(k, 0), at(k, 2), at(k + 1, 0), at(k + 1, 2), 0.01, low, Math.max(at(k, 1), at(k + 1, 1)) - snow);
    }
  }

  /** High net on a cable between steel masts; the masts stand behind it and carry a cushion. */
  private aNet(out: Ribbon, g: Geo, pts: { x: number; z: number }[], side: number, boards: Ribbon, k: number) {
    const t = this.terrain;
    const run = new NetRun('A', 1, 0, 4.1, pts, side, t);
    this.nets.runs.push(run);
    this.nets.sheet(out, run, 0, 0.02, 4.1, 0.22, [0.75, 0.06, 0.018], 10, 0.45);
    let last: [number, number, number] | null = null;
    for (let i = 0; i < run.n; i += 4 * FINE) {
      const nx = run.nx[i];
      const nz = run.nz[i];
      const px = run.x[i];
      const pz = run.z[i];
      const x = px + nx * MAST_BACK;
      const z = pz + nz * MAST_BACK;
      const y = t.height(x, z);
      const top: [number, number, number] = [px + nx * 0.5, run.y[i] + 4.25, pz + nz * 0.5];
      g.use(MATS.galvanised).cyl([x, y - 0.7, z], top, 0.055, 0.045, 8);
      // Foam cushion round the mast, laced at the back.
      const at = (h: number): [number, number, number] => {
        const f = h / (top[1] - y);
        return [x + (top[0] - x) * f, y + h, z + (top[2] - z) * f];
      };
      g.use({ ...MATS.cushion, color: k % 2 ? 0x1c4f9c : 0xd9a400, snow: 0.25 }).cyl(at(-0.2), at(2.05), 0.19, 0.18, 14);
      g.use({ ...MATS.white, snow: 0 });
      for (const h of [0.45, 1.05, 1.65]) g.cyl(at(h), at(h + 0.05), 0.196, 0.196, 14, false);
      for (let k = 0; k < 8; k++) {
        const mid = at(k * 0.25 + 0.13);
        const up = y - t.height(mid[0], mid[2]);
        this.bodies.post(mid[0], mid[2], 0.19, k && k * 0.25 + up, (k < 7 ? k * 0.25 + 0.25 : 4) + up, true);
      }
      const sx = px + nx * 4.2;
      const sz = pz + nz * 4.2;
      // Guy wire, in short pieces that follow its slope.
      const foot: [number, number, number] = [sx, t.height(sx, sz) - 0.1, sz];
      this.wire(foot, top);
      g.use(MATS.darkSteel).cyl(top, foot, 0.007, 0.007, 4, false);
      // Where the ground rises between two masts the head cable comes down to a skier.
      if (last) {
        this.wire(last, top);
        g.cyl(last, top, 0.008, 0.008, 4, false);
      }
      last = top;
    }
    this.fenceBoards(boards, run, side, 0.4, 1.3, 12, k);
  }

  /** Rows of low nets on flexible poles that pull out of the snow. */
  private bNet(out: Ribbon, pts: { x: number; z: number }[], side: number, rows: number, k: number): NetRun {
    const t = this.terrain;
    const run = new NetRun('B', rows, ROW_GAP, 1.95, pts, side, t);
    this.nets.runs.push(run);
    const m = this.m;
    for (let r = 0; r < rows; r++) {
      this.nets.sheet(out, run, r * ROW_GAP, 0.03, 1.95, 0.1, k % 2 ? [0.72, 0.05, 0.02] : [0.78, 0.11, 0.012], 2.5);
      const s = run.sheets[r];
      for (let i = 0; i < run.n; i += FINE) {
        const h = ((s.x[i] * 3.7 + s.z[i] * 1.3) % 1) * 0.12 - 0.06;
        m.makeRotationX(h).multiply(this.q.makeRotationZ(h * 0.7)).multiply(this.q.makeScale(1.05, 1.13, 1.05)).setPosition(s.x[i], s.y[i] - 0.02, s.z[i]);
        this.nets.stake(run, r, i, m, [0.85, 0.72, 0.03]);
      }
    }
    return run;
  }

  /** Sponsor cloths tied to a net or fence, facing the course. */
  private fenceBoards(out: Ribbon, run: NetRun, side: number, y0: number, h: number, every: number, seed: number) {
    const len = Math.max(2, Math.round((h * 5) / 2.5)) * FINE;
    const turn = (i: number) => Math.abs(Math.atan2(run.nx[i] * run.nz[i + len] - run.nz[i] * run.nx[i + len], run.nx[i] * run.nx[i + len] + run.nz[i] * run.nz[i + len]));
    for (let i = (1 + (seed % 3)) * FINE, k = seed; i + len < run.n; i += len + every * FINE, k++) {
      // A cloth is not tied round a corner.
      while (i + len < run.n && turn(i) > 0.4) i += FINE;
      if (i + len >= run.n) break;
      const r = this.signs.label(`brand${k % BRANDS.length}`, 0, 0, () => undefined);
      const base = out.pos.length / 3;
      for (let e = 0; e <= len; e++) {
        // Read from the course: the text runs along the line on its left and against it on its right.
        const u = side < 0 ? e / len : 1 - e / len;
        for (const v of [0, 1]) {
          out.pos.push(0, 0, 0);
          out.nor.push(-run.nx[i + e], 0.05, -run.nz[i + e]);
          out.uv.push(r.u0 + (r.u1 - r.u0) * u, r.v0 + (r.v1 - r.v0) * v);
          out.col.push(1, 1, 1);
        }
        if (e) {
          const o = base + e * 2;
          if (side < 0) out.idx.push(o - 2, o, o + 1, o - 2, o + 1, o - 1);
          else out.idx.push(o, o - 2, o - 1, o, o - 1, o + 1);
        }
      }
      this.nets.hang(run, base, i, i + len, y0, h, side);
      this.nets.drape(run, run.cloths[run.cloths.length - 1], out.pos);
    }
  }

  /* -------------------------------------------------------- start and finish */

  private board(out: Ribbon, r: { u0: number; v0: number; u1: number; v1: number }, x: number, y: number, z: number, w: number, h: number, yaw: number) {
    const cx = Math.cos(yaw) * (w / 2);
    const cz = -Math.sin(yaw) * (w / 2);
    const o = out.pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      out.pos.push(x + cx * a, y + (h / 2) * b, z + cz * a);
      out.nor.push(Math.sin(yaw), 0, Math.cos(yaw));
      out.uv.push(a < 0 ? r.u0 : r.u1, b < 0 ? r.v0 : r.v1);
      out.col.push(1, 1, 1);
    }
    out.idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }

  private startHut(setup: CourseSetup, g: Geo, boards: Ribbon) {
    const { x, z, heading } = setup.start;
    const t = this.terrain;
    // -Z runs down the course; the start line is at the origin.
    const yaw = -heading;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const at = (a: number, b: number) => ({ x: x + c * a + s * b, z: z - s * a + c * b });
    const gy = (a: number, b: number) => {
      const p = at(a, b);
      return t.height(p.x, p.z);
    };
    // Room for the starter in the middle and three lanes on each side, 1.8 m apart.
    const W = 7.5;
    const L = 5.8;
    const F = 0.35;
    let y = gy(0, 0);
    for (let a = -W; a <= W; a += W / 3) for (const b of [0, L / 2, L]) y = Math.max(y, Math.min(gy(a, b), gy(0, 0) + 1.2));
    const H = y + 2.85;
    // A hut needs fairly level ground; on a steep slope there is only the starting gate.
    const beam = (b: number) => {
      const [p, q] = [at(-W - 0.8, b), at(W + 0.8, b)];
      return this.inWay(p.x, p.z, q.x, q.z, 1.8, 5.6);
    };
    const open = gy(0, L) - gy(0, 0) > 0.4 * L || beam(0.5) || beam(L / 2) || beam(L);
    const timber: Mat = { ...MATS.timber, color: 0x8a5f38, snow: 0.1 };
    const planks: Mat = { ...MATS.planks, color: 0x7b5734, snow: 0 };
    const rise = W * 0.17;
    const roofY = (a: number) => H + 0.34 + rise * (1 - Math.abs(a) / W);
    const snow = (u: number, v: number) => t.height(u, v);
    const post = (a: number, b: number, w: number, top: number) => {
      const p = at(a, b);
      this.bodies.post(p.x, p.z, w * 0.56, 0, top - gy(a, b));
    };
    g.push().move(x, 0, z).ry(yaw);
    const pillar = (a: number, b: number, w: number) => {
      const foot = gy(a, b) - 0.6;
      g.use({ ...planks, color: 0x8a6540 }).box(a, (foot + H) / 2, b, w, H - foot, w, 0.015);
      post(a, b, w, H + 6);
    };
    if (!open) {
      for (const e of [-1, 1]) {
        for (const b of [F, L / 2, L]) pillar(e * W, b, 0.26);
        pillar(e * 1.35, L, 0.22);
        pillar(e * 4.4, L, 0.22);
        // Boarded parapets at the sides and behind the lanes; the front stays open over the whole width.
        const rail = (a0: number, b0: number, a1: number, b1: number) => {
          const n = Math.ceil(Math.hypot(a1 - a0, b1 - b0) / 1.1);
          for (let k = 0; k < n; k++) {
            const p = [a0 + ((a1 - a0) * k) / n, b0 + ((b1 - b0) * k) / n];
            const q = [a0 + ((a1 - a0) * (k + 1)) / n, b0 + ((b1 - b0) * (k + 1)) / n];
            const foot = Math.min(gy(p[0], p[1]), gy(q[0], q[1])) - 0.4;
            const along = Math.abs(a1 - a0) > 0.1;
            const len = along ? Math.abs(q[0] - p[0]) : Math.abs(q[1] - p[1]);
            g.use(planks).box((p[0] + q[0]) / 2, (foot + y + 1.05) / 2, (p[1] + q[1]) / 2, along ? len : 0.06, y + 1.05 - foot, along ? 0.06 : len);
            const [u, v] = [at(p[0], p[1]), at(q[0], q[1])];
            this.bodies.bar(u.x, u.z, v.x, v.z, 0.04, 0, y + 1.1 - foot - 0.4);
          }
          g.use(timber).box((a0 + a1) / 2, y + 1.09, (b0 + b1) / 2, Math.abs(a1 - a0) + 0.14, 0.07, Math.abs(b1 - b0) + 0.14, 0.01);
        };
        rail(e * W, F, e * W, L);
        rail(e * 1.35, L, e * W, L);
        // Purlins on the eaves.
        g.use(timber).box(e * W, H + 0.12, (F + L) / 2, 0.24, 0.32, L - F + 1.5, 0.01);
      }
      // Glued beams across and the gable boards above them.
      for (const b of [F, L / 2, L]) {
        g.use(timber).box(0, H + 0.02, b, 2 * W + 0.5, 0.42, 0.2, 0.01);
        // On a slope the snow behind the hut comes close to them.
        const span = (2 * W + 0.5) / 8;
        for (let k = 0; k < 8; k++) {
          const a = -W - 0.25 + span * k;
          const [u, v] = [at(a + 0.1, b), at(a + span - 0.1, b)];
          const low = H - 0.19 - gy(a + span / 2, b);
          if (low < HEAD) this.bodies.bar(u.x, u.z, v.x, v.z, 0.1, low, low + 0.8);
        }
        if (b !== L / 2) g.use(planks).extrude([[-W, H + 0.2], [W, H + 0.2], [0, roofY(0) - 0.04]], b - 0.05, b + 0.05);
        else for (const a of [-W / 2, 0, W / 2]) g.use(timber).box(a, (H + roofY(a)) / 2, b, 0.18, roofY(a) - H, 0.18);
      }
      // Eaves that hang low over the snow.
      const wide = (2 * W + 1.4) / 24;
      const deep = (L - F + 1.8) / 10;
      for (let i = 0; i < 24; i++)
        for (let k = 0; k < 10; k++) {
          const a = -W - 0.7 + wide * (i + 0.5);
          const b = F - 0.9 + deep * (k + 0.5);
          const low = roofY(a) - 0.2 - gy(a, b);
          if (low > HEAD) continue;
          const p = at(a, b);
          this.bodies.box(p.x, p.z, c, -s, wide, deep, low, low + 1, false, snow);
        }
      for (const e of [-1, 1])
        for (let k = 0; k < 12; k++) {
          const len = (L - F + 1.5) / 12;
          const b = F - 0.75 + len * (k + 0.5);
          const low = H - 0.04 - gy(e * W, b);
          const p = at(e * W, b);
          if (low < HEAD) this.bodies.box(p.x, p.z, c, -s, 0.24, len, low, low + 0.4, false, snow);
        }
      const tilt = Math.atan(rise / W);
      const slope = (W + 0.7) / Math.cos(tilt);
      for (const e of [-1, 1]) {
        g.push().move(0, roofY(0), (F + L) / 2).rz(-e * tilt);
        for (let k = 1; k <= 4; k++) g.use({ ...timber, snow: 0 }).box((e * slope * k) / 4.3, -0.1, 0, 0.14, 0.16, L - F + 1.6);
        g.use(planks).box((e * slope) / 2, 0, 0, slope + 0.02, 0.07, L - F + 1.8, 0.01);
        g.snowCap((e * slope) / 2, 0.035, 0, slope - 0.05, L - F + 1.74, 0.34, 0.03, 6);
        g.pop();
      }
      g.use({ ...timber, snow: 0 }).box(0, roofY(0) - 0.12, (F + L) / 2, 0.3, 0.26, L - F + 1.7, 0.01);
      g.push().move(0, roofY(0) + 0.2, (F + L) / 2).scale(1.9, 0.8, 1);
      g.use(MATS.snow).cyl([0, 0, -(L - F + 1.6) / 2], [0, 0, (L - F + 1.6) / 2], 0.24, 0.24, 14).pop();
    }
    // Starting gate: two posts, clock and the wand at shin height.
    const y0 = gy(0, 0);
    for (const e of [-1, 1]) {
      g.use(MATS.darkSteel).box(e * 0.62, y0 + 0.28, 0, 0.09, 1.1, 0.09, 0.01);
      g.use(MATS.yellow).box(e * 0.62, y0 + 0.86, 0, 0.13, 0.1, 0.13, 0.01);
      post(e * 0.62, 0, 0.11, y0 + 0.91);
    }
    g.use(MATS.machine).box(0.62, y0 + 0.55, 0.0, 0.16, 0.26, 0.2, 0.02);
    if (!open) {
      // The clock hangs from the beam where the starter sees it.
      g.use(MATS.machine).box(1.5, H - 0.46, F - 0.16, 0.66, 0.38, 0.1, 0.02);
      g.use(MATS.darkSteel);
      for (const e of [-1, 1]) g.cyl([1.5 + e * 0.22, H - 0.28, F - 0.13], [1.5 + e * 0.22, H - 0.1, F - 0.1], 0.015, 0.015, 6);
    }
    // Gates of the six side lanes; slalom and giant slalom are skied alone.
    const lanes = setup.course.discipline === 'DH' || setup.course.discipline === 'SG' ? [2.2, 4, 5.8] : [];
    for (const e of [-1, 1])
      for (const a of lanes) {
        const q = gy(e * a, -0.12);
        for (const o of [-0.55, 0.55]) {
          g.use(MATS.darkSteel).cyl([e * a + o, q - 0.4, -0.12], [e * a + o, q + 0.62, -0.12], 0.022, 0.022, 7);
          g.use(o < 0 ? MATS.red : MATS.yellow).cyl([e * a + o, q + 0.46, -0.12], [e * a + o, q + 0.64, -0.12], 0.03, 0.03, 8);
          post(e * a + o, -0.12, 0.054, q + 0.64);
        }
      }
    g.pop();
    const w = at(0.6, -0.04);
    this.m.makeRotationY(yaw).multiply(this.q.makeRotationZ(Math.PI / 2)).multiply(this.q.makeScale(0.7, 0.62, 0.7)).setPosition(w.x, y0 + 0.5, w.z);
    this.wand = { o: this.pole.add(this.m, 0.75, 0.05, 0.02), x: w.x, y: y0 + 0.5, z: w.z, yaw, t: -1 };
    if (!open) {
      const cp = at(1.5, F - 0.105);
      this.clockAt = boards.pos.length / 3;
      this.clockShows = COUNTDOWN;
      for (let s = 0; s <= COUNTDOWN; s++) this.digits(s);
      this.board(boards, this.digits(COUNTDOWN), cp.x, H - 0.46, cp.z, 0.54, 0.27, yaw);
      const name = this.titleLabel(setup);
      const f = at(0, F - 0.125);
      this.board(boards, name, f.x, H + 0.03, f.z, 5.2, 0.4, yaw + Math.PI);
      for (const e of [-1, 1]) {
        const p = at(e * (W + 0.15), (F + L) / 2);
        const brand = (k: number) => this.signs.label(`brand${k}`, 0, 0, () => undefined);
        this.board(boards, brand(0), p.x, y + 0.52, p.z, 4.6, 0.92, yaw + (Math.PI / 2) * e);
        // One cloth in each bay between two posts.
        for (const d of [0, 1])
          for (const [i, a] of [2.88, 5.95].entries()) {
            const q = at(e * a, L + (d ? -0.05 : 0.05));
            this.board(boards, brand((e < 0 ? 1 : 3) + i), q.x, y + 0.6, q.z, 2.7, 0.54, yaw + d * Math.PI);
          }
      }
    }
  }

  private digits(second: number) {
    return this.signs.label(`clock${second}`, 120, 60, (c, w, h) => {
      c.fillStyle = '#0a0b0c';
      c.fillRect(-2, -2, w + 4, h + 4);
      c.fillStyle = '#ff3a1c';
      fitText(c, `0:0${second}`, w / 2, h / 2 + 3, w - 16, 48, 700);
    });
  }

  /** Seconds until the player may start, on the clock in the start house. */
  countdown(seconds: number): void {
    const s = Math.max(0, Math.min(COUNTDOWN, Math.ceil(seconds)));
    if (this.clockAt < 0 || s === this.clockShows) return;
    this.clockShows = s;
    const r = this.digits(s);
    const uv = this.banners.geometry.getAttribute('uv');
    for (let k = 0; k < 4; k++) uv.setXY(this.clockAt + k, k === 0 || k === 3 ? r.u0 : r.u1, k < 2 ? r.v0 : r.v1);
    uv.needsUpdate = true;
  }

  private titleLabel(setup: CourseSetup) {
    return this.signs.label('title', 560, 60, (c, w, h) => {
      c.fillStyle = '#0b3a75';
      c.fillRect(-2, -2, w + 4, h + 4);
      c.fillStyle = '#fff';
      fitText(c, `${setup.course.name}`, w / 2, h / 2 + 2, w - 30, 38, 800);
    }, true);
  }

  /**
   * Length of the run-out, m. With all edges a racer slows down by about 5 m/s²: 45 km/h needs 16 m, 90 km/h 60 m and
   * 110 km/h 90 m. It ends in front of anything hard that stands in the way.
   */
  private runOut(setup: CourseSetup, at: (a: number, b: number) => { x: number; z: number }): number {
    const want = { SL: 46, GS: 66, SG: 100, DH: 100 }[setup.course.discipline];
    let depth = 30;
    for (; depth < want; depth += 2)
      for (let a = -11; a <= 11; a += 1.1) {
        const p = at(a, depth + 2);
        if (this.hard(p.x, p.z, 1.2) || this.inWay(p.x, p.z, p.x, p.z, 1.2, 1.4)) return depth;
      }
    return depth;
  }

  private finishArea(setup: CourseSetup, g: Geo, nets: Ribbon, boards: Ribbon, dye: Ribbon) {
    const { x, z, dx, dz, width } = setup.finish;
    const t = this.terrain;
    // Right of travel is (-dz, dx).
    const at = (a: number, b: number) => ({ x: x - dz * a + dx * b, z: z + dx * a + dz * b });
    const gy = (a: number, b: number) => {
      const p = at(a, b);
      return t.height(p.x, p.z);
    };
    const yaw = Math.atan2(-dx, -dz);
    const W = width / 2 + 0.9;
    const y = Math.max(gy(-W, 0), gy(W, 0), gy(0, 0));
    const H = y + 5.2;
    g.push().move(x, 0, z).ry(yaw);
    const truss = (a: [number, number, number], b: [number, number, number], s: number, n: number) => {
      const v = a[0] === b[0];
      const corner = (k: number): [number, number] => [k & 1 ? s : -s, k & 2 ? s : -s];
      const p = (e: [number, number, number], k: number): [number, number, number] => {
        const [u, w] = corner(k);
        return v ? [e[0] + u, e[1], e[2] + w] : [e[0], e[1] + u, e[2] + w];
      };
      g.use(MATS.galvanised);
      for (let k = 0; k < 4; k++) g.cyl(p(a, k), p(b, k), 0.025, 0.025, 6, false);
      for (let i = 0; i < n; i++) {
        const q = (f: number, k: number) => {
          const u = p(a, k);
          const w = p(b, k);
          return [u[0] + (w[0] - u[0]) * f, u[1] + (w[1] - u[1]) * f, u[2] + (w[2] - u[2]) * f] as [number, number, number];
        };
        for (const [k, l] of [[0, 1], [1, 3], [3, 2], [2, 0]]) g.cyl(q(i / n, k), q((i + 1) / n, l), 0.012, 0.012, 4, false);
      }
    };
    for (const e of [-1, 1]) {
      const foot = Math.min(gy(e * W, 0), y) - 0.3;
      truss([e * W, foot, 0], [e * W, H, 0], 0.2, 9);
      const c = at(e * W, 0);
      const side = at(1 + e * W, 0);
      const [ux, uz] = [side.x - c.x, side.z - c.z];
      this.bodies.box(c.x, c.z, ux, uz, 1.2, 1.2, 0, foot + 0.7 - gy(e * W, 0), false, (x, z) => t.height(x, z));
      this.bodies.box(c.x, c.z, ux, uz, 0.72, 0.72, 0, 9, true);
      const beam = at(e * (width / 2 + 0.2), 0);
      this.bodies.post(beam.x, beam.z, 0.07, 0, 0.85);
      g.use(MATS.concrete).box(e * W, foot + 0.35, 0, 1.2, 0.7, 1.2, 0.04);
      g.use({ ...MATS.red, snow: 0.2 }).box(e * W, foot + 1.75, 0, 0.72, 2.1, 0.72, 0.12);
      g.use(MATS.snow).box(e * W, foot + 2.83, 0, 0.62, 0.08, 0.62, 0.03);
      // Photocells of the timing beam, 0.3 m above the snow.
      const cell = gy(e * (width / 2 + 0.2), 0.02);
      g.use(MATS.darkSteel).cyl([e * (width / 2 + 0.2), cell - 0.4, 0], [e * (width / 2 + 0.2), cell + 0.85, 0], 0.025, 0.025, 8);
      g.use(MATS.machine);
      for (const h of [0.3, 0.72]) g.box(e * (width / 2 + 0.2), cell + h, 0, 0.12, 0.1, 0.16, 0.015);
      g.use(MATS.red);
      for (const h of [0.3, 0.72]) g.cyl([e * (width / 2 + 0.135), cell + h, 0], [e * (width / 2 + 0.125), cell + h, 0], 0.025, 0.025, 8);
    }
    truss([-W - 0.2, H, 0], [W + 0.2, H, 0], 0.2, 24);
    g.use(MATS.anthracite).box(0, H - 0.62, 0, 2 * W - 0.6, 1.24, 0.1, 0.01);
    g.snowCap(0, H + 0.22, 0, 2 * W, 0.42, 0.14, 0.02, 3);
    g.pop();
    const finish = this.signs.label('finish', 660, 96, (c, w, h) => {
      c.fillStyle = '#c8102e';
      c.fillRect(-2, -2, w + 4, h + 4);
      const q = h / 4;
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 6; j++) {
          c.fillStyle = (i + j) & 1 ? '#fff' : '#111';
          c.fillRect(j * q, i * q, q + 0.5, q + 0.5);
          c.fillRect(w - (j + 1) * q, i * q, q + 0.5, q + 0.5);
        }
      c.fillStyle = '#fff';
      fitText(c, 'CIEĽ · FINISH', w / 2, h / 2 + 4, w - 330, 58, 800);
    });
    for (const e of [0, 1]) {
      const a = yaw + e * Math.PI;
      this.board(boards, finish, x + Math.sin(a) * 0.07, H - 0.62, z + Math.cos(a) * 0.07, 2 * W - 0.7, 1.18, a);
    }
    // Red line across, then the run-out with fences, a scoreboard and the public.
    const line: { x: number; z: number }[] = [];
    for (let a = -width / 2; a <= width / 2 + 0.01; a += 0.7) line.push(at(a, 0));
    this.strip(dye, line, 0.55, [0.6, 0.015, 0.02]);
    const R = 24;
    const depth = this.runOut(setup, at);
    // Flat end with round corners: whoever comes in at an angle has as much room as in the middle.
    const C = 12;
    const ring: { x: number; z: number }[] = [];
    for (let b = -14; b < depth - C; b += 2.5) ring.push(at(-Math.min(R, width / 2 + 4 + Math.max(0, b + 8) * 0.8), b));
    for (let k = 0; k <= 8; k++) {
      const a = (k / 16) * Math.PI;
      ring.push(at(-(R - C) - Math.cos(a) * C, depth - C + Math.sin(a) * C));
    }
    for (let a = -(R - C) + 2.4; a < R - C - 1; a += 2.4) ring.push(at(a, depth));
    for (let k = 8; k >= 0; k--) {
      const a = (k / 16) * Math.PI;
      ring.push(at(R - C + Math.cos(a) * C, depth - C + Math.sin(a) * C));
    }
    for (let b = depth - C - 2.5; b >= -14; b -= 2.5) ring.push(at(Math.min(R, width / 2 + 4 + Math.max(0, b + 8) * 0.8), b));
    // Keep to ground that is not too far below or above the finish.
    const m = this.m;
    // It stops on either side of a lift.
    for (let i = 0, from = 0; i <= ring.length; i++) {
      if (i < ring.length && !this.inWay(ring[i].x, ring[i].z, ring[i].x, ring[i].z, 1.3, 1.4)) continue;
      const part = ring.slice(from, i);
      from = i + 1;
      if (part.length < 4) continue;
      const fence = new NetRun('fence', 1, 0, 1.25, part, -1, t);
      this.nets.runs.push(fence);
      this.nets.sheet(nets, fence, 0, 0.02, 1.25, 0.05, [0.012, 0.09, 0.42], 2.5);
      this.fenceBoards(boards, fence, -1, 0.12, 1.0, 1, 1);
      for (let k = 0; k < fence.n; k += FINE) {
        m.makeScale(1.3, 0.74, 1.3).setPosition(fence.x[k], fence.y[k], fence.z[k]);
        this.nets.stake(fence, 0, k, m, [0.8, 0.8, 0.82]);
      }
    }
    const seed = random(77);
    const tints = [[0.36, 0.03, 0.03], [0.02, 0.07, 0.2], [0.42, 0.24, 0.03], [0.02, 0.02, 0.025], [0.025, 0.028, 0.035], [0.4, 0.4, 0.4], [0.03, 0.12, 0.08], [0.2, 0.04, 0.1], [0.05, 0.18, 0.26], [0.06, 0.065, 0.075], [0.18, 0.14, 0.09]];
    const crowd = 260;
    for (let i = 0, tries = 0; i < crowd && tries < 4000; tries++) {
      const k = 8 + Math.floor(seed() * (ring.length - 17));
      const p = ring[k];
      const q = ring[k + 1];
      const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      // Outside of the fence: left of the direction in which the ring is walked.
      const nx = (q.z - p.z) / l;
      const nz = -(q.x - p.x) / l;
      // At the end the public keeps clear of the way by which the fence gives under a racer.
      const end = Math.max(0, nx * dx + nz * dz);
      const back = 0.7 + 3.3 * end * end + Math.floor(seed() * 3.4) * 0.75 + seed() * 0.3;
      const f = seed();
      const px = p.x + (q.x - p.x) * f + nx * back;
      const pz = p.z + (q.z - p.z) * f + nz * back;
      if (this.hard(px, pz, 0.4) || this.inWay(px, pz, px, pz, 0.45, 2.3)) continue;
      i++;
      const k2 = 0.92 + seed() * 0.14;
      m.makeRotationY(Math.atan2(nx, nz) + (seed() - 0.5) * 0.9).multiply(this.q.makeRotationX((seed() - 0.5) * 0.08)).multiply(this.q.makeScale(k2, k2, k2)).setPosition(px, t.height(px, pz) - 0.02, pz);
      this.bodies.person(px, pz, 0.21, 1.78 * k2);
      const c = tints[Math.floor(seed() * tints.length)];
      const lum = 0.7 + 0.6 * seed();
      this.crowd[seed() < 0.3 ? 1 : 0].add(m, c[0] * lum, c[1] * lum, c[2] * lum, seed());
    }
    this.scoreboard(setup, g, boards, at, gy, yaw, R);
  }

  private scoreboard(setup: CourseSetup, g: Geo, boards: Ribbon, at: (a: number, b: number) => { x: number; z: number }, gy: (a: number, b: number) => number, yaw: number, R: number) {
    const place = [[R + 9, 22], [R + 9, 12], [R + 9, 34], [-R - 9, 22], [-R - 9, 12], [-R - 9, 34]].find(([a, b]) => {
      const p = at(a, b);
      return !this.inWay(p.x, p.z, p.x, p.z, 3.6, 7);
    });
    if (!place) return;
    const [a, b] = place;
    const p = at(a, b);
    const y = gy(a, b);
    // Faces the run-out and the finish line.
    const f = at(0, 8);
    const face = Math.atan2(f.x - p.x, f.z - p.z);
    g.push().move(p.x, 0, p.z).ry(face);
    g.use(MATS.galvanised);
    for (const s of [-1, 1]) {
      const q = this.terrain.height(p.x + Math.cos(face) * s * 2.6, p.z - Math.sin(face) * s * 2.6);
      g.box(s * 2.6, (q - 0.8 + y + 6.6) / 2, -0.25, 0.22, y + 6.6 - q + 0.8, 0.22, 0.01);
      const on = (d: number) => [p.x + Math.cos(face) * s * 2.6 + Math.sin(face) * d, p.z - Math.sin(face) * s * 2.6 + Math.cos(face) * d] as const;
      this.bodies.post(...on(-0.25), 0.123);
      // The brace leans: one short piece above the other.
      for (let k = 0; k < 24; k++) {
        const h = q - 0.4 + ((y + 5 - q) * k) / 24;
        const [bx, bz] = on(-2.8 + (2.5 * (k + 0.5)) / 24);
        const up = h - this.terrain.height(bx, bz);
        if (up > -0.2 && up < HEAD) this.bodies.post(bx, bz, 0.07, up, up + (y + 5 - q) / 24);
      }
      g.cyl([s * 2.6, y + 4.6, -0.3], [s * 2.6, q - 0.4, -2.8], 0.06, 0.06, 8);
    }
    g.use(MATS.machine).box(0, y + 4.7, 0, 6.6, 3.9, 0.36, 0.04);
    for (let k = 0; k < 6; k++) {
      const a = -2.75 + 1.1 * k;
      const [px, pz] = [p.x + Math.cos(face) * a, p.z - Math.sin(face) * a];
      const low = y + 2.75 - this.terrain.height(px, pz);
      if (low < HEAD + 0.6) this.bodies.box(px, pz, Math.cos(face), -Math.sin(face), 1.1, 0.36, low, low + 3.9);
    }
    g.snowCap(0, y + 6.65, 0, 6.5, 0.36, 0.2, 0.03, 3);
    g.pop();
    const r = this.signs.label('score', 480, 270, (c, w, h) => {
      c.fillStyle = '#05070a';
      c.fillRect(-2, -2, w + 4, h + 4);
      c.fillStyle = '#ffd21f';
      fitText(c, setup.course.name.toUpperCase(), w / 2, 30, w - 30, 30, 700);
      c.fillStyle = '#eef2f4';
      const k = Math.round(setup.course.length);
      const rows: [string, string][] = [['DĹŽKA · LENGTH', `${k} m`], ['PREVÝŠENIE · DROP', `${Math.round(setup.course.drop)} m`], ['BRÁNKY · GATES', String(setup.gates.length)]];
      if (setup.course.reference) rows.push(['REF', `${Math.floor(setup.course.reference.time / 60)}:${(setup.course.reference.time % 60).toFixed(2).padStart(5, '0')}`]);
      rows.forEach(([n, v], i) => {
        c.textAlign = 'left';
        c.font = '600 22px "Zjazd Sans", Arial, sans-serif';
        c.fillText(n, 24, 84 + i * 48);
        c.textAlign = 'right';
        c.fillText(v, w - 24, 84 + i * 48);
      });
    }, true);
    this.board(boards, r, p.x + Math.sin(face) * 0.195, y + 4.7, p.z + Math.cos(face) * 0.195, 6.3, 3.55, face);
    void yaw;
  }

  /* --------------------------------------------------------------- runtime */

  update(dt: number, focus: V3, v: View) {
    this.time += dt;
    this.swing(dt);
    this.nets.update(dt);
    const w = this.wand;
    if (w && this.setup) {
      // The first skier through the gate pushes the wand open.
      const s = this.setup.start;
      const a = (focus.x - s.x) * Math.sin(s.heading) - (focus.z - s.z) * Math.cos(s.heading);
      const d = Math.hypot(focus.x - s.x, focus.z - s.z);
      if (w.t < 0 && d < 2.5 && a > -0.25) w.t = 0;
      else if (w.t >= 0 && d > 60) w.t = -1;
      if (w.t >= 0 && w.t < 3) w.t += dt;
      const open = w.t < 0 ? 0 : 1.35 * (1 - Math.exp(-w.t * 14)) * (1 + 0.25 * Math.exp(-w.t * 4) * Math.sin(w.t * 22));
      const o = this.pole.matrixOffset(w.o);
      const e = this.pole.matrices;
      // Rod along the local -X, turned about the vertical.
      const y = w.yaw - open;
      const l = 0.62;
      const k = 0.7;
      e[o] = 0; e[o + 1] = k; e[o + 2] = 0;
      e[o + 4] = -Math.cos(y) * l; e[o + 5] = 0; e[o + 6] = Math.sin(y) * l;
      e[o + 8] = Math.sin(y) * k; e[o + 9] = 0; e[o + 10] = Math.cos(y) * k;
    }
    for (const l of this.lods) l.begin();
    this.pole.emit(v);
    this.panel.emit(v);
    for (const c of this.crowd) c.emit(v);
    for (const l of this.lods) l.end();
  }

  dispose() {
    for (const l of this.lods) l.dispose();
    for (const m of [this.solid, this.netMesh, this.dye, this.banners]) {
      m.geometry.dispose();
      if (m !== this.solid) {
        const mat = m.material as MeshStandardMaterial;
        mat.map?.dispose();
        mat.dispose();
      }
    }
    this.root.removeFromParent();
  }
}

type Q = [number, number, number];
const order = (s: number, p: Q[]): Q[] => (s > 0 ? p : p.slice().reverse());
/** Orders a level quad so that it faces up. */
const up = (p: Q[]): Q[] => {
  const [a, b, c] = p;
  const y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  return y > 0 ? p : p.slice().reverse();
};

function emptySolid(): BufferGeometry {
  const g = new Geo(4);
  g.use(MATS.snow);
  const i = g.vert(0, -9999, 0, 0, 1, 0, 0, 0);
  g.tri(i, i, i);
  return g.build();
}

export type Solid = (x: number, z: number, r: number) => boolean;

export interface Line {
  x: Float32Array;
  z: Float32Array;
  dx: Float32Array;
  dz: Float32Array;
}

/** Course line without the corners of the mapped polyline: a curve through its points, then evened out over about 15 m. */
function rounded(p: number[]): number[] {
  const l = resample(smoothLine(p, 2), 2);
  const n = l.x.length;
  for (const a of [l.x, l.z])
    for (let pass = 0; pass < 28; pass++) {
      let prev = a[0];
      for (let i = 1; i + 1 < n; i++) {
        const c = a[i];
        a[i] = (prev + 2 * c + a[i + 1]) / 4;
        prev = c;
      }
    }
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(l.x[i], l.z[i]);
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

/** Polyline at even steps with directions averaged over a few points. */
function resample(p: number[], step: number): Line {
  const xs: number[] = [];
  const zs: number[] = [];
  let run = 0;
  let next = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const ex = p[i + 2] - p[i];
    const ez = p[i + 3] - p[i + 1];
    const d = Math.hypot(ex, ez);
    if (d < 1e-6) continue;
    while (next <= run + d) {
      xs.push(p[i] + (ex * (next - run)) / d);
      zs.push(p[i + 1] + (ez * (next - run)) / d);
      next += step;
    }
    run += d;
  }
  const n = xs.length;
  const out = { x: new Float32Array(xs), z: new Float32Array(zs), dx: new Float32Array(n), dz: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 2);
    const b = Math.min(n - 1, i + 2);
    const l = Math.hypot(xs[b] - xs[a], zs[b] - zs[a]) || 1;
    out.dx[i] = (xs[b] - xs[a]) / l;
    out.dz[i] = (zs[b] - zs[a]) / l;
  }
  return out;
}
