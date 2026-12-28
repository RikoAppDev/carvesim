import { Group, Material, Mesh, type Camera, type Object3D } from 'three';
import { finish, type Work } from '../core/slices';
import type { QualityLevel, Resort, V3 } from '../core/types';
import type { CourseSetup } from '../game/gates';
import type { Slope } from '../game/ground';
import type { Envelope } from '../lifts/envelope';
import { stationZones } from '../lifts/layout';
import type { Terrain } from '../world/terrain';
import { Bodies } from './bodies';
import { Buildings } from './buildings';
import { Course, type Solid } from './course';
import {
  fanGun, lance, markerFar, markerNear, placeMaps, placeMarkers, Placer, placeSigns, placeSnowmaking,
} from './furniture';
import { Geo } from './kit/geo';
import { KIT, loadKit, solidMaterial, type Patch } from './kit/material';
import { Lods, Pool, View } from './kit/pool';
import { SignSheet } from './kit/signs';
import { Markers } from './markers';
import type { NetRun } from './nets';
import { Rescue } from './rescue';
import { inside } from './plan';

const QSCALE: Record<QualityLevel, number> = { mobile: 0.4, low: 0.5, medium: 0.75, high: 1, ultra: 1.4 };

export class Props {
  /** Resolves when the textures are in place. */
  readonly ready: Promise<void>;
  readonly stats = { ms: 0, buildMs: 0, buildings: 0, markers: 0, signs: 0, snowmakers: 0 };
  /** Everything solid along the pistes as it is drawn: signs, boards, snow guns and lances. */
  readonly bodies = new Bodies();
  /** The same as circles: x, z, radius. */
  solids!: Float32Array;
  /** Marker poles at the edges of the pistes. */
  readonly markers = new Markers();
  /** Sled and crossed skis for an accident on the piste. */
  rescue!: Rescue;
  /** Builds everything; done already unless the caller wanted to do it `later`, in slices. */
  readonly raising: Work;
  private readonly height: (x: number, z: number) => number;
  private readonly root = new Group();
  private readonly view: View;
  private readonly kit: Material;
  private readonly facade: Material;
  private buildings!: Buildings;
  private course!: Course;
  private readonly lods: Lods[] = [];
  private readonly pools: Pool[] = [];
  private readonly statics: Mesh[] = [];

