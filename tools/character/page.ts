/* Contact sheets of the skier on a plain slope: window.lab(options) steps a scene and draws frames from the wanted side. */
import * as THREE from 'three';
import { Crowd, SkierAvatar } from '../../src/character';
import type { GaitOpts } from './gait';
import { SCENES } from './scenes';
import { RIDES, ride } from './situations';

interface Shot extends GaitOpts {
  /** Turn of the camera against the usual view, degrees. */
  yaw?: number;
  scene: string;
  /** Names of views or degrees from the front, clockwise from above, divided by commas. */
  view?: string;
  /** Text over the first picture. */
  title?: string;
  /** Times of the frames instead of from, step and frames, s. */
  at?: number[];
  /** The figure in black on a plain ground. */
  dark?: boolean;
  /** The same ride to the other side. */
  other?: boolean;
  /** Time of the first frame and between frames, s. */
  from?: number;
  step?: number;
  frames?: number;
  cols?: number;
  w?: number;
  h?: number;
  /** Height of the picture, m, and of its centre over the boots. */
  size?: number;
  up?: number;
  /** Keeps the camera in place instead of following the skier. */
  still?: boolean;
  /** Several people with different seeds side by side, and the space between them, m. */
  people?: number;
  space?: number;
  bones?: boolean;
  outfit?: number;
  guards?: boolean; race?: boolean;
  hz?: number;
  /** Looks at the boots, the hips or the hands instead of the whole skier. */
  focus?: 'boots' | 'hips' | 'hands';
  /** Light of the sky alone. */
  shade?: boolean;
  /** Draws the simplified figure of this distance step instead of the player's. */
  lod?: 1 | 2 | 3;
}

const VIEWS: Record<string, [number, number]> = {
  side: [90, 2], left: [-90, 2], quarter: [35, 8], back: [180, 6], front: [0, 4], backquarter: [145, 10], top: [90, 80],
};

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#a9bdd0');
const sky = new THREE.HemisphereLight('#dfeaf7', '#b9c3cc', 1.5);
scene.add(sky);
const sun = new THREE.DirectionalLight('#fff3df', 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = sun.shadow.camera.bottom = -3;
sun.shadow.camera.right = sun.shadow.camera.top = 3;
sun.shadow.camera.far = 30;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.01;
scene.add(sun, sun.target);

/* half-metre grid, so that a slipping tip or foot is seen */
const tile = document.createElement('canvas');
tile.width = tile.height = 256;
const g = tile.getContext('2d')!;
g.fillStyle = '#e9eef3';
g.fillRect(0, 0, 256, 256);
g.strokeStyle = '#b4c2cf';
g.lineWidth = 3;
g.strokeRect(0, 0, 256, 256);
const grid = new THREE.CanvasTexture(tile);
grid.colorSpace = THREE.SRGBColorSpace;
grid.wrapS = grid.wrapT = THREE.RepeatWrapping;
grid.repeat.set(120, 120);
grid.anisotropy = 8;
const snow = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ map: grid, roughness: 0.95 }));
snow.receiveShadow = true;
scene.add(snow);
const camera = new THREE.PerspectiveCamera(10, 1, 1, 400);

/* Seat, back, safety bar and footrest of a chair in their real places, to judge what the skier touches. */
const paint = new THREE.MeshStandardMaterial({ color: 0x8a939c, roughness: 0.6 });
function seat(): { chair: THREE.Group; bar: THREE.Group } {
  const chair = new THREE.Group(), bar = new THREE.Group();
  const box = (to: THREE.Object3D, x: number, y: number, z: number, w: number, h: number, d: number, tilt = 0) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paint);
    m.position.set(x, y, z);
    m.rotation.x = tilt;
    m.castShadow = true;
    to.add(m);
  };
  box(chair, 0, -0.04, -0.01, 0.48, 0.07, 0.53);
  box(chair, 0, 0.3, 0.34, 0.48, 0.58, 0.05, 0.18);
  bar.position.set(0, 0.5, 0.3);
  box(bar, 0, -0.25, -0.7, 0.5, 0.045, 0.045);
  box(bar, 0, -0.63, -0.74, 0.03, 0.72, 0.03);
  box(bar, 0, -1, -0.68, 0.38, 0.03, 0.04);
  for (const x of [-0.26, 0.26]) box(bar, x, -0.12, -0.35, 0.03, 0.03, 0.72, -0.35);
  chair.add(bar);
  chair.matrixAutoUpdate = false;
  chair.visible = false;
  scene.add(chair);
  return { chair, bar };
}

function lay(at: { x: number; y: number; z: number }, ground: (x: number, z: number) => number): void {
  const e = 0.5;
  const n = new THREE.Vector3(ground(at.x - e, at.z) - ground(at.x + e, at.z), 2 * e, ground(at.x, at.z - e) - ground(at.x, at.z + e)).normalize();
  const tx = 0.5 * n.y / Math.hypot(n.x, n.y), tz = 0.5 * n.y / Math.hypot(n.z, n.y);
  const x = Math.round(at.x / tx) * tx, z = Math.round(at.z / tz) * tz;
  const right = new THREE.Vector3(1, 0, 0).addScaledVector(n, -n.x).normalize();
  snow.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, n.clone().cross(right), n));
  snow.position.set(x, ground(x, z), z);
}

