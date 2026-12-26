import { BufferAttribute, BufferGeometry, Camera, Material, Matrix4, Mesh, Object3D, Group, Vector3, type WebGLRenderer } from 'three';
import type { Lift, QualityLevel, Resort, V3 } from '../core/types';
import type { Terrain } from '../world/terrain';
import { Geo, MATS } from '../props/kit/geo';
import { glassMaterial, KIT, loadKit, ropeMaterial, solidMaterial, type Patch } from '../props/kit/material';
import { Lods, Pool, View } from '../props/kit/pool';
import { fitText, SignSheet } from '../props/kit/signs';
import {
  BAR_PIVOT, bubbleHood, cabinFar, cabinGlass, cabinMid, cabinNear, chairBar, chairFar, chairMid, chairNear, chairWidth, dragBox, dragFar,
  gondolaNear, GONDOLA, platter, tBar, TRAIN, TRAM, tramNear,
} from './carriers';
import { stationZones, type StationZone } from './layout';
import { buildRail, Loop, newPose, railAt, Shuttle, type CarrierPose, type Rail } from './loop';
import { platformHeight, solveProfile, type Profile, type SiteCost } from './profile';
import { siteCost } from './site';
import { ExitPlanner, type ExitPath, type Unloading } from './exit';
import { Ride, smooth01, type Carriage, type LiftRide } from './ride';
import {
  addTower, ARM_DROP, armNear, chairTerminal, dragTerminal, fixedTerminal, gondolaTerminal, ladder, queueGates, REF_GAUGE, sheaves,
  stationSolids, towerRadius, towerSolids, trainStation, tramTerminal, yawOf,
} from './structures';

export type { LiftRide } from './ride';
export { stationZones, inZone, type StationZone } from './layout';

const QSCALE: Record<QualityLevel, number> = { low: 0.5, medium: 0.75, high: 1, ultra: 1.4 };
const PAINTS = [0xb3261e, 0x1f5fa8, 0xe0a100, 0x2f3437, 0xd9dcdd, 0x1f7a4d, 0xc9541a, 0x5a6b78];

const lin = (c: number) => Math.pow(c / 255, 2.2);

interface Moving extends Carriage {
  lift: Lift;
  index: number;
  profile: Profile | null;
  rail: Rail | null;
  shape: Shape | null;
  tint: [number, number, number];
  /** Bounding circle in plan. */
  cx: number;
  cy: number;
  cz: number;
  r: number;
  bottom: StationZone;
  top: StationZone;
  seatScale: number;
}

/** Models of one carrier type; the far shape is shared by all of a family. */
interface Shape {
  near: Lods;
  far: Lods;
  farScale: number;
  bar: Lods | null;
  glass: Lods | null;
}

/** Levelled snow of a station: platform height and how far the banks run out on each side, metres. */
interface Fill {
  z: StationZone;
  y: number;
  side: number;
  back: number;
  front: number;
  reach: number;
  /** Highest snow under the carriers for each metre in front of the platform. */
  cap: Float32Array;
}

export class LiftSystem {
  /** Resolves when the textures are in place. */
  readonly ready: Promise<void>;
  readonly stats = { ms: 0, buildMs: 0 };
  readonly lifts: Moving[] = [];
  /** Towers, guides, station columns, hall walls, cabins and masts as drawn: x, z, radius. */
  readonly solids: Float32Array;
  /** Way from the top of every lift to a piste; filled in the first seconds, nearest lifts first, or when boarding. */
  readonly exits: ExitPath[] = [];
  private planner: ExitPlanner | null = null;
  private plan: { index: number; work: Generator<void, ExitPath> } | null = null;
  private readonly circles: number[] = [];
  private readonly site: SiteCost;
  private readonly root = new Group();
  private readonly view: View;
  private readonly solid: Material;
  private readonly glass: Material;
  private readonly lods: Lods[] = [];
  private readonly pools: Pool[] = [];
  private readonly shapes = new Map<string, Shape>();
  private readonly statics: Mesh[] = [];
  private readonly zones: StationZone[];
  private readonly fills: Fill[] = [];
  private readonly wait: { x: number; z: number }[] = [];
  private chairFarLods: Lods | null = null;
  private cabinFarLods: Lods | null = null;
  private barLods = new Map<number, Lods>();
  private stick: Lods | null = null;
  private tee: Lods | null = null;
  private active: Ride | null = null;
  private readonly pose: CarrierPose = newPose();
  private readonly m = new Float32Array(16);
  private readonly m2 = new Float32Array(16);
  private time = 0;

