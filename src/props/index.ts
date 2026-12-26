import { Group, Material, Mesh, type Camera, type Object3D } from 'three';
import type { QualityLevel, Resort, V3 } from '../core/types';
import type { CourseSetup } from '../game/gates';
import { stationZones } from '../lifts/layout';
import type { Terrain } from '../world/terrain';
import { Buildings } from './buildings';
import { Course } from './course';
import {
  fanGun, lance, markerFar, markerNear, placeMaps, placeMarkers, Placer, placeSigns, placeSnowmaking,
} from './furniture';
import { Geo } from './kit/geo';
import { KIT, loadKit, solidMaterial, type Patch } from './kit/material';
import { Lods, Pool, View } from './kit/pool';
import { SignSheet } from './kit/signs';
import { inside } from './plan';

const QSCALE: Record<QualityLevel, number> = { low: 0.5, medium: 0.75, high: 1, ultra: 1.4 };

export class Props {
  /** Resolves when the textures are in place. */
  readonly ready: Promise<void>;
  readonly stats = { ms: 0, buildMs: 0, buildings: 0, markers: 0, signs: 0, snowmakers: 0 };
  /** Snow guns and lances as drawn: x, z, radius. */
  readonly solids: Float32Array;
  private readonly root = new Group();
  private readonly view: View;
  private readonly kit: Material;
  private readonly facade: Material;
  private readonly buildings: Buildings;
  private readonly course: Course;
  private readonly lods: Lods[] = [];
  private readonly pools: Pool[] = [];
  private readonly statics: Mesh[] = [];

  constructor(parent: Object3D, resort: Resort, terrain: Terrain, opts: { patch?: Patch; quality: QualityLevel }) {
    const t0 = performance.now();
    this.ready = loadKit();
    this.view = new View(QSCALE[opts.quality]);
    this.root.name = 'props';
    this.root.matrixAutoUpdate = false;
    parent.add(this.root);
    this.kit = solidMaterial(opts.patch);
    this.facade = solidMaterial(opts.patch, true);
    const zones = stationZones(resort);
    const signs = new SignSheet(2048, 2048);
    const g = new Geo(20000);

    this.buildings = new Buildings(this.root, this.facade, resort, terrain, zones, signs);
    this.stats.buildings = this.buildings.count;
    const place = new Placer(resort, terrain, zones);
    this.stats.signs = placeMaps(resort, terrain, place, g, signs, zones) + placeSigns(resort, terrain, place, g, signs);
    const pool = (name: string, levels: { g: Geo; to: number; cap: number; cast?: boolean }[]) => {
      const l = new Lods(this.root, this.kit, levels.map((q) => ({ geometry: q.g.build(), to: q.to, cap: q.cap, cast: q.cast })), name);
      this.lods.push(l);
      const p = new Pool(l);
      this.pools.push(p);
      return p;
    };
    const marker = pool('marker', [{ g: markerNear(), to: 70, cap: 160 }, { g: markerFar(), to: 750, cap: 1400, cast: false }]);
    this.stats.markers = placeMarkers(resort, terrain, place, marker, signs);
    const pools = {
      marker,
      lance: pool('lance', [{ g: lance(true), to: 110, cap: 40 }, { g: lance(false), to: 1300, cap: 500, cast: false }]),
      gun: pool('fan-gun', [{ g: fanGun(true), to: 110, cap: 16 }, { g: fanGun(false), to: 1300, cap: 160, cast: false }]),
    };
    const solids: number[] = [];
    this.stats.snowmakers = placeSnowmaking(resort, terrain, place, pools, solids);
    this.solids = new Float32Array(solids);
    for (const p of this.pools) p.finish();

    if (g.nv) this.add(new Mesh(g.build(), this.kit), 'furniture', true);
    this.add(signs.mesh(signs.material(opts.patch), 'signs'), 'signs', false);
    this.course = new Course(this.root, this.kit, opts.patch, terrain, QSCALE[opts.quality], occupied(resort));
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

  showCourse(setup: CourseSetup | null): void {
    this.course.show(setup);
  }

  /** Start building, finish arch and scoreboard of the course that is shown: x, z, radius; empty without a course. */
  get courseSolids(): Float32Array {
    return this.course.solids;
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
    for (const l of this.lods) l.begin();
    for (const p of this.pools) p.emit(v);
    for (const l of this.lods) l.end();
    this.buildings.update(v);
    this.course.update(dt, focus, v);
    this.stats.ms = performance.now() - t0;
  }

  dispose(): void {
    this.course.dispose();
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
