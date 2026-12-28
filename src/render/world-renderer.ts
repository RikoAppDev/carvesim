import {
  DirectionalLight,
  Group,
  Mesh,
  NoToneMapping,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
  WebGLRenderTarget,
  type BufferGeometry,
  type DataArrayTexture,
  type IUniform,
  type Material,
} from 'three';
import type { Environment, QualityLevel, Resort, SkierState, SkiState, V3 } from '../core/types';
import type { Terrain } from '../world/terrain';
import { Clipmap } from './clipmap';
import { ContactShade, type Standing } from './contact-shade';
import { Cascades } from './csm';
import { DetailTextures } from './detail';
import { Daylight } from './environment';
import { Forest, loadTreeMaps, type TreeMaps } from './forest';
import { GpuTimer } from './gpu-timer';
import { Particles } from './particles';
import { bindSharedUniforms, patchMaterial, type PatchOptions } from './patch';
import { Post } from './post';
import { QUALITY, type QualitySettings } from './quality';
import { createShared, SHADOW_LAYER } from './shared';
import { Sky } from './sky';
import { SkyLight } from './skylight';
import { loadRock, SnowMaterial } from './snow-material';
import { SunVisibility } from './sunvis';
import { lakeLevels, TerrainData } from './terrain-data';
import { Tracks } from './tracks';

export interface RenderStats {
  fps: number;
  cpuMs: number;
  drawCalls: number;
  triangles: number;
  gpuMs: number;
  textureMB: number;
}

const DEFAULT_ENV: Environment = {
  hour: 10,
  day: 35,
  clouds: 0.05,
  snowfall: 0,
  visibility: 60000,
  wind: { x: 3, y: 0, z: 1 },
  snow: { freshDepth: 0.35, temperature: -6, pisteHardness: 0.35 },
};

/** World height of the upper forest edge: from the mapped trees, or from the latitude of the resort without them. */
function treeLine(resort: Resort, terrain: Terrain): number {
  const t = resort.rasters.trees;
  if (t.length < 4 * 2000) return 1950 - 130 * (Math.abs(resort.meta.lat) - 46.6) - resort.meta.baseAltitude;
  const step = Math.max(1, Math.floor(t.length / 4 / 4000)) * 4;
  const h: number[] = [];
  for (let k = 0; k < t.length; k += step) h.push(terrain.height(t[k], t[k + 1]));
  h.sort((a, b) => a - b);
  return h[Math.floor(h.length * 0.95)];
}

export class WorldRenderer {
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  /** How far the boughs between the camera and the skier thin out, 0..1. */
  reveal = 0;
  readonly renderer: WebGLRenderer;
  readonly stats: RenderStats = { fps: 0, cpuMs: 0, drawCalls: 0, triangles: 0, gpuMs: 0, textureMB: 0 };
  readonly gpu: GpuTimer;
  /** Sun, sky and valley fog; `daylight.valleyFog` may be set before setEnvironment. */
  readonly daylight: Daylight;
  /** Debug view of the terrain shader: 0 off, 1 normals, 2 sun, 3 sky view, 4 masks. */
  debug = 0;

  private q: QualitySettings;
  private readonly shared = createShared();
  private readonly sunLight = new DirectionalLight(0xffffff, 1);
  private readonly post: { v: Post };
  private readonly black = new WebGLRenderTarget(1, 1, { depthBuffer: false });
  private detail: DetailTextures;
  private cascades: Cascades;
  private particles: Particles;
  private readonly sky: Sky;
  private rock: DataArrayTexture | null = null;
  private treeMaps: TreeMaps | null = null;
  private forest: Forest | null = null;

  private terrain: Terrain | null = null;
  private resort: Resort | null = null;
  private data: TerrainData | null = null;
  private vis: SunVisibility | null = null;
  private skylight: SkyLight | null = null;
  private clip: Clipmap | null = null;
  private tracks: Tracks | null = null;
  private contact: ContactShade | null = null;
  private standing: Standing | null = null;
  private snow: SnowMaterial | null = null;
  private ground: Group | null = null;
  private groundCaster: Mesh | null = null;
  private banks: BufferGeometry | null = null;

