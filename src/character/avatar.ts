import { Bone, DetachedBindMode, Group, Matrix4, Skeleton, SkinnedMesh, Sphere, Vector3, type BufferGeometry, type Material, type Object3D } from 'three';
import { SEG_STRIDE, type BodyPose, type LiftType, type SkierState } from '../core/types';
import { avatarMaterials, type AvatarMaterials } from './materials';
import { loadModel, partGeometry } from './model';
import { outfitOf } from './outfits';
import { bibSheet, shapeFor, skiGeometry, topSheet } from './skis';
import { Bind, skinColumns } from './skinning';
import { B, BONES, PoseSolver, SKI_BONES, SKI_S } from './solver';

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
/** What a skier has in front of the eyes instead of seeing it. */
const OWN_HEAD = ['helmet', 'goggles', 'neck_low', 'neck_high'];
/** Middle between the eyes in the frame of the head joint: up and forward, m. */
const EYE_UP = 0.04;
const EYE_AHEAD = 0.105;
const BOUNDS = new Sphere(new Vector3(), 2.4);

/** What the drawn figure has where, in the world. */
export interface Sight {
  /** Middle between the eyes. */
  eye: Vector3;
  /** Tips of the skis and grips of the poles, left and right. */
  tips: [Vector3, Vector3];
  grips: [Vector3, Vector3];
  /** Compass direction of the chest, rad. */
  trunk: number;
}

/** Direction of a view: compass angle, elevation and tilt to the right, rad. */
export interface Gaze {
  yaw: number;
  pitch: number;
  roll: number;
}

/** A mesh that is not seen still throws its shadow. */
const seen = (m: SkinnedMesh, on: boolean) => (on ? m.layers.enable(0) : m.layers.disable(0));

export class SkierAvatar {
  /** Placed at the centre of mass; add it to the scene and patch its materials. */
  readonly object = new Group();
  readonly solver: PoseSolver;
  readonly materials: AvatarMaterials;
  readonly race: boolean;
  readonly guards: boolean;
  private readonly opts: AvatarOptions;
  private readonly skeleton = new SolvedSkeleton();
  /** Parts of clothes and gear that are worn. */
  private readonly parts: [string[], string[]];
  private readonly skis: SkinnedMesh;
  private bind: Bind;
  private length: number;
  private snow = 0.3;
  /** Meshes with the head, and what is drawn instead of them for the wearer; the shadow always has the whole figure. */
  private readonly whole: SkinnedMesh[] = [];
  private own: SkinnedMesh[] | null = null;
  private readonly bib: SkinnedMesh | null;
  private gaze: Gaze | null = null;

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
    const gear = this.race ? [...GEAR, 'boot_l_top', 'boot_r_top', ...(this.guards ? ['guard_l', 'guard_r'] : [])] : GEAR;
    this.parts = [cloth, gear];
    this.whole.push(
      this.add('cloth', partGeometry('cloth', cloth), m.cloth),
      this.add('gear', partGeometry('gear', gear), m.gear),
      this.add('face', partGeometry('face'), m.face),
      this.add('lens', partGeometry('lens'), m.lens),
    );
    this.bib = m.bib ? this.add('bib', partGeometry('bib'), m.bib) : null;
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

  /**
   * Draws the figure for its wearer, who looks in the given direction: without the own head. null: for everybody else.
   * Without `dressed` only the skis are left, for a camera inside the helmet that has not reached the eyes and would look into the collar.
   */
  wear(gaze: Gaze | null, dressed = true): void {
    if (gaze && !this.own) {
      const [cloth, gear] = this.parts;
      this.own = [
        this.add('own-cloth', partGeometry('cloth', cloth.filter((p) => !OWN_HEAD.includes(p))), this.materials.cloth),
        this.add('own-gear', partGeometry('gear', gear.filter((p) => !OWN_HEAD.includes(p))), this.materials.gear),
      ];
    }
    if (this.own) for (const m of this.own) m.visible = !!gaze && dressed;
    for (const m of this.whole) seen(m, !gaze);
    if (this.bib) seen(this.bib, !gaze || dressed);
    this.gaze = gaze;
    this.solver.walking.own = !!gaze;
  }

  sight(out: Sight): Sight {
    out.trunk = this.trunk;
    this.point(B.head, EYE_UP, EYE_AHEAD, out.eye);
    for (let i = 0; i < 2; i++) {
      this.point(B.ski0 + 11 * i + SKI_BONES - 1, 0.04, (1 - SKI_S[SKI_BONES - 1]) * this.solver.skis[i].half, out.tips[i]);
      this.point(B.pole + 9 * i, 0, 0, out.grips[i]);
    }
    return out;
  }

  /** From the axis through the shoulders, which stays level also when the chest looks at the snow. */
  private get trunk(): number {
    const r = this.solver.rot, c = B.chest * 9;
    return Math.atan2(r[c + 2], r[c]);
  }

  /** Place above and in front of a joint, in the frame of its bone. */
  private point(bone: number, up: number, ahead: number, out: Vector3): void {
    const { origin: o, pos: p, rot: r } = this.solver, i = bone * 3, j = bone * 9;
    out.set(
      o[0] + p[i] + r[j + 3] * up - r[j + 6] * ahead,
      o[1] + p[i + 1] + r[j + 4] * up - r[j + 7] * ahead,
      o[2] + p[i + 2] + r[j + 5] * up - r[j + 8] * ahead,
    );
  }

  /** The head goes with the view, as far as a neck turns; the wearer sees that in the own shadow. */
  private turnHead(g: Gaze): void {
    const r = this.solver.rot, j = B.head * 9, chest = this.trunk, side = g.yaw - chest;
    const yaw = chest + Math.max(-1.3, Math.min(1.3, Math.atan2(Math.sin(side), Math.cos(side))));
    const pitch = Math.max(-0.9, Math.min(0.6, g.pitch * 0.6));
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(g.roll), sr = Math.sin(g.roll);
    const ux = -sy * sp, uy = cp, uz = cy * sp;
    r[j] = cy * cr - ux * sr;
    r[j + 1] = -uy * sr;
    r[j + 2] = sy * cr - uz * sr;
    r[j + 3] = ux * cr + cy * sr;
    r[j + 4] = uy * cr;
    r[j + 5] = uz * cr + sy * sr;
    r[j + 6] = -sy * cp;
    r[j + 7] = -sp;
    r[j + 8] = cy * cp;
  }

  update(state: SkierState, dt: number, pose: BodyPose | null = null): void {
    const s = this.solver;
    s.update(state, dt, pose);
    if (this.gaze && state.mode !== 'crash') this.turnHead(this.gaze);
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
