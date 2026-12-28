import * as THREE from 'three';
import type { SkierState, TerrainSampler } from '../core/types';
import type { CameraMode } from '../core/ui';

/** Exact critically damped spring, stable at any frame rate. */
class Spring {
  v = 0;
  constructor(public x = 0) {}
  to(target: number, omega: number, dt: number): number {
    const e = Math.exp(-omega * dt);
    const d = this.x - target;
    const c = this.v + omega * d;
    this.x = target + (d + c * dt) * e;
    this.v = (c - omega * (d + c * dt)) * e;
    return this.x;
  }
  set(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/**
 * Follow camera. The skier's position is taken almost without lag (only its height above the snow is smoothed),
 * and the lag sits in the viewing angle, so the skier never drifts across the screen at speed.
 */
export class CameraRig {
  mode: CameraMode = 'chase';
  /** Set by the player with the mouse, decays back to zero. */
  orbitYaw = 0;
  orbitPitch = 0;
  shake = true;
  /** The picture is a small one in somebody's hands: it must not swim, whatever the speed. */
  small = false;
  /** Direction of the view of a standing skier, for example down the line in front of him; null: along the skis. */
  aim: number | null = null;
  /** Share of the way from the skier to the camera that is free of walls. */
  sight: ((ax: number, az: number, bx: number, bz: number, y: number) => number) | null = null;
  /** Metres of branches between two places. */
  branches: ((ax: number, az: number, bx: number, bz: number) => number) | null = null;
  /** Turn and approach of the view that keep trees out of it while the skier lies, stands or walks among them. */
  private readonly dodge = new Spring(0);
  private readonly near = new Spring(1);
  /** 1 while the skier walks. */
  private readonly walk = new Spring(0);
  /** 1 while the skier lies, stands or walks: boughs in front of him may thin out. */
  private readonly slow = new Spring(0);
  /** Compass direction of the view while it is turned, else null. */
  private held: number | null = null;
  private close = 1;
  private looked = 0;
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
  private readonly look = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private time = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Share by which boughs between the camera and the skier should thin out. */
  get reveal(): number {
    return this.mode === 'first' ? 0 : Math.max(0, Math.min(1, this.slow.x));
  }

  /** 0 in pictures that are wider than high, 1 on a phone held upright: there the height gives the view, not the width. */
  private get upright(): number {
    return Math.max(0, Math.min(1, (1.15 - this.camera.aspect) / 0.5));
  }

  snap(s: SkierState): void {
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
    this.dodge.set(0);
    this.near.set((this.close = 1));
    this.walk.set(s.mode === 'walk' ? 1 : 0);
    this.held = null;
  }

  update(s: SkierState, terrain: TerrainSampler, dt: number, head: THREE.Vector3 | null): void {
    this.time += dt;
    const c = this.camera;
    const v = s.speed;
    const tall = this.upright;
    const calm = this.small || tall > 0.5;
    // Direction of travel decides the view; at walking pace the skis do.
    if (v > 1.5) this.aim = null;
    const travel = v > 1.5 && s.mode !== 'walk' ? Math.atan2(s.vel.x, -s.vel.z) : (this.aim ?? s.heading);
    const err = wrap(travel - this.yaw);
    const follow = 2.2 + Math.min(v, 30) * 0.09;
    this.yaw = wrap(this.yaw + this.yawRate.to(err * follow, 9, dt) * dt);

    const [a, b] = s.skis;
    const on = s.mode === 'ski' && this.mode === 'chase' ? 0.5 : 0;
    const mid = (p: number, c: number) => Math.max(-0.5, Math.min(0.5, (p - c) * on));
    const x = s.com.x + this.midX.to(mid((a.pos.x + b.pos.x) / 2, s.com.x), 9, dt);
    const z = s.com.z + this.midZ.to(mid((a.pos.z + b.pos.z) / 2, s.com.z), 9, dt);
    const y = Math.abs(s.com.y - this.lift.x) > 25 ? (this.lift.set(s.com.y), s.com.y) : this.lift.to(s.com.y, 14, dt);

    if (this.mode === 'first' && head && s.mode !== 'crash') {
      const yaw = this.yaw + this.orbitYaw;
      const slope = this.slopeAlong(terrain, x, z, yaw, 14);
      const p = this.pitch.to(slope * 0.85 - 0.05, 5, dt) + this.orbitPitch;
      this.eye.set(head.x + Math.sin(yaw) * 0.14, head.y + 0.03, head.z - Math.cos(yaw) * 0.14);
      this.look.set(
        this.eye.x + Math.sin(yaw) * Math.cos(p),
        this.eye.y + Math.sin(p),
        this.eye.z - Math.cos(yaw) * Math.cos(p),
      );
      const wide = 78 + Math.min(calm ? 5 : 12, v * 0.3);
      this.apply(c, this.roll.to(s.lean * (calm ? 0.2 : 0.45), 7, dt), this.fov.to(mix(wide, 90, tall), 3, dt));
      return;
    }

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
    if (this.mode === 'side') {
      yaw += Math.PI / 2;
      dist = mix(5.4, 6.6, tall);
      height = 0.6;
      fov = mix(48, 66, tall);
    } else if (this.mode === 'drone') {
      dist = 15 + Math.min(14, v * 0.4);
      height = 9 + v * 0.18;
      fov = mix(50, 64, tall);
    }
    dist = this.dist.to(dist, 3, dt);
    const down = s.mode === 'crash';
    const moving = !down && (v > 2.5 || (s.mode !== 'idle' && s.mode !== 'ski' && s.mode !== 'walk'));
    this.slow.to(moving || this.mode === 'drone' ? 0 : 1, 5, dt);
    if (moving) {
      this.held = null;
      this.close = 1;
    } else if (this.branches && this.time - this.looked > 0.2) {
      this.looked = this.time;
      this.clearView(x, z, yaw, dist, down);
    }
    const turn = this.held === null ? 0 : this.held - yaw;
    yaw += this.dodge.to(this.dodge.x + wrap(turn - this.dodge.x), 4, dt);
    if (Math.abs(this.dodge.x) > Math.PI) this.dodge.x = wrap(this.dodge.x);
    dist *= this.near.to(this.close, 4, dt);
    const slope = this.slopeAlong(terrain, x, z, yaw, 10);
    const pitch = this.pitch.to(slope, 3.2, dt) + this.orbitPitch;

    // Behind along the slope, so steep pitches do not put the camera above the skier's head.
    const bx = -Math.sin(yaw) * Math.cos(pitch);
    const by = -Math.sin(pitch);
    const bz = Math.cos(yaw) * Math.cos(pitch);
    // Give the skier room on the inside of the turn.
    const off = this.side.to(this.mode === 'chase' ? s.lean * 0.55 : 0, 2.5, dt);
    this.eye.set(x + bx * dist + Math.cos(yaw) * off, y + by * dist + height, z + bz * dist + Math.sin(yaw) * off);
    const free = this.sight ? this.sight(x, z, this.eye.x, this.eye.z, this.eye.y) : 1;
    if (free < 1) {
      const k = Math.max(0.12, free - 0.5 / dist);
      this.eye.x = x + (this.eye.x - x) * k;
      this.eye.z = z + (this.eye.z - z) * k;
      this.eye.y = y + (this.eye.y - y) * k + (1 - k) * 1.2;
    }
    const ground = terrain.height(this.eye.x, this.eye.z) + 0.55;
    if (this.eye.y < ground) this.eye.y = ground;

    const ahead = this.mode === 'side' ? 0 : (1.2 + v * 0.1) * (1 - 0.5 * walk);
    this.look.set(x - bx * ahead, y + 0.25 * (1 - walk) - by * ahead, z - bz * ahead);
    if (this.shake && !calm && v > 18 && s.mode === 'ski') {
      const a = Math.min(1, (v - 18) / 25) * 0.012 * dist * 0.2;
      this.look.y += a * (Math.sin(this.time * 41) + Math.sin(this.time * 67));
      this.look.x += a * Math.sin(this.time * 53);
    }
    this.apply(c, this.roll.to(this.mode === 'chase' ? s.lean * (calm ? 0.06 : 0.16) : 0, 4, dt), this.fov.to(fov, 2.5, dt));
  }

  /** Picks the view with the fewest branches in front of the skier, near the present one if possible. */
  private clearView(x: number, z: number, yaw: number, dist: number, down: boolean): void {
    const now = this.held === null ? 0 : wrap(this.held - yaw);
    // Whoever is about to ski on needs a view along the skis more than one without any twig.
    const most = down ? 6 : 2;
    const cost = (a: number, k: number) =>
      this.branches!(x, z, x - Math.sin(yaw + a) * dist * k, z + Math.cos(yaw + a) * dist * k) + (down ? 0.25 : 0.8) * Math.abs(a) + 0.35 * Math.abs(wrap(a - now)) + (1 - k) * 2;
    let best = now;
    let close = this.close;
    let least = Math.abs(now) > (most * Math.PI) / 6 + 0.3 ? Infinity : cost(now, close) - 0.6;
    for (let k = 1; k > 0.5; k -= 0.45) {
      for (let i = -most; i <= most; i++) {
        const c = cost((i * Math.PI) / 6, k);
        if (c < least) {
          least = c;
          best = (i * Math.PI) / 6;
          close = k;
        }
      }
    }
    this.close = close;
    this.held = best === 0 ? null : wrap(yaw + best);
  }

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
