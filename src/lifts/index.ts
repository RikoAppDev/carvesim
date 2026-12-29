import { BufferAttribute, BufferGeometry, Camera, Material, Matrix4, Mesh, Object3D, Group, Vector3, type WebGLRenderer } from 'three';
import { finish, type Work } from '../core/slices';
import type { Lift, LiftType, QualityLevel, Resort, SkierState, V3 } from '../core/types';
import { Ground } from '../game/ground';
import type { Terrain } from '../world/terrain';
import { Geo, MATS } from '../props/kit/geo';
import { glassMaterial, KIT, loadKit, ropeMaterial, solidMaterial, type Patch } from '../props/kit/material';
import { Lods, Pool, View } from '../props/kit/pool';
import { fitText, SignSheet } from '../props/kit/signs';
import { Alighting } from './alight';
import { hypot2 } from './hypot';
import {
  BAR_PIVOT, bubbleHood, cabinDoors, cabinFar, cabinGlass, cabinMid, cabinNear, chairBar, chairFar, chairMid, chairNear, chairWidth, doorGlass, dragBox, dragFar,
  gondolaNear, GONDOLA, platter, tBar, TRAIN, TRAM, tramNear, type CabinShape,
} from './carriers';
import { Attendant, strip } from './attendant';
import { cabinSpot, corralDepth, corralFences, corralSpan, makeCorral, type Corral, type Spot } from './corral';
import { BRAKE, Drive, Pendulum } from './drive';
import { BEAM, beamSpan, corralKey, corralModel, gateArm, gateMiddle, rampPost } from './gates';
import { CHAIR_SWING, Envelope, RAMP_FREE } from './envelope';
import { inZone, replaced, setApart, stationZones, type StationZone } from './layout';
import { buildRail, Loop, newPose, railAt, Shuttle, type CarrierPose, type Rail } from './loop';
import { People, type Person } from './people';
import { boardAt, exitRamp, platformHeight, solveProfile, unloadAt, type Floor, type Overhead, type Profile, type Ramped, type SiteCost } from './profile';
import { StationQueue, type Service } from './queue';
import { siteCost } from './site';
import { ExitPlanner, type ExitPath, type Unloading } from './exit';
import { abreast, BELT_LATE, Ride, scoop, settleTime, smooth01, touch, type Carriage, type LiftRide, type LiftSay } from './ride';
import { pushOff, STEP_OFF, type Ramp } from './unload';
import {
  addTower, ARM_DROP, armNear, chairTerminal, dragTerminal, exitBoard, fixedTerminal, floorArrow, GONDOLA_HALL, gondolaTerminal, HEAD_DOOR_H, hutAt, ladder, MAT, matAt, REF_GAUGE, sheaves,
  stationHut, stationMat, stationSolids, towerRadius, towerSolids, trainStation, TRAM_HALL, tramTerminal, yawOf,
} from './structures';

export type { LiftCue, LiftRide, LiftSay } from './ride';
export { stationZones, inZone, type StationZone } from './layout';

const QSCALE: Record<QualityLevel, number> = { mobile: 0.4, low: 0.5, medium: 0.75, high: 1, ultra: 1.4 };
const PAINTS = [0xb3261e, 0x1f5fa8, 0xe0a100, 0x2f3437, 0xd9dcdd, 0x1f7a4d, 0xc9541a, 0x5a6b78];

const lin = (c: number) => Math.pow(c / 255, 2.2);

export interface Moving extends Carriage {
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
  queue: StationQueue;
  /** Height of the platform of a railway; other stations stand on the snow. */
  level: number | null;
  /** People on the carriers and on their way off at the top. */
  riders: Person[];
  /** Taken seats per carrier. */
  taken: Uint8Array;
  /** The bottom station is near enough to have people. */
  awake: boolean;
  /** The ride of the player has moved the clock in this frame already. */
  fed: boolean;
  /** Seconds since the lift was stopped because the player is in the way; -1 while it runs. */
  guard: number;
  /** How much this lift is in demand, 0..1. */
  main: number;
  towers: Float32Array | null;
  /** Table times of boarding and getting off, and the speed of a carrier at the loading line. */
  service: { start: number; end: number; slow: number };
  gateY: number;
  /** A railway whose platform at the top is on the left of the train. */
  leftTop: boolean;
  /** Way out of the station at the top on foot, metres; NaN until the way is planned. */
  walk: number;
  /** The people on that way; there once somebody has come up. */
  alight: Alighting | null;
  /** Arrows on the floor and the board over the door on that way, 4 x 4 matrices, the board last. */
  marks: Float32Array | null;
  /** Carrier that the player has just left, and for how long it does not count as an obstacle. */
  left: number;
  leftFor: number;
}

/** A push from a carrier or a person. The normal points to the player. */
export interface LiftTouch {
  nx: number;
  nz: number;
  depth: number;
  vx: number;
  vz: number;
  kind: 'carrier' | 'person';
  lift: number;
}

/** Boards at the ramp: local language and English. */
const BOARDS: Record<string, [string, string, string, string]> = {
  sk: ['OTVORIŤ ZÁBRANU', 'ŠPIČKY LYŽÍ HORE', 'VYSTUPOVAŤ', 'PUSTIŤ UNÁŠAČ'],
  de: ['BÜGEL ÖFFNEN', 'SKISPITZEN HEBEN', 'AUSSTIEG', 'BÜGEL LOSLASSEN'],
  fr: ['LEVER LE GARDE-CORPS', 'RELEVER LES SPATULES', 'SORTIE', 'LÂCHER LA PERCHE'],
  en: ['OPEN THE BAR', 'SKI TIPS UP', 'GET OFF HERE', 'LET GO HERE'],
};

const WAKE = 150;
const SLEEP = 190;
const PASSENGERS = 300;
/** Way behind the player on which carriers are filled after a skipped ride, metres. */
const BEHIND = 160;
/** Room that people leave to the player beside them, metres. */
const CLEAR = 1;
const CROWD = 78;

/** Models of one carrier type; the far shape is shared by all of a family. */
interface Shape {
  near: Lods;
  far: Lods;
  farScale: number;
  bar: Lods | null;
  glass: Lods | null;
  /** Sliding doors and their panes; half the width of a door. */
  doors?: Lods;
  panes?: Lods;
  slide?: number;
}

/** Levelled snow of a station: platform height and how far the banks run out on each side, metres. */
interface Fill {
  z: StationZone;
  y: number;
  side: number;
  back: number;
  front: number;
  reach: number;
  /** Levelled ground of the queue along the line and to its far end. */
  span: [number, number] | null;
  depth: number;
  /** Highest snow under the carriers for each metre in front of the platform. */
  cap: Float32Array;
  /** Ramp by which the platform falls behind the place of getting off. */
  ramp: Ramped | null;
}