  private env: Environment = DEFAULT_ENV;
  private readonly visSun = new Vector3();
  private readonly focus = new Vector3();
  private readonly ahead = new Vector3();
  private dt = 1 / 60;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private renderScale = 1;
  private loading = false;

  constructor(canvas: HTMLCanvasElement, quality: QualityLevel) {
    this.q = QUALITY[quality];
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      reversedDepthBuffer: true,
    });
    const r = this.renderer;
    r.toneMapping = NoToneMapping;
    r.autoClear = false;
    r.info.autoReset = false;
    r.debug.checkShaderErrors = import.meta.env.DEV;
    r.setPixelRatio(1);
    this.camera = new PerspectiveCamera(58, 16 / 9, 0.15, 60000);
    this.camera.position.set(0, 100, 0);
    this.gpu = new GpuTimer(r.getContext() as WebGL2RenderingContext);
    this.daylight = new Daylight(this.shared);
    this.detail = new DetailTextures(r, this.q.anisotropy);
    this.shared.tNoise.value = this.detail.noise.texture;
    this.cascades = new Cascades(r, this.shared, this.q.shadowSize);
    this.particles = new Particles(this.shared, this.q);
    this.scene.add(...this.particles.sceneObjects);
    this.sky = new Sky(r, this.shared);
    this.scene.add(this.sky.mesh);
    this.sunLight.position.set(0, 1, 0);
    this.scene.add(this.sunLight, this.sunLight.target);
    this.scene.matrixWorldAutoUpdate = false;
    this.post = { v: new Post(r, this.q.bloom) };
    bindSharedUniforms(this.shared as unknown as Record<string, IUniform>);
    r.setRenderTarget(this.black);
    r.setClearColor(0x000000, 0);
    r.clear();
    this.resize(canvas.clientWidth || 1280, canvas.clientHeight || 720, globalThis.devicePixelRatio || 1);
  }

  /** `banks` is the prepared snow at the lift stations; see LiftSystem.banks. */
  async setResort(resort: Resort, terrain: Terrain, banks: BufferGeometry | null = null): Promise<void> {
    this.loading = true;
    this.banks?.dispose();
    this.banks = banks;
    this.resort = resort;
    this.terrain = terrain;
    this.standing = null;
    const url = import.meta.env.BASE_URL;
    [this.rock, this.treeMaps] = await Promise.all([
      this.rock ?? loadRock(url, 1024, this.q.anisotropy),
      this.treeMaps ?? loadTreeMaps(url, this.q.anisotropy),
    ]);
    this.daylight.setPlace(resort.meta.lat, resort.meta.baseAltitude);
    this.build();
    this.applyEnvironment(true);
    await this.compile();
    this.loading = false;
  }

  private build(): void {
    const { resort, terrain, q } = this;
    if (!resort || !terrain) return;
    this.release();
    const r = this.renderer;
    this.data = new TerrainData(r, resort, terrain, 4, q.anisotropy);
    this.data.bake();
    this.vis = new SunVisibility(r, this.data, this.shared, q.visCell);
    this.vis.bake();
    this.clip = new Clipmap(this.data, q.tiles, q.cell);
    this.tracks = new Tracks(r, q.trackSize, q.trackLevels, q.anisotropy);
    this.contact = new ContactShade(r, q.contactSize);
    this.contact.setStanding(this.standing);
    this.snow = new SnowMaterial(
      { ...this.shared, ...this.data.uniforms, ...this.clip.uniforms, ...this.tracks.uniforms, ...this.detail.uniforms, ...this.contact.uniforms },
      q.glints,
      this.debug,
    );
    this.snow.own.tRock.value = this.rock;
    const wood = (this.snow.own.uTreeLine.value = treeLine(resort, terrain));
    this.skylight = new SkyLight(r, this.data, this.shared, wood);
    const lakes = lakeLevels(resort.rasters.far, resort.meta.far, 1100 - resort.meta.baseAltitude);
    this.snow.own.uLakes.value.set(lakes[0] ?? 1e6, lakes[1] ?? 1e6, lakes[2] ?? 1e6, lakes[3] ?? 1e6);
    this.ground = new Group();
    for (const g of this.clip.geometries) {
      const m = new Mesh(g, this.snow.material);
      m.frustumCulled = false;
      m.renderOrder = -10;
      this.ground.add(m);
    }
    if (this.banks) {
      const m = new Mesh(this.banks, this.snow.bank);
      m.name = 'banks';
      m.frustumCulled = false;
      // Before the terrain, which then need not be shaded underneath.
      m.renderOrder = -11;
      m.layers.enable(SHADOW_LAYER);
      this.ground.add(m);
    }
    this.ground.name = 'terrain';
    this.groundCaster = new Mesh(this.clip.casterGeometry, this.snow.caster);
    this.groundCaster.frustumCulled = false;
    this.groundCaster.layers.set(SHADOW_LAYER);
    this.snow.caster.allowOverride = false;
    this.scene.add(this.ground, this.groundCaster);
    if (this.treeMaps && resort.rasters.trees.length > 0) {
      const c = resort.meta.core;
      this.forest = new Forest(r, this.shared, q, this.treeMaps);
      this.forest.setTrees(resort.rasters.trees, terrain, resort.meta.baseAltitude, c.x0, c.z0, (Math.max(c.cols, c.rows) - 1) * c.cell);
      this.scene.add(...this.forest.meshes);
      this.tracks.setWells(this.forest.wells);
    }
  }

  private release(): void {
    if (this.ground) this.scene.remove(this.ground);
    if (this.groundCaster) this.scene.remove(this.groundCaster);
    if (this.forest) this.scene.remove(...this.forest.meshes);
    this.forest?.dispose();
    this.forest = null;
    this.snow?.material.dispose();
    this.snow?.bank.dispose();
    this.snow?.caster.dispose();
    this.data?.dispose();
    this.vis?.dispose();
    this.skylight?.dispose();
    this.clip?.dispose();
    this.tracks?.dispose();
    this.contact?.dispose();
    this.data = null;
  }

  /** Compiles and links every program and draws one hidden frame, so that skiing starts without hitches. */
  private async compile(): Promise<void> {
    this.scene.updateMatrixWorld();
    const post = this.post.v;
    await Promise.all([
      this.renderer.compileAsync(this.scene, this.camera, this.scene),
      this.particles.compile(this.renderer, this.camera, post.particles, post.scene.depthTexture!),
    ]);
    this.render();
  }

  setEnvironment(env: Environment): void {
    this.env = env;
    this.applyEnvironment(false);
  }

  private applyEnvironment(now: boolean): void {
    const env = this.env;
    this.daylight.set(env, this.camera.position.y, now);
    this.particles.setWeather(env);
    if (now) this.scene.environment = this.sky.updateEnvironment();
    const s = this.snow;
    if (s) {
      // Overnight grooming is skied out in the course of the day.
      const wear = 0.04 + 0.82 * Math.min(1, Math.max(0, (env.hour - 8.7) / 7.5));
      s.own.uSnow.value.set(wear, env.snow.pisteHardness, env.snow.freshDepth, Math.min(1, Math.max(0, (env.snow.temperature + 1) / 6)));
      const w = Math.hypot(env.wind.x, env.wind.z);
      if (w > 0.3) s.own.uWindDir.value.set(env.wind.x / w, env.wind.z / w);
    }
    this.data?.updateRelief();
    if (this.vis && now) {
      this.visSun.copy(this.daylight.sun);
      this.vis.begin(this.daylight.sun);
      this.vis.complete();
      this.skylight!.complete();
    }
    this.sunLight.position.copy(this.daylight.sun).multiplyScalar(100);
    this.sunLight.color.setRGB(1, 1, 1);
  }

  setQuality(level: QualityLevel): void {
    const q = QUALITY[level];
    if (q === this.q) return;
    this.q = q;
    this.detail.dispose();
    this.detail = new DetailTextures(this.renderer, q.anisotropy);
    this.shared.tNoise.value = this.detail.noise.texture;
    this.cascades.dispose();
    this.cascades = new Cascades(this.renderer, this.shared, q.shadowSize);
    this.post.v.dispose();
    this.post.v = new Post(this.renderer, q.bloom);
    this.scene.remove(...this.particles.sceneObjects);
    this.particles.dispose();
    this.particles = new Particles(this.shared, q);
    this.scene.add(...this.particles.sceneObjects);
    this.resize(this.width, this.height, this.dpr, this.renderScale);
    if (this.resort) {
      this.build();
      this.applyEnvironment(true);
      void this.compile();
    }
  }

  /**
   * `renderScale` lowers the resolution of the 3D picture only. The canvas keeps its full size and the last pass
   * enlarges with a sharp filter, which looks much better than a smaller canvas stretched by the browser.
   */
  resize(width: number, height: number, dpr: number, renderScale = 1): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.renderScale = renderScale;
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    this.renderer.setSize(w, h, false);
    const s = Math.min(this.q.scale, Math.sqrt(this.q.maxPixels / (w * h))) * renderScale;
    this.post.v.resize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)), this.q.msaa, this.q.sprayScale);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  addTrack(id: number, ski: SkiState): void {
    this.tracks?.add(id, ski);
  }

  /** The print of a boot: middle, unit vector towards the toe, depth. */
  addPrint(x: number, z: number, fx: number, fz: number, depth: number, groomed: number): void {
    this.tracks?.print(x, z, fx, fz, depth, groomed);
  }

  /** Trees, posts and walls that shade the snow at their foot. */
  setStanding(things: Standing): void {
    this.standing = things;
    this.contact?.setStanding(things);
  }

  /** Somebody who takes skylight from the snow in the next picture. */
  addFigure(s: SkierState): void {
    const d = Math.max(Math.abs(s.com.x - this.focus.x), Math.abs(s.com.z - this.focus.z));
    if (d < 39) this.contact?.figure(s, this.terrain!.height(s.com.x, s.com.z), d);
  }

  addSpray(ski: SkiState, vel: V3): void {
    this.particles.add(ski, vel);
  }

  /** Pushes the boughs of the tree at (x, z) towards (px, pz), m; they swing back afterwards. */
  knockTree(x: number, z: number, px: number, pz: number): void {
    this.forest?.knock(x, z, px, pz);
  }

  /** Snow that comes loose from a tree or a net and falls: clumps and a cloud of powder. `amount` 0..1. */
  shedSnow(x: number, y: number, z: number, spread: number, amount: number): void {
    this.particles.shed(x, y, z, spread, amount);
  }

  /** Gives a standard material the world's sun, shadows and air. See patchMaterial in patch.ts. */
  patchMaterial<T extends Material>(material: T, options?: PatchOptions): T {
    return patchMaterial(material, options);
  }

  /** Removes all tracks and forgets the exposure history, for a restart elsewhere. */
  resetTracks(): void {
    this.tracks?.clear();
    this.particles.clear();
    this.post.v.cut();
  }

  update(dt: number, time: number, focus: V3): void {
    this.dt = dt;
    this.shared.uTime.value = time;
    this.focus.set(focus.x, focus.y, focus.z);
    this.particles.update(dt, time);
    this.forest?.swing(dt);
    if (this.terrain && dt > 0) {
      const e = this.camera.matrixWorld.elements;
      const l = Math.hypot(e[8], e[10]) || 1;
      this.particles.drift(this.terrain, e[12], e[14], -e[8] / l, -e[10] / l, dt);
    }
    if (dt > 0) this.stats.fps += (1 / dt - this.stats.fps) * 0.05;
  }

  render(): void {
    const { data, clip, tracks, vis, terrain } = this;
    if (!data || !clip || !tracks || !vis || !terrain) return;
    const t0 = performance.now();
    const r = this.renderer;
    const cam = this.camera;
    const s = this.shared;
    r.info.reset();
    this.scene.updateMatrixWorld();
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    s.uCam.value.set(e[12], e[13], e[14]);
    const post = this.post.v;
    s.uPix.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / cam.zoom / post.scene.height;

    this.gpu.begin('prepare');
    if (this.daylight.tick(e[13])) {
      this.scene.environment = this.sky.updateEnvironment();
      this.skylight!.begin();
    }
    this.skylight!.tick(1);
    if (!vis.settled) vis.tick(2, this.dt);
    else if (this.visSun.distanceToSquared(this.daylight.sun) > 4e-6) {
      this.visSun.copy(this.daylight.sun);
      vis.begin(this.daylight.sun);
    }
    data.updateRelief();

    // Detail follows the skier while the camera is near, otherwise the camera itself.
    const nearSkier = Math.hypot(this.focus.x - e[12], this.focus.z - e[14]) < 45;
    const cx = nearSkier ? this.focus.x : e[12];
    const cz = nearSkier ? this.focus.z : e[14];
    const above = e[13] - terrain.height(e[12], e[14]);
    tracks.update(cx, cz, e[12], e[14]);
    this.contact!.render(nearSkier ? this.focus : s.uCam.value);
    clip.grooves = tracks.total > 0;
    clip.update(cam, cx, cz, Math.max(0, above), 75, s.uPix.value);
    this.forest?.uniforms.uFocus.value.set(this.focus.x - e[12], this.focus.y - e[13], this.focus.z - e[14], this.reveal);
    this.forest?.update(e[12], e[14], cx, cz, this.daylight.sun, clip.planes);
    this.sky.update(cam);

    this.gpu.begin('shadows');
    this.ahead.set(-e[8], 0, -e[10]);
    if (this.ahead.lengthSq() > 1e-6) this.ahead.normalize();
    const c = nearSkier ? this.focus : s.uCam.value;
    this.cascades.update(s.uCam.value, c, this.ahead, this.daylight.sun);
    this.cascades.render(this.scene);

    this.particles.prepare(cam, this.dt, this.focus);
    this.gpu.begin('scene');
    r.setRenderTarget(post.scene);
    r.clear(true, true, false);
    r.render(this.scene, cam);

    this.gpu.begin('particles');
    this.particles.render(r, cam, post.particles, post.scene.depthTexture!);

    this.gpu.begin('post');
    s.uPeak.value = this.daylight.key * 40;
    post.settings.uKey.value = this.daylight.key;
    post.settings.uLevel.value = this.daylight.level;
    post.settings.uWB.value.copy(this.daylight.whiteBalance);
    post.render(null, this.dt, this.particles.active, this.black);
    this.gpu.endFrame();

    const st = this.stats;
    st.drawCalls = r.info.render.calls;
    st.triangles = r.info.render.triangles;
    const ms = performance.now() - t0;
    st.cpuMs += (ms - st.cpuMs) * 0.08;
    st.textureMB = ((this.forest?.bytes ?? 0) + data.bytes + vis.bytes + this.skylight!.bytes + this.contact!.bytes + tracks.bytes + this.cascades.bytes + post.bytes + this.detail.bytes + 1024 * 1024 * 4 * 4 * 1.33) / 1048576;
    let g = 0;
    for (const k in this.gpu.ms) g += this.gpu.ms[k];
    st.gpuMs = g;
  }

  dispose(): void {
    this.release();
    this.cascades.dispose();
    this.particles.dispose();
    this.detail.dispose();
    this.sky.dispose();
    this.post.v.dispose();
    this.black.dispose();
    this.rock?.dispose();
    this.renderer.dispose();
  }
}
