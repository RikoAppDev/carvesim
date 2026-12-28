import * as THREE from 'three';
import type { Sight } from '../character/avatar';
import type { SkierState, TerrainSampler } from '../core/types';
import type { CameraMode } from '../core/ui';
import { EyeView, type Wish } from './eyes';
import { Framing, HIGH_BACK, HIGH_UP, NEAREST, PACE, raise, type Shot } from './framing';
import type { Occluders } from './occluders';
import { Spring } from './spring';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** Nearest thing drawn, m: from the eyes a glove or a sleeve in front of the face. */
export const NEAR = 0.15;
const NEAR_EYES = 0.03;
/** From the eyes to the back of the helmet, m, and as far as the collar stays out of sight. */
const HELMET = 0.28;
const COLLAR = 0.05;
/** Height of the middle of the trunk over the centre of mass, m. */
const CHEST = 0.08;
/** Room that the camera keeps to everything solid, m. */
const SKIN = 0.24;
/** What is looked at around the skier, m beyond the camera. */
const AROUND = 3;
/** Fastest turn of the picture between two cuts, rad/s. */
const FASTEST = (115 * Math.PI) / 180;

/**
 * Follow camera. The skier's position is taken almost without lag (only its height above the snow is smoothed),
 * and the lag sits in the viewing angle, so the skier never drifts across the screen at speed.
 * In the mode 'first' it sits in the head of the skier and leaves it only for a fall and for getting up.
 */