export class LiftSystem {
  /** Resolves when the textures are in place. */
  readonly ready: Promise<void>;
  readonly stats = { ms: 0, buildMs: 0, people: 0 };
  readonly lifts: Moving[] = [];
  /** Towers, guides, station columns, hall walls, cabins and masts as drawn: x, z, radius. */
  solids!: Float32Array;
  /** Builds everything; done already unless the caller wanted to do it `later`, in slices. */
  readonly raising: Work;
  /** Way from the top of every lift to a piste; filled in the first seconds, nearest lifts first, or when boarding. */
  readonly exits: ExitPath[] = [];
  /** The space of all carriers, which everything else keeps out of. */
  readonly envelope = new Envelope();
  private planner: ExitPlanner | null = null;
  private plan: { index: number; work: Generator<void, ExitPath> } | null = null;
  private readonly circles: number[] = [];
  private site!: SiteCost;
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
  /** Everybody whom the lifts move. */
  readonly people = new People(CROWD);
  /** The attendant speaks, or somebody in the queue. */
  say: (key: LiftSay) => void = () => {};
  private readonly attendant = new Attendant((key) => this.say(key));
  /** The player while he stands on his own feet, otherwise null. */
  player: SkierState | null = null;
  private me!: Person;
  private readonly eye = { x: 0, z: 0, fx: 0, fz: -1, on: false };
  private demand = 0;
  private arms: Lods | null = null;
  private arrows: Lods | null = null;
  private exitSign: Lods | null = null;
  private more: ArrayLike<number>[] = [];
  private readonly spot: Spot = { a: 0, b: 0, ha: 0, hb: -1 };
  private readonly at = { x: 0, z: 0, hx: 0, hz: -1 };
  private readonly seat = new Float32Array(16);
  private readonly ridden: CarrierPose = newPose();
  private readonly stood = { x: 0, z: 0 };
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
    private readonly opts: { patch?: Patch; quality: QualityLevel; later?: boolean },
  ) {
    this.ready = loadKit();
    this.view = new View(QSCALE[opts.quality]);
    this.root.name = 'lifts';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);
    this.solid = solidMaterial(opts.patch);
    this.glass = glassMaterial(opts.patch);
    setApart(resort);
    this.zones = stationZones(resort);
    this.raising = this.raise();
    if (!opts.later) finish(this.raising);
  }

  private *raise(): Work {
    const { resort, terrain, opts } = this;
    const t0 = performance.now();
    this.site = siteCost(resort, terrain);
    yield;
    const infra = new Geo(60000);
    const signs = new SignSheet(1024, 1024);
    const arm = this.pool('arm', [{ g: armNear(), to: 260, cap: 160 }]);
    const train = this.pool('sheaves', [{ g: sheaves(), to: 170, cap: 220 }]);
    const steps = this.pool('ladder', [{ g: ladder(), to: 75, cap: 160 }]);
    const ropes: number[][] = [];
    for (const { line } of resort.meta.courses)
      for (let i = 0; i + 3 < line.length; i += 2) {
        const n = Math.ceil(hypot2(line[i + 2] - line[i], line[i + 3] - line[i + 1]) / 6);
        for (let k = 0; k <= n; k++)
          for (const a of [-14, 0, 14]) for (const b of [-14, 0, 14]) this.raced.add(field(line[i] + ((line[i + 2] - line[i]) * k) / n + a, line[i + 1] + ((line[i + 3] - line[i + 1]) * k) / n + b));
      }
    for (const type of ['drag_lift', 'chair_lift', 'gondola', 'cable_car'] as const) {
      const found: [Lift, Profile][] = [];
      for (const [i, l] of resort.meta.lifts.entries()) {
        if (l.type !== type) continue;
        yield;
        const [bottom, top] = this.zones.filter((z) => z.lift === i);
        found.push([l, solveProfile(l, terrain, resort.meta.buildings, this.site, [hallFloor(bottom), hallFloor(top)], this.overTows)]);
      }
      for (const [l, p] of found) this.tows.set(l, p);
    }
    for (const [i, l] of resort.meta.lifts.entries()) {
      yield;
      this.addLift(l, i, infra, ropes);
    }
    this.me = this.people.take('chair_lift', false, 1)!;
    for (const l of this.lifts) this.addQueue(l);
    yield;
    this.level();
    for (const l of this.lifts) {
      yield;
      this.envelope.add(l, l.index, (x, z) => this.snowAt(x, z));
    }
    for (const l of this.lifts) if (l.lift.type === 'magic_carpet') this.addCarpet(infra, l.lift);
    for (const l of this.lifts) {
      yield;
      this.addTowers(l, infra, signs, arm, train, steps);
    }
    for (const l of this.lifts) if (l.rail) yield* this.chooseSide(l);
    yield;
    this.addStations(infra, signs);
    for (const f of this.fills) {
      yield;
      this.mound(f);
    }
    this.solids = new Float32Array(this.circles);
    for (const p of this.pools) p.finish();
    yield;
    this.addMesh(infra.build(), this.solid, 'lift-structures', true);
    this.addRopes(ropes.concat(this.railWires));
    yield;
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

  /** Rope lines that are found already: first the drag lifts, over which chairs pass, then chairs, cabins and cable cars. */
  private readonly tows = new Map<Lift, Profile>();
  /** Fields of 16 m along the race courses. */
  private readonly raced = new Set<number>();
  private readonly overTows: Overhead = (x, z, r) => {
    // Gates are 1.8 m high, the poles of the low nets 2.1 m.
    let high = this.raced.has(field(x, z)) ? this.terrain.height(x, z) + 3.4 : -Infinity;
    for (const p of this.tows.values()) {
      const a = (x - p.px[0]) * p.dx[0] + (z - p.pz[0]) * p.dz[0];
      if (a < -8 || a > p.length + 8) continue;
      const i = Math.max(0, Math.min(p.y.length - 1, Math.round(a / p.step)));
      // Rope with the cross arms and heads of the towers.
      if (hypot2(p.px[i] - x, p.pz[i] - z) < r + p.spec.gauge / 2 + 0.5) high = Math.max(high, p.y[i] + 1.9);
    }
    return high;
  };

  private addLift(l: Lift, index: number, infra: Geo, ropes: number[][]) {
    const zones = this.zones.filter((z) => z.lift === index);
    const [bottom, top] = zones;
    const c = PAINTS[(hash(l.id) >>> 3) % PAINTS.length];
    const mv: Moving = {
      lift: l, index, profile: null, rail: null, shape: null, loop: null, shuttle: null, clock: (hash(l.id) % 1000) * 0.7, rider: -1, sway: 0, held: false,
      hip: { x: 0, y: 0, z: 0 }, tint: [lin((c >> 16) & 255), lin((c >> 8) & 255), lin(c & 255)],
      cx: (bottom.x + top.x) / 2, cy: 0, cz: (bottom.z + top.z) / 2, r: 0, bottom, top, seatScale: 1,
      drive: new Drive(l.speed), rock: new Pendulum(l.type === 'cable_car' ? 6.5 : l.type === 'gondola' ? 3.1 : 2.4),
      queue: null as unknown as StationQueue, level: null, riders: [], taken: new Uint8Array(0), awake: false, fed: false, guard: -1, main: 0, towers: null,
      service: { start: 0, end: 0, slow: 0 }, gateY: 0, leftTop: false, walk: NaN, alight: null, marks: null, left: -1, leftFor: 0,
    };
    let r = 0;
    for (let i = 0; i < l.line.length; i += 2) r = Math.max(r, hypot2(l.line[i] - mv.cx, l.line[i + 1] - mv.cz));
    this.lifts.push(mv);
    const t = this.terrain;
    const h0 = t.height(bottom.x, bottom.z);
    const h1 = t.height(top.x, top.z);
    mv.cy = (h0 + h1) / 2;
    mv.r = hypot2(r, (h1 - h0) / 2) + 40;

    if (l.type === 'magic_carpet') {
      return;
    }
    if (l.type === 'funicular') {
      this.addRailway(mv, infra);
      return;
    }
    const p = this.tows.get(l)!;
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

  /** The queue in front of the bottom station, with as many rows as there is room for. */
  private addQueue(l: Moving) {
    const { lift, bottom } = l;
    let at = bottom;
    if (l.rail) {
      const p = { x: 0, y: 0, z: 0 };
      const n = { x: 0, y: 0, z: 0 };
      railAt(l.rail, 19, p);
      railAt(l.rail, 24, n);
      const k = hypot2(n.x - p.x, n.z - p.z) || 1;
      at = { ...bottom, x: p.x, z: p.z, dx: (n.x - p.x) / k, dz: (n.z - p.z) / k };
      l.level = p.y + 0.95;
    }
    const { loop, shuttle } = l;
    const length = hypot2(l.top.x - bottom.x, l.top.z - bottom.z);
    const c = makeCorral(at, loop ? loop.headway : shuttle ? shuttle.cycle : Math.max(3.6, 3600 / (lift.capacity ?? 1000)), length);
    const { buildings } = this.resort.meta;
    const taken = (a: number, b: number) => {
      const x = c.x + c.dx * a - c.dz * b;
      const z = c.z + c.dz * a + c.dx * b;
      if (this.zones.some((q) => q.lift !== l.index && inZone(q, x, z, 0.6))) return true;
      for (const o of this.lifts) {
        const q = o.queue?.c;
        if (!q || o === l) continue;
        const a1 = (x - q.x) * q.dx + (z - q.z) * q.dz;
        const b1 = (x - q.x) * -q.dz + (z - q.z) * q.dx;
        if (q.gates.some((g) => Math.abs(g.a - a1) < 1 && b1 > g.b - 1 && b1 < g.b + q.fence + 1)) return true;
      }
      return buildings.some((b1) => hypot2(b1.poly[0] - x, b1.poly[1] - z) < 80 && !replaced(b1.poly, this.zones) && inside(b1.poly, x, z));
    };
    let rows = 0;
    while (rows < c.rows && !c.gates.some((g) => taken(g.a - c.ua * rows * c.pitch, g.b - c.ub * rows * c.pitch))) rows++;
    c.rows = Math.max(1, rows);
    if (c.fence) c.fence = c.rows * c.pitch + 0.4;
    const service: Service = {
      get clock() {
        return l.clock;
      },
      first: loop ? loop.tBoard : shuttle ? -shuttle.dwell : 0,
      slow: loop ? loop.at(loop.tBoard, newPose()).speed : shuttle ? 0 : lift.speed,
      stopTime: lift.speed / BRAKE / 2,
      dwell: shuttle ? shuttle.dwell : 0,
    };
    l.service = {
      start: loop ? loop.tBoard : shuttle ? -shuttle.dwell : c.places[0].a / lift.speed,
      end: loop ? loop.tUnload : shuttle ? shuttle.run + 0.8 : (length - 0.35 - lift.speed ** 2 / BRAKE / 2) / lift.speed - BELT_LATE,
      slow: service.slow,
    };
    l.queue = new StationQueue(c, service, this.people, (k) => this.say(k), hash(lift.id) % 1000);
    l.taken = new Uint8Array(loop?.count ?? 2);
    l.main = Math.min(1, (c.seats * 3600) / c.period / 2400) * Math.min(1, 0.35 + length / 1400);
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
        ...this.doorsOf('cabin', GONDOLA, 70, 120),
      };
    } else if (type === 'cable_car') {
      s = {
        near: this.shape(key, [{ g: tramNear(), to: 90, cap: 4 }, { g: cabinMid(TRAM, 3), to: 5000, cap: 8 }]),
        far: this.lods[this.lods.length - 1], farScale: 1, bar: null,
        glass: this.shape('tram-glass', [{ g: cabinGlass(TRAM), to: 90, cap: 4, cast: false }], this.glass),
        ...this.doorsOf('tram', TRAM, 90, 16),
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

  private doorsOf(name: string, c: CabinShape, to: number, cap: number) {
    return {
      doors: this.shape(`${name}-doors`, [{ g: cabinDoors(c), to, cap, cast: false }]),
      panes: this.shape(`${name}-panes`, [{ g: doorGlass(c), to, cap, cast: false }], this.glass),
      slide: c.door,
    };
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
    const len = hypot2(bx - ax, bz - az) || 1;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    const k = Math.max(2, Math.round(len / 2));
    const strip = (a: number, b: number, lift: number, drop: number) => {
      // Upper face and the two side faces down into the snow.
      for (let i = 0; i < k; i++) {
        const q = (j: number, o: number, y: number) => {
          const s = (j / k) * len;
          const x = ax + dx * s;
          const z = az + dz * s;
          return [x - dz * o, this.snowAt(x, z) + y, z + dx * o] as const;
        };
        g.face(q(i, a, lift), q(i, b, lift), q(i + 1, b, lift), q(i + 1, a, lift));
        g.face(q(i, b, lift - drop), q(i + 1, b, lift - drop), q(i + 1, b, lift), q(i, b, lift));
        g.face(q(i + 1, a, lift - drop), q(i, a, lift - drop), q(i, a, lift), q(i + 1, a, lift));
      }
    };
    g.use(MATS.rubber);
    strip(-0.32, 0.32, BELT, 0.4);
    g.use({ ...MATS.galvanised, snow: 0 });
    strip(-0.62, -0.32, 0.17, 0.5);
    strip(0.32, 0.62, 0.17, 0.5);
    // Drive and return drum lie under plates that skis glide over: from the belt down to the snow.
    g.use({ ...MATS.yellow, snow: 0 });
    for (const [x, z, s] of [[ax, az, -1], [bx, bz, 1]] as const) {
      const q = (e: number, o: number, y: number) => {
        const px = x + dx * s * e;
        const pz = z + dz * s * e;
        return [px - dz * s * o, this.snowAt(px, pz) + y, pz + dx * s * o] as const;
      };
      const parts = 4;
      for (let i = 0; i < parts; i++) {
        const e0 = (i / parts) * PLATE;
        const e1 = ((i + 1) / parts) * PLATE;
        const y0 = BELT * (1 - e0 / PLATE) + 0.006;
        const y1 = BELT * (1 - e1 / PLATE) + 0.006;
        g.face(q(e0, -0.7, y0), q(e0, 0.7, y0), q(e1, 0.7, y1), q(e1, -0.7, y1));
        g.face(q(e0, 0.7, -0.2), q(e1, 0.7, -0.2), q(e1, 0.7, y1), q(e0, 0.7, y0));
        g.face(q(e1, -0.7, -0.2), q(e0, -0.7, -0.2), q(e0, -0.7, y0), q(e1, -0.7, y1));
      }
      g.face(q(0, 0.7, -0.2), q(0, 0.7, BELT + 0.006), q(0, -0.7, BELT + 0.006), q(0, -0.7, -0.2));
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
      const l = hypot2(rail.x[b] - rail.x[a], rail.z[b] - rail.z[a]) || 1;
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
      const l = hypot2(tmp2.x - tmp.x, tmp2.z - tmp.z) || 1;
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
      s = { near: lods, far: lods, farScale: 1, bar: null, glass: this.shape('train-glass', [{ g: cabinGlass(TRAIN), to: 110, cap: 6, cast: false }], this.glass), ...this.doorsOf('train', TRAIN, 110, 24) };
      this.shapes.set(key, s);
    }
    mv.shape = s;
  }
  private readonly railWires: number[][] = [];

  /** All levelled areas at once: neighbours have to know each other, and towers stand on them. */
  private level() {
    for (const z of this.zones) {
      const { profile, lift } = this.lifts[z.lift];
      if (lift.type === 'magic_carpet') {
        if (z.top) this.fills.push(this.fill(z, this.terrain.height(z.x, z.z) + 0.1 + exitRamp(z.spec)!.drop));
        else {
          const n = lift.line.length;
          const [x, q] = lift.line;
          const len = hypot2(lift.line[n - 2] - x, lift.line[n - 1] - q) || 1;
          this.belts.push({ x, z: q, dx: (lift.line[n - 2] - x) / len, dz: (lift.line[n - 1] - q) / len, len });
        }
      }
      if (profile && lift.type !== 'funicular' && lift.type !== 'magic_carpet') this.fills.push(this.fill(z, z.top ? profile.y1 : profile.y0));
    }
  }

  /** Puts the platform at the top of a railway on the side from which the way to the runs is better. */
  private *chooseSide(l: Moving): Work {
    const planner = new ExitPlanner({
      resort: this.resort, terrain: this.terrain, ground: (x, z) => this.groundAt(x, z), zones: this.zones, profiles: this.lifts.map((q) => q.profile), solids: [new Float32Array(this.circles)],
    });
    let best = Infinity;
    let left = false;
    for (const other of [false, true]) {
      l.leftTop = other;
      const work = planner.plan(l.top, this.unloading(l));
      let r = work.next();
      while (!r.done) {
        yield;
        r = work.next();
      }
      const price = r.value.price + (r.value.piste ? 0 : 1e4);
      if (price < best - 3) {
        best = price;
        left = other;
      }
    }
    l.leftTop = left;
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
    this.mats = this.pool('station-mat', [{ g: stationMat(), to: 130, cap: 6, cast: false }]);
    this.arms = this.shape('gate-arm', [{ g: gateArm(), to: 70, cap: 48, cast: false }]);
    this.arrows = this.shape('floor-arrow', [{ g: floorArrow(), to: 60, cap: 40, cast: false }]);
    this.exitSign = this.shape('exit-board', [{ g: exitBoard(), to: 110, cap: 6, cast: false }]);
    const lang = this.resort.meta.id === 'jasna' ? 'sk' : this.resort.meta.id === 'verbier' ? 'fr' : 'de';
    for (const z of this.zones) {
      const mv = this.lifts[z.lift];
      const { spec } = z;
      const l = mv.lift;
      const right = (a: number, b: number) => ({ x: z.x + z.dx * a - z.dz * b, z: z.z + z.dz * a + z.dx * b });
      const y = mv.profile ? (z.top ? mv.profile.y1 : mv.profile.y0) : 0;
      const yaw = yawOf(z.dx, z.dz);
      const [r, g, b] = mv.tint;
      if (l.type === 'funicular') {
        const rail = mv.rail!;
        const p = { x: 0, y: 0, z: 0 };
        const n = { x: 0, y: 0, z: 0 };
        railAt(rail, z.top ? rail.length - 19 : 19, p);
        railAt(rail, z.top ? rail.length - 24 : 24, n);
        const k = hypot2(n.x - p.x, n.z - p.z) || 1;
        const dx = (n.x - p.x) / k;
        const dz = (n.z - p.z) / k;
        m.makeRotationY(yawOf(dx, dz)).setPosition(p.x, p.y + 0.95, p.z);
        // The model has its platform on the right, and the waiting room away from the door of the first car.
        if (z.top && mv.leftTop) get('station-rail-left', (d) => trainStation(d, -6)).add(m, r, g, b);
        else {
          if (z.top) m.multiply(s.makeRotationY(Math.PI));
          get('station-rail', (d) => trainStation(d)).add(m, r, g, b);
        }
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
        this.addSolids(stationSolids(spec, z.enclosed), z.x, z.z, yaw, l.type === 'chair_lift' ? W : 1);
        if (!z.enclosed) {
          const [hx, hz] = hutAt(spec, z.top);
          // Where the next lift passes too near, it stands behind the wheel or further down the line, or there is none.
          for (const back of z.top ? [hz, hz + 8, hz - 8] : [hz]) {
            const h = right(-back, hx);
            const hy = z.top && !mv.shuttle ? this.groundAt(h.x, h.z) : y;
            if (z.top && this.envelope.blocked(h.x, h.z, h.x, h.z, 1.5, hy, hy + 3.2, z.lift)) continue;
            m.makeRotationY(yaw).setPosition(h.x, hy, h.z);
            get('station-hut', stationHut).add(m, r, g, b);
            this.circles.push(h.x, h.z, 1.45);
            break;
          }
        }
        if (l.type === 'chair_lift') {
          const [a0, a1, wide] = matAt(spec, z.top);
          // Nobody gets on or off on the other side.
          const q = right((a0 + a1) / 2, z.top ? -spec.gauge / 2 : spec.gauge / 2);
          m.makeRotationY(yaw).setPosition(q.x, y, q.z).multiply(s.makeScale(wide, 1, (a1 - a0) / MAT));
          this.mats!.add(m, 1, 1, 1);
        }
        this.stationName(signs, z, l, y, yaw);
      }
      if (!z.top) this.addCorral(mv, signs);
      const g2 = spec.gauge / 2;
      if (l.type !== 'chair_lift' && l.type !== 'drag_lift') continue;
      const chair = l.type === 'chair_lift';
      const wide = chair ? 0.5 * spec.seats + 0.45 : 1.5;
      if (!z.top) {
        const q = right(mv.queue.c.places[0].a, g2);
        infra.use({ ...MATS.green, snow: 0 }).push().move(q.x, y, q.z).ry(yaw).box(0, 0.013, 0, wide, 0.01, 0.16).pop();
        continue;
      }
      // The line at which people get off, and the boards before it on the outer side of the ramp.
      const off = unloadAt(spec) + (chair ? 0 : 2.1);
      const q = right(off, -g2);
      infra.use({ ...MATS.red, snow: 0 }).push().move(q.x, this.groundAt(q.x, q.z) + 0.03, q.z).ry(yaw).box(0, 0.013, 0, wide, 0.01, 0.16).pop();
      const v = chair && spec.detachable ? 2.4 : 1;
      // They stand before the line, and as far beside the way of the carriers as the rules ask for at a ramp.
      const rows: [number, number][] = chair ? [[0, off + 8 * v * (spec.detachable ? 0.75 : 1.6)], [1, off + 3.2 * v], [2, off + 0.9]] : [[3, off + 0.9]];
      const beside = chair ? chairWidth(spec.seats) / 2 + CHAIR_SWING * spec.seat + RAMP_FREE : 1.75;
      for (const [k, a] of rows) {
        const w = right(a, -g2 - beside - 0.87);
        const low = this.groundAt(w.x, w.z);
        const label = signs.label(`ramp-${k}`, 250, 78, (cx, W, H) => {
          cx.fillStyle = k >= 2 ? '#0d5c38' : '#164a86';
          cx.fillRect(-2, -2, W + 4, H + 4);
          cx.strokeStyle = '#f4f6f6';
          cx.lineWidth = 3;
          cx.strokeRect(5, 5, W - 10, H - 10);
          cx.fillStyle = '#ffffff';
          fitText(cx, BOARDS[lang][k], W / 2, 31, W - 26, 27, 700);
          fitText(cx, BOARDS.en[k], W / 2, 57, W - 26, 19, 600);
        });
        const h = Math.max(y, low) + 1.75;
        rampPost(infra, w.x, low, h, w.z, z.dx, z.dz, 1.7);
        this.boards.push({ x: w.x, z: w.z, hx: z.dx, hz: z.dz });
        for (const e of [-0.77, 0.77]) this.circles.push(w.x - z.dz * e, w.z + z.dx * e, 0.05);
        infra.use(MATS.anthracite).push().move(w.x, h, w.z).ry(yaw).box(0, 0, 0.03, 1.74, 0.58, 0.04, 0.01).pop();
        signs.board(label, w.x + z.dx * 0.02, h, w.z + z.dz * 0.02, 1.7, 0.54, yaw + Math.PI);
      }
    }
  }

  private mats: Pool | null = null;

  /** Fences, gates and signs of a queue. */
  private addCorral(mv: Moving, signs: SignSheet) {
    const { lift: l } = mv;
    const { c } = mv.queue;
    const world = (a: number, b: number) => ({ x: c.x + c.dx * a - c.dz * b, z: c.z + c.dz * a + c.dx * b });
    const yaw = yawOf(c.dx, c.dz);
    const mid = gateMiddle(c);
    const back = Math.min(3, (c.rows - 1) * c.pitch);
    this.wait[mv.index] = world(mid - c.ua * back, c.gates[0].b - c.ub * back);
    if (l.type === 'funicular') return;
    const key = corralKey(c);
    let pool = this.corrals.get(key);
    if (!pool) this.corrals.set(key, (pool = this.pool(key, [{ g: corralModel(c), to: 150, cap: 8 }])));
    const at = world(mid, c.gates[0].b);
    const gy = (mv.gateY = this.groundAt(at.x, at.z));
    const [r, g, b] = mv.tint;
    pool.add(new Matrix4().makeRotationY(yaw).setPosition(at.x, gy, at.z), r, g, b);
    for (const f of corralFences(c)) {
      const n = Math.max(1, Math.ceil(hypot2(f.a1 - f.a0, f.b1 - f.b0) / 0.2));
      for (let i = 0; i <= n; i++) {
        const q = world(f.a0 + ((f.a1 - f.a0) * i) / n, f.b0 + ((f.b1 - f.b0) * i) / n);
        this.circles.push(q.x, q.z, 0.08);
      }
    }
    const face = yaw + Math.PI / 2;
    const seats = signs.label(`seats-${c.seats}`, 70, 60, (cx, W, H) => {
      cx.fillStyle = '#f4f6f6';
      cx.fillRect(-2, -2, W + 4, H + 4);
      cx.fillStyle = '#164a86';
      fitText(cx, String(c.seats), W * 0.32, H / 2 + 2, W * 0.5, 44, 700);
      cx.beginPath();
      cx.arc(W * 0.76, H * 0.3, 7, 0, 7);
      cx.fill();
      cx.fillRect(W * 0.76 - 8, H * 0.46, 16, 24);
    });
    if (l.type === 'drag_lift' || l.type === 'magic_carpet') {
      const q = c.ua ? world(mid, c.gates[0].b + 1.1) : world(c.gates[0].a + c.between / 2 + 0.12, c.gates[0].b - 0.6);
      const look = c.ua ? yaw : face;
      this.nameBoard(signs, l, q.x + Math.sin(look) * 0.05, gy + BEAM, q.z + Math.cos(look) * 0.05, 1.5, 0.3, look);
      return;
    }
    // Beam: the name of the lift and the number of people per carrier.
    const { from, to } = beamSpan(c);
    const wide = to - from;
    const e = 0.6;
    const n = world(mid + from + (wide + e) / 2, c.gates[0].b - 0.75 + 0.075);
    this.nameBoard(signs, l, n.x, gy + BEAM, n.z, wide - e - 0.2, 0.5, face);
    const m = world(mid + from + 0.06 + e / 2, c.gates[0].b - 0.75 + 0.075);
    signs.board(seats, m.x, gy + BEAM, m.z, e, 0.5, face);
    if (c.fast < 0) return;
    const f = signs.label('fast', 150, 62, (cx, W, H) => {
      cx.fillStyle = '#f2bd1d';
      cx.fillRect(-2, -2, W + 4, H + 4);
      cx.fillStyle = '#15181a';
      fitText(cx, this.resort.meta.id === 'jasna' ? 'RÝCHLY RAD' : this.resort.meta.id === 'verbier' ? 'FILE RAPIDE' : 'SCHNELLSPUR', W / 2, 23, W - 14, 23, 700);
      fitText(cx, 'FAST LANE', W / 2, 46, W - 14, 18, 600);
    });
    const q = world(c.gates[c.fast].a + 0.02, c.gates[0].b - 0.75 + 0.06);
    signs.board(f, q.x, gy + BEAM - 0.22, q.z, 1.08, 0.46, face);
  }
  private readonly corrals = new Map<string, Pool>();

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
    const out = this.fills.map((f) => ({ x: f.z.x, z: f.z.z, r: f.reach }));
    for (const b of this.belts) out.push({ x: b.x, z: b.z, r: 4 }, { x: b.x + b.dx * b.len, z: b.z + b.dz * b.len, r: 4 });
    return out;
  }

  private readonly belts: { x: number; z: number; dx: number; dz: number; len: number }[] = [];

  /** Height of the walkable surface: the snow, and on it the plates over which skis glide onto a belt and off it. */
  groundAt(x: number, z: number): number {
    let y = this.snowAt(x, z);
    for (const b of this.belts) {
      const s = (x - b.x) * b.dx + (z - b.z) * b.dz;
      if (s < -PLATE || s > b.len + PLATE || (s > 3 && s < b.len - 3)) continue;
      const o = Math.abs((z - b.z) * b.dx - (x - b.x) * b.dz);
      if (o > 1.1) continue;
      const e = Math.max(-s, s - b.len);
      y += BELT * (e > 0 ? 1 - e / PLATE : smooth01(3 + e)) * (1 - smooth01((o - 0.7) / 0.4));
    }
    return y;
  }

  /** The terrain with the levelled station areas on top; on a platform the level of the belts. */
  private snowAt(x: number, z: number): number {
    let y = this.terrain.height(x, z);
    for (const f of this.fills) {
      if (onFloor(f.z, x, z)) return Math.max(y, f.y);
      const dx = x - f.z.x;
      const dz = z - f.z.z;
      if (dx * dx + dz * dz < f.reach * f.reach) {
        const h = this.moundHeight(f, x, z);
        // Rounded where the bank meets the slope: skis bridge what the groomer leaves there. Zero at the end of the bank, 0.12 m under the snow.
        const edge = Math.max(0, 1 - Math.abs(y - h) / 0.2);
        y = Math.max(y, h + 0.04 * Math.max(0, 1 - Math.abs(deck(f, dx * f.z.dx + dz * f.z.dz) - 0.03 - h) / 0.3)) + 0.05 * Math.max(0, edge * edge - 0.16) * Math.min(1, coreDistance(f.z, x, z) / 1.5);
      }
    }
    return y;
  }

  /** People ski over the banks, so they run out until they are no steeper than an easy red piste, where the hill allows it. */
  private fill(z: StationZone, y: number): Fill {
    const w = z.halfW + 3.5;
    const over = (a: number, b: number) => y - this.terrain.height(z.x + z.dx * a - z.dz * b, z.z + z.dz * a + z.dx * b);
    const run = (max: number, drop: (along: number, d: number) => number) => {
      let best = 11;
      let least = Infinity;
      for (let d = 11; d <= max && least > 0.38; d += 1.5) {
        let steep = 0;
        for (let k = 0; k <= 6; k++) steep = Math.max(steep, (RAMP * drop(k / 6, d)) / d);
        if (steep < least - 0.005) {
          least = steep;
          best = d;
        }
      }
      return best;
    };
    const side = run(LONGEST, (k, d) => {
      const a = z.back + (z.front - z.back) * k;
      return Math.max(over(a, w + d), over(a, -w - d));
    });
    const back = run(LONGEST, (k, d) => over(z.back - d, w * (2 * k - 1)));
    // Cabins of cable cars and the track of a drag lift need the hill as it is.
    const l = this.lifts[z.lift];
    const front = run(l.loop && l.lift.type !== 'drag_lift' ? LONGEST : 14, (k, d) => over(z.front + d, w * (2 * k - 1)));
    const f = { z, y, side, back, front, reach: 0, span: null as [number, number] | null, depth: 0, cap: this.carrierCap(z), ramp: z.top ? exitRamp(z.spec) : null };
    if (this.hasQueue(z)) {
      const { c } = this.lifts[z.lift].queue;
      f.span = corralSpan(c);
      f.depth = corralDepth(c);
    }
    const q = this.hasQueue(z) ? corralDepth(this.lifts[z.lift].queue.c) : w;
    f.reach = hypot2(Math.max(z.front + f.front, f.back - z.back), Math.max(w, q) + f.side);
    return f;
  }

  /** Carriers leave the platform at ankle height; the snow has to fall away below them faster than the rope does. */
  private carrierCap(z: StationZone): Float32Array {
    const cap = new Float32Array(LONGEST + 3).fill(1e6);
    const l = this.lifts[z.lift];
    const way = l.loop ?? (l.lift.type === 'cable_car' ? l.shuttle : null);
    if (!way || l.lift.type === 'drag_lift') return cap;
    const drop = l.lift.type === 'gondola' ? 4.05 : l.lift.type === 'cable_car' ? 8.35 : 3.45;
    const o = newPose();
    const total = l.loop ? l.loop.total : l.shuttle!.cycle;
    for (let t = 0; t < total; t += 0.2) {
      if (l.loop) l.loop.at(t, o);
      else l.shuttle!.at(t, 0, o);
      const a = (o.x - z.x) * z.dx + (o.z - z.z) * z.dz - z.front;
      if (a < -1 || a >= cap.length) continue;
      const y = o.y - drop - Math.min(3, 0.3 + Math.max(0, a) * 0.25);
      for (const i of [Math.floor(a), Math.floor(a) + 1]) if (i >= 0 && i < cap.length) cap[i] = Math.min(cap[i], y);
    }
    return cap;
  }

  private moundHeight(f: Fill, px: number, pz: number): number {
    const { z } = f;
    const a = (px - z.x) * z.dx + (pz - z.z) * z.dz;
    const y = deck(f, a);
    const b = (px - z.x) * -z.dz + (pz - z.z) * z.dx;
    // Metres beyond the platform, or beyond the queue if that is nearer.
    let ea = a > z.front ? a - z.front : Math.min(0, a - z.back);
    let eb = Math.sign(b) * Math.max(0, Math.abs(b) - z.halfW - 3.5);
    let out = hypot2(ea / (ea > 0 ? f.front : f.back), eb / f.side);
    if (f.span) {
      const qa = a > f.span[1] ? a - f.span[1] : Math.min(0, a - f.span[0]);
      const qb = b > f.depth ? b - f.depth : Math.min(0, b);
      const q = hypot2(qa / (qa > 0 ? f.front : f.back), qb / f.side);
      if (q < out) {
        out = q;
        ea = qa;
        eb = qb;
      }
    }
    const g = this.terrain.height(px, pz);
    let h = y - 0.03;
    if (out >= 1) h = g - 0.12;
    else if (out > 0) {
      // An even ramp down to the snow at the end of the bank, so that it is hardly steeper than the hill below it.
      const ka = a - ea + ea / out;
      const kb = b - eb + eb / out;
      h += (this.terrain.height(z.x + z.dx * ka - z.dz * kb, z.z + z.dz * ka + z.dx * kb) - 0.12 - h) * ramp01(out);
      // Where the hill at its end is higher than the platform, the bank does not climb over the snow in between.
      h = Math.min(h, Math.max(y - 0.03, g - 0.12));
    }
    const core = coreDistance(z, px, pz);
    // Where the hill rises over the platform by less than a hand's breadth or two, it lies under the prepared snow as well.
    const over = g - h;
    if (over > -COVER && over < 0.4 && core < 4 && !onFloor(z, px, pz)) h += (over + COVER) * (1 - smooth01((over - 0.15) / 0.25)) * (1 - core / 4);
    // Between two stations the bank of the higher one ends at the platform of the lower one.
    for (const o of this.fills) {
      const oy = o === f ? 0 : deck(o, (px - o.z.x) * o.z.dx + (pz - o.z.z) * o.z.dz);
      if (o === f || h < oy - 0.06) continue;
      const other = coreDistance(o.z, px, pz);
      if (other > 10) continue;
      // Platforms of nearly the same height pass into each other gently: people stand in line on both.
      const soft = 2.6 * Math.max(0, 1 - (y - oy));
      const k = smooth01(core / (core + other + 1e-6 + soft)) * (1 - smooth01(other / 10));
      h += (oy - 0.06 - h) * k;
    }
    // The bank of one station may lie where the carriers of another come out.
    if (core > 0) for (const o of this.fills) if (o !== f) h += (this.under(o, px, pz, h) - h) * smooth01(core / 2);
    return this.under(f, px, pz, h);
  }

  /** The height `h` of made snow, lowered where the carriers of a station come out over it. */
  private under(f: Fill, px: number, pz: number, h: number): number {
    const { z, cap: caps } = f;
    const d = (px - z.x) * z.dx + (pz - z.z) * z.dz - z.front;
    if (d <= 0 || d > caps.length + 4) return h;
    const b = (px - z.x) * -z.dz + (pz - z.z) * z.dx;
    const i = Math.min(caps.length - 2, Math.floor(d));
    const k = Math.min(1, d - i);
    const cap = Math.min(h, caps[i] + (caps[i + 1] - caps[i]) * k);
    // Only the strip under the carriers is cut out, with banks that skis can cross and without a step at the platform.
    return cap + (h - cap) * Math.max(1 - smooth01(d / 1.5), smooth01((Math.abs(b) - z.spec.gauge / 2 - (z.spec.type === 'cable_car' ? 3.4 : 1.6)) / 5));
  }

  private hasQueue(z: StationZone) {
    return !z.top;
  }

  /**
   * Prepared snow of all platforms, drawn by the material of the terrain: position in the world, normal, and `cover`, which
   * goes from 0 at the edge, where the snow of the slope begins, to 1.
   */
  get banks(): BufferGeometry {
    if (this.bankMesh) return this.bankMesh;
    const { at, to, cover, index } = this.bank, g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(to), 3));
    g.setAttribute('cover', new BufferAttribute(new Float32Array(cover), 1));
    g.setIndex(index);
    this.bank = { at: [], to: [], cover: [], index: [] };
    return (this.bankMesh = g);
  }
  private bank = { at: [] as number[], to: [] as number[], cover: [] as number[], index: [] as number[] };
  private bankMesh: BufferGeometry | null = null;

  /** Prepared snow that levels the platform and runs out on the slope. */
  private mound(f: Fill) {
    const { z } = f;
    const C = 1.8;
    const a0 = z.back - f.back;
    const a1 = z.front + f.front;
    const b0 = -z.halfW - 3.5 - f.side;
    const na = Math.ceil((a1 - a0) / C);
    const b1 = this.hasQueue(z) ? Math.max(-b0, f.depth + f.side) : -b0;
    const nb = Math.ceil((b1 - b0) / C);
    const w = na + 1;
    const H = new Float32Array(w * (nb + 1));
    const over = new Float32Array(w * (nb + 1));
    // Shaded by the surface that all banks and the slope form together, so that no line shows where two of them meet.
    const seen = new Float32Array(w * (nb + 1));
    const { at, to, cover, index } = this.bank;
    const X = (i: number, j: number) => z.x + z.dx * (a0 + i * C) - z.dz * (b0 + j * C);
    const Z = (i: number, j: number) => z.z + z.dz * (a0 + i * C) + z.dx * (b0 + j * C);
    for (let j = 0; j <= nb; j++)
      for (let i = 0; i <= na; i++) {
        const x = X(i, j);
        const q = Z(i, j);
        H[j * w + i] = this.moundHeight(f, x, q);
        over[j * w + i] = H[j * w + i] - this.terrain.height(x, q);
        seen[j * w + i] = this.snowAt(x, q);
      }
    const id = new Int32Array(w * (nb + 1)).fill(-1);
    const vert = (i: number, j: number) => {
      const o = j * w + i;
      if (id[o] < 0) {
        const hx = (seen[j * w + Math.min(na, i + 1)] - seen[j * w + Math.max(0, i - 1)]) / (2 * C);
        const hz = (seen[Math.min(nb, j + 1) * w + i] - seen[Math.max(0, j - 1) * w + i]) / (2 * C);
        const x = X(i, j);
        const q = Z(i, j);
        const nx = -(z.dx * hx - z.dz * hz);
        const nz = -(z.dz * hx + z.dx * hz);
        const l = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
        id[o] = at.length / 3;
        at.push(x, H[o], q);
        to.push(nx * l, l, nz * l);
        cover.push(smooth01(over[o] / (0.12 + 0.1 * Math.min(4, Math.max(0, coreDistance(z, x, q))))));
      }
      return id[o];
    };
    for (let j = 0; j < nb; j++)
      for (let i = 0; i < na; i++) {
        const o = j * w + i;
        if (Math.max(over[o], over[o + 1], over[o + w], over[o + w + 1]) <= -0.02) continue;
        const a = vert(i, j);
        const b = vert(i + 1, j);
        const c = vert(i + 1, j + 1);
        const d = vert(i, j + 1);
        index.push(a, c, b, a, d, c);
      }
  }

  /* --------------------------------------------------------------- runtime */

  update(dt: number, focus: V3, camera: Camera): void {
    const next = this.plan?.index ?? this.unplanned(focus.x, focus.z);
    if (next >= 0) this.planExit(next, 2);
    // Its fields take 27 MB and are of no use once every lift has its way out.
    else this.planner = null;
    const t0 = performance.now();
    this.time += dt;
    const v = this.view.set(camera);
    const { eye } = this;
    eye.x = v.x;
    eye.z = v.z;
    eye.fx = v.p[16];
    eye.fz = v.p[18];
    eye.on = true;
    this.people.states.length = 0;
    this.attendant.update(this.lifts, this.player, dt);
    for (const l of this.lifts) {
      this.watch(l);
      if (l.fed) l.fed = false;
      else {
        // The ride was dropped, for example by a jump to another place on the map.
        if (l.queue.player && dt > 0) this.leave();
        this.advance(l, dt);
      }
      if (l.awake || l.riders.length) this.carry(l, dt);
    }
    this.stats.people = performance.now() - t0;
    for (const l of this.lods) l.begin();
    for (const p of this.pools) p.emit(v);
    for (const l of this.lifts) {
      if (l.shape) this.drawCarriers(l, v);
      if (l.awake) this.drawArms(l);
      this.drawMarks(l, v);
    }
    for (const l of this.lods) l.end();
    void focus;
    this.stats.ms = performance.now() - t0;
  }

  /* -------------------------------------------------------------- people */

  /** How busy the day is: number of skiers around the player and hour of the day. */
  setDemand(traffic: number, hour: number): void {
    const wave = (at: number, wide: number) => Math.exp(-(((hour - at) / wide) ** 2));
    const open = hour > 8.2 && hour < 16.6 ? 1 : 0;
    const d = open * Math.min(1, traffic / 40) * (0.3 + 0.7 * Math.max(wave(10.7, 1.3), 0.9 * wave(13.6, 1.2)));
    if (Math.abs(d - this.demand) < 1e-3) return;
    this.demand = d;
    for (const l of this.lifts) this.expect(l);
  }

  /** Length of the queue for the next minutes. */
  private expect(l: Moving): void {
    const { queue } = l;
    const { c } = queue;
    const lanes = c.fast >= 0 ? c.gates.length - 1 : c.gates.length;
    const phase = Math.floor(this.time / 120);
    const luck = (hash(`${l.lift.id}-${phase}`) % 1000) / 1000;
    const full = Math.max(0, Math.min(1, this.demand * l.main * 1.5 + (luck - 0.62) * 1.1)) * (this.demand > 0 ? 1 : 0);
    queue.load = this.demand > 0 ? Math.min(0.95, 0.15 + this.demand * (0.4 + 0.5 * l.main)) : 0;
    queue.target = Math.round(Math.max(full * c.room, this.demand > 0 ? Math.min(lanes, c.seats) * queue.load : 0));
    queue.open = c.fast >= 0 && hash(`${l.lift.id}+${phase}`) % 5 < 3;
  }

  /** Stations near the camera have people, the others rest. */
  private watch(l: Moving): void {
    const { queue } = l;
    const d = hypot2(queue.c.x - this.eye.x, queue.c.z - this.eye.z);
    if (!l.awake && d < WAKE) {
      l.awake = true;
      this.expect(l);
      this.findSpur(l);
      queue.fill(queue.target);
      if (l.loop && this.demand > 0 && !l.riders.length) this.seatAhead(l);
    } else if (l.awake && d > SLEEP && !queue.player) {
      l.awake = false;
      queue.clear();
    }
    if (l.awake && Math.floor(this.time / 120) !== Math.floor((this.time - 0.02) / 120)) this.expect(l);
  }

  /** People on the chairs that have left during the last minute. */
  private seatAhead(l: Moving): void {
    const { queue } = l;
    this.seatOn(l, queue.closed, queue.next(-Math.min(l.loop!.tUnload, PASSENGERS / l.lift.speed + 15)));
  }

  /** Fills the carriers from arrival `last` back to arrival `first` as the queue would have done it. */
  private seatOn(l: Moving, last: number, first: number): void {
    const { queue } = l;
    const { c } = queue;
    for (let n = last; n >= first; n--) {
      for (let k = 0; k < Math.min(c.seats, c.foot ? 4 : 8); k++) {
        if ((hash(`${l.lift.id}${n}.${k}`) % 1000) / 1000 > queue.load || this.people.free < 28) continue;
        const p = this.people.take(l.lift.type, c.foot, Math.abs(n) * 7 + k);
        if (!p) return;
        p.stage = 'seat';
        p.s.lift.phase = 'ride';
        p.arrival = n;
        p.place = k;
        p.since = 1e6;
        l.riders.push(p);
      }
    }
  }

  /** After a jump of the clock everybody is where his carrier is now, and the ones behind the player are not empty. */
  private skipped(l: Moving): void {
    const { queue, riders } = l;
    const { start, end } = l.service;
    const mine = this.me.arrival;
    let last = mine;
    for (let i = riders.length - 1; i >= 0; i--) {
      const p = riders[i];
      if (p.stage !== 'seat') continue;
      const tau = start - queue.tau(p.arrival);
      if (tau > end + 3) {
        // He has got off and left in the meantime.
        this.people.release(p);
        riders[i] = riders[riders.length - 1];
        riders.pop();
        continue;
      }
      last = Math.max(last, p.arrival);
      this.frameAt(l, Math.min(tau, end), p.place, NaN, p.seat, this.ridden, p.arrival);
      p.x = p.seat[12];
      p.y = p.seat[13];
      p.z = p.seat[14];
    }
    if (l.loop && this.demand > 0) this.seatOn(l, Math.min(queue.closed, queue.next(queue.tau(mine) + BEHIND / l.lift.speed)), last + 1);
  }

  /** Free way on which people come to the end of the line. */
  private findSpur(l: Moving): void {
    const { queue } = l;
    if (queue.spur.len) return;
    const { c } = queue;
    const solid = this.around(c.x, c.z, 60);
    const g = c.gates[Math.floor(c.gates.length / 2)];
    const a0 = g.a - c.ua * queue.depth;
    const b0 = g.b - c.ub * queue.depth;
    let best = 0;
    for (const turn of [0, 0.3, -0.3, 0.6, -0.6]) {
      const sa = -c.ua * Math.cos(turn) + c.ub * Math.sin(turn);
      const sb = -c.ub * Math.cos(turn) - c.ua * Math.sin(turn);
      let len = 0;
      let y = NaN;
      for (; len < 30; len += 1) {
        const a = a0 + sa * (len + 1);
        const b = b0 + sb * (len + 1);
        const x = c.x + c.dx * a - c.dz * b;
        const z = c.z + c.dz * a + c.dx * b;
        const h = this.groundAt(x, z);
        if (room(solid, x, z) < 2.2 || Math.abs(h - y) > 0.3) break;
        y = h;
      }
      if (len > best + 4) {
        best = len;
        queue.spur.a = sa;
        queue.spur.b = sb;
      }
    }
    queue.spur.len = Math.max(0.01, best);
  }

  /** Circles of everything solid within `r` metres; `walls`: of the houses within that distance as well, in points a metre apart. */
  private around(x: number, z: number, r: number, walls = 0): Float32Array {
    const out: number[] = [];
    if (walls)
      for (const { poly } of this.resort.meta.buildings) {
        if (hypot2(poly[0] - x, poly[1] - z) > 120 || replaced(poly, this.zones)) continue;
        for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
          const n = Math.max(1, Math.ceil(hypot2(poly[i] - poly[j], poly[i + 1] - poly[j + 1])));
          for (let k = 0; k < n; k++) {
            const px = poly[j] + ((poly[i] - poly[j]) * k) / n;
            const pz = poly[j + 1] + ((poly[i + 1] - poly[j + 1]) * k) / n;
            if (hypot2(px - x, pz - z) < walls) out.push(px, pz, 0.1);
          }
        }
      }
    for (const s of [this.solids, ...this.more])
      for (let i = 0; i < s.length; i += 3) if (Math.abs(s[i] - x) < r && Math.abs(s[i + 1] - z) < r) out.push(s[i], s[i + 1], s[i + 2]);
    const t = this.resort.rasters.trees;
    for (let i = 0; i < t.length; i += 4) if (Math.abs(t[i] - x) < r && Math.abs(t[i + 1] - z) < r) out.push(t[i], t[i + 1], 0.5);
    return new Float32Array(out);
  }

  /** Clock of one lift, its queue and the boarding. Slowing the clock slows everything on the rope at once. */
  private advance(l: Moving, dt: number): void {
    const { queue, drive } = l;
    if (queue.late > 0) {
      if (drive.rate > 0.98 && queue.player?.stage === 'go') this.say('late');
      drive.slow(1 - queue.late);
    }
    l.clock += drive.advance(dt);
    l.leftFor = Math.max(0, l.leftFor - dt);
    l.rock.step(Math.min(0.05, dt), drive.acc);
    if (!l.awake && !queue.player) return;
    this.lift = l;
    queue.step(dt, this.hidden);
    const cabin = queue.c.foot;
    const T = settleTime(cabin);
    for (let p = queue.pick(cabin ? 1e9 : T / 2); p; p = queue.pick(cabin ? 1e9 : T / 2)) {
      const m = p.player ? this.seat : p.seat;
      if (p.player) l.rider = l.loop ? mod(-p.arrival, l.loop.count) : 0;
      this.frameAt(l, l.service.start - p.since, p.player && cabin ? -1 : p.place, NaN, m, this.ridden, p.arrival);
      if (p.player) l.sway = this.swung;
      touch(m, p, p.y + standHeight(l.lift.type), T, l.service.slow);
      if (!p.player) l.riders.push(p);
    }
  }
  private lift: Moving | null = null;
  private readonly hidden = (a: number, b: number): boolean => {
    const { c } = this.lift!.queue;
    const x = c.x + c.dx * a - c.dz * b - this.eye.x;
    const z = c.z + c.dz * a + c.dx * b - this.eye.z;
    const d = hypot2(x, z);
    return d > 75 || (d > 6 && x * this.eye.fx + z * this.eye.fz < -0.2 * d);
  };

  /** Puts everybody in line, on the carriers and at the top in their places. */
  private carry(l: Moving, dt: number): void {
    const { queue, riders, taken } = l;
    const { states } = this.people;
    taken.fill(0);
    for (const lane of queue.lanes) for (const p of lane) if (!p.player) this.stand(l, p, dt);
    for (const p of queue.going) if (!p.player) this.stand(l, p, dt);
    const stand = standHeight(l.lift.type);
    const chair = l.lift.type === 'chair_lift';
    const T = settleTime(queue.c.foot);
    for (let i = riders.length - 1; i >= 0; i--) {
      const p = riders[i];
      if (p.stage === 'off') {
        if (!(queue.c.foot ? this.alight(l, p, dt) : this.slideOff(l, p, dt))) {
          this.people.release(p);
          riders[i] = riders[riders.length - 1];
          riders.pop();
        } else states.push(p.s);
        continue;
      }
      const tau = l.service.start - queue.tau(p.arrival);
      const far = hypot2(p.x - this.eye.x, p.z - this.eye.z) > PASSENGERS + 40;
      if (tau >= l.service.end || (far && p.since < 1e5 && tau > l.service.start + 5)) {
        if (!far && this.exits[l.index] && p.since < 1e7) {
          p.stage = 'off';
          p.s.lift.phase = 'exit';
          p.off = 0;
          p.v = l.service.slow;
          if (queue.c.foot) {
            this.wayOut(l).begin(p, p.v);
            states.push(p.s);
            continue;
          }
          const e = this.exits[l.index];
          const h = Math.atan2(e.pts[2] - e.pts[0], -(e.pts[3] - e.pts[1]));
          p.side = (p.x - e.pts[0]) * Math.cos(h) + (p.z - e.pts[1]) * Math.sin(h);
          states.push(p.s);
          continue;
        }
        this.people.release(p);
        riders[i] = riders[riders.length - 1];
        riders.pop();
        continue;
      }
      this.frameAt(l, tau, p.place, NaN, p.seat, this.ridden, p.arrival);
      const w = scoop(p.seat, p, p.since - queue.tau(p.arrival), T, l.service.slow);
      p.s.lift.seat = p.seat;
      p.s.lift.phase = 'ride';
      p.s.lift.stem = -abreast(l.lift, p.place);
      const down = chair ? smooth01((tau - l.service.start - 3) / 2.5) * smooth01((l.service.end - 4 - tau) / 2.5) : 0;
      p.sitOn(chair ? w : 0, down, dt, stand);
      if (l.loop) taken[mod(-p.arrival, l.loop.count)]++;
      states.push(p.s);
    }
  }

  private stand(l: Moving, p: Person, dt: number): void {
    const { queue } = l;
    const { c } = queue;
    this.people.states.push(p.s);
    // Whoever stands still needs nothing.
    if (p.v === 0 && p.still && p.s.lift.look === 0) {
      p.s.time += dt;
      if (!c.foot) p.rest(1, dt);
      return;
    }
    queue.place(p, this.spot);
    this.world(c, this.spot, this.at);
    const { x, z, hx, hz } = this.at;
    const ground = l.level ?? this.groundAt(x, z);
    if (c.foot) {
      p.afoot(x, ground, z, Math.atan2(hx, -hz), p.v, dt);
    } else {
      const rise = l.level !== null ? 0 : (this.groundAt(x + hx * 0.6, z + hz * 0.6) - this.groundAt(x - hx * 0.6, z - hz * 0.6)) / 1.2;
      p.s.lift.seat = null;
      p.stand(x, ground, z, hx, hz, rise, p.v, dt);
    }
    p.still = p.v === 0;
    if (p.still) p.s.vel.x = p.s.vel.y = p.s.vel.z = p.s.speed = 0;
  }

  /** Everything about the way of the people who come out of the cabins of a lift. */
  private wayOut(l: Moving): Alighting {
    const { top } = l;
    this.snow ??= new Ground(this.terrain, this);
    return (l.alight ??= new Alighting(
      {
        exit: this.exits[l.index], walk: l.walk, wide: l.lift.type !== 'gondola', snow: l.rail ? deckOf(l) + 7 : 5, floor: (x, z, along) => this.floorOff(l, x, z, along),
        solid: this.around(top.x, top.z, 60, 50), inside: (x, z) => inZone(top, x, z, 0.9) || strip(l, top, x, z, 1),
      },
      this.snow,
    ));
  }
  private snow: Ground | null = null;

  /** Out of a cabin, on foot and then on skis, until nobody looks. */
  private alight(l: Moving, p: Person, dt: number): boolean {
    const way = this.wayOut(l);
    const r = this.active;
    way.step(p, dt, l.riders, this.player ?? (r && r.lift === l.lift && (r.phase === 'exit' || r.cue === 'doors') ? this.rider(r) : null));
    if (!this.gone(l, p)) return true;
    way.leave(p);
    return false;
  }
  private rider(r: Ride): { com: V3; vel: V3 } {
    this.walking.com = r.com;
    this.walking.vel = r.velocity;
    return this.walking;
  }
  private readonly walking = { com: { x: 0, y: 0, z: 0 } as V3, vel: { x: 0, y: 0, z: 0 } as V3 };

  /** He is far down the way, or out of the picture. */
  private gone(l: Moving, p: Person): boolean {
    const { eye } = this;
    const dx = p.x - eye.x;
    const dz = p.z - eye.z;
    return p.off > this.exits[l.index].pts.length / 2 + 44 || (p.off > 25 && (hypot2(dx, dz) > 120 || dx * eye.fx + dz * eye.fz < -4));
  }

  /** Off the ramp, along the planned way and down the piste, until nobody looks. */
  private slideOff(l: Moving, p: Person, dt: number): boolean {
    const { pts, heading } = this.exits[l.index];
    const n = pts.length / 2;
    const end = n - 1;
    let top = p.off > end ? 5 : 3;
    // The player, also while he is still getting off himself: nobody goes through him.
    const r = this.active;
    const me = this.player?.com ?? (r?.phase === 'exit' ? r.com : null);
    const vel = this.player?.vel ?? r?.velocity;
    let hurry = 0.9;
    if (me && vel) {
      const ex = me.x - p.x;
      const ez = me.z - p.z;
      const along = ex * p.hx + ez * p.hz;
      if (Math.abs(ex * -p.hz + ez * p.hx) < CLEAR && along > -CLEAR && along < 3.5) {
        hurry = 1.8;
        if (along > 0.2) top = Math.min(top, Math.max(0.5, vel.x * p.hx + vel.z * p.hz - 0.3));
      }
    }
    p.v += Math.max((hurry > 1 ? -5 : -1.5) * dt, Math.min(1.1 * dt, top - p.v));
    p.off += p.v * dt;
    // Points are about a metre apart.
    const f = Math.min(end - 1e-3, p.off);
    const i = Math.floor(f);
    const w = f - i;
    let hx = pts[i * 2 + 2] - pts[i * 2];
    let hz = pts[i * 2 + 3] - pts[i * 2 + 1];
    let x = pts[i * 2] + hx * w;
    let z = pts[i * 2 + 1] + hz * w;
    if (p.off > end) {
      hx = Math.sin(heading);
      hz = -Math.cos(heading);
      x += hx * (p.off - end);
      z += hz * (p.off - end);
    }
    const len = hypot2(hx, hz) || 1;
    const k = Math.min(1, dt / 0.25);
    hx = p.hx + (hx / len - p.hx) * k;
    hz = p.hz + (hz / len - p.hz) * k;
    const q = hypot2(hx, hz) || 1;
    hx /= q;
    hz /= q;
    // Around the player, who may stand in the way.
    let side = Math.max(-1.6, Math.min(1.6, p.side));
    if (me) {
      const ex = me.x - x;
      const ez = me.z - z;
      const along = ex * hx + ez * hz;
      const over = ex * -hz + ez * hx;
      if (along > -1.5 && along < 5 && Math.abs(over - p.side) < 1.5) side = over + (p.side > over ? 1.5 : -1.5);
    }
    p.side += Math.max(-hurry * dt, Math.min(hurry * dt, side - p.side));
    x += -hz * p.side;
    z += hx * p.side;
    const ground = this.groundAt(x, z);
    const rise = (this.groundAt(x + hx * 0.6, z + hz * 0.6) - this.groundAt(x - hx * 0.6, z - hz * 0.6)) / 1.2;
    p.s.lift.seat = null;
    p.stand(x, ground, z, hx, hz, rise, p.v, dt);
    return !this.gone(l, p);
  }

  /** Platform or snow `along` metres after leaving a cabin at the top. */
  private floorOff(l: Moving, x: number, z: number, along: number): number {
    const g = this.groundAt(x, z);
    const y1 = l.profile ? l.profile.y1 : l.rail ? l.rail.y[l.rail.y.length - 5] + 0.95 : g;
    return Math.max(g, y1 + (g - y1) * smooth01((along - deckOf(l)) / 7));
  }

  private world(c: Corral, s: Spot, out: { x: number; z: number; hx: number; hz: number }): void {
    out.x = c.x + c.dx * s.a - c.dz * s.b;
    out.z = c.z + c.dz * s.a + c.dx * s.b;
    out.hx = c.dx * s.ha - c.dz * s.hb;
    out.hz = c.dz * s.ha + c.dx * s.hb;
  }

  /** Swing of carrier k: with the rope when that slows down, a little by itself on the line; hardly any in a station. */
  private swayOf(l: Moving, k: number, dock: number): number {
    return k === l.rider && l.held ? l.sway : l.rock.angle * (1 - 0.8 * dock) + 0.014 * Math.sin(this.time * 1.7 + k * 2.4 + l.index) * (1 - dock);
  }
  private swung = 0;

  /**
   * Frame of a seat, of a place in a cabin (-1: the one of the player) or of the hip on the track, at a table time.
   * Without a `sway` the carrier of that arrival swings as it is drawn.
   */
  private frameAt(l: Moving, tau: number, place: number, sway: number, out: Float32Array, p: CarrierPose, arrival = 0): void {
    const { lift, loop, shuttle } = l;
    const { type } = lift;
    if (type === 'magic_carpet') {
      const n = lift.line.length;
      const x0 = lift.line[0];
      const z0 = lift.line[1];
      const len = hypot2(lift.line[n - 2] - x0, lift.line[n - 1] - z0) || 1;
      const s = Math.max(0, Math.min(len, tau * lift.speed));
      p.hx = (lift.line[n - 2] - x0) / len;
      p.hz = (lift.line[n - 1] - z0) / len;
      p.x = x0 + p.hx * s;
      p.z = z0 + p.hz * s;
      p.speed = lift.speed;
      frame(out, p.x, this.snowAt(p.x, p.z) + BELT + 0.01, p.z, p.hx, p.hz, 0);
      return;
    }
    if (loop) loop.at(tau, p);
    else shuttle!.at(tau, 0, p);
    if (sway !== sway) sway = this.swayOf(l, loop ? mod(-arrival, loop.count) : 0, p.dock);
    this.swung = sway;
    if (type === 'drag_lift') {
      // The rider trails behind the grip; the cord pulls forward and up.
      const o = abreast(lift, place);
      const x = p.x - p.hx * 2.1 - p.hz * o;
      const z = p.z - p.hz * 2.1 + p.hx * o;
      // Skis bridge what is shorter than they are.
      const y = (this.groundAt(x - p.hx * 0.6, z - p.hz * 0.6) + this.groundAt(x, z) + this.groundAt(x + p.hx * 0.6, z + p.hz * 0.6)) / 3;
      frame(out, x, y + 0.9, z, p.hx, p.hz, 0);
      return;
    }
    let ox = 0;
    let oz = 0;
    if (type === 'chair_lift') ox = ((lift.seats - 1) / 2 - place) * 0.5;
    else {
      const o = riderOffset(lift);
      ox = o.x;
      oz = o.z;
      if (place >= 0) {
        cabinSpot(type, place, this.stood);
        ox += this.stood.x;
        oz += this.stood.z;
      }
    }
    const down = type === 'gondola' ? 3.9 : type === 'cable_car' ? 8.2 : type === 'chair_lift' ? 3 : 0;
    oz -= Math.sin(sway) * down;
    frame(out, p.x - p.hz * ox - p.hx * oz, p.y - Math.cos(sway) * down, p.z + p.hx * ox - p.hz * oz, p.hx, p.hz, down ? sway : 0);
  }

  /** Barriers of the lanes: they open for the person who may go. */
  private drawArms(l: Moving): void {
    const { c, lamps, open } = l.queue;
    if (c.kind !== 'chair_lift' && c.kind !== 'gondola' && c.kind !== 'cable_car') return;
    const b = c.gates[0].b - 0.75;
    const m = this.m2;
    for (let k = 0; k < c.gates.length; k++) {
      const a = c.gates[k].a + c.between / 2 - 0.1;
      const x = c.x + c.dx * a - c.dz * b;
      const z = c.z + c.dz * a + c.dx * b;
      const t = smooth01(Math.min(1, lamps[k] / 0.4)) * 1.5;
      // Closed: across the lane, against the line. Open: along the way in.
      const ax = -c.dx * Math.cos(t) + c.dz * Math.sin(t);
      const az = -c.dz * Math.cos(t) - c.dx * Math.sin(t);
      m[0] = az; m[1] = 0; m[2] = -ax; m[3] = 0;
      m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
      m[8] = ax; m[9] = 0; m[10] = az; m[11] = 0;
      m[12] = x; m[13] = l.gateY + 0.86; m[14] = z; m[15] = 1;
      const go = lamps[k] > 0.1 || (k === c.fast && open);
      this.arms!.put(0, m, 0, go ? 0.02 : 0.5, go ? 0.36 : 0.016, go ? 0.09 : 0.012, 1);
    }
  }

  /** True between the two sides of the loop in a station. */
  private inside(z: StationZone, x: number, y: number): boolean {
    const a = (x - z.x) * z.dx + (y - z.z) * z.dz;
    const b = (x - z.x) * -z.dz + (y - z.z) * z.dx;
    return a < z.front + 4 && (a >= 0 ? Math.abs(b) : hypot2(a, b)) < z.spec.gauge / 2;
  }

  /** True where one of the carriers around the one with the table time `tau` is then, with a little room about it; `own`: also that one. */
  private taken(l: Moving, tau: number, x: number, z: number, own: boolean): boolean {
    const loop = l.loop!;
    const p = this.pose;
    for (let k = -1; k * loop.headway < 24; k++) {
      if (!k && !own) continue;
      loop.at(tau + k * loop.headway, p);
      const dx = x - p.x;
      const dz = z - p.z;
      if (Math.abs(dx * p.hx + dz * p.hz) < 1.3 && Math.abs(dz * p.hx - dx * p.hz) < 0.25 * l.lift.seats + 0.8) return true;
    }
    return false;
  }

  /** 1 where the snow behind the top of a lift is groomed for the people who leave, 0 further away. */
  packed(x: number, z: number): number {
    let k = 0;
    for (const f of this.fills) {
      if (!f.ramp || Math.abs(x - f.z.x) > 30 || Math.abs(z - f.z.z) > 30) continue;
      k = Math.max(k, 1 - smooth01((coreDistance(f.z, x, z) - 10) / 6));
    }
    return k;
  }

  /** Boards beside the ramps, for the free view. */
  readonly boards: { x: number; z: number; hx: number; hz: number }[] = [];

  /** Number of standing carriers and boards between a skier and a point of view in his neighbourhood. */
  screen(ax: number, az: number, bx: number, bz: number): number {
    let n = 0;
    for (const b of this.boards) if (Math.abs(ax - b.x) < 10 && Math.abs(az - b.z) < 10 && crosses(ax, az, bx, bz, b, 0.6, 1.15)) n++;
    for (const l of this.lifts) {
      const { loop } = l;
      if (!loop || l.drive.rate > 0.05) continue;
      if (hypot2(ax - l.top.x, az - l.top.z) > 20 && hypot2(ax - l.bottom.x, az - l.bottom.z) > 20) continue;
      const half = (l.lift.type === 'gondola' ? 1.05 : 0.25 * l.lift.seats + 0.22) + 0.35;
      const deep = l.lift.type === 'gondola' ? 1.5 : 0.9;
      const p = this.pose;
      for (let k = 0; k < loop.count; k++) {
        loop.at(l.clock + k * loop.headway, p);
        if (Math.abs(ax - p.x) < 10 && Math.abs(az - p.z) < 10 && crosses(ax, az, bx, bz, p, deep, half)) n++;
      }
    }
    return n;
  }

  /** What touches the player on the snow: a carrier or somebody in the queue. */
  contact(s: SkierState): LiftTouch | null {
    const { x, z } = s.com;
    const t = this.hit;
    for (const l of this.lifts) {
      const push = this.attendant.contact(l, s);
      if (push) return push;
      if (s.mode === 'crash' || hypot2(x - l.bottom.x, z - l.bottom.z) > 34) continue;
      t.lift = l.index;
      if (!l.awake) continue;
      const { lanes, going } = l.queue;
      for (let k = 0; k <= lanes.length; k++)
        for (const p of k < lanes.length ? lanes[k] : going) {
          if (p.player) continue;
          const dx = x - p.x;
          const dz = z - p.z;
          const d = hypot2(dx, dz);
          if (d > 0.55 || d < 1e-3) continue;
          t.kind = 'person';
          t.nx = dx / d;
          t.nz = dz / d;
          t.depth = 0.55 - d;
          t.vx = t.vz = 0;
          return t;
        }
    }
    return null;
  }

  /** True where nobody may stay: carriers pass there, or people wait in line for them. */
  busy(x: number, z: number): boolean {
    for (const l of this.lifts) {
      if (hypot2(x - l.cx, z - l.cz) > l.r) continue;
      if (this.attendant.passes(l, x, z, 1.1) || (l.loop && (this.inside(l.top, x, z) || this.inside(l.bottom, x, z)))) return true;
      const f = this.fills.find((q) => q.z === l.bottom);
      if (!f?.span) continue;
      const a = (x - f.z.x) * f.z.dx + (z - f.z.z) * f.z.dz;
      const b = (x - f.z.x) * -f.z.dz + (z - f.z.z) * f.z.dx;
      if (a > f.span[0] - 0.5 && a < f.span[1] + 0.5 && b > 0 && b < f.depth) return true;
    }
    return false;
  }

  /** True where a carrier or somebody in a queue leaves no room of `r` metres for a skier. */
  occupied(x: number, z: number, r: number): boolean {
    const y = this.groundAt(x, z) + 0.9;
    for (const l of this.lifts) {
      if (this.attendant.occupied(l, x, y, z, r)) return true;
      if (!l.awake || hypot2(x - l.bottom.x, z - l.bottom.z) > 34) continue;
      const { lanes, going } = l.queue;
      for (let k = 0; k <= lanes.length; k++) for (const p of k < lanes.length ? lanes[k] : going) if (!p.player && hypot2(x - p.x, z - p.z) < r + 0.3) return true;
    }
    return false;
  }
  private readonly hit: LiftTouch = { nx: 0, nz: 1, depth: 0, vx: 0, vz: 0, kind: 'person', lift: 0 };

  /** Lift whose line the player joins when he glides slowly into its entrance; -1 when there is none. */
  entrance(s: SkierState): number {
    if (s.speed > 4.5) return -1;
    for (const l of this.lifts) {
      if (!l.awake) continue;
      const { c } = l.queue;
      const a = (s.com.x - c.x) * c.dx + (s.com.z - c.z) * c.dz;
      const b = (s.com.x - c.x) * -c.dz + (s.com.z - c.z) * c.dx;
      const g0 = c.gates[0];
      const gn = c.gates[c.gates.length - 1];
      // Metres behind the gate and across the lanes.
      const u = (g0.a - a) * c.ua + (g0.b - b) * c.ub;
      if (u < 0.3 || u > Math.max(c.rows * c.pitch, 3) + 0.8) continue;
      if (c.ua ? Math.abs(b - g0.b) > 0.8 : a > g0.a + 0.45 || a < gn.a - 0.45) continue;
      const hx = Math.sin(s.heading);
      const hz = -Math.cos(s.heading);
      const into = (hx * c.dx + hz * c.dz) * c.ua + (hx * -c.dz + hz * c.dx) * c.ub;
      if (into > 0.3) return l.index;
    }
    return -1;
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
      if (((mine && !l.held) || (this.active && p.dock > 0.5 && !mine)) && d < (type === 'cable_car' ? 5 : 2.6)) continue;
      if (l.rail) {
        this.drawTrain(l, p, d, v, k as 0 | 1);
        continue;
      }
      const free = 1 - p.dock;
      const sway = this.swayOf(l, k, 1 - free);
      this.compose(p, sway, free * 0.01 * Math.sin(this.time * 1.13 + k * 1.7));
      const level = near.level(d, v.zoom);
      if (type === 'drag_lift') {
        const loaded = l.taken[k] > 0 || (mine && l.held);
        if (loaded) {
          // The bar lies behind the people who are being pulled.
          l.hip.x = p.x - p.hx * 2.1;
          l.hip.z = p.z - p.hz * 2.1;
          l.hip.y = this.groundAt(l.hip.x, l.hip.z) + 0.9;
        }
        this.drawDrag(l, p, k, level, loaded);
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
      // Outside is the right of the way in, for the second cabin of a cable car the left.
      if (shape.doors && level === 0) this.drawDoors(shape, loop ? this.doorOpen(l, l.clock + k * loop.headway) : this.dwellOpen(l), loop || k === 0 ? 1 : -1, 0, r, g, b);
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

  /** How far the doors of a circulating cabin are open: from where people get off around the wheel to where they have got in. */
  private doorOpen(l: Moving, t: number): number {
    const loop = l.loop!;
    const { spec } = l.profile!;
    const q = mod(t, loop.total);
    const wheel = (Math.PI * spec.gauge) / 2 / spec.slow;
    const top = smooth01((q - loop.tUnload + 2.4) / 1.4) * smooth01((loop.tTop * 2 + wheel - loop.tUnload - q) / 1.4);
    if (top > 0) return top;
    return Math.max(smooth01((q - loop.total + wheel + loop.tBoard) / 1.4), q < loop.total / 4 ? smooth01((loop.tBoard + 3.4 - q) / 1.4) : 0);
  }

  private dwellOpen(l: Moving): number {
    const { cycle, run, dwell } = l.shuttle!;
    const q = mod(l.clock, cycle / 2) - run;
    return smooth01((q - 0.2) / 1.5) * smooth01((dwell - 0.3 - q) / 1.5);
  }

  /** The leaves of all doors of a cabin whose middle is `z` behind `this.m`: `open` 0..1 on one side (1 right, -1 left), closed on the other. */
  private drawDoors(shape: Shape, open: number, side: 1 | -1, z: number, r: number, g: number, b: number): void {
    const { m, m2: o } = this;
    const w = shape.slide!;
    for (let s = -1; s <= 1; s += 2)
      for (let e = 0; e < 2; e++) {
        // The model has the leaves on the right, behind the middle of the doors; half a turn makes those on the left.
        const q = s === side ? open : 0;
        const back = e ? -w - q * w * 0.94 : q * w * 0.94;
        const x = 0.03 * Math.min(1, q * 5);
        for (let i = 0; i < 3; i++) {
          o[i] = m[i] * s;
          o[4 + i] = m[4 + i];
          o[8 + i] = m[8 + i] * s;
          o[12 + i] = m[12 + i] + m[i] * s * x + m[8 + i] * (z + s * back);
        }
        o[15] = 1;
        shape.doors!.put(0, o, 0, r, g, b);
        shape.panes!.put(0, o, 0, 0.012, 0.02, 0.024, 1);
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
      if (level !== 0) continue;
      shape.glass!.put(0, this.m2, 0, 0.012, 0.02, 0.024, 1);
      this.drawDoors(shape, this.dwellOpen(l), l.leftTop && mod(l.clock, l.shuttle!.cycle) < l.shuttle!.cycle / 2 ? -1 : 1, o, r, g, b);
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
      const q = hypot2(w.x - x, w.z - z);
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
    this.more = solids;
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
        const l = this.lifts[index];
        this.exits[index] = r.value;
        l.walk = this.walkEnd(l, r.value);
        l.alight = null;
        l.marks = this.markWay(l, r.value);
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
    const side = (Math.sign((x - top.x) * -top.dz + (z - top.z) * top.dx) || 1) * (l.leftTop ? -1 : 1);
    return [{ x, z, hx: -top.dz * side, hz: top.dx * side, door }];
  }

  /**
   * The player takes a lift. From near by he glides to the end of the line, `from` being his place, heading and speed;
   * from further away he is put there.
   */
  board(index: number, from?: { x: number; z: number; heading?: number; speed?: number }): LiftRide {
    const l = this.lifts[index];
    this.leave();
    const { lift, profile: p, top, queue } = l;
    const type = lift.type;
    const kind = type === 'drag_lift' ? 'drag' : type === 'magic_carpet' ? 'belt' : type === 'funicular' ? 'rail' : 'hang';
    this.planExit(index, Infinity);
    const exit = this.exits[index];
    if (!l.awake) {
      l.awake = true;
      this.expect(l);
      this.findSpur(l);
      queue.fill(queue.target);
    }
    if (l.shuttle) {
      // Nobody waits for minutes: the cabins are where they would be shortly before they leave.
      const left = -queue.tau(queue.next(-l.shuttle.dwell));
      const wait = l.shuttle.dwell - left;
      if (wait < 14 || wait > 32) {
        l.clock += mod(-22 - l.clock, l.shuttle.cycle);
        for (const p of l.riders) this.people.release(p);
        l.riders.length = 0;
        queue.resume();
      }
    }
    const wait = this.wait[index];
    const near = from && hypot2(from.x - wait.x, from.z - wait.z) < 16 ? { x: from.x, z: from.z, heading: from.heading ?? 0, speed: from.speed ?? 0 } : null;
    const solid = this.around(top.x, top.z, 34, 26);
    const n = lift.line.length;
    const unloading = (late: number): Ramp => {
      this.frameAt(l, l.service.end + late, Math.max(0, this.me.place), 0, this.seat2, this.ridden2);
      const m = this.seat2;
      return {
        x: m[12], z: m[14], heading: Math.atan2(-m[8], m[10]), speed: Math.abs(this.ridden2.speed), end: kind === 'belt' ? STEP_OFF : pushOff(Math.abs(this.ridden2.speed)), way: exit.pts,
        ground: (x, z) => this.groundAt(x, z),
        room: (x, z) => room(solid, x, z),
        meets: type === 'chair_lift' ? (x, z, t) => this.taken(l, l.service.end + late + t, x, z, t > 2.5) : undefined,
        strip: (x, z, more) => (kind === 'belt' ? hypot2(x - lift.line[n - 2], z - lift.line[n - 1]) < 1 : strip(l, top, x, z, more) || this.inside(top, x, z)),
      };
    };
    this.active = new Ride(
      {
        lift, car: l, queue, me: this.me,
        advance: (dt) => {
          l.fed = true;
          this.advance(l, dt);
        },
        ground: (x, z) => this.groundAt(x, z),
        floor: (x, z) => l.level ?? this.groundAt(x, z),
        world: (s, out) => this.world(queue.c, s, out),
        seatAt: (tau, place, sway, out, pose) => this.frameAt(l, tau, queue.c.foot ? -1 : place, sway, out, pose),
        exit, ramp: queue.c.foot ? null : unloading, deck: deckOf(l), walk: l.walk, free: (x, z, h) => this.wayOut(l).free(l.riders, x, z, h),
        makeRoom: (x, z) => this.wayOut(l).makeRoom(l.riders, x, z),
        seatDrop: type === 'gondola' ? 3.9 : type === 'cable_car' ? 8.2 : type === 'chair_lift' ? 3 : 0, stand: standHeight(type),
        platform1: p ? p.y1 : l.rail ? l.rail.y[l.rail.y.length - 5] + 0.95 : platformHeight(this.terrain, top.x, top.z, top.dx, top.dz, 2),
        towers: this.towerTimes(l), kind, tStart: l.service.start, tEnd: l.service.end, slow: l.service.slow,
        say: (k) => {
          if (k === 'missed') l.guard = 0;
          this.say(k);
        },
        skipped: () => this.skipped(l),
        release: () => {
          l.left = l.rider;
          l.leftFor = 3.5;
          queue.leave();
          this.active = null;
        },
      },
      near,
    );
    return this.active;
  }
  private readonly seat2 = new Float32Array(16);
  private readonly ridden2: CarrierPose = newPose();

  /** Noise of machines, wind and rollers at a place, for the ears of the player. */
  sound(x: number, y: number, z: number): { lift: number; wind: number; rollers: number } {
    const o = this.ears;
    o.lift = this.noiseAt(x, y, z);
    const r = this.active;
    const up = r?.phase === 'ride' && r.lift.type === 'chair_lift' ? Math.min(1, Math.max(0, y - this.groundAt(x, z) - 2) / 6) : 0;
    o.wind = 0.045 * up;
    o.rollers = r ? r.tower : 0;
    return o;
  }
  private readonly ears = { lift: 0, wind: 0, rollers: 0 };

  /** Ends a ride that nobody continues, for example when the player jumps to another place on the map. */
  leave(): void {
    for (const l of this.lifts) {
      if (!l.queue.player) continue;
      l.queue.leave();
      l.rider = -1;
      l.held = false;
      l.sway = 0;
      l.fed = false;
    }
    this.active = null;
  }

  /** Arrows on the floor along the way out and a board over the door through which it leads. */
  private markWay(l: Moving, e: ExitPath): Float32Array | null {
    const { top: z } = l;
    if (!z.enclosed && !l.rail) return null;
    const { pts } = e;
    const out: number[] = [];
    const put = (x: number, y: number, q: number, hx: number, hz: number) => out.push(-hz, 0, hx, 0, 0, 1, 0, 0, -hx, 0, -hz, 0, x, y, q, 1);
    const y = l.profile ? l.profile.y1 : l.rail!.y[l.rail!.y.length - 5] + 0.95;
    const hall = l.lift.type === 'gondola' ? GONDOLA_HALL : TRAM_HALL;
    let run = 0;
    let next = l.rail ? 2.6 : 1.8;
    for (let i = 1; i * 2 < pts.length; i++) {
      const x = pts[i * 2];
      const q = pts[i * 2 + 1];
      const len = hypot2(x - pts[i * 2 - 2], q - pts[i * 2 - 1]) || 1;
      const hx = (x - pts[i * 2 - 2]) / len;
      const hz = (q - pts[i * 2 - 1]) / len;
      const a = (x - z.x) * z.dx + (q - z.z) * z.dz;
      const b = (x - z.x) * -z.dz + (q - z.z) * z.dx;
      run += len;
      if (l.rail ? run < deckOf(l) - 0.6 : a > -hall.z1 + 0.3 && Math.abs(b) < hall.w - 0.3) {
        if (run < next) continue;
        next += 2.4;
        put(x, y, q, hx, hz);
        continue;
      }
      // The board hangs square over the door, not across the way.
      const s = l.rail ? Math.sign(hx * -z.dz + hz * z.dx) : Math.sign(b) || 1;
      const aside = l.rail || Math.abs(b) > hall.w - 0.35;
      const ox = aside ? -z.dz * s : -z.dx;
      const oz = aside ? z.dx * s : -z.dz;
      const by = l.rail ? 0 : aside ? hall.w - 0.42 - Math.abs(b) : a + hall.z1 - 0.62;
      put(x + ox * by, y + (l.rail ? 3.06 : aside ? hall.openH + 0.4 : HEAD_DOOR_H + 0.24), q + oz * by, ox, oz);
      return new Float32Array(out);
    }
    return null;
  }

  private drawMarks(l: Moving, v: View): void {
    const { marks, top } = l;
    if (!marks) return;
    const d = v.dist(top.x, marks[marks.length - 3], top.z);
    const n = marks.length / 16;
    if (this.arrows!.level(d, v.zoom) >= 0) for (let i = 0; i < n - 1; i++) this.arrows!.put(0, marks, i * 16);
    if (this.exitSign!.level(d, v.zoom) >= 0) this.exitSign!.put(0, marks, (n - 1) * 16);
  }

  /** Metres on foot from a cabin to snow outside the station. */
  private walkEnd(l: Moving, e: ExitPath): number {
    const { pts } = e;
    const n = pts.length / 2;
    let run = 0;
    for (let i = 1; i < n; i++) {
      run += hypot2(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
      const x = pts[i * 2];
      const z = pts[i * 2 + 1];
      if (run < (l.rail ? deckOf(l) + 7.4 : 5) || inZone(l.top, x, z, 0.9) || strip(l, l.top, x, z, 1)) continue;
      return run + 0.5;
    }
    return run;
  }

  private towerTimes(l: Moving): Float32Array {
    if (l.towers) return l.towers;
    const { loop, profile: p, lift } = l;
    const out = new Float32Array(p && loop ? p.towers.length : 0);
    if (p && loop) {
      const q = newPose();
      p.towers.forEach((t, i) => {
        let lo = 0;
        let hi = loop.tTop;
        for (let k = 0; k < 24; k++) {
          const mid = (lo + hi) / 2;
          loop.at(mid, q);
          const s = (q.x - lift.line[0]) * t.dx + (q.z - lift.line[1]) * t.dz;
          const at = (t.x - lift.line[0]) * t.dx + (t.z - lift.line[1]) * t.dz;
          if (s < at) lo = mid;
          else hi = mid;
        }
        out[i] = lo;
      });
    }
    return (l.towers = out);
  }

  noiseAt(x: number, y: number, z: number): number {
    let sum = 0;
    for (const l of this.lifts) {
      const dx = x - l.cx;
      const dz = z - l.cz;
      if (dx * dx + dz * dz > (l.r + 90) * (l.r + 90)) continue;
      for (const s of l.bottom && l.top ? [l.bottom, l.top] : []) {
        const d2 = (x - s.x - s.dx * 6) ** 2 + (z - s.z - s.dz * 6) ** 2;
        sum += ((l.lift.type === 'magic_carpet' ? 0.25 : 0.9) * (0.25 + 0.75 * l.drive.rate)) / (1 + d2 / 180);
      }
      if (!l.profile) continue;
      for (const t of l.profile.towers) {
        const d2 = (x - t.x) ** 2 + (y - t.rope) ** 2 + (z - t.z) ** 2;
        if (d2 < 3600) sum += (0.45 * l.drive.rate) / (1 + d2 / 45);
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

/** Metres of raised platform that somebody crosses who leaves a train. */
const deckOf = (l: Moving) => (l.rail ? (l.leftTop ? 7.8 : 6.6) : 0);

/** Floor of the hall of a station, seen from the turning wheel. */
function hallFloor(z: StationZone): Floor | null {
  if (!z.enclosed) return null;
  const H = z.spec.type === 'gondola' ? GONDOLA_HALL : TRAM_HALL;
  return { back: -H.z1, front: -H.z0, half: H.w };
}

/** True on the concrete inside a hall. */
function onFloor(z: StationZone, x: number, y: number): boolean {
  if (!z.enclosed) return false;
  const a = (x - z.x) * z.dx + (y - z.z) * z.dz;
  return a > z.back + 1.2 && a < z.front - 1.2 && Math.abs((x - z.x) * -z.dz + (y - z.z) * z.dx) < z.halfW - 1.1;
}

/** True inside an outline. */
function inside(p: number[], x: number, z: number): boolean {
  let hit = false;
  for (let a = 0, q = p.length - 2; a < p.length; q = a, a += 2)
    if (p[a + 1] > z !== p[q + 1] > z && x < ((p[q] - p[a]) * (z - p[a + 1])) / (p[q + 1] - p[a + 1]) + p[a]) hit = !hit;
  return hit;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const field = (x: number, z: number) => (Math.floor(x / 16) + 4096) * 8192 + Math.floor(z / 16) + 4096;

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Height of the seat point over the snow while a person stands. */
/** True if the line from a to b meets the outline of `o`: `deep` to both sides along its heading, `half` across it. */
function crosses(ax: number, az: number, bx: number, bz: number, o: { x: number; z: number; hx: number; hz: number }, deep: number, half: number): boolean {
  const u = (ax - o.x) * o.hx + (az - o.z) * o.hz;
  const w = (az - o.z) * o.hx - (ax - o.x) * o.hz;
  const du = (bx - ax) * o.hx + (bz - az) * o.hz || 1e-9;
  const dw = (bz - az) * o.hx - (bx - ax) * o.hz || 1e-9;
  const from = Math.max(0, Math.min((-deep - u) / du, (deep - u) / du), Math.min((-half - w) / dw, (half - w) / dw));
  const to = Math.min(1, Math.max((-deep - u) / du, (deep - u) / du), Math.max((-half - w) / dw, (half - w) / dw));
  return to > from;
}

const standHeight = (t: LiftType) => (t === 'chair_lift' ? 0.48 : t === 'drag_lift' ? 0.9 : t === 'magic_carpet' ? 0 : 0.02);
/** Height of a belt over the snow and length of the plates at its ends, metres. */
const BELT = 0.13;
const PLATE = 1.5;

/** Right, up and back axes and the origin of somebody who looks along (hx, hz), swung by `th` about the right axis. */
function frame(m: Float32Array, x: number, y: number, z: number, hx: number, hz: number, th: number): void {
  const c = Math.cos(th);
  const q = Math.sin(th);
  m[0] = -hz; m[1] = 0; m[2] = hx; m[3] = 0;
  m[4] = -hx * q; m[5] = c; m[6] = -hz * q; m[7] = 0;
  m[8] = -hx * c; m[9] = -q; m[10] = -hz * c; m[11] = 0;
  m[12] = x; m[13] = y; m[14] = z; m[15] = 1;
}

/** Distance to the nearest of some circles, at most 3 m. */
function room(solid: Float32Array, x: number, z: number): number {
  let d = 3;
  for (let i = 0; i < solid.length; i += 3) {
    const ex = solid[i] - x;
    const ez = solid[i + 1] - z;
    const r = solid[i + 2] + d;
    if (ex * ex + ez * ez < r * r) d = Math.sqrt(ex * ex + ez * ez) - solid[i + 2];
  }
  return d;
}

/** Longest bank of a station, m. */
const LONGEST = 32;
/** Prepared snow over the hill on a platform, m. */
const COVER = 0.05;
/** Part of a bank that is rounded at either end, and how much steeper the middle is for it. */
const ROUND = 0.15;
const RAMP = 1 / (1 - ROUND);
/** Even rise from 0 to 1 with rounded ends. */
function ramp01(t: number): number {
  const u = 1 - t;
  return t < ROUND ? (RAMP * t * t) / (2 * ROUND) : u < ROUND ? 1 - (RAMP * u * u) / (2 * ROUND) : RAMP * (t - ROUND / 2);
}

/** Height of a platform `a` metres before the turning wheel. */
const deck = (f: Fill, a: number) => (f.ramp ? f.y - f.ramp.drop * ramp01(Math.max(0, Math.min(1, (f.ramp.from - a) / f.ramp.run))) : f.y);

/** Metres from the part of a platform where people stand and carriers pass. */
function coreDistance(z: StationZone, x: number, y: number): number {
  const a = (x - z.x) * z.dx + (y - z.z) * z.dz;
  const b = (x - z.x) * -z.dz + (y - z.z) * z.dx;
  return hypot2(Math.max(0, a - z.front, z.back - a), Math.max(0, Math.abs(b) - z.spec.gauge / 2 - 1.6));
}
