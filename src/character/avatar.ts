import { Bone, DetachedBindMode, Group, Matrix4, Skeleton, SkinnedMesh, Sphere, Vector3, type BufferGeometry, type Material, type Object3D } from 'three';
import { SEG_STRIDE, type BodyPose, type LiftType, type SkierState } from '../core/types';
import { avatarMaterials, type AvatarMaterials } from './materials';
import { loadModel, partGeometry } from './model';
import { outfitOf } from './outfits';
import { bibSheet, shapeFor, skiGeometry, topSheet } from './skis';
import { Bind, skinColumns } from './skinning';
import { BONES, PoseSolver } from './solver';

/** Bone matrices come straight from the pose solver; uploaded once per pose. */
class SolvedSkeleton extends Skeleton {
  dirty = true;
  constructor() {
    super(Array.from({ length: BONES }, () => new Bone()), Array.from({ length: BONES }, () => new Matrix4()));
    this.computeBoneTexture();
  }
  override update(): void {
    if (!this.dirty || !this.boneTexture) return;
    this.boneTexture.needsUpdate = true;
    this.dirty = false;
  }
}

export interface AvatarOptions {
  outfit: number;
  seed: number;
  race?: boolean;
  /** Shin guards, worn over the race suit in slalom. */
  guards?: boolean;
  /** Ski length before the first update, m. The length of the simulated ski is used afterwards. */
  length?: number;
}

const FREE_CLOTH = ['jacket', 'trousers', 'glove_l', 'glove_r'];
const RACE_CLOTH = ['suit', 'glove_l', 'glove_r', 'neck_low'];
const GEAR = ['helmet', 'goggles', 'boot_l', 'boot_r', 'binding_l', 'binding_r', 'pole_l', 'pole_r'];
const BOUNDS = new Sphere(new Vector3(), 2.4);

export class SkierAvatar {
  /** Placed at the centre of mass; add it to the scene and patch its materials. */
  readonly object = new Group();
  readonly solver: PoseSolver;
  readonly materials: AvatarMaterials;
  readonly race: boolean;
  readonly guards: boolean;
  private readonly opts: AvatarOptions;
  private readonly skeleton = new SolvedSkeleton();
  private readonly skis: SkinnedMesh;
  private bind: Bind;
  private length: number;
  private snow = 0.3;

  static async load(): Promise<void> {
    await loadModel();
  }

  constructor(opts: AvatarOptions) {
    this.opts = opts;
    this.race = opts.race ?? false;
    this.guards = this.race && (opts.guards ?? false);
    this.solver = new PoseSolver(opts.seed);
    if (this.race) this.solver.skiMass = 4.5;
    this.length = opts.length ?? (this.race ? 1.9 : 1.72);
    this.bind = new Bind(this.length / 2);
    const shape = shapeFor(this.length, this.race);
    const m = (this.materials = avatarMaterials(opts.outfit, this.race, this.bind.sole, topSheet(opts.outfit, this.race, shape),
      this.race ? bibSheet(opts.outfit, 1 + ((opts.seed * 7 + opts.outfit * 11) % 58)) : null));
    const high = !this.race && outfitOf(opts.outfit).neckHigh;
    const cloth = this.race ? RACE_CLOTH : [...FREE_CLOTH, high ? 'neck_high' : 'neck_low'];
    this.add('cloth', partGeometry('cloth', cloth), m.cloth);
    this.add('gear', partGeometry('gear', this.race ? [...GEAR, 'boot_l_top', 'boot_r_top', ...(this.guards ? ['guard_l', 'guard_r'] : [])] : GEAR), m.gear);
    this.add('face', partGeometry('face'), m.face);
    this.add('lens', partGeometry('lens'), m.lens);
    if (m.bib) this.add('bib', partGeometry('bib'), m.bib);
    this.skis = this.add('skis', skiGeometry(shape, this.bind.solver), m.ski);
  }

  private add(name: string, g: BufferGeometry, m: Material): SkinnedMesh {
    const s = new SkinnedMesh(g, m);
    s.name = `skier-${name}`;
    // Before the snow, whose shading costs the most, so that nothing is shaded behind a body.
    s.renderOrder = -12;
    s.bindMode = DetachedBindMode;
    s.bind(this.skeleton, new Matrix4());
    s.boundingSphere = BOUNDS;
    s.castShadow = s.receiveShadow = true;
    s.matrixAutoUpdate = false;
    this.object.add(s);
    return s;
  }

  update(state: SkierState, dt: number, pose: BodyPose | null = null): void {
    const s = this.solver;
    s.update(state, dt, pose);
    const l = 2 * s.skis[0].half;
    if (Math.abs(l - this.length) > 0.02) this.resize(Math.round(l * 100) / 100);
    skinColumns(s, this.bind, this.skeleton.boneMatrices as Float32Array);
    this.skeleton.dirty = true;
    if (!this.race) this.materials.bend.set(s.bend.side, s.bend.front);
    this.object.position.set(s.origin[0], s.origin[1], s.origin[2]);
    this.collectSnow(state, dt);
  }

  /** `kind` picks the posture: sitting on a chair, standing in a cabin, towed or on a carpet. `phase` other than
   *  'ride' lets the skier stand on the snow while boarding and leaving. */
  setLift(seat: Matrix4 | null, kind: LiftType = 'chair_lift', phase: 'board' | 'ride' | 'exit' = 'ride'): void {
    this.solver.setSeat(seat ? seat.elements : null, kind, phase);
  }

  private resize(length: number): void {
    this.length = length;
    this.bind = new Bind(length / 2);
    const shape = shapeFor(length, this.race);
    this.skis.geometry.dispose();
    this.skis.geometry = skiGeometry(shape, this.bind.solver);
    const old = this.materials.ski.map;
    this.materials.ski.map = topSheet(this.opts.outfit, this.race, shape);
    old?.dispose();
  }

  /** Boots pick up snow in deep or sprayed snow and lose it slowly. */
  private collectSnow(state: SkierState, dt: number): void {
    let want = 0.22;
    for (const k of state.skis) {
      if (!k.contact || k.segments.length < SEG_STRIDE) continue;
      const mid = ((k.segments.length / SEG_STRIDE) >> 1) * SEG_STRIDE;
      want += Math.min(0.5, Math.max(0, k.segments[mid + 3]) * 2.2) + Math.min(0.12, Math.abs(k.slip) * 0.03);
    }
    if (state.mode === 'crash') want = 1;
    want = Math.min(1, want);
    this.snow += (want - this.snow) * (1 - Math.exp(-dt / (want > this.snow ? 5 : 40)));
    this.materials.snow.value = this.snow;
  }

  dispose(): void {
    this.skis.geometry.dispose();
    this.skeleton.dispose();
    const m = this.materials;
    m.ski.map?.dispose();
    m.bib?.map?.dispose();
    for (const k of [m.cloth, m.gear, m.ski, m.face, m.lens, m.bib]) k?.dispose();
    (this.object.parent as Object3D | null)?.remove(this.object);
  }
}