export class CameraRig implements Wish {
  mode: CameraMode = 'chase';
  readonly eyes = new EyeView();
  /** The camera is so near to the head that head and helmet would stand in the picture. */
  inside = false;
  /** It is at the eyes, where the own clothes look as they do for their wearer. */
  dressed = false;
  /** The player has turned the view by hand. */
  dragged = false;
  /** Turn of the view away from the direction of travel, rad. */
  orbitYaw = 0;
  orbitPitch = 0;
  shake = true;
  /** The picture is a small one in somebody's hands: it must not swim, whatever the speed. */
  small = false;
  /** Direction of the view of a standing skier, for example down the line in front of him; null: along the skis. */
  aim: number | null = null;
  /** Share of the way from the skier to the camera that is free of walls. */
  sight: ((ax: number, az: number, bx: number, bz: number, y: number) => number) | null = null;
  /** Counts the jumps of the picture to another view. */
  cuts = 0;
  /** Seconds until the skier gets off the lift that he sits on; 0 when he sits on none. */
  leaves = 0;
  /** 1 while a net lies between the camera and the skier. */
  private readonly mesh = new Spring(0);
  private around: Occluders | null = null;
  private framing: Framing | null = null;
  private readonly shot: Shot = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, dist: 5, height: 1.5, down: false, slow: false, held: false };
  /** Direction of the last picture; null after a cut. */
  private readonly facing = new THREE.Vector3();
  private faced = false;
  /** 1 while the skier walks. */
  private readonly walk = new Spring(0);
  /** 1 while the skier lies, stands or walks: boughs in front of him may thin out. */
  private readonly slow = new Spring(0);
  private yaw = 0;
  private readonly yawRate = new Spring(0);
  private readonly dist = new Spring(5);
  private readonly lift = new Spring(0);
  private readonly pitch = new Spring(0);
  private readonly roll = new Spring(0);
  private readonly fov = new Spring(60);
  private readonly side = new Spring(0);
  /** Way from the centre of mass towards the skis, so that neither the head nor the feet stand still in the picture. */
  private readonly midX = new Spring(0);
  private readonly midZ = new Spring(0);
  /** How far beyond the skier the camera looks, m. */
  private readonly ahead = new Spring(1.2);
  private readonly look = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly gaze = new THREE.Quaternion();
  private readonly angles = new THREE.Euler(0, 0, 0, 'YXZ');
  private time = 0;
  /** View from outside that is left for the eyes or comes after them. */
  private outside: CameraMode = 'chase';

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** How far the view can be turned down and up from here, rad: over the head, and until the skier is about to leave the picture. */
  get lowest(): number {
    return this.eyes.share === 1 ? this.eyes.lowest : -0.95;
  }
  get highest(): number {
    return this.eyes.share === 1 ? this.eyes.highest : 0.6;
  }

  /** Gives the turn that keeps trees out of the view to the player who takes hold of it. */
  yield(): number {
    if (this.eyes.share === 1) return 0;
    return this.framing?.yield() ?? 0;
  }

  /** What surrounds the skier, for a view that keeps him in sight. `branches`: metres of boughs between two places. */
  surround(around: Occluders, height: (x: number, z: number) => number, branches: (ax: number, az: number, bx: number, bz: number) => number): void {
    this.around = around;
    this.framing = new Framing(around, height);
    this.framing.branches = branches;
  }

  /** Share by which boughs between the camera and the skier should thin out. */
  get reveal(): number {
    return this.eyes.share > 0 ? 0 : Math.max(0, Math.min(1, this.slow.x));
  }

  /** Share by which nets between the camera and the skier should thin out. */
  get veil(): number {
    return this.eyes.share > 0 ? 0 : Math.max(0, Math.min(1, this.mesh.x));
  }

  /** 0 in pictures that are wider than high, 1 on a phone held upright: there the height gives the view, not the width. */
  private get upright(): number {
    return Math.max(0, Math.min(1, (1.15 - this.camera.aspect) / 0.5));
  }

  snap(s: SkierState): void {
    this.eyes.cut(this.mode === 'first' && s.mode !== 'crash');
    this.settle(s);
    this.cuts++;
    this.faced = false;
  }

  /** Puts the camera at rest behind the skier. */
  private settle(s: SkierState): void {
    this.yaw = s.speed > 2 ? Math.atan2(s.vel.x, -s.vel.z) : (this.aim ?? s.heading);
    this.yawRate.set(0);
    this.dist.set(mix(5.2, s.speed > 2 ? 6.3 : 4.6, this.upright));
    this.lift.set(s.com.y);
    this.pitch.set(0);
    this.roll.set(0);
    this.side.set(0);
    this.midX.set(0);
    this.midZ.set(0);
    this.fov.set(mix(60, 73, this.upright));
    this.walk.set(s.mode === 'walk' ? 1 : 0);
    this.framing?.reset();
  }

  update(s: SkierState, terrain: TerrainSampler, dt: number, sight: Sight): void {
    this.time += dt;
    const c = this.camera;
    const v = s.speed;
    const tall = this.upright;
    const calm = this.small || tall > 0.5;
    const { eyes } = this;
    const down = s.mode === 'crash';
    const first = this.mode === 'first' && !down;
    if (this.mode !== 'first') this.outside = this.mode;
    /* After a fall out of the view from the eyes the skier is seen from behind. */
    else if (down || eyes.share === 1) this.outside = 'chase';
    const mode = this.outside;
    this.inside = false;
    if (first || eyes.share > 0) {
      const within = eyes.share === 1;
      /* A view from the side lies a quarter turn away. */
      eyes.move(first, down ? 0.45 : mode === 'side' ? 1.6 : 0.8, dt);
      if (eyes.share > 0) eyes.update(s, terrain, sight, dt, this, c.aspect);
      if (v > 1.5) this.aim = null;
      if (eyes.share === 1) {
        this.inside = true;
        this.fromEyes(c, 1, 1);
        this.faced = false;
        return;
      }
      if (within) {
        this.settle(s);
        this.yaw = wrap(eyes.yaw);
        this.pitch.set(this.slopeAlong(terrain, s.com.x, s.com.z, this.yaw, 10));
      }
    }
    // Direction of travel decides the view; at walking pace the skis do.
    if (v > 1.5) this.aim = null;
    const travel = v > 1.5 && s.mode !== 'walk' ? Math.atan2(s.vel.x, -s.vel.z) : (this.aim ?? s.heading);
    const err = wrap(travel - this.yaw);
    const follow = 2.2 + Math.min(v, 30) * 0.09;
    /* The view does not turn round with a body that rolls to a stop or is thrown back by a net. */
    const hold = !down ? 1 : Math.abs(err) > 1.8 ? 0 : Math.max(0, Math.min(1, (v - 1.5) / 7));
    const rate = Math.max(-PACE, Math.min(PACE, err * follow * hold));
    this.yaw = wrap(this.yaw + this.yawRate.to(rate, 9, dt) * dt);

    const [a, b] = s.skis;
    const on = s.mode === 'ski' && mode === 'chase' ? 0.5 : 0;
    const mid = (p: number, c: number) => Math.max(-0.5, Math.min(0.5, (p - c) * on));
    const x = s.com.x + this.midX.to(mid((a.pos.x + b.pos.x) / 2, s.com.x), 9, dt);
    const z = s.com.z + this.midZ.to(mid((a.pos.z + b.pos.z) / 2, s.com.z), 9, dt);
    const y = Math.abs(s.com.y - this.lift.x) > 25 ? (this.lift.set(s.com.y), s.com.y) : this.lift.to(s.com.y, 14, dt);

    let yaw = this.yaw + this.orbitYaw;
    let dist = 4.6 + Math.min(3.2, v * 0.085);
    let height = 1.45 + Math.min(0.7, v * 0.015);
    let fov = 56 + Math.min(16, v * 0.42);
    if (tall > 0) {
      /*
       * The slope ahead lies above the skier in the picture, so the camera rises and falls back as soon as he runs. While
       * he stands it stays near: behind him may be the hut of a start.
       */
      const off = s.mode === 'lift' ? 0.2 : Math.min(1, v * 0.12);
      dist = mix(dist, 4.6 + 1.7 * off + Math.min(1.6, v * 0.05), tall);
      height = mix(height, 1.45 + 0.55 * off + Math.min(0.5, v * 0.012), tall);
      fov = mix(fov, 72 + Math.min(5, v * 0.15), tall);
    } else if (this.small) fov = 53 + Math.min(7, v * 0.2);
    /* Close behind a walker, at the height of the eyes. */
    const walk = this.walk.to(s.mode === 'walk' ? 1 : 0, 3, dt);
    if (s.mode === 'walk') {
      dist = mix(3.4, 4.3, tall);
      fov = mix(54, 68, tall);
    }
    height += (0.85 - height) * walk;
    if (mode === 'side') {
      yaw += Math.PI / 2;
      dist = mix(5.4, 6.6, tall);
      height = 0.6;
      fov = mix(48, 66, tall);
    } else if (mode === 'drone') {
      dist = 15 + Math.min(14, v * 0.4);
      height = 9 + v * 0.18;
      fov = mix(50, 64, tall);
    }
    dist = this.dist.to(dist, 3, dt);
    const moving = !down && (v > 2.5 || (s.mode !== 'idle' && s.mode !== 'ski' && s.mode !== 'walk'));
    this.slow.to(moving || mode === 'drone' ? 0 : 1, 5, dt);
    const { shot } = this;
    const framing = mode === 'drone' ? null : this.framing;
    if (framing) {
      const roll = down ? 0.6 : 1;
      shot.x = x;
      shot.y = y + CHEST;
      shot.z = z;
      shot.vx = s.vel.x * roll;
      shot.vy = s.vel.y * roll;
      shot.vz = s.vel.z * roll;
      shot.yaw = yaw;
      shot.dist = dist;
      shot.height = height - CHEST;
      shot.down = down;
      shot.slow = !moving;
      shot.held = this.dragged;
      this.around!.gather(x, z, dist + AROUND, this.leaves, s.vel.x, s.vel.z);
      framing.update(shot, this.yawRate.x, dt);
      yaw += framing.turn.x;
    }
    // Give the skier room on the inside of the turn.
    const off = this.side.to(mode === 'chase' ? s.lean * 0.55 : 0, 2.5, dt);
    this.stand(terrain, x, y, z, yaw, dist, height, off, dt);
    if (framing) {
      const cut = framing.cut;
      let k = framing.approach(shot, this.eye.x, this.eye.y, this.eye.z, dt);
      if (framing.cut && !cut) {
        yaw = this.yaw + this.orbitYaw + (mode === 'side' ? Math.PI / 2 : 0) + framing.turn.x;
        this.stand(terrain, x, y, z, yaw, dist, height, off, dt);
        k = framing.approach(shot, this.eye.x, this.eye.y, this.eye.z, dt);
      }
      if (framing.cut) {
        this.cuts++;
        this.faced = false;
      }
      if (k < 1) this.eye.set(x + (this.eye.x - x) * k, shot.y + (this.eye.y - shot.y) * k + raise(k), z + (this.eye.z - z) * k);
      this.eye.y += framing.over.x;
      const { eye } = this;
      this.around!.keepOff(eye, SKIN);
      /* Pushed towards him it goes up instead of near. */
      const flat = (eye.x - x) ** 2 + (eye.z - z) ** 2;
      if (flat < NEAREST * NEAREST) eye.y = Math.max(eye.y, shot.y + Math.sqrt(NEAREST * NEAREST - flat));
    }
    if (framing) {
      const { eye } = this;
      const meshed = this.around!.meshed(shot.x, shot.y, shot.z, eye.x, eye.y, eye.z) ? 1 : 0;
      if (framing.cut) this.mesh.set(meshed);
      else this.mesh.to(meshed, meshed ? 14 : 5, dt);
    }
    const { x: bx, y: by, z: bz } = this.back;
    const free = this.sight && !framing ? this.sight(x, z, this.eye.x, this.eye.z, this.eye.y) : 1;
    if (free < 1) {
      const k = Math.max(0.12, free - 0.5 / dist);
      this.eye.x = x + (this.eye.x - x) * k;
      this.eye.z = z + (this.eye.z - z) * k;
      this.eye.y = y + (this.eye.y - y) * k + (1 - k) * 1.2;
    }
    const ground = terrain.height(this.eye.x, this.eye.z) + 0.55;
    const sunk = Math.max(0, ground - this.eye.y);
    this.eye.y += sunk;

    const reach = 1.2 + v * 0.1;
    /* A net stops the body at once, but not the eye of who watches. */
    if (down) this.ahead.to(reach, 5, dt);
    else this.ahead.set(reach);
    const ahead = mode === 'side' ? 0 : this.ahead.x * (1 - 0.5 * walk);
    this.look.set(x - bx * ahead, y + 0.25 * (1 - walk) - by * ahead, z - bz * ahead);
    if (sunk > 0 && this.orbitPitch > 0) {
      /* The camera lies on the snow already: from here on it looks up instead of going down. */
      const far = Math.hypot(this.look.x - this.eye.x, this.look.z - this.eye.z);
      const up = Math.atan2(this.look.y - this.eye.y, far);
      const more = Math.atan2(this.look.y - this.eye.y + sunk, far) - up;
      this.look.y = this.eye.y + far * Math.tan(up + Math.min(more, this.orbitPitch));
    }
    this.steady(dt);
    if (this.shake && !calm && v > 18 && s.mode === 'ski') {
      const a = Math.min(1, (v - 18) / 25) * 0.012 * dist * 0.2;
      this.look.y += a * (Math.sin(this.time * 41) + Math.sin(this.time * 67));
      this.look.x += a * Math.sin(this.time * 53);
    }
    this.apply(c, this.roll.to(mode === 'chase' ? s.lean * (calm ? 0.06 : 0.16) : 0, 4, dt), this.fov.to(fov, 2.5, dt));
    if (eyes.share > 0) this.fromEyes(c, eyes.share, eyes.turned);
    else if (c.near !== NEAR) {
      c.near = NEAR;
      c.updateProjectionMatrix();
    }
  }

  /** Takes the camera into the head, or part of the way there: share of the place, share of the direction. */
  private fromEyes(c: THREE.PerspectiveCamera, k: number, turned: number): void {
    const e = this.eyes;
    this.gaze.setFromEuler(this.angles.set(e.pitch, -e.yaw, -e.roll));
    if (k === 1) {
      c.position.copy(e.at);
      c.quaternion.copy(this.gaze);
      c.fov = e.fov;
    } else {
      c.position.lerp(e.at, k);
      /* over the helmet, not through it */
      c.position.y += k * (1 - k) * 1.2;
      c.quaternion.slerp(this.gaze, turned);
      c.fov += (e.fov - c.fov) * turned;
    }
    const far = c.position.distanceTo(e.at);
    this.inside = far < HELMET;
    this.dressed = far < COLLAR;
    c.near = NEAR_EYES;
    c.updateProjectionMatrix();
  }

  /** Finds the place of the camera with nothing in the way, and the direction from the skier back to it along the slope. */
  private stand(terrain: TerrainSampler, x: number, y: number, z: number, yaw: number, dist: number, height: number, off: number, dt: number): void {
    const { back, eye, framing } = this;
    const slope = this.slopeAlong(terrain, x, z, yaw, 10);
    if (framing?.cut) this.pitch.set(slope);
    const pitch = this.pitch.to(slope, 3.2, dt) + this.orbitPitch;
    // Behind along the slope, so steep pitches do not put the camera above the skier's head.
    back.set(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    eye.set(x + back.x * dist + Math.cos(yaw) * off, y + back.y * dist + height, z + back.z * dist + Math.sin(yaw) * off);
    const high = framing ? framing.rise.x : 0;
    if (high < 1e-3) return;
    eye.x += (x - Math.sin(yaw) * HIGH_BACK - eye.x) * high;
    eye.y += (y + CHEST + HIGH_UP - eye.y) * high;
    eye.z += (z + Math.cos(yaw) * HIGH_BACK - eye.z) * high;
  }
  private readonly back = new THREE.Vector3();

  /** Lets the picture turn no faster than an eye can follow. */
  private steady(dt: number): void {
    const { facing, to } = this;
    to.subVectors(this.look, this.eye);
    const far = to.length();
    to.divideScalar(far || 1);
    const angle = this.faced ? facing.angleTo(to) : 0;
    const most = FASTEST * dt;
    if (angle > most) {
      /* On the great circle from the last direction to the wanted one. */
      const k = Math.sin(most) / Math.sin(angle);
      const j = Math.sin(angle - most) / Math.sin(angle);
      to.multiplyScalar(k).addScaledVector(facing, j).normalize();
      this.look.copy(this.eye).addScaledVector(to, far);
    }
    facing.copy(to);
    this.faced = true;
  }
  private readonly to = new THREE.Vector3();

  private apply(c: THREE.PerspectiveCamera, roll: number, fov: number): void {
    c.position.copy(this.eye);
    c.up.set(0, 1, 0);
    c.lookAt(this.look);
    if (roll !== 0) c.rotateZ(-roll);
    c.up.copy(this.up.set(0, 1, 0));
    if (Math.abs(c.fov - fov) > 0.01) {
      c.fov = fov;
      c.updateProjectionMatrix();
    }
  }

  /** Slope angle ahead and behind along a direction, negative downhill. */
  private slopeAlong(t: TerrainSampler, x: number, z: number, yaw: number, d: number): number {
    const sx = Math.sin(yaw) * d;
    const sz = -Math.cos(yaw) * d;
    return Math.atan2(t.height(x + sx, z + sz) - t.height(x - sx * 0.6, z - sz * 0.6), d * 1.6);
  }
}
