import {
  BackSide, DataTexture, DynamicDrawUsage, FloatType, Frustum, Group, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, MeshBasicMaterial,
  NearestFilter, RGBAFormat, Sphere, type Camera, type Material, type Object3D, type PerspectiveCamera,
} from 'three';
import type { SkierState } from '../core/types';
import { SHADOW_LAYER, patchMaterial } from '../render';
import { crowdMaterial, crowdPalette, crowdVertex } from './materials';
import { getModel, type MeshName } from './model';
import { crowdOutfit, OUTFITS } from './outfits';
import { Bind, skinRows } from './skinning';
import { B, BONES, PoseSolver } from './solver';

/** Upper distance of each level at a 60 degree field of view, m. */
const LOD_END = [34, 105, 1400];
const NAMES: readonly MeshName[] = ['lod1', 'lod2', 'lod3'];
const SHADOW_END = 130;
const WIDTH = BONES * 3 + 1;

/** Distance of the eye from the axis of a body at which it is gone and at which it is whole, m. */
const GONE = 0.6;
const WHOLE = 0.95;

/** Share by which somebody has faded out whose axis is `d` metres from the eye. */
export function faded(d: number): number {
  const k = Math.max(0, Math.min(1, (WHOLE - d) / (WHOLE - GONE)));
  return k * k * (3 - 2 * k);
}

/** Distance of a point from the line between head and hips. */
function away(p: PoseSolver, x: number, y: number, z: number): number {
  const { pos, origin } = p;
  const h = B.head * 3, q = B.pelvis * 3;
  const hx = origin[0] + pos[h], hy = origin[1] + pos[h + 1], hz = origin[2] + pos[h + 2];
  const dx = origin[0] + pos[q] - hx, dy = origin[1] + pos[q + 1] - hy, dz = origin[2] + pos[q + 2] - hz;
  const t = Math.max(0, Math.min(1, ((x - hx) * dx + (y - hy) * dy + (z - hz) * dz) / (dx * dx + dy * dy + dz * dz || 1)));
  return Math.hypot(x - hx - dx * t, y - hy - dy * t, z - hz - dz * t);
}

interface Slot {
  solver: PoseSolver;
  outfit: number;
  /** Time since the last solve, s. */
  wait: number;
  seen: number;
  fresh: boolean;
  /** Centre of mass at the last solve. */
  x: number;
  y: number;
  z: number;
}

export interface CrowdOptions {
  /** Applied to every visible material; the world renderer's patch by default. */
  patch?: (m: Material) => void;
}

/** AI skiers: one instanced draw per level of detail, bone matrices in a texture row per skier. */
export class Crowd {
  readonly root = new Group();
  /** Solves in the last frame, for profiling. */
  solved = 0;
  visible = 0;
  private readonly bind = new Bind();
  private readonly data: Float32Array;
  private readonly tex: DataTexture;
  private readonly slots: Slot[] = [];
  private readonly map = new Map<SkierState, number>();
  private readonly rows: InstancedBufferAttribute[] = [];
  private readonly meshes: Mesh<InstancedBufferGeometry>[] = [];
  private readonly shadow: Mesh<InstancedBufferGeometry>;
  private readonly frustum = new Frustum();
  private readonly vp = new Matrix4();
  private readonly ball = new Sphere(undefined, 1.7);
  private frame = 0;
  /** Skiers with clothes of their own choice, by index into OUTFITS. */
  private readonly wear = new Map<SkierState, number>();

  constructor(scene: Object3D, private readonly max: number, opts: CrowdOptions = {}) {
    this.data = new Float32Array(WIDTH * max * 4);
    this.tex = new DataTexture(this.data, WIDTH, max, RGBAFormat, FloatType);
    this.tex.minFilter = this.tex.magFilter = NearestFilter;
    this.tex.needsUpdate = true;
    const pal = crowdPalette(OUTFITS.length);
    const near = crowdMaterial(true, this.tex, pal, this.bind.sole), far = crowdMaterial(false, this.tex, pal, this.bind.sole);
    const patch = opts.patch ?? ((m: Material) => void patchMaterial(m));
    patch(near);
    patch(far);
    NAMES.forEach((n, i) => this.meshes.push(this.mesh(n, i === 0 ? near : far)));
    const depth = new MeshBasicMaterial({ colorWrite: false, side: BackSide });
    depth.allowOverride = false;
    depth.onBeforeCompile = (s) => {
      s.uniforms.tBones = { value: this.tex };
      crowdVertex(s, 2, false);
    };
    depth.customProgramCacheKey = () => 'skier-crowd-depth';
    this.shadow = this.mesh('lod2', depth);
    this.shadow.layers.set(SHADOW_LAYER);
    this.root.name = 'crowd';
    this.root.matrixAutoUpdate = true;
    scene.add(this.root);
  }

  private mesh(name: MeshName, material: Material): Mesh<InstancedBufferGeometry> {
    const m = getModel().meshes[name];
    const g = new InstancedBufferGeometry();
    for (const [k, a] of Object.entries(m.attributes)) g.setAttribute(k, a);
    g.setIndex(Array.from(m.index));
    const row = new InstancedBufferAttribute(new Float32Array(this.max), 1);
    row.setUsage(DynamicDrawUsage);
    g.setAttribute('aRow', row);
    g.instanceCount = 0;
    this.rows.push(row);
    const o = new Mesh(g, material);
    o.name = `crowd-${name}`;
    o.frustumCulled = false;
    o.receiveShadow = true;
    o.matrixAutoUpdate = false;
    this.root.add(o);
    return o;
  }

