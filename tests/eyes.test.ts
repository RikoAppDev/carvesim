import { BufferGeometry, MeshBasicMaterial, PerspectiveCamera, Texture, Vector3, type SkinnedMesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { ControlInput } from '../src/core/types';
import { SkierAvatar, type AvatarOptions } from '../src/character/avatar';
import { B } from '../src/character/solver';
import { CameraRig } from '../src/game/camera';
import { newSight } from '../src/game/eyes';
import { neutralInput, SkierSim } from '../src/physics';
import { castShadows, SHADOW_LAYER } from '../src/render';
import { makeSyntheticResort } from '../src/world/synthetic';
import { DEFAULT_SNOW, Terrain } from '../src/world/terrain';

/* Textures and the mesh file need a browser; which parts a mesh is made of is enough here. */
vi.mock('../src/character/model', () => ({
  loadModel: async () => {},
  partGeometry: (name: string, parts?: string[]) => Object.assign(new BufferGeometry(), { name: (parts ?? [name]).join() }),
}));
vi.mock('../src/character/materials', () => ({
  avatarMaterials: (_o: number, _r: boolean, _s: number, _k: Texture, bib: Texture | null) => {
    const m = () => new MeshBasicMaterial();
    return { cloth: m(), gear: m(), face: m(), lens: m(), ski: m(), bib: bib ? m() : null, bend: { set: () => {} }, snow: { value: 0 } };
  },
}));
vi.mock('../src/character/skis', async (original) => ({ ...(await original<object>()), topSheet: () => new Texture(), bibSheet: () => new Texture() }));

const DT = 1 / 60, DEG = Math.PI / 180;
const HEAD = ['helmet', 'goggles', 'neck_low', 'neck_high', 'face', 'lens'];
const slopes = new Map<number, Terrain>();
const slope = (deg: number) => {
  let t = slopes.get(deg);
  if (!t) slopes.set(deg, (t = new Terrain(makeSyntheticResort({ slopeDeg: deg, plane: true, groomedAll: true }), DEFAULT_SNOW)));
  return t;
};

/** A skier on an even slope with figure and camera, as the game puts them together. */
class Ride {
  readonly terrain: Terrain;
  readonly sim: SkierSim;
  readonly avatar = new SkierAvatar({ outfit: 0, seed: 1 });
  readonly camera = new PerspectiveCamera(60, 16 / 9, 0.15, 9000);
  readonly rig = new CameraRig(this.camera);
  readonly input = neutralInput();
  readonly sight = newSight();
  t = 0;

  constructor(deg: number, speed: number, mode: 'first' | 'chase' = 'first') {
    this.terrain = slope(deg);
    this.sim = new SkierSim(this.terrain);
    this.avatar.solver.ground = (x, z) => this.terrain.height(x, z);
    this.sim.reset(0, -700, Math.PI, speed);
    this.rig.mode = mode;
    this.rig.snap(this.sim.state);
  }

  /** Runs on and calls `each` after every frame. */
  run(seconds: number, input: Partial<ControlInput> = {}, each?: (t: number) => void): this {
    Object.assign(this.input, input);
    for (let k = 0; k < Math.round(seconds / DT); k++) {
      this.t += DT;
      this.sim.step(DT, this.input);
      this.avatar.update(this.sim.state, DT);
      this.rig.update(this.sim.state, this.terrain, DT, this.avatar.sight(this.sight));
      this.avatar.wear(this.rig.inside ? this.rig.eyes : null, this.rig.dressed);
      this.camera.updateMatrixWorld();
      each?.(this.t);
    }
    return this;
  }

  /** Distance of the camera from the middle between the eyes of the drawn head, m. */
  get off(): number {
    const { pos, rot, origin } = this.avatar.solver, h = B.head;
    const at = [0, 1, 2].map((k) => origin[k] + pos[h * 3 + k] + 0.04 * rot[h * 9 + 3 + k] - 0.105 * rot[h * 9 + 6 + k]);
    return this.camera.position.distanceTo(new Vector3(...at));
  }

  /** Place in the picture, from -1 to 1 where it is visible. */
  place(p: Vector3): Vector3 {
    return p.clone().project(this.camera);
  }
}

/** Parts of the figure on a layer, each as often as it is drawn. */
const parts = (a: SkierAvatar, layer: number): string[] => {
  const out: string[] = [];
  a.object.traverse((o) => {
    const m = o as SkinnedMesh;
    if (m.isMesh && m.visible && m.layers.mask & (1 << layer)) out.push(...(m.geometry.name || 'skis').split(','));
  });
  return out.sort();
};

describe('what is drawn of the skier', () => {
  const gaze = { yaw: 0, pitch: -0.7, roll: 0 };

  it.each<[string, AvatarOptions]>([
    ['free clothes', { outfit: 0, seed: 1 }],
    ['another outfit', { outfit: 3, seed: 2 }],
    ['race suit', { outfit: 1, seed: 3, race: true }],
    ['race suit with guards', { outfit: 2, seed: 4, race: true, guards: true }],
  ])('leaves out the own head and keeps the whole shadow: %s', (_name, opts) => {
    const a = new SkierAvatar(opts);
    castShadows(a.object);
    const whole = parts(a, 0), body = whole.filter((p) => !HEAD.includes(p));
    expect(new Set(whole).size).toBe(whole.length);
    for (const p of ['helmet', 'goggles', 'face', 'lens', 'glove_l', 'glove_r', 'pole_l', 'pole_r', 'boot_l', 'boot_r', 'skis']) expect(whole).toContain(p);
    expect(whole.includes('bib')).toBe(!!opts.race);

    a.wear(gaze);
    expect(parts(a, 0)).toEqual(body);
    expect(parts(a, SHADOW_LAYER)).toEqual(whole);

    a.wear(gaze, false);
    expect(parts(a, 0)).toEqual(['skis']);
    expect(parts(a, SHADOW_LAYER)).toEqual(whole);

    a.wear(null);
    expect(parts(a, 0)).toEqual(whole);
    expect(parts(a, SHADOW_LAYER)).toEqual(whole);
  });

  it('costs nothing until somebody looks out of the eyes', () => {
    const a = new SkierAvatar({ outfit: 0, seed: 1 }), n = a.object.children.length;
    a.wear(null);
    expect(a.object.children.length).toBe(n);
  });
});

describe('the camera in the head', () => {
  it('sits between the eyes at rest and stays there at speed', () => {
    const stand = new Ride(4, 0);
    stand.sim.state.vel.x = stand.sim.state.vel.z = 0;
    stand.run(2, { wedge: 1, brake: 1 }).run(3, {}, () => expect(stand.off).toBeLessThan(0.02));

    const fast = new Ride(16, 22);
    fast.run(0.5).run(2, {}, () => expect(fast.off).toBeLessThan(0.06));
    expect(fast.sim.state.speed * 3.6).toBeGreaterThan(75);
  });

  it('shows what is close to the face, and gives the depth back outside', () => {
    const r = new Ride(8, 8).run(0.1);
    expect(r.camera.near).toBeLessThan(0.05);
    r.rig.mode = 'chase';
    r.run(2);
    expect(r.camera.near).toBe(0.15);
    expect(r.avatar.object.children.filter((m) => m.name.startsWith('skier-own') && m.visible)).toEqual([]);
  });

  it.each([[16 / 9], [16 / 10], [21 / 9], [4 / 3], [19.5 / 9]])('has ski tips, hands and horizon in a picture of %f', (aspect) => {
    for (const [deg, v, input] of [[6, 5, {}], [8, 9.5, {}], [9, 4, { wedge: 0.65 }]] as [number, number, Partial<ControlInput>][]) {
      const r = new Ride(deg, v);
      r.camera.aspect = aspect;
      r.run(1.5, input);
      for (const p of [...r.sight.tips, ...r.sight.grips]) {
        const q = r.place(p);
        expect(Math.max(Math.abs(q.x), Math.abs(q.y)), `slope ${deg}, ${(v * 3.6).toFixed(0)} km/h`).toBeLessThan(1);
      }
      const far = new Vector3(0, r.camera.position.y, r.camera.position.z + 1e4);
      expect(Math.abs(r.place(far).y)).toBeLessThan(1);
    }
  });

  it('turns calmly in turns, stops and changes of the view', () => {
    const r = new Ride(14, 10), last = r.camera.quaternion.clone(), top = { turn: 0, roll: 0, off: 0 };
    let first = true;
    const watch = () => {
      if (!first) top.turn = Math.max(top.turn, last.angleTo(r.camera.quaternion) / DEG);
      first = false;
      last.copy(r.camera.quaternion);
      top.roll = Math.max(top.roll, Math.abs(r.rig.eyes.roll) / DEG);
    };
    for (let k = 0; k < 6; k++) r.run(1.1, { steer: k % 2 ? -0.7 : 0.7 }, watch);
    r.run(1, { steer: 0 }, watch);
    for (const mode of ['chase', 'first', 'side'] as const) {
      r.rig.mode = mode;
      r.run(2.2, {}, watch);
    }
    r.rig.mode = 'first';
    r.run(2.2, {}, watch).run(2, { steer: 1, brake: 1 }, watch);
    expect(top.turn).toBeLessThan(1.6);
    expect(top.roll).toBeLessThan(25);
  });

  it('never looks down the own back', () => {
    const r = new Ride(6, 4);
    r.rig.dragged = true;
    r.rig.orbitPitch = -1.4;
    for (const yaw of [Math.PI, -Math.PI]) {
      r.rig.orbitYaw = yaw;
      r.run(1);
      const e = r.rig.eyes, aside = Math.abs(Math.atan2(Math.sin(e.yaw - r.sim.state.heading), Math.cos(e.yaw - r.sim.state.heading)));
      expect(aside / DEG).toBeLessThan(125);
      /* Deeper than this the collar of a race suit opens to its inside. */
      expect(e.pitch / DEG).toBeGreaterThan(-35);
    }
    r.rig.orbitYaw = 0;
    r.run(1);
    const edge = r.rig.eyes.fov / 2 - r.rig.eyes.pitch / DEG;
    expect(edge).toBeGreaterThan(95);
    expect(edge).toBeLessThan(102);
  });
});

describe('a fall out of the view from the eyes', () => {
  it('is seen from outside with the whole figure in the picture, until the skier stands again', () => {
    const r = new Ride(6, 7).run(1);
    expect(parts(r.avatar, 0)).not.toContain('helmet');
    r.sim.crash('balance');
    const start = r.t;
    let up = 0;
    r.run(20, {}, (t) => {
      if (r.sim.state.mode !== 'crash') up ||= t;
      if (up || t - start < 0.5) return;
      expect(parts(r.avatar, 0)).toContain('helmet');
      expect(r.camera.position.distanceTo(r.avatar.object.position)).toBeGreaterThan(1.5);
      const q = r.place(new Vector3(r.sim.state.com.x, r.sim.state.com.y, r.sim.state.com.z));
      expect(Math.max(Math.abs(q.x), Math.abs(q.y))).toBeLessThan(0.9);
    });
    expect(up).toBeGreaterThan(start + 1);
    expect(r.t).toBeGreaterThan(up + 1);
    expect(r.rig.eyes.share).toBe(1);
    expect(parts(r.avatar, 0)).not.toContain('helmet');
    expect(r.off).toBeLessThan(0.05);
  });
});
