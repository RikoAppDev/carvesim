import { Matrix4, Quaternion, Vector3 } from 'three';
import type { SkierState, TerrainSampler } from '../core/types';

/* Ragdoll points: 0 head, 1 neck, 2 pelvis, then shoulder, elbow, hand and hip, knee, ankle of each side. */
const NECK = 1;
const PELVIS = 2;
const ARM = [3, 6];
const LEG = [9, 12];
/* Bases: 0 pelvis, 1 chest, 2 head, 3 left boot, 4 right boot. */
const BOOT = 3;
/** Time for sitting up, s. */
const TIME = 2.2;
/** Height of the middle of the pelvis over the snow when sitting, and of an ankle whose heel rests on it, m. */
const SEAT = 0.14;
const HEEL = 0.13;
/** Length of a pole below the hand, m. */
const STICK = 1.1;

const m = new Matrix4();
const turn = new Quaternion();
const right = new Vector3();
const up = new Vector3();
const back = new Vector3();
const f = new Vector3();
const r = new Vector3();
const a = new Vector3();
const b = new Vector3();
const c = new Vector3();
const pole = new Vector3();
const UP = new Vector3(0, 1, 0);
const ease = (u: number): number => {
  const t = Math.min(1, Math.max(0, u));
  return t * t * (3 - 2 * t);
};

/** Turns `out` into the basis with the given up axis whose right axis comes closest to `side`. */
const basis = (out: Quaternion, u: Vector3, side: Vector3): Quaternion => {
  up.copy(u).normalize();
  right.copy(side).addScaledVector(up, -side.dot(up)).normalize();
  back.crossVectors(right, up);
  return out.setFromRotationMatrix(m.makeBasis(right, up, back));
};

/**
 * Somebody hurt who sits up after a fall: the seat stays on the snow, feet in the bindings stay where they are, the
 * trunk comes up and both hands go to the knee. Works on the points and bases of the falling body in `SkierState`.
 */
export class Seated {
  private readonly from = new Float32Array(45);
  /** Directions of the poles from the hands at the start. */
  private readonly sticks = new Float32Array(6);
  private readonly q0 = Array.from({ length: 5 }, () => new Quaternion());
  private readonly q1 = Array.from({ length: 5 }, () => new Quaternion());
  private readonly q = Array.from({ length: 5 }, () => new Quaternion());
  /** Neck, head, shoulders and hips in the basis of the part that carries them. */
  private readonly neck = new Vector3();
  private readonly neck1 = new Vector3();
  private readonly head = new Vector3();
  private readonly shoulder = [new Vector3(), new Vector3()];
  private readonly hip = [new Vector3(), new Vector3()];
  private readonly ankle = [new Vector3(), new Vector3()];
  private readonly p0 = new Vector3();
  private readonly p1 = new Vector3();
  private readonly long = new Float32Array(8);
  private readonly tied = [false, false];
  private readonly side = new Vector3();
  private readonly ahead = new Vector3();
  private sore = 0;
  private time = 0;
  private roll = 0;