  update(states: readonly SkierState[], dt: number, camera: Camera): void {
    this.frame++;
    this.solved = this.visible = 0;
    camera.updateMatrixWorld();
    const cm = camera.matrixWorld.elements, cx = cm[12], cy = cm[13], cz = cm[14];
    // instances are stored relative to a root that stays near the camera, which keeps single precision exact
    const root = this.root.position;
    if (Math.abs(cx - root.x) > 256 || Math.abs(cz - root.z) > 256 || Math.abs(cy - root.y) > 256) {
      root.set(Math.round(cx / 64) * 64, Math.round(cy / 64) * 64, Math.round(cz / 64) * 64);
    }
    this.frustum.setFromProjectionMatrix(this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // same picture size at every zoom
    const zoom = ((camera as PerspectiveCamera).projectionMatrix.elements[5] || 1.732) / 1.732;
    for (const m of this.meshes) m.geometry.instanceCount = 0;
    this.shadow.geometry.instanceCount = 0;
    const count = Math.min(states.length, this.max);
    for (let i = 0; i < count; i++) {
      const s = states[i];
      let row = this.map.get(s);
      if (row === undefined) row = this.claim(s);
      if (row < 0) continue;
      const slot = this.slots[row];
      slot.seen = this.frame;
      slot.wait += dt;
      const dx = s.com.x - cx, dy = s.com.y - cy, dz = s.com.z - cz, d = Math.sqrt(dx * dx + dy * dy + dz * dz) / zoom;
      if (d > LOD_END[2]) continue;
      this.ball.center.set(s.com.x, s.com.y, s.com.z);
      const seen = this.frustum.intersectsSphere(this.ball);
      const casts = d < SHADOW_END;
      if (!seen && !casts) continue;
      // Who stands in a queue or sits on a lift hardly moves.
      const still = s.lift && s.speed < 0.02 && s.mode !== 'walk';
      const every = still ? 1 / 12 : !seen ? 0.12 : d < 18 ? 0 : d < 45 ? 1 / 45 : d < 110 ? 1 / 24 : d < 250 ? 1 / 12 : 1 / 7;
      // the phase offset spreads the solves over the frames
      if (slot.fresh || slot.wait >= every - dt * 0.5 * ((row % 4) / 4)) {
        // The row may have belonged to somebody on a lift before.
        if (s.lift) slot.solver.follow(s.lift);
        else slot.solver.setSeat(null);
        slot.solver.update(s, Math.min(slot.wait, 0.25), null, d < 30);
        skinRows(slot.solver, this.bind, this.data, row * WIDTH * 4);
        slot.wait = 0;
        slot.fresh = false;
        slot.x = s.com.x;
        slot.y = s.com.y;
        slot.z = s.com.z;
        this.solved++;
      }
      const o = (row + 1) * WIDTH * 4 - 4;
      // The feet of somebody who stands stay where they are while the weight shifts between two solves.
      const at = still && !s.lift!.seat ? slot : s.com;
      this.data[o] = at.x - root.x;
      this.data[o + 1] = at.y - root.y;
      this.data[o + 2] = at.z - root.z;
      /* Who shares the chair stays; only what comes too near of them goes, pixel by pixel. */
      const fade = d * zoom < 3 && !s.lift?.seat ? faded(away(slot.solver, cx, cy, cz)) : 0;
      this.data[o + 3] = (this.wear.get(s) ?? slot.outfit) + 0.99 * fade;
      if (seen) {
        this.push(d < LOD_END[0] ? 0 : d < LOD_END[1] ? 1 : 2, row);
        this.visible++;
      }
      if (casts) this.push(3, row);
    }
    for (let k = 0; k < 4; k++) {
      const m = k < 3 ? this.meshes[k] : this.shadow;
      m.visible = m.geometry.instanceCount > 0;
      if (m.visible) this.rows[k].needsUpdate = true;
    }
    if (count > 0) this.tex.needsUpdate = true;
    if (this.frame % 240 === 0) this.release();
  }

  /** Gives somebody certain clothes; null returns their own. */
  dress(s: SkierState, outfit: number | null): void {
    if (outfit === null) this.wear.delete(s);
    else this.wear.set(s, outfit);
  }

  private push(k: number, row: number): void {
    const g = (k < 3 ? this.meshes[k] : this.shadow).geometry;
    this.rows[k].array[g.instanceCount++] = row;
  }

  private claim(s: SkierState): number {
    let row = this.slots.length;
    if (row >= this.max) {
      this.release();
      row = this.slots.findIndex((q) => q.seen < 0);
      if (row < 0) return -1;
      const q = this.slots[row];
      q.solver.reset();
      q.fresh = true;
      q.wait = 0;
    } else {
      this.slots.push({ solver: new PoseSolver(row * 3 + 11), outfit: crowdOutfit(row), wait: 0, seen: 0, fresh: true, x: 0, y: 0, z: 0 });
    }
    this.map.set(s, row);
    return row;
  }

  /** Frees the rows of skiers that are no longer in the list. */
  private release(): void {
    for (const [s, row] of this.map) {
      if (this.slots[row].seen < this.frame - 1) {
        this.map.delete(s);
        this.slots[row].seen = -1;
      }
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.tex.dispose();
    for (const m of [...this.meshes, this.shadow]) {
      m.geometry.dispose();
      (m.material as Material).dispose();
    }
  }
}