const project = (p: ArrayLike<number>, o: ArrayLike<number>, w: number, h: number): [number, number] => {
  const v = new THREE.Vector3(p[0] + o[0], p[1] + o[1], p[2] + o[2]).project(camera);
  return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
};

const black = new THREE.MeshBasicMaterial({ color: 0x101418 });
let last = document.createElement('canvas');

export interface LabWindow extends Window {
  lab: (o: Shot) => Promise<string>;
  /** Several calls of `lab` below each other in one picture. */
  /** Several sheets on one, beside each other up to a width, px. */
  rows: (o: Shot[], wide?: number) => Promise<string>;
  sheet: string;
  ready: boolean;
}
declare const window: LabWindow;

window.lab = async (o) => {
  const views = (o.view ?? 'side').split(','), { from = 0, step = 0.1, frames = o.at ? o.at.length * views.length : 24, cols = 8, w = 260, h = 300, size = 2.3, up = 0.82, hz = 60 } = o;
  const n = o.people ?? 1, reach = 3 * Math.max(1, (n * (o.space ?? 0.8)) / 3);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -reach;
  sun.shadow.camera.right = sun.shadow.camera.top = reach;
  sun.shadow.camera.updateProjectionMatrix();
  const team = Array.from({ length: n }, (_, i) => {
    const r = RIDES[o.scene], s = r ? ride({ ...r, ...(o.ski ? { ski: o.ski } : {}), other: o.other }) : SCENES[o.scene](o), seed = (o.seed ?? 1) + i;
    const race = o.race ?? (!!r?.ski && r.ski !== 'freeride'), avatar = new SkierAvatar({ outfit: n > 1 ? i : (o.outfit ?? 0), seed, race, guards: o.guards });
    avatar.object.traverse((m) => {
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      if (o.dark && (m as THREE.Mesh).isMesh) (m as THREE.Mesh).material = black;
    });
    scene.add(avatar.object);
    const across = (i - (n - 1) / 2) * (o.space ?? 0.8);
    return { s, avatar, dx: Math.cos(s.heading) * across, dz: Math.sin(s.heading) * across, ...seat() };
  });
  const crowd = o.lod ? new Crowd(scene, n, { patch: () => {} }) : null;
  for (const p of team) p.avatar.object.visible = !crowd;
  const { s, avatar } = team[Math.floor((n - 1) / 2)];
  renderer.setPixelRatio(1);
  renderer.setSize(w * 2, h * 2, false);
  camera.aspect = w / h;
  sun.intensity = o.shade ? 0 : 2.6;
  sky.intensity = o.shade ? 2.1 : 1.5;
  const el = document.createElement('canvas');
  el.width = cols * w;
  el.height = Math.ceil(frames / cols) * h;
  const c = el.getContext('2d')!;
  const st = s.state, dt = 1 / hz;
  let shot = 0, eye: THREE.Vector3 | null = null;
  const mid = new THREE.Vector3();
  const every = Math.max(1, Math.round((step * hz) / 1)), start = Math.round(from * hz);
  const draw = (view: string) => {
    const [yaw0, pitch] = VIEWS[view] ?? [Number(view), 7], yaw = yaw0 + (o.yaw ?? 0);
    if (!eye || !o.still) {
      const [a, b] = st.skis;
      eye = mid.set((a.pos.x + b.pos.x) / 2, (a.pos.y + b.pos.y) / 2, (a.pos.z + b.pos.z) / 2);
      eye.x = st.com.x * 0.6 + eye.x * 0.4;
      eye.z = st.com.z * 0.6 + eye.z * 0.4;
      eye = eye.clone();
      if (n > 1 && n % 2 === 0) {
        eye.x += Math.cos(s.heading) * 0.5 * (o.space ?? 0.8);
        eye.z += Math.sin(s.heading) * 0.5 * (o.space ?? 0.8);
      }
      eye.y = Math.max(s.ground(eye.x, eye.z) + up, st.mode === 'air' ? st.com.y + up - 1 : -1e9, st.lift?.seat ? st.lift.seat[13] + up - (st.lift.kind === 'chair_lift' ? 0.48 : st.lift.kind === 'drag_lift' ? 0.9 : 0) : -1e9);
    }
    if (o.focus) {
      const q = avatar.solver, g = q.legs;
      if (o.focus === 'boots') for (const k of [0, 1, 2]) eye.setComponent(k, q.origin[k] + (g[0].ankle[k] + g[1].ankle[k]) / 2);
      else if (o.focus === 'hands') for (const k of [0, 1, 2]) eye.setComponent(k, q.origin[k] + (q.arms[0].wrist[k] + q.arms[1].wrist[k]) / 2);
      else eye.set(q.origin[0] + q.pelvis[0], q.origin[1] + q.pelvis[1], q.origin[2] + q.pelvis[2]);
      eye.y += o.up ?? 0;
    }
    const d = o.lod ? [13, 60, 150][o.lod - 1] : 13, hd = (RIDES[o.scene] ? st.heading : s.heading) + (yaw * Math.PI) / 180, q = (pitch * Math.PI) / 180;
    camera.fov = (2 * Math.atan(size / 2 / d) * 180) / Math.PI;
    camera.position.set(eye.x + Math.sin(hd) * Math.cos(q) * d, eye.y + Math.sin(q) * d, eye.z - Math.cos(hd) * Math.cos(q) * d);
    camera.lookAt(eye);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    crowd?.update(team.map((p) => p.s.state), 1, camera);
    lay(eye, s.ground);
    for (const p of team) {
      const l = p.s.state.lift;
      p.chair.visible = l?.kind === 'chair_lift' && !!l.seat;
      if (!p.chair.visible) continue;
      p.chair.matrix.fromArray(l!.seat!);
      p.chair.matrix.elements[12] += p.dx;
      p.chair.matrix.elements[14] += p.dz;
      p.bar.rotation.x = (1 - l!.bar) * 1.75;
    }
    const f = s.heading, sx = Math.sin(f + 1.1), sz = -Math.cos(f + 1.1);
    sun.position.set(eye.x + sx * 7, eye.y + 11, eye.z + sz * 7);
    sun.target.position.copy(eye);
    snow.visible = !o.dark;
    renderer.render(scene, camera);
    const x = (shot % cols) * w, y = Math.floor(shot / cols) * h;
    c.drawImage(renderer.domElement, x, y, w, h);
    const sol = avatar.solver;
    if (o.bones) {
      for (let i = 0; i < 2; i++) {
        const a = sol.arms[i];
        const tip = [0, 1, 2].map((k) => a.grip[k] + a.pole[k] * 1.08);
        c.strokeStyle = i ? '#00c8ff' : '#ff3ea5';
        c.lineWidth = 2;
        c.beginPath();
        [a.shoulder, a.elbow, a.wrist, a.grip, tip].forEach((p, n) => {
          const [u, v] = project(p, sol.origin, w, h);
          if (n) c.lineTo(x + u, y + v);
          else c.moveTo(x + u, y + v);
        });
        c.stroke();
      }
    }
    c.fillStyle = 'rgba(0,0,0,.6)';
    c.fillRect(x, y, w, 15);
    c.fillStyle = '#fff';
    c.font = '11px sans-serif';
    const el0 = sol.arms.map((a) => {
      const u = [0, 1, 2].map((k) => a.shoulder[k] - a.elbow[k]), v = [0, 1, 2].map((k) => a.wrist[k] - a.elbow[k]);
      const q0 = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
      return ((Math.acos(Math.max(-1, Math.min(1, q0))) * 180) / Math.PI).toFixed(0);
    });
    if (o.title && shot === 0) {
      c.font = 'bold 13px sans-serif';
      c.fillText(o.title, x + 3, y + 28);
      c.font = '11px sans-serif';
    }
    c.fillText(`${(shotTime).toFixed(2)}s ${(st.speed * 3.6).toFixed(0)}km/h p${st.stroke >= 0 ? st.stroke.toFixed(2) : st.gait.kind === 'none' ? '-' : st.gait.phase.toFixed(2)} el ${el0.join('/')} tr ${sol.metrics.torsoPitch.toFixed(0)} lean ${((st.lean * 180) / Math.PI).toFixed(0)}`, x + 3, y + 11);
    shot++;
  };
  let shotTime = 0;
  for (let k = 0; shot < frames && k < 6000; k++) {
    for (const p of team) {
      p.s.step(dt);
      p.avatar.solver.ground = s.ground;
      if (p.s.state.lift) p.avatar.solver.follow(p.s.state.lift);
      p.avatar.update(p.s.state, dt);
      p.avatar.object.position.x += p.dx;
      p.avatar.object.position.z += p.dz;
    }
    shotTime = (k + 1) * dt;
    if (o.at ? shot < frames && shotTime >= o.at[Math.floor(shot / views.length)] : k >= start && (k - start) % every === 0) {
      for (const v of views) if (shot < frames) draw(v);
      if (shot % 8 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  }
  for (const p of team) scene.remove(p.avatar.object, p.chair);
  crowd?.dispose();
  last = el;
  window.sheet = el.toDataURL('image/jpeg', 0.88);
  return `${shot} frames`;
};
window.rows = async (list, wide = 0) => {
  const all: HTMLCanvasElement[] = [];
  for (const o of list) {
    await window.lab(o);
    all.push(last);
  }
  const el = document.createElement('canvas');
  el.width = Math.max(wide, ...all.map((c) => c.width));
  const at: [number, number][] = [];
  let x = 0, y = 0, high = 0;
  for (const c of all) {
    if (x + c.width > el.width) {
      x = 0;
      y += high;
      high = 0;
    }
    at.push([x, y]);
    x += c.width;
    high = Math.max(high, c.height);
  }
  el.height = y + high;
  all.forEach((c, i) => el.getContext('2d')!.drawImage(c, ...at[i]));
  window.sheet = el.toDataURL('image/jpeg', 0.88);
  return `${all.length} rows`;
};

await SkierAvatar.load();
window.ready = true;