  /** False when the body lies so that nobody could sit up without help. */
  plan(s: SkierState, ground: TerrainSampler): boolean {
    const p = s.ragdoll;
    const fr = s.ragdollFrames;
    if (!fr) return false;
    this.from.set(p);
    if (s.ragdollPoles) this.sticks.set(s.ragdollPoles);
    this.time = 0;
    const at = (i: number, o: Vector3) => o.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    for (let i = 0; i < 5; i++) {
      const o = i * 9;
      right.set(fr[o], fr[o + 1], fr[o + 2]);
      up.set(fr[o + 3], fr[o + 4], fr[o + 5]);
      back.set(fr[o + 6], fr[o + 7], fr[o + 8]);
      this.q0[i].setFromRotationMatrix(m.makeBasis(right, up, back));
      this.q1[i].copy(this.q0[i]);
      if (i === 0) this.roll = back.y;
    }
    at(PELVIS, this.p0);
    at(NECK, a);
    const trunk = a.distanceTo(this.p0);
    const local = (o: Vector3, i: number, from: Vector3, q: Quaternion) => at(i, o).sub(from).applyQuaternion(turn.copy(q).invert());
    local(this.neck, NECK, this.p0, this.q0[1]);
    this.neck1.set(0, trunk * 0.98, 0.02);
    at(NECK, a);
    local(this.head, 0, a, this.q0[2]);
    f.set(0, 0, 0);
    for (let k = 0; k < 2; k++) {
      local(this.shoulder[k], ARM[k], a, this.q0[1]);
      local(this.hip[k], LEG[k], this.p0, this.q0[0]);
      for (let j = 0; j < 2; j++) {
        this.long[k * 4 + j] = at(ARM[k] + j, b).distanceTo(at(ARM[k] + j + 1, c));
        this.long[k * 4 + 2 + j] = at(LEG[k] + j, b).distanceTo(at(LEG[k] + j + 1, c));
      }
      at(LEG[k] + 2, this.ankle[k]);
      const ski = s.skis[k].pos;
      this.tied[k] = Math.hypot(ski.x - this.ankle[k].x, ski.y - this.ankle[k].y, ski.z - this.ankle[k].z) < 0.4;
      f.add(this.ankle[k]);
    }
    /* They look towards their feet. */
    f.multiplyScalar(0.5).sub(this.p0).setY(0);
    if (f.length() < 0.2) f.copy(this.p0).sub(a).setY(0);
    if (f.length() < 0.05) return false;
    f.normalize();
    r.crossVectors(f, UP);
    this.side.copy(r);
    this.ahead.copy(f);
    const fixed = this.tied[0] || this.tied[1];
    if (fixed && (this.roll > 0.45 || (this.tied[0] && this.tied[1] && b.copy(this.ankle[0]).sub(this.ankle[1]).dot(r) > 0.06))) return false;

    this.p1.copy(this.p0);
    this.p1.y = ground.height(this.p1.x, this.p1.z) + SEAT;
    this.sore = this.tied[0] && !this.tied[1] ? 1 : 0;
    basis(this.q1[0], a.copy(UP).addScaledVector(f, -0.3), r);
    basis(this.q1[1], a.copy(UP).addScaledVector(f, 0.42), r);
    basis(this.q1[2], a.copy(UP).addScaledVector(f, 0.62), b.copy(r).addScaledVector(f, this.sore ? 0.12 : -0.12));
    for (let k = 0; k < 2; k++) {
      if (!this.tied[k]) continue;
      /* The seat follows feet that cannot move. */
      a.copy(this.hip[k]).applyQuaternion(this.q1[0]).add(this.p1);
      const far = a.distanceTo(this.ankle[k]) - (this.long[k * 4 + 2] + this.long[k * 4 + 3] - 0.015);
      if (far > 0.25) return false;
      if (far > 0) this.p1.addScaledVector(b.copy(this.ankle[k]).sub(a).setY(0).normalize(), far * 1.05);
      this.p1.y = ground.height(this.p1.x, this.p1.z) + SEAT;
    }
    for (let k = 0; k < 2; k++) {
      if (this.tied[k]) continue;
      const leg = this.long[k * 4 + 2] + this.long[k * 4 + 3];
      a.copy(this.hip[k]).applyQuaternion(this.q1[0]).add(this.p1);
      a.addScaledVector(f, leg * (k === this.sore ? 0.72 : 0.9)).addScaledVector(r, k ? 0.05 : -0.05);
      a.y = ground.height(a.x, a.z) + HEEL;
      this.ankle[k].copy(a);
      /* The shell keeps the foot near a right angle to the shin. */
      a.copy(this.hip[k]).applyQuaternion(this.q1[0]).add(this.p1);
      this.bend(a, this.ankle[k], this.long[k * 4 + 2], this.long[k * 4 + 3], pole.copy(UP).addScaledVector(r, k ? 0.2 : -0.2), b);
      c.copy(b).sub(this.ankle[k]).normalize();
      basis(this.q1[BOOT + k], c.addScaledVector(a.crossVectors(c, r).normalize(), -0.25), r);
    }
    return true;
  }

  /** Middle joint of a limb from `h` to `e`; `e` moves nearer when the limb is too short. */
  private bend(h: Vector3, e: Vector3, l1: number, l2: number, towards: Vector3, out: Vector3): void {
    out.copy(e).sub(h);
    const d = Math.min(l1 + l2 - 0.004, Math.max(Math.abs(l1 - l2) + 0.03, out.length() || 1e-3));
    out.normalize();
    e.copy(h).addScaledVector(out, d);
    const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const off = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    towards.addScaledVector(out, -towards.dot(out));
    if (towards.lengthSq() < 1e-6) towards.set(out.y, -out.x, 0.01);
    towards.normalize();
    out.multiplyScalar(along).add(h).addScaledVector(towards, off);
  }