  constructor(
    parent: Object3D,
    private readonly resort: Resort,
    private readonly terrain: Terrain,
    private readonly opts: { patch?: Patch; quality: QualityLevel },
  ) {
    const t0 = performance.now();
    this.ready = loadKit();
    this.view = new View(QSCALE[opts.quality]);
    this.root.name = 'lifts';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);
    this.solid = solidMaterial(opts.patch);
    this.glass = glassMaterial(opts.patch);
    this.zones = stationZones(resort);
    this.site = siteCost(resort, terrain);
    const infra = new Geo(60000);
    const signs = new SignSheet(1024, 1024);
    const arm = this.pool('arm', [{ g: armNear(), to: 260, cap: 160 }]);
    const train = this.pool('sheaves', [{ g: sheaves(), to: 170, cap: 220 }]);
    const steps = this.pool('ladder', [{ g: ladder(), to: 75, cap: 160 }]);
    const ropes: number[][] = [];
    resort.meta.lifts.forEach((l, i) => this.addLift(l, i, infra, ropes));
    this.level();
    for (const l of this.lifts) this.addTowers(l, infra, signs, arm, train, steps);
    this.addStations(infra, signs);
    this.solids = new Float32Array(this.circles);
    for (const p of this.pools) p.finish();
    this.addMesh(infra.build(), this.solid, 'lift-structures', true);
    this.addRopes(ropes.concat(this.railWires));
    const sm = signs.material(opts.patch);
    this.statics.push(signs.mesh(sm, 'lift-signs'));
    this.root.add(this.statics[this.statics.length - 1]);
    this.stats.buildMs = performance.now() - t0;
  }

  private pool(name: string, levels: { g: Geo; to: number; cap: number; cast?: boolean }[], material: Material = this.solid): Pool {
    const l = this.shape(name, levels, material);
    const p = new Pool(l);
    this.pools.push(p);
    return p;
  }

  private shape(name: string, levels: { g: Geo; to: number; cap: number; cast?: boolean }[], material: Material = this.solid): Lods {
    const l = new Lods(this.root, material, levels.map((q) => ({ geometry: q.g.build(), to: q.to, cap: q.cap, cast: q.cast ?? q.to < 420 })), name);
    this.lods.push(l);
    return l;
  }

  private addMesh(g: BufferGeometry, m: Material, name: string, cast: boolean) {
    const mesh = new Mesh(g, m);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (cast) mesh.layers.enable(1);
    this.root.add(mesh);
    this.statics.push(mesh);
  }

  /* ----------------------------------------------------------------- build */

  private addLift(l: Lift, index: number, infra: Geo, ropes: number[][]) {
    const zones = this.zones.filter((z) => z.lift === index);
    const [bottom, top] = zones;
    const c = PAINTS[(hash(l.id) >>> 3) % PAINTS.length];
    const mv: Moving = {
      lift: l, index, profile: null, rail: null, shape: null, loop: null, shuttle: null, clock: (hash(l.id) % 1000) * 0.7, rider: -1, sway: 0, held: false,
      hip: { x: 0, y: 0, z: 0 }, tint: [lin((c >> 16) & 255), lin((c >> 8) & 255), lin(c & 255)],
      cx: (bottom.x + top.x) / 2, cy: 0, cz: (bottom.z + top.z) / 2, r: 0, bottom, top, seatScale: 1,
    };
    let r = 0;
    for (let i = 0; i < l.line.length; i += 2) r = Math.max(r, Math.hypot(l.line[i] - mv.cx, l.line[i + 1] - mv.cz));
    this.lifts.push(mv);
    const t = this.terrain;
    const h0 = t.height(bottom.x, bottom.z);
    const h1 = t.height(top.x, top.z);
    mv.cy = (h0 + h1) / 2;
    mv.r = Math.hypot(r, (h1 - h0) / 2) + 40;

    if (l.type === 'magic_carpet') {
      this.addCarpet(infra, l);
      return;
    }
    if (l.type === 'funicular') {
      this.addRailway(mv, infra);
      return;
    }
    const p = solveProfile(l, t, this.resort.meta.buildings, this.site);
    mv.profile = p;
    if (l.type === 'cable_car') {
      const g = p.spec.gauge / 2;
      const way = (s: number, side: 1 | -1, o: CarrierPose) => {
        const f = Math.max(0, Math.min(p.y.length - 1.001, s / p.step));
        const i = Math.floor(f);
        const w = f - i;
        const j = i + 1;
        o.x = p.px[i] + (p.px[j] - p.px[i]) * w - p.dz[i] * g * side;
        o.z = p.pz[i] + (p.pz[j] - p.pz[i]) * w + p.dx[i] * g * side;
        o.y = p.y[i] + (p.y[j] - p.y[i]) * w;
        o.hx = p.dx[i];
        o.hz = p.dz[i];
        o.slope = p.slope[i];
      };
      mv.shuttle = new Shuttle(7.5, p.length - 9.5, l.speed, way);
    } else mv.loop = new Loop(p);
    mv.shape = this.shapeFor(p);
    if (l.type === 'chair_lift') mv.seatScale = chairWidth(p.spec.seats);

    this.traceRopes(p, ropes);
  }

  /** Circles given in the frame of a model that is turned by `yaw` and stretched sideways. */
  private addSolids(c: number[], x: number, z: number, yaw: number, wide = 1) {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    for (let i = 0; i < c.length; i += 3) {
      const a = c[i] * wide;
      this.circles.push(x + a * cos + c[i + 1] * sin, z - a * sin + c[i + 1] * cos, c[i + 2]);
    }
  }

  private addTowers(mv: Moving, infra: Geo, signs: SignSheet, arm: Pool, train: Pool, steps: Pool) {
    const p = mv.profile;
    if (!p) return;
    const t = this.terrain;
    const m = new Matrix4();
    const q = new Matrix4();
    const ladderY = 3;
    for (const w of [...p.towers, ...p.guides]) {
      const spec = p.spec;
      const yaw = yawOf(w.dx, w.dz);
      let low = this.groundAt(w.x, w.z);
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) low = Math.min(low, this.groundAt(w.x + a * 0.9, w.z + b * 0.9));
      const padded = t.pisteDistance(w.x, w.z) > -7;
      addTower(infra, w, spec, low, padded);
      this.addSolids(towerSolids(w, spec, low, padded), w.x, w.z, yaw);
      const k = spec.type === 'drag_lift' ? 0.45 : spec.type === 'gondola' ? 1.25 : 1;
      if (spec.type === 'cable_car') continue;
      const armY = w.rope + (w.hold ? ARM_DROP : -ARM_DROP) * (spec.type === 'drag_lift' ? 0.5 : 1);
      if (spec.type !== 'drag_lift') {
        m.makeRotationY(yaw).setPosition(w.x, armY, w.z).multiply(q.makeScale(spec.gauge / REF_GAUGE, 1, 1));
        arm.add(m);
      }
      for (const s of [-1, 1]) {
        const x = w.x - w.dz * (spec.gauge / 2) * s;
        const z = w.z + w.dx * (spec.gauge / 2) * s;
        m.makeRotationY(yaw).setPosition(x, w.rope, z);
        // Uphill is -Z: a rising rope lifts the uphill end.
        m.multiply(q.makeRotationX(Math.atan((w.in + w.out) / 2)));
        if (w.hold) m.multiply(q.makeRotationZ(Math.PI));
        else if (s < 0) m.multiply(q.makeRotationY(Math.PI));
        m.multiply(q.makeScale(k, k, k));
        train.add(m);
      }
      if (spec.type !== 'drag_lift') {
        const [rb, rt] = towerRadius(armY - low, spec);
        const n = Math.floor((armY - low - ladderY) / 3);
        const lean = (rb - rt) / (armY - low);
        for (let i = 0; i < n; i++) {
          const y = low + ladderY + i * 3;
          m.makeRotationY(yaw).setPosition(w.x, y, w.z).multiply(q.makeTranslation(0, 0, rb - lean * (y - low) + 0.22)).multiply(q.makeRotationX(-lean));
          steps.add(m);
        }
      }
      if (!w.number) continue;
      // Number plate on both faces of the shaft.
      const plate = signs.label(`n${w.number}`, 60, 60, (cx, W, H) => {
        cx.fillStyle = '#f2f3f1';
        cx.fillRect(0, 0, W, H);
        cx.strokeStyle = '#1b1e20';
        cx.lineWidth = 3;
        cx.strokeRect(2.5, 2.5, W - 5, H - 5);
        cx.fillStyle = '#15181a';
        fitText(cx, String(w.number), W / 2, H / 2 + 2, W - 14, 40, 700);
      });
      const [rb, rt] = towerRadius(armY - low, spec);
      const py = Math.min(4.4, (armY - low) * 0.6);
      const rr = rb - ((rb - rt) * py) / (armY - low) + 0.03;
      const size = spec.type === 'drag_lift' ? 0.32 : 0.55;
      for (const s of [1, -1]) signs.board(plate, w.x - w.dx * rr * s, low + py, w.z - w.dz * rr * s, size, size, yaw + (s > 0 ? 0 : Math.PI));
    }
  }

  private shapeFor(p: Profile): Shape {
    const { type, seats, detachable, bubble } = p.spec;
    const key = type === 'chair_lift' ? `chair-${seats}-${detachable}-${bubble}` : type === 'drag_lift' ? `drag-${seats > 1}` : type;
    const old = this.shapes.get(key);
    if (old) return old;
    let s: Shape;
    if (type === 'chair_lift') {
      this.chairFarLods ??= this.shape('chair-far', [{ g: chairFar(), to: 2600, cap: 1200, cast: false }]);
      let bar = this.barLods.get(seats);
      if (!bar) this.barLods.set(seats, (bar = this.shape(`bar-${seats}`, [{ g: chairBar(seats), to: 75, cap: 40 }])));
      s = {
        near: this.shape(key, [{ g: chairNear(seats, detachable, bubble), to: 75, cap: 40 }, { g: chairMid(seats), to: 280, cap: 160 }]),
        far: this.chairFarLods, farScale: chairWidth(seats), bar,
        glass: bubble ? this.shape(`hood-${seats}`, [{ g: bubbleHood(seats), to: 260, cap: 120, cast: false }], this.glass) : null,
      };
    } else if (type === 'gondola') {
      this.cabinFarLods ??= this.shape('cabin-far', [{ g: cabinFar(GONDOLA), to: 3600, cap: 600, cast: false }]);
      s = {
        near: this.shape(key, [{ g: gondolaNear(), to: 70, cap: 30 }, { g: cabinMid(GONDOLA), to: 320, cap: 120 }]),
        far: this.cabinFarLods, farScale: 1, bar: null,
        glass: this.shape('cabin-glass', [{ g: cabinGlass(GONDOLA), to: 70, cap: 30, cast: false }], this.glass),
      };
    } else if (type === 'cable_car') {
      s = {
        near: this.shape(key, [{ g: tramNear(), to: 90, cap: 4 }, { g: cabinMid(TRAM, 3), to: 5000, cap: 8 }]),
        far: this.lods[this.lods.length - 1], farScale: 1, bar: null,
        glass: this.shape('tram-glass', [{ g: cabinGlass(TRAM), to: 90, cap: 4, cast: false }], this.glass),
      };
      s.far = s.near;
    } else {
      this.stick ??= this.shape('drag-cord', [{ g: unitCord(), to: 90, cap: 60, cast: false }]);
      this.tee ??= this.shape('drag-box', [{ g: dragBox(), to: 90, cap: 60 }]);
      s = {
        near: this.shape(key, [{ g: seats > 1 ? tBar() : platter(), to: 90, cap: 60 }, { g: dragFar(), to: 700, cap: 200, cast: false }]),
        far: this.tee, farScale: 1, bar: null, glass: null,
      };
    }
    this.shapes.set(key, s);
    return s;
  }

  /** Rope polylines: radius, then x, y, z. Dense at the sheaves, sparse on the spans. */
  private traceRopes(p: Profile, out: number[][]) {
    const g = p.spec.gauge / 2;
    const n = p.y.length;
    const tram = p.spec.type === 'cable_car';
    const r = tram ? 0.027 : p.spec.type === 'drag_lift' ? 0.01 : p.spec.type === 'gondola' ? 0.027 : 0.023;
    const dense = new Uint8Array(n);
    for (const t of [...p.towers, ...p.guides]) for (let i = Math.floor((t.s - p.spec.train - 2) / p.step); i <= (t.s + p.spec.train + 2) / p.step; i++) if (i >= 0 && i < n) dense[i] = 1;
    const line = (off: number, dy: number, from: number, to: number) => {
      const a: number[] = [r];
      for (let i = from; i <= to; i++) {
        if (i !== from && i !== to && !dense[i] && (i * p.step) % 6 >= p.step) continue;
        a.push(p.px[i] - p.dz[i] * off, p.y[i] + dy, p.pz[i] + p.dx[i] * off);
      }
      out.push(a);
    };
    if (tram) {
      for (const s of [-1, 1]) {
        for (const e of [-0.25, 0.25]) line(s * g + e, 0, 0, n - 1);
        line(s * g, -0.35, 0, n - 1);
      }
      return;
    }
    line(g, 0, 0, n - 1);
    line(-g, 0, 0, n - 1);
    if (p.spec.detachable) return;
    for (const [i, dir] of [[0, -1], [n - 1, 1]] as const) {
      const a: number[] = [r];
      for (let k = 0; k <= 16; k++) {
        const b = (k / 16) * Math.PI;
        const c = Math.cos(b) * g;
        const s = Math.sin(b) * g * dir;
        a.push(p.px[i] - p.dz[i] * c + p.dx[i] * s, p.y[i], p.pz[i] + p.dx[i] * c + p.dz[i] * s);
      }
      out.push(a);
    }
  }

  private addRopes(lines: number[][]) {
    let nv = 0;
    let ni = 0;
    for (const l of lines) {
      const n = (l.length - 1) / 3;
      nv += n * 2;
      ni += (n - 1) * 6;
    }
    if (!nv) return;
    const pos = new Float32Array(nv * 3);
    const dir = new Float32Array(nv * 3);
    const side = new Float32Array(nv * 3);
    const idx = new Uint32Array(ni);
    let v = 0;
    let q = 0;
    for (const l of lines) {
      const n = (l.length - 1) / 3;
      let run = 0;
      for (let i = 0; i < n; i++) {
        const a = 1 + Math.max(0, i - 1) * 3;
        const b = 1 + Math.min(n - 1, i + 1) * 3;
        const c = 1 + i * 3;
        let dx = l[b] - l[a];
        let dy = l[b + 1] - l[a + 1];
        let dz = l[b + 2] - l[a + 2];
        const len = Math.hypot(dx, dy, dz) || 1;
        dx /= len;
        dy /= len;
        dz /= len;
        if (i) run += Math.hypot(l[c] - l[c - 3], l[c + 1] - l[c - 2], l[c + 2] - l[c - 1]);
        for (const s of [-1, 1]) {
          pos.set([l[c], l[c + 1], l[c + 2]], v * 3);
          dir.set([dx, dy, dz], v * 3);
          side.set([s, l[0], run % 1000], v * 3);
          v++;
        }
        if (i) {
          const o = v - 4;
          idx.set([o, o + 1, o + 2, o + 1, o + 3, o + 2], q);
          q += 6;
        }
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('normal', new BufferAttribute(dir, 3));
    g.setAttribute('aDir', new BufferAttribute(dir, 3));
    g.setAttribute('aSide', new BufferAttribute(side, 3));
    g.setIndex(new BufferAttribute(idx, 1));
    this.addMesh(g, ropeMaterial(this.opts.patch), 'ropes', false);
    const mesh = this.statics[this.statics.length - 1];
    const size = new Vector3();
    mesh.onBeforeRender = (r: WebGLRenderer, _s, cam) => {
      const target = r.getRenderTarget();
      const h = target ? target.height : r.domElement.height;
      size.y = 1 / Math.max(0.01, cam.projectionMatrix.elements[5]);
      KIT.uKitPix.value = (2 * size.y) / Math.max(1, h);
    };
  }

  private addCarpet(g: Geo, l: Lift) {
    const n = l.line.length;
    const ax = l.line[0];
    const az = l.line[1];
    const bx = l.line[n - 2];
    const bz = l.line[n - 1];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    const t = this.terrain;
    const k = Math.max(2, Math.round(len / 3));
    const strip = (a: number, b: number, lift: number, drop: number) => {
      // Upper face and the two side faces down into the snow.
      for (let i = 0; i < k; i++) {
        const q = (j: number, o: number, y: number) => {
          const s = (j / k) * len;
          const x = ax + dx * s;
          const z = az + dz * s;
          return [x - dz * o, t.height(x, z) + y, z + dx * o] as const;
        };
        g.face(q(i, a, lift), q(i, b, lift), q(i + 1, b, lift), q(i + 1, a, lift));
        g.face(q(i, b, lift - drop), q(i + 1, b, lift - drop), q(i + 1, b, lift), q(i, b, lift));
        g.face(q(i + 1, a, lift - drop), q(i, a, lift - drop), q(i, a, lift), q(i + 1, a, lift));
      }
    };
    g.use(MATS.rubber);
    strip(-0.32, 0.32, 0.13, 0.4);
    g.use({ ...MATS.galvanised, snow: 0 });
    strip(-0.62, -0.32, 0.17, 0.5);
    strip(0.32, 0.62, 0.17, 0.5);
    g.use({ ...MATS.yellow, snow: 0 });
    for (const [x, z, s] of [[ax, az, -1], [bx, bz, 1]] as const) {
      g.push().move(x + dx * s * 0.6, t.height(x, z), z + dz * s * 0.6).ry(yawOf(dx, dz)).box(0, 0.1, 0, 1.5, 0.5, 1.3, 0.08).pop();
    }
  }

  private addRailway(mv: Moving, g: Geo) {
    const rail = buildRail(mv.lift.line, this.terrain);
    mv.rail = rail;
    const n = rail.x.length;
    const step = rail.step;
    const at = (i: number) => {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      const l = Math.hypot(rail.x[b] - rail.x[a], rail.z[b] - rail.z[a]) || 1;
      return [(rail.x[b] - rail.x[a]) / l, (rail.z[b] - rail.z[a]) / l] as const;
    };
    const p = (i: number, off: number, y: number) => {
      const [dx, dz] = at(i);
      return [rail.x[i] - dz * off, rail.y[i] + y, rail.z[i] + dx * off] as const;
    };
    const t = this.terrain;
    for (let i = 0; i + 1 < n; i++) {
      // Snow-covered bed, rails and rack; shoulders run down into the ground.
      g.use(MATS.snow);
      g.face(p(i, -1.9, -0.16), p(i, 1.9, -0.16), p(i + 1, 1.9, -0.16), p(i + 1, -1.9, -0.16));
      for (const s of [-1, 1]) {
        const foot = (j: number) => {
          const q = p(j, s * 4.6, 0);
          return [q[0], Math.min(rail.y[j] - 0.16, t.height(q[0], q[2])) - 0.25, q[2]] as const;
        };
        const a = p(i, s * 1.9, -0.16);
        const b = p(i + 1, s * 1.9, -0.16);
        if (s > 0) g.face(a, foot(i), foot(i + 1), b);
        else g.face(foot(i), a, b, foot(i + 1));
      }
      g.use(MATS.darkSteel);
      for (const [o, w, h] of [[-0.5, 0.035, 0], [0.5, 0.035, 0], [0, 0.05, -0.04]]) {
        g.face(p(i, o - w, h), p(i, o + w, h), p(i + 1, o + w, h), p(i + 1, o - w, h));
        g.face(p(i, o + w, h - 0.14), p(i + 1, o + w, h - 0.14), p(i + 1, o + w, h), p(i, o + w, h));
        g.face(p(i + 1, o - w, h - 0.14), p(i, o - w, h - 0.14), p(i, o - w, h), p(i + 1, o - w, h));
      }
      // Overhead line masts.
      if (i % Math.max(1, Math.round(36 / step)) === 0) {
        const [dx, dz] = at(i);
        const m = p(i, 2.6, 0);
        const base = Math.min(t.height(m[0], m[2]), rail.y[i]) - 0.5;
        g.use(MATS.galvanised);
        g.cyl([m[0], base, m[2]], [m[0], rail.y[i] + 6.3, m[2]], 0.13, 0.1, 6, false);
        this.circles.push(m[0], m[2], 0.13);
        g.push().move(rail.x[i], rail.y[i] + 5.7, rail.z[i]).ry(yawOf(dx, dz)).box(1.3, 0, 0, 2.6, 0.07, 0.07).pop();
      }
    }
    const wire: number[] = [0.008];
    for (let i = 0; i < n; i += 2) wire.push(rail.x[i], rail.y[i] + 5.55, rail.z[i]);
    this.railWires.push(wire);
    const tmp = { x: 0, y: 0, z: 0 };
    const tmp2 = { x: 0, y: 0, z: 0 };
    mv.shuttle = new Shuttle(19, rail.length - 19, mv.lift.speed, (s, _side, o) => {
      railAt(rail, s - 5, tmp);
      railAt(rail, s + 5, tmp2);
      const l = Math.hypot(tmp2.x - tmp.x, tmp2.z - tmp.z) || 1;
      o.hx = (tmp2.x - tmp.x) / l;
      o.hz = (tmp2.z - tmp.z) / l;
      o.slope = (tmp2.y - tmp.y) / l;
      railAt(rail, s, tmp);
      o.x = tmp.x;
      o.y = tmp.y + 0.95;
      o.z = tmp.z;
    });
    const key = 'train';
    let s = this.shapes.get(key);
    if (!s) {
      const near = cabinNear(TRAIN);
      undercarriage(near);
      const mid = cabinMid(TRAIN, 2);
      mid.use(MATS.machine).box(0, -0.5, 0, 2.2, 0.75, 13);
      const lods = this.shape(key, [{ g: near, to: 110, cap: 6 }, { g: mid, to: 5000, cap: 12 }]);
      s = { near: lods, far: lods, farScale: 1, bar: null, glass: this.shape('train-glass', [{ g: cabinGlass(TRAIN), to: 110, cap: 6, cast: false }], this.glass) };
      this.shapes.set(key, s);
    }
    mv.shape = s;
  }
  private readonly railWires: number[][] = [];

  /** All levelled areas at once: neighbours have to know each other, and towers stand on them. */
  private level() {
    for (const z of this.zones) {
      const { profile, lift } = this.lifts[z.lift];
      if (profile && lift.type !== 'funicular' && lift.type !== 'magic_carpet') this.fills.push(this.fill(z, z.top ? profile.y1 : profile.y0));
    }
  }

  private addStations(infra: Geo, signs: SignSheet) {
    const make = new Map<string, Pool>();
    const get = (key: string, build: (detail: boolean) => Geo) => {
      let p = make.get(key);
      if (!p) {
        p = this.pool(key, [{ g: build(true), to: 190, cap: 8 }, { g: build(false), to: 4500, cap: 48, cast: false }]);
        make.set(key, p);
      }
      return p;
    };
    const m = new Matrix4();
    const s = new Matrix4();
    const gates = this.pool('queue', [{ g: queueGates(), to: 130, cap: 12 }]);
    for (const z of this.zones) {
      const mv = this.lifts[z.lift];
      const { spec } = z;
      const l = mv.lift;
      const right = (a: number, b: number) => ({ x: z.x + z.dx * a - z.dz * b, z: z.z + z.dz * a + z.dx * b });
      const y = mv.profile ? (z.top ? mv.profile.y1 : mv.profile.y0) : 0;
      const yaw = yawOf(z.dx, z.dz);
      const [r, g, b] = mv.tint;
      let wait = right(4, spec.gauge / 2 + 4.5);
      if (l.type === 'funicular') {
        const rail = mv.rail!;
        const p = { x: 0, y: 0, z: 0 };
        const n = { x: 0, y: 0, z: 0 };
        railAt(rail, z.top ? rail.length - 19 : 19, p);
        railAt(rail, z.top ? rail.length - 24 : 24, n);
        const k = Math.hypot(n.x - p.x, n.z - p.z) || 1;
        const dx = (n.x - p.x) / k;
        const dz = (n.z - p.z) / k;
        m.makeRotationY(yawOf(dx, dz)).setPosition(p.x, p.y + 0.95, p.z);
        // The platform is on the outer side of both ends of the train.
        if (z.top) m.multiply(s.makeRotationY(Math.PI));
        get('station-rail', trainStation).add(m, r, g, b);
        const side = z.top ? -1 : 1;
        wait = { x: p.x - dz * 4.4 * side, z: p.z + dx * 4.4 * side };
      } else if (l.type !== 'magic_carpet') {
        const W = spec.gauge / REF_GAUGE;
        m.makeRotationY(yaw).setPosition(z.x, y, z.z);
        if (l.type === 'chair_lift') {
          m.multiply(s.makeScale(W, 1, 1));
          if (spec.detachable) get('station-chair', (d) => chairTerminal(spec.railUp, spec.terminal, d)).add(m, r, g, b);
          else get('station-fixed', (d) => fixedTerminal(spec.railUp, d)).add(m, r, g, b);
        } else if (l.type === 'gondola') {
          if (z.enclosed) get('station-gondola', (d) => gondolaTerminal(spec.railUp, spec.terminal, d, true)).add(m, r, g, b);
          else get('station-gondola-open', (d) => gondolaTerminal(spec.railUp, spec.terminal, d, false)).add(m, r, g, b);
        } else if (l.type === 'cable_car') get('station-tram', (d) => tramTerminal(spec.railUp, d)).add(m, r, g, b);
        else get('station-drag', (d) => dragTerminal(spec.railUp, d)).add(m, r, g, b);
        const fill = this.fills.find((f) => f.z === z)!;
        this.mound(infra, fill);
        this.addSolids(stationSolids(spec, z.enclosed), z.x, z.z, yaw, l.type === 'chair_lift' ? W : 1);
        if (!z.top && l.type !== 'drag_lift') {
          // Lanes lead from the queue to the loading side.
          const off = queueOffset(z);
          const at = right(4, off);
          const gy = Math.max(this.terrain.height(at.x, at.z), this.moundHeight(fill, at.x, at.z));
          m.makeRotationY(yaw + Math.PI / 2).setPosition(at.x, gy, at.z);
          gates.add(m, r, g, b);
          wait = right(4.5, off + 2.2);
          this.nameBoard(signs, l, at.x - z.dz * 0.075, gy + 2.72, at.z + z.dx * 0.075, 5.0, 0.52, yaw + Math.PI / 2);
        } else if (!z.top) wait = right(1.5, spec.gauge / 2 + 3);
        this.stationName(signs, z, l, y, yaw);
      }
      if (!z.top) this.wait[z.lift] = wait;
    }
  }

  private nameBoard(signs: SignSheet, l: Lift, x: number, y: number, z: number, w: number, h: number, yaw: number) {
    const r = signs.label(`name-${l.id}`, 340, 44, (c, W, H) => {
      c.fillStyle = '#22282c';
      c.fillRect(-2, -2, W + 4, H + 4);
      c.fillStyle = '#f4f6f6';
      fitText(c, l.name, W / 2, H / 2 + 2, W - 24, 30, 700);
    });
    signs.board(r, x, y, z, w, h, yaw);
  }

  private stationName(signs: SignSheet, z: StationZone, l: Lift, y: number, yaw: number) {
    const { spec } = z;
    if (l.type === 'drag_lift') return;
    if (z.enclosed) {
      const back = -z.back - 1.4;
      const h = l.type === 'gondola' ? 7.0 : 12.4;
      this.nameBoard(signs, l, z.x - z.dx * (back + 0.04), y + h, z.z - z.dz * (back + 0.04), 7, 0.9, yaw);
      return;
    }
    if (l.type !== 'chair_lift' || !spec.detachable) return;
    const off = (REF_GAUGE / 2 + 1.25) * (spec.gauge / REF_GAUGE) + 0.05;
    for (const s of [-1, 1])
      this.nameBoard(signs, l, z.x + z.dx * 5 - z.dz * off * s, y + spec.railUp + 2.22, z.z + z.dz * 5 + z.dx * off * s, 6, 0.7, yaw + (Math.PI / 2) * s);
  }

  /** Areas in which groundAt can differ from the terrain. */
  get footprints(): { x: number; z: number; r: number }[] {
    return this.fills.map((f) => ({ x: f.z.x, z: f.z.z, r: f.reach }));
  }

  /** Height of the walkable surface: the terrain with the levelled station areas on top; on a platform the level of the belts. */
  groundAt(x: number, z: number): number {
    let y = this.terrain.height(x, z);
    for (const f of this.fills) {
      const dx = x - f.z.x;
      const dz = z - f.z.z;
      if (dx * dx + dz * dz < f.reach * f.reach) {
        const h = this.moundHeight(f, x, z, false);
        // Rounded where the bank meets the slope: skis bridge what the groomer leaves there.
        const edge = Math.max(0, 1 - Math.abs(y - h) / 0.2);
        y = Math.max(y, h + 0.04 * Math.max(0, 1 - Math.abs(f.y - 0.03 - h) / 0.3)) + 0.05 * edge * edge * Math.min(1, coreDistance(f.z, x, z) / 1.5);
      }
    }
    return y;
  }

  /** The higher the fill, the longer it runs out: people ski over the banks, so they are groomed to about 1 in 4. */
  private fill(z: StationZone, y: number): Fill {
    const over = (a: number, b: number) => y - this.terrain.height(z.x + z.dx * a - z.dz * b, z.z + z.dz * a + z.dx * b);
    const run = (d: number, max: number) => Math.min(max, Math.max(11, 3.6 * d));
    const w = z.halfW + 3.5;
    let side = 0;
    let back = 0;
    let front = 0;
    for (let k = 0; k <= 6; k++) {
      const a = z.back + ((z.front - z.back) * k) / 6;
      const b = -w + (2 * w * k) / 6;
      side = Math.max(side, over(a, w + 8), over(a, -w - 8));
      back = Math.max(back, over(z.back - 8, b));
      front = Math.max(front, over(z.front + 8, b));
    }
    const f = { z, y, side: run(side, 32), back: run(back, 32), front: run(front, 14), reach: 0, cap: this.carrierCap(z) };
    const q = this.hasQueue(z) ? queueOffset(z) + 11 : w;
    f.reach = Math.hypot(Math.max(z.front + f.front, f.back - z.back), Math.max(w, q) + f.side);
    return f;
  }

  /** Carriers leave the platform at ankle height; the snow has to fall away below them faster than the rope does. */
  private carrierCap(z: StationZone): Float32Array {
    const cap = new Float32Array(17).fill(1e6);
    const l = this.lifts[z.lift];
    if (!l.loop || l.lift.type === 'drag_lift') return cap;
    const drop = l.lift.type === 'gondola' ? 4.05 : 3.45;
    const o = newPose();
    for (let t = 0; t < l.loop.total; t += 0.2) {
      l.loop.at(t, o);
      const a = (o.x - z.x) * z.dx + (o.z - z.z) * z.dz - z.front;
      if (a < -1 || a > 17) continue;
      const y = o.y - drop - Math.min(3, 0.3 + Math.max(0, a) * 0.25);
      for (const i of [Math.floor(a), Math.floor(a) + 1]) if (i >= 0 && i < 17) cap[i] = Math.min(cap[i], y);
    }
    return cap;
  }

  /** `foot`: with the sharp foot that gives the drawn bank a clean edge. */
  private moundHeight(f: Fill, px: number, pz: number, foot = true): number {
    const { z, y } = f;
    const a = (px - z.x) * z.dx + (pz - z.z) * z.dz;
    const b = (px - z.x) * -z.dz + (pz - z.z) * z.dx;
    let out = Math.hypot(Math.max(0, (a - z.front) / f.front, (z.back - a) / f.back), Math.max(0, Math.abs(b) - z.halfW - 3.5) / f.side);
    if (this.hasQueue(z)) out = Math.min(out, Math.hypot(Math.max(0, (a - 9) / f.front, (-1 - a) / f.back), Math.max(0, -b, b - queueOffset(z) - 11) / f.side));
    const g = this.terrain.height(px, pz);
    const w = smooth01(out);
    let h = (y - 0.03) * (1 - w) + (g - 0.12) * w;
    // The foot of the bank drops off quickly, so that it meets the slope in a clean line.
    const core = coreDistance(z, px, pz);
    if (foot) h -= Math.max(0, 0.07 - (h - g)) * 3 * Math.min(1, core / 1.5);
    // Between two stations the bank of the higher one ends at the platform of the lower one.
    for (const o of this.fills) {
      if (o === f || h < o.y - 0.06) continue;
      const other = coreDistance(o.z, px, pz);
      if (other > 10) continue;
      const k = smooth01(core / (core + other + 1e-6)) * (1 - smooth01(other / 10));
      h += (o.y - 0.06 - h) * k;
    }
    const d = a - z.front;
    if (d <= 0) return h;
    const i = Math.min(15, Math.floor(d));
    const k = Math.min(1, d - i);
    const cap = Math.min(h, f.cap[i] + (f.cap[i + 1] - f.cap[i]) * k);
    // Only the strip under the carriers is cut out, with banks that skis can cross.
    return cap + (h - cap) * smooth01((Math.abs(b) - z.spec.gauge / 2 - 1.6) / 5);
  }

  private hasQueue(z: StationZone) {
    return !z.top && z.spec.type !== 'drag_lift';
  }

  /** Prepared snow that levels the platform and runs out on the slope. */
  private mound(geo: Geo, f: Fill) {
    const { z } = f;
    const C = 1.8;
    const a0 = z.back - f.back;
    const a1 = z.front + f.front;
    const b0 = -z.halfW - 3.5 - f.side;
    const na = Math.ceil((a1 - a0) / C);
    const b1 = this.hasQueue(z) ? Math.max(-b0, queueOffset(z) + 11 + f.side) : -b0;
    const nb = Math.ceil((b1 - b0) / C);
    const w = na + 1;
    const H = new Float32Array(w * (nb + 1));
    const up = new Uint8Array(w * (nb + 1));
    const X = (i: number, j: number) => z.x + z.dx * (a0 + i * C) - z.dz * (b0 + j * C);
    const Z = (i: number, j: number) => z.z + z.dz * (a0 + i * C) + z.dx * (b0 + j * C);
    for (let j = 0; j <= nb; j++)
      for (let i = 0; i <= na; i++) {
        const x = X(i, j);
        const q = Z(i, j);
        H[j * w + i] = this.moundHeight(f, x, q);
        up[j * w + i] = H[j * w + i] > this.terrain.height(x, q) - 0.02 ? 1 : 0;
      }
    geo.use(MATS.snow);
    const id = new Int32Array(w * (nb + 1)).fill(-1);
    const vert = (i: number, j: number) => {
      const o = j * w + i;
      if (id[o] < 0) {
        const hx = (H[j * w + Math.min(na, i + 1)] - H[j * w + Math.max(0, i - 1)]) / (2 * C);
        const hz = (H[Math.min(nb, j + 1) * w + i] - H[Math.max(0, j - 1) * w + i]) / (2 * C);
        const x = X(i, j);
        const q = Z(i, j);
        id[o] = geo.vert(x, H[o], q, -(z.dx * hx - z.dz * hz), 1, -(z.dz * hx + z.dx * hz), x, q);
      }
      return id[o];
    };
    for (let j = 0; j < nb; j++)
      for (let i = 0; i < na; i++) {
        const o = j * w + i;
        if (!(up[o] || up[o + 1] || up[o + w] || up[o + w + 1])) continue;
        const a = vert(i, j);
        const b = vert(i + 1, j);
        const c = vert(i + 1, j + 1);
        const d = vert(i, j + 1);
        geo.tri(a, c, b);
        geo.tri(a, d, c);
      }
  }

  /* --------------------------------------------------------------- runtime */

  update(dt: number, focus: V3, camera: Camera): void {
    const next = this.plan?.index ?? this.unplanned(focus.x, focus.z);
    if (next >= 0) this.planExit(next, 2);
    const t0 = performance.now();
    this.time += dt;
    const v = this.view.set(camera);
    for (const l of this.lods) l.begin();
    for (const p of this.pools) p.emit(v);
    for (const l of this.lifts) {
      if (l.rider < 0) l.clock += dt;
      if (l.shape) this.drawCarriers(l, v);
    }
    for (const l of this.lods) l.end();
    void focus;
    this.stats.ms = performance.now() - t0;
  }

  private compose(p: CarrierPose, th: number, roll: number) {
    const m = this.m;
    const c = Math.cos(th);
    const s = Math.sin(th);
    // Columns: right, up, back; the roll is small, so first order is enough.
    m[0] = -p.hz; m[1] = roll; m[2] = p.hx;
    m[4] = -p.hx * s + p.hz * roll; m[5] = c; m[6] = -p.hz * s - p.hx * roll;
    m[8] = -p.hx * c; m[9] = -s; m[10] = -p.hz * c;
    m[12] = p.x; m[13] = p.y; m[14] = p.z; m[15] = 1;
  }

  /** this.m2 = this.m * (translate(x, y, z) * rotX(a)) with the first axis scaled. */
  private child(x: number, y: number, z: number, a: number, sx = 1, sy = 1) {
    const m = this.m;
    const o = this.m2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (let k = 0; k < 3; k++) {
      const X = m[k];
      const Y = m[4 + k];
      const Z = m[8 + k];
      o[k] = X * sx;
      o[4 + k] = (Y * c + Z * s) * sy;
      o[8 + k] = Z * c - Y * s;
      o[12 + k] = m[12 + k] + X * x + Y * y + Z * z;
    }
    o[15] = 1;
  }

  private drawCarriers(l: Moving, v: View) {
    const shape = l.shape!;
    const near = shape.near;
    const [r, g, b] = l.tint;
    const dl = v.dist(l.cx, l.cy, l.cz) - l.r;
    const last = Math.max(near.to[near.to.length - 1], shape.far.to[0]) * v.zoom;
    if (dl > last) return;
    if (dl > 0 && !v.sees(l.cx, l.cy, l.cz, l.r)) return;
    const p = this.pose;
    const loop = l.loop;
    const n = loop ? loop.count : l.rail ? 2 : 2;
    const type = l.lift.type;
    for (let k = 0; k < n; k++) {
      if (loop) loop.at(l.clock + k * loop.headway, p);
      else l.shuttle!.at(l.clock, k as 0 | 1, p);
      const d = v.dist(p.x, p.y - 2.5, p.z);
      if (d > last || (d > 60 && !v.sees(p.x, p.y - 2.5, p.z, type === 'cable_car' ? 9 : 4.5))) continue;
      const mine = k === l.rider;
      // While the rider gets in or out, the camera passes through the carrier.
      if (mine && !l.held && d < (type === 'cable_car' ? 5 : 2.6)) continue;
      if (l.rail) {
        this.drawTrain(l, p, d, v, k as 0 | 1);
        continue;
      }
      const free = 1 - p.dock;
      const sway = mine ? l.sway : free * 0.014 * Math.sin(this.time * 1.7 + k * 2.4 + l.index);
      this.compose(p, sway, free * 0.01 * Math.sin(this.time * 1.13 + k * 1.7));
      const level = near.level(d, v.zoom);
      if (type === 'drag_lift') {
        this.drawDrag(l, p, k, level, mine && l.held);
        continue;
      }
      if (level < 0) {
        if (d < shape.far.to[0] * v.zoom) {
          this.child(0, 0, 0, 0, shape.farScale);
          shape.far.put(0, this.m2, 0, r, g, b, k);
        }
        continue;
      }
      near.put(level, this.m, 0, r, g, b, k);
      if (shape.glass && !shape.bar && shape.glass.level(d, v.zoom) >= 0) shape.glass.put(0, this.m, 0, 0.012, 0.02, 0.024, 1);
      if (shape.bar && loop) {
        // Bars go up before the stations and come down once the chair has left.
        const q = (((l.clock + k * loop.headway) % loop.total) + loop.total) % loop.total;
        const down = smooth01((q - loop.tBoard - 3) / 2.5) * smooth01((loop.tUnload - 4 - q) / 2.5);
        const back = q > loop.tTop ? 1 : 0;
        const open = (1 - down) * (1 - back);
        if (level === 0) {
          this.child(BAR_PIVOT[0], BAR_PIVOT[1], BAR_PIVOT[2], open * 1.75);
          shape.bar.put(0, this.m2, 0, r, g, b, k);
        }
        if (shape.glass && shape.glass.level(d, v.zoom) >= 0) {
          this.child(BAR_PIVOT[0], BAR_PIVOT[1], BAR_PIVOT[2], open * 1.55);
          shape.glass.put(0, this.m2, 0, 0.05, 0.07, 0.085, 1);
        }
      }
    }
  }

  private drawTrain(l: Moving, p: CarrierPose, d: number, v: View, k: 0 | 1) {
    // Two cars; the second train follows the same track, so only one is on the way.
    if (k === 1) return;
    const shape = l.shape!;
    const [r, g, b] = l.tint;
    const level = shape.near.level(d, v.zoom);
    if (level < 0) return;
    const pitch = Math.atan(p.slope);
    this.compose(p, pitch, 0);
    for (const o of [-7.9, 7.9]) {
      this.child(0, 0, o, 0);
      shape.near.put(level, this.m2, 0, r, g, b, k);
      if (level === 0) shape.glass!.put(0, this.m2, 0, 0.012, 0.02, 0.024, 1);
    }
  }

  private drawDrag(l: Moving, p: CarrierPose, k: number, level: number, mine: boolean) {
    const near = l.shape!.near;
    if (level === 1) near.put(1, this.m, 0, 1, 1, 1, k);
    if (level !== 0) return;
    this.tee!.put(0, this.m, 0, 1, 1, 1, k);
    const m = this.m;
    // Cord from the spring box to the top of the stem.
    const ax = m[12] - m[4] * 0.75;
    const ay = m[13] - m[5] * 0.75;
    const az = m[14] - m[6] * 0.75;
    let bx = ax;
    let by = ay - 0.35;
    let bz = az;
    if (mine) {
      const hx = l.hip.x;
      const hy = l.hip.y;
      const hz = l.hip.z;
      let ux = ax - hx;
      let uy = ay - hy;
      let uz = az - hz;
      const len = Math.hypot(ux, uy, uz) || 1;
      ux /= len;
      uy /= len;
      uz /= len;
      bx = hx + ux * 1.05;
      by = hy + uy * 1.05;
      bz = hz + uz * 1.05;
      this.along(ux, uy, uz, p, hx, hy, hz, 1);
    } else this.along(0, 1, 0, p, bx, by - 1.05, bz, 1);
    near.put(0, this.m2, 0, 1, 1, 1, k);
    const dx = ax - bx;
    const dy = ay - by;
    const dz = az - bz;
    const len = Math.hypot(dx, dy, dz) || 1;
    this.along(dx / len, dy / len, dz / len, p, bx, by, bz, len);
    this.stick!.put(0, this.m2, 0, 1, 1, 1, k);
  }

  /** Matrix whose Y axis is a given direction, scaled by `len`, at a point; X stays level across the line. */
  private along(ux: number, uy: number, uz: number, p: CarrierPose, x: number, y: number, z: number, len: number) {
    const o = this.m2;
    const rx = -p.hz;
    const rz = p.hx;
    o[0] = rx; o[1] = 0; o[2] = rz;
    o[4] = ux * len; o[5] = uy * len; o[6] = uz * len;
    o[8] = 0 * uz - rz * uy; o[9] = rz * ux - rx * uz; o[10] = rx * uy;
    o[12] = x; o[13] = y; o[14] = z; o[15] = 1;
  }

  /** The nearest boarding area. */
  nearest(x: number, z: number, within = 40): { index: number; distance: number } | null {
    let best = -1;
    let d = within;
    for (let i = 0; i < this.wait.length; i++) {
      const w = this.wait[i];
      if (!w) continue;
      const q = Math.hypot(w.x - x, w.z - z);
      if (q < d) {
        d = q;
        best = i;
      }
    }
    return best < 0 ? null : { index: best, distance: d };
  }

  /** Where people wait for a lift. */
  boarding(index: number): { x: number; z: number } {
    return this.wait[index];
  }

  /** Prepares the ways off the lifts, which `update` then works out. `solids`: more obstacles, x, z, radius. */
  planExits(...solids: ArrayLike<number>[]): void {
    this.exits.length = 0;
    this.plan = null;
    this.planner = new ExitPlanner({
      resort: this.resort, terrain: this.terrain, ground: (x, z) => this.groundAt(x, z), zones: this.zones, profiles: this.lifts.map((l) => l.profile),
      solids: [this.solids, ...solids],
    });
  }

  /** Works on the plan of one lift, for `budget` milliseconds. */
  private planExit(index: number, budget: number): void {
    if (this.exits[index]) return;
    if (!this.planner) this.planExits();
    if (this.plan?.index !== index) this.plan = { index, work: this.planner!.plan(this.lifts[index].top, this.unloading(this.lifts[index])) };
    const end = performance.now() + budget;
    do {
      const r = this.plan.work.next();
      if (r.done) {
        this.exits[index] = r.value;
        this.plan = null;
        return;
      }
    } while (performance.now() < end);
  }

  /** The lift without a plan whose entrance is nearest to a point; -1 when all are planned. */
  private unplanned(x: number, z: number): number {
    let k = -1;
    let d = Infinity;
    for (let i = 0; i < this.lifts.length; i++) {
      const e = this.exits[i] ? Infinity : (this.wait[i].x - x) ** 2 + (this.wait[i].z - z) ** 2;
      if (e < d) {
        d = e;
        k = i;
      }
    }
    return k;
  }

  /** The place of the rider at the moment of getting off, with the directions in which one can leave it, best first. */
  private unloading(l: Moving): Unloading[] {
    const { top, lift } = l;
    const p = newPose();
    const n = lift.line.length;
    if (l.loop) l.loop.at(l.loop.tUnload, p);
    else if (l.shuttle) l.shuttle.at(l.shuttle.run, 0, p);
    else {
      p.x = lift.line[n - 2];
      p.z = lift.line[n - 1];
      p.hx = -top.dx;
      p.hz = -top.dz;
    }
    const o = riderOffset(lift);
    const x = p.x - p.hz * o.x - p.hx * o.z;
    const z = p.z + p.hx * o.x - p.hz * o.z;
    // Cabins let people out through the side of the hall, chairs straight ahead.
    const door = lift.type === 'gondola' ? 4 : lift.type === 'cable_car' ? 3 : lift.type === 'funicular' ? 1.6 : 0;
    const on = { x, z, hx: -top.dx, hz: -top.dz, door: 0 };
    if (!door) return [on];
    const side = Math.sign((x - top.x) * -top.dz + (z - top.z) * top.dx) || 1;
    const out = { x, z, hx: -top.dz * side, hz: top.dx * side, door };
    // An open terminal also lets people walk on along the platform.
    return lift.type === 'gondola' && !top.enclosed ? [out, on] : [out];
  }

  /** Starts a ride. The player walks from `from` when that is close to the boarding area, otherwise from its entrance. */
  board(index: number, from?: { x: number; z: number }): LiftRide {
    const l = this.lifts[index];
    if (this.active && !this.active.done) this.active.skip();
    const { lift, profile: p, top } = l;
    const type = lift.type;
    const kind = type === 'drag_lift' ? 'drag' : type === 'magic_carpet' ? 'belt' : type === 'funicular' ? 'rail' : 'hang';
    const seatDrop = type === 'gondola' ? 3.9 : type === 'cable_car' ? 8.2 : type === 'chair_lift' ? 3.0 : 0;
    const stand = type === 'chair_lift' ? 0.48 : type === 'drag_lift' ? 0.9 : type === 'magic_carpet' ? 0.15 : 0.02;
    const offset = riderOffset(lift);
    const n = lift.line.length;
    const belt = l.loop || l.shuttle ? undefined : { x0: lift.line[0], z0: lift.line[1], x1: lift.line[n - 2], z1: lift.line[n - 1], speed: lift.speed };
    this.planExit(index, Infinity);
    const exit = this.exits[index];
    const towers = new Float32Array(p && l.loop ? p.towers.length : 0);
    if (p && l.loop) {
      const q = newPose();
      p.towers.forEach((t, i) => {
        let lo = 0;
        let hi = l.loop!.tTop;
        for (let k = 0; k < 24; k++) {
          const mid = (lo + hi) / 2;
          l.loop!.at(mid, q);
          const s = (q.x - lift.line[0]) * t.dx + (q.z - lift.line[1]) * t.dz;
          const at = (t.x - lift.line[0]) * t.dx + (t.z - lift.line[1]) * t.dz;
          if (s < at) lo = mid;
          else hi = mid;
        }
        towers[i] = lo;
      });
    }
    const gate = this.wait[index];
    const w = from && Math.hypot(from.x - gate.x, from.z - gate.z) < 14 ? { x: from.x, z: from.z } : this.entry(l, gate);
    const ground = (z: StationZone) => platformHeight(this.terrain, z.x, z.z, z.dx, z.dz, 2);
    const y0 = p ? p.y0 : l.rail ? l.rail.y[4] + 0.95 : ground(l.bottom);
    const y1 = p ? p.y1 : l.rail ? l.rail.y[l.rail.y.length - 5] + 0.95 : ground(top);
    this.active = new Ride({
      lift, car: l, terrain: this.terrain, ground: (x, z) => this.groundAt(x, z), wait: w, exit, deck: l.rail ? 6.6 : 0, seatDrop, stand, offset, platform0: y0, platform1: y1, towers, kind, belt,
      release: () => {
        this.active = null;
      },
    });
    return this.active;
  }

  /** Behind the gates, at most 7 m from the loading board. */
  private entry(l: Moving, gate: { x: number; z: number }) {
    if (!l.loop) return gate;
    const p = l.loop.at(l.loop.tBoard, newPose());
    const d = Math.hypot(gate.x - p.x, gate.z - p.z);
    const k = Math.min(1, 7 / (d || 1));
    return { x: p.x + (gate.x - p.x) * k, z: p.z + (gate.z - p.z) * k };
  }

  noiseAt(x: number, y: number, z: number): number {
    let sum = 0;
    for (const l of this.lifts) {
      const dx = x - l.cx;
      const dz = z - l.cz;
      if (dx * dx + dz * dz > (l.r + 90) * (l.r + 90)) continue;
      for (const s of l.bottom && l.top ? [l.bottom, l.top] : []) {
        const d2 = (x - s.x - s.dx * 6) ** 2 + (z - s.z - s.dz * 6) ** 2;
        sum += (l.lift.type === 'magic_carpet' ? 0.25 : 0.9) / (1 + d2 / 180);
      }
      if (!l.profile) continue;
      for (const t of l.profile.towers) {
        const d2 = (x - t.x) ** 2 + (y - t.rope) ** 2 + (z - t.z) ** 2;
        if (d2 < 3600) sum += 0.45 / (1 + d2 / 45);
      }
    }
    return Math.min(1, sum);
  }

  /** Shapes, triangles and measured rope geometry, for the test page and reports. */
  report() {
    return this.lifts.map((l) => ({
      name: l.lift.name, type: l.lift.type, seats: l.lift.seats, length: Math.round(l.profile?.length ?? l.rail?.length ?? 0),
      towers: l.profile?.towers.length ?? 0, minClear: l.profile?.minClear ?? NaN, need: l.profile?.spec.clear ?? NaN,
      maxBreakDeg: ((l.profile?.maxBreak ?? NaN) * 180) / Math.PI, span: Math.round(l.profile?.longestSpan ?? 0),
      highest: Math.max(0, ...(l.profile?.towers.map((t) => t.rope - t.ground) ?? [])), hold: l.profile?.towers.filter((t) => t.hold).length ?? 0,
      carriers: l.loop?.count ?? 2, headway: l.loop?.headway ?? 0,
    }));
  }

  dispose(): void {
    for (const l of this.lods) l.dispose();
    for (const m of this.statics) {
      m.geometry.dispose();
      (m.material as Material).dispose();
    }
    this.glass.dispose();
    this.solid.dispose();
    this.root.removeFromParent();
  }
}

function unitCord(): Geo {
  const g = new Geo(40);
  g.use(MATS.black).cyl([0, 0, 0], [0, 1, 0], 0.006, 0.006, 5, false);
  return g;
}

function undercarriage(g: Geo) {
  g.use(MATS.machine).box(0, -0.42, 0, 2.3, 0.5, 13.6, 0.04);
  for (const z of [-5.2, 5.2]) {
    g.use(MATS.darkSteel).box(0, -0.62, z, 1.7, 0.34, 2.9, 0.03);
    for (const a of [-1, 1]) for (const s of [-1, 1]) g.cyl([s * 0.44, -0.6, z + a * 0.95], [s * 0.56, -0.6, z + a * 0.95], 0.35, 0.35, 20);
  }
  g.use(MATS.galvanised);
  for (const s of [-1, 1]) for (const z of [-7.62, 7.62]) g.cyl([s * 0.75, -0.25, z], [s * 0.75, -0.25, z + Math.sign(z) * 0.25], 0.09, 0.13, 10);
  // Pantograph and roof gear.
  g.use(MATS.grey).box(0, 3.05, -2.5, 1.5, 0.22, 2.6, 0.04);
  g.use(MATS.darkSteel);
  g.tube([[0, 3.0, 2.6], [0, 3.55, 1.5], [0, 4.5, 2.5]], 0.03, 6);
  g.box(0, 4.55, 2.5, 1.4, 0.04, 0.25);
  g.snowCap(0, 2.92, 4.6, 1.7, 4.2, 0.12, 0, 3);
}

/** Spot of the rider in or behind the carrier, seen from the grip: to the right and to the back. */
function riderOffset(l: Lift): { x: number; z: number } {
  if (l.type === 'cable_car') return { x: 0.9, z: -2.4 };
  // Between two posts of the platform roof.
  if (l.type === 'funicular') return { x: 0.6, z: -8.5 };
  // Trails behind the grip; a single rider stands on the left of a T-bar.
  if (l.type === 'drag_lift') return { x: l.seats !== 1 ? -0.3 : 0, z: 2.1 };
  return { x: 0, z: 0 };
}

/** Distance of the entrance gates from the axis of a bottom station, on the loading side. */
const queueOffset = (z: StationZone) => z.spec.gauge / 2 + (z.enclosed ? 11 : 6.2);

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Metres from the part of a platform where people stand and carriers pass. */
function coreDistance(z: StationZone, x: number, y: number): number {
  const a = (x - z.x) * z.dx + (y - z.z) * z.dz;
  const b = (x - z.x) * -z.dz + (y - z.z) * z.dx;
  return Math.hypot(Math.max(0, a - z.front, z.back - a), Math.max(0, Math.abs(b) - z.spec.gauge / 2 - 1.6));
}