  /** `snow` is what everything stands on: the mountain with the levelled snow around the lift stations. */
  constructor(parent: Object3D, private readonly resort: Resort, private readonly terrain: Terrain, private readonly snow: Slope, private readonly opts: { patch?: Patch; quality: QualityLevel; later?: boolean; envelope?: Envelope }) {
    this.ready = loadKit();
    this.view = new View(QSCALE[opts.quality]);
    this.root.name = 'props';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);
    this.kit = solidMaterial(opts.patch);
    this.facade = solidMaterial(opts.patch, true);
    this.height = (x, z) => snow.height(x, z);
    this.raising = this.raise();
    if (!opts.later) finish(this.raising);
  }

  private *raise(): Work {
    const { resort, terrain, snow, opts } = this;
    const t0 = performance.now();
    const zones = stationZones(resort);
    const signs = new SignSheet(2048, 2048);
    const g = new Geo(20000);

    this.buildings = new Buildings(this.root, this.facade, resort, terrain, zones);
    yield* this.buildings.outline(signs);
    this.stats.buildings = this.buildings.count;
    const place = new Placer(resort, snow, zones, opts.envelope);
    yield;
    this.stats.signs = yield* placeMaps(resort, snow, place, g, signs, zones, this.bodies);
    yield;
    this.stats.signs += placeSigns(resort, snow, place, g, signs, this.bodies);
    yield;
    const pool = (name: string, levels: { g: Geo; to: number; cap: number; cast?: boolean }[]) => {
      const l = new Lods(this.root, this.kit, levels.map((q) => ({ geometry: q.g.build(), to: q.to, cap: q.cap, cast: q.cast })), name);
      this.lods.push(l);
      const p = new Pool(l);
      this.pools.push(p);
      return p;
    };
    const marker = pool('marker', [{ g: markerNear(), to: 70, cap: 160 }, { g: markerFar(), to: 750, cap: 1400, cast: false }]);
    placeMarkers(resort, snow, place, marker, signs, this.markers);
    this.stats.markers = this.markers.count;
    yield;
    const pools = {
      marker,
      lance: pool('lance', [{ g: lance(true), to: 110, cap: 40 }, { g: lance(false), to: 1300, cap: 500, cast: false }]),
      gun: pool('fan-gun', [{ g: fanGun(true), to: 110, cap: 16 }, { g: fanGun(false), to: 1300, cap: 160, cast: false }]),
    };
    this.stats.snowmakers = placeSnowmaking(resort, snow, place, pools, this.bodies);
    this.solids = this.bodies.circles();
    for (const p of this.pools) p.finish();
    yield;

    if (g.nv) this.add(new Mesh(g.build(), this.kit), 'furniture', true);
    const sheet = signs.mesh(signs.material(opts.patch), 'signs');
    this.add(sheet, 'signs', false);
    this.markers.finish(marker, sheet);
    yield;
    this.course = new Course(this.root, this.kit, opts.patch, snow, QSCALE[opts.quality], occupied(resort), opts.envelope);
    this.rescue = new Rescue(this.root, this.kit, (x, z, o) => snow.surface(x, z, o));
    this.stats.buildMs = performance.now() - t0;
  }

  private add(m: Mesh, name: string, cast: boolean) {
    m.name = name;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.receiveShadow = true;
    if (cast) m.layers.enable(1);
    this.root.add(m);
    this.statics.push(m);
  }

  showCourse(setup: CourseSetup | null, solid?: Solid): void {
    this.course.show(setup, solid);
  }

  /** Start building, finish arch, scoreboard and spectators of the course that is shown; empty without a course. */
  get courseBodies(): Bodies {
    return this.course.bodies;
  }

  /** Safety nets and fences of the course that is shown. */
  get nets(): readonly NetRun[] {
    return this.course.nets.runs;
  }

  /** Seconds until the start, on the clock in the start house. */
  countdown(seconds: number): void {
    this.course.countdown(seconds);
  }

  /** Nets thin out around the way of so many metres from the eye to the skier; `amount` 0..1. */
  thin(x: number, y: number, z: number, amount: number): void {
    KIT.uSight.value.set(x, y, z, amount);
  }

  /** Markers and nets as they were before the run. */
  reset(): void {
    this.markers.reset();
    this.course.nets.reset();
    this.rescue.hide();
  }

  /** Bends the inner pole of a gate; strength 0..1. */
  hitGate(index: number, strength: number): void {
    this.course.hit(index, strength);
  }

  /** 0 = day, 1 = night: share of windows with light. */
  setNight(level: number): void {
    KIT.uNight.value = Math.min(1, Math.max(0, level));
  }

  update(dt: number, focus: V3, camera: Camera): void {
    const t0 = performance.now();
    const v = this.view.set(camera);
    if (dt > 0) this.markers.update(dt, this.height);
    for (const l of this.lods) l.begin();
    for (const p of this.pools) p.emit(v);
    for (const l of this.lods) l.end();
    this.buildings.update(v);
    this.course.update(dt, focus, v);
    this.stats.ms = performance.now() - t0;
  }

  /** The graphics card has forgotten everything, and some of it is no longer in the page. */
  restore(): void {
    this.buildings.restore();
  }

  dispose(): void {
    this.course.dispose();
    this.rescue.dispose();
    this.buildings.dispose();
    for (const l of this.lods) l.dispose();
    for (const m of this.statics) {
      m.geometry.dispose();
      if (m.material !== this.kit) (m.material as Material).dispose();
    }
    this.kit.dispose();
    this.facade.dispose();
    this.root.removeFromParent();
  }
}

/** Lookup for points on or next to a building. */
function occupied(resort: Resort): (x: number, z: number) => boolean {
  const S = 64;
  const cells = new Map<number, number[][]>();
  const key = (i: number, k: number) => (i + 2048) * 4096 + k + 2048;
  for (const { poly } of resort.meta.buildings) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      x0 = Math.min(x0, poly[i]);
      x1 = Math.max(x1, poly[i]);
      z0 = Math.min(z0, poly[i + 1]);
      z1 = Math.max(z1, poly[i + 1]);
    }
    for (let i = Math.floor(x0 / S); i <= Math.floor(x1 / S); i++)
      for (let k = Math.floor(z0 / S); k <= Math.floor(z1 / S); k++) {
        const list = cells.get(key(i, k));
        if (list) list.push(poly);
        else cells.set(key(i, k), [poly]);
      }
  }
  return (x, z) => {
    const list = cells.get(key(Math.floor(x / S), Math.floor(z / S)));
    return !!list && list.some((p) => inside(p, x, z));
  };
}