  step(s: SkierState, ground: TerrainSampler, dt: number): void {
    const { from, q0, q1, q, side } = this;
    const p = s.ragdoll;
    const fr = s.ragdollFrames;
    if (!fr) return;
    this.time += dt;
    const u = ease(this.time / TIME);
    const late = ease((this.time - 0.7) / (TIME - 0.6));
    /* Breath, and a head that is not quite still. */
    const alive = u * 0.022;
    const breath = Math.sin(this.time * 1.9) * alive;
    for (let i = 0; i < 5; i++) q[i].slerpQuaternions(q0[i], q1[i], i === 0 ? ease(this.time / (TIME * 0.7)) : i < BOOT ? u : late);
    q[1].premultiply(turn.setFromAxisAngle(side, breath));
    q[2].premultiply(turn.setFromAxisAngle(side, breath * 1.6)).premultiply(turn.setFromAxisAngle(UP, Math.sin(this.time * 0.43) * alive * 6));

    const put = (i: number, v: Vector3) => {
      p[i * 3] = v.x;
      p[i * 3 + 1] = v.y;
      p[i * 3 + 2] = v.z;
    };
    const lift = this.roll > 0.2 ? Math.sin(Math.PI * u) * 0.12 : 0;
    const seat = a.copy(this.p0).lerp(this.p1, u);
    seat.y += lift;
    put(PELVIS, seat);
    const neck = b.copy(this.neck).lerp(this.neck1, u).applyQuaternion(q[1]).add(seat);
    put(NECK, neck);
    put(0, c.copy(this.head).applyQuaternion(q[2]).add(neck));
    for (let k = 0; k < 2; k++) {
      const i = LEG[k];
      const out = k ? 1 : -1;
      const h = f.copy(this.hip[k]).applyQuaternion(q[0]).add(seat);
      const o = i * 3;
      const e = c.set(from[o + 6], from[o + 7], from[o + 8]).lerp(this.ankle[k], this.tied[k] ? 1 : late);
      if (!this.tied[k]) e.y = Math.max(e.y, ground.height(e.x, e.z) + 0.07);
      pole.set(from[o + 3] - (from[o] + from[o + 6]) / 2, from[o + 4] - (from[o + 1] + from[o + 7]) / 2, from[o + 5] - (from[o + 2] + from[o + 8]) / 2);
      pole.normalize().lerp(r.copy(UP).addScaledVector(side, out * 0.2), Math.max(0.02, late));
      this.bend(h, e, this.long[k * 4 + 2], this.long[k * 4 + 3], pole, r);
      put(i, h);
      put(i + 1, r);
      put(i + 2, e);
    }
    const knee = LEG[this.sore] * 3 + 3;
    for (let k = 0; k < 2; k++) {
      const i = ARM[k];
      const out = k ? 1 : -1;
      const h = f.copy(this.shoulder[k]).applyQuaternion(q[1]).add(neck);
      const o = i * 3;
      /* One hand on the knee, the other on the shin below it. */
      const own = k === this.sore;
      const t = own ? 0.12 : 0.34;
      const e = c.set(p[knee] + (p[knee + 3] - p[knee]) * t, p[knee + 1] + (p[knee + 4] - p[knee + 1]) * t, p[knee + 2] + (p[knee + 5] - p[knee + 2]) * t);
      e.addScaledVector(side, own ? out * 0.05 : out * 0.075).addScaledVector(this.ahead, own ? 0.02 : 0.03);
      e.y += own ? 0.075 : 0.05;
      e.lerp(r.set(from[o + 6], from[o + 7], from[o + 8]), 1 - late);
      e.y = Math.max(e.y, ground.height(e.x, e.z) + 0.05);
      pole.set(from[o + 3] - (from[o] + from[o + 6]) / 2, from[o + 4] - (from[o + 1] + from[o + 7]) / 2, from[o + 5] - (from[o + 2] + from[o + 8]) / 2);
      pole.normalize().lerp(r.copy(UP).multiplyScalar(-0.7).addScaledVector(side, out * 0.8), Math.max(0.02, late));
      this.bend(h, e, this.long[k * 4], this.long[k * 4 + 1], pole, r);
      put(i, h);
      put(i + 1, r);
      put(i + 2, e);
      const d = s.ragdollPoles;
      if (!d) continue;
      /* The poles hang from the wrists and lie beside the legs with their tips on the snow. */
      r.copy(this.ahead).multiplyScalar(0.55).addScaledVector(side, out * 0.8).normalize();
      const drop = e.y - ground.height(e.x + r.x * STICK, e.z + r.z * STICK) - 0.03;
      r.y = -Math.min(0.9, Math.max(-0.5, drop / STICK));
      r.normalize().lerp(pole.fromArray(this.sticks, k * 3), 1 - late).normalize();
      r.toArray(d, k * 3);
    }
    for (let i = 0; i < 5; i++) {
      const o = i * 9;
      const t = m.makeRotationFromQuaternion(q[i]).elements;
      for (let j = 0; j < 3; j++) {
        fr[o + j] = t[j];
        fr[o + 3 + j] = t[4 + j];
        fr[o + 6 + j] = t[8 + j];
      }
    }
  }
}
