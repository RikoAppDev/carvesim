import * as THREE from 'three';
import { AudioEngine } from '../audio';
import { Crowd, SkierAvatar } from '../character';
import { SEG_STRIDE, type Environment, type Resort, type ResortId, type ResortMeta, type SkierState, type SkiState, type SnowSample, type SurfaceSample, type V3 } from '../core/types';
import type {
  CameraMode,
  GameMode,
  HudData,
  RaceView,
  Settings,
  StartRequest,
  TrackerView,
  UIHandlers,
  UIResorts,
} from '../core/ui';
import { LiftSystem, type LiftRide } from '../lifts';
import { BodyTracker } from '../motion';
import { neutralInput, Pilot, SkierSim } from '../physics';
import { Props } from '../props';
import { castShadows, WorldRenderer } from '../render';
import { sunDirection } from '../render/atmosphere';
import { GameUI, LESSONS } from '../ui';
import { touchOnly } from '../ui/device';
import { loadResort } from '../world/codec';
import { Terrain } from '../world/terrain';
import { CameraRig } from './camera';
import { Path, setCourse, type CourseSetup } from './gates';
import { Input, type Action } from './input';
import { Ground } from './ground';
import { Obstacles } from './obstacles';
import { Race } from './race';
import { findSlope, School } from './school';
import { Traffic } from './traffic';

type Phase = 'title' | 'loading' | 'play' | 'paused' | 'results';

interface World {
  resort: Resort;
  terrain: Terrain;
  /** Terrain plus the levelled snow at lift stations: what skiers and cameras touch. */
  ground: Ground;
  obstacles: Obstacles;
  lifts: LiftSystem;
  props: Props;
}

const RACERS = ['Matej Hron', 'Lukas Brandner', 'Jonas Aebi', 'Pietro Valle', 'Ondřej Sýkora', 'Henrik Moen', 'Théo Garnier'];

export const DEFAULT_ENV: Environment = {
  hour: 10.5,
  day: 60,
  clouds: 0.12,
  snowfall: 0,
  visibility: 60000,
  wind: { x: 2, y: 0, z: 1 },
  snow: { freshDepth: 0.35, temperature: -6, pisteHardness: 0.35 },
};

const DEFAULT_SETTINGS: Settings = {
  language: 'sk',
  quality: 'high',
  resolution: 1,
  volume: 0.8,
  assist: 0.7,
  control: 'keys',
  camera: 'chase',
  units: 'metric',
  telemetry: false,
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
};

const CAMERAS: CameraMode[] = ['chase', 'first', 'drone', 'side'];

export class Game {
  readonly renderer: WorldRenderer;
  readonly ui: GameUI;
  readonly audio = new AudioEngine();
  readonly tracker = new BodyTracker();
  readonly rig: CameraRig;
  sim: SkierSim | null = null;
  world: World | null = null;
  phase: Phase = 'loading';
  mode: GameMode = 'free';
  race: Race | null = null;
  school: School | null = null;

  private readonly input: Input;
  private readonly control = neutralInput();
  private readonly metas = new Map<ResortId, ResortMeta>();
  private avatar: SkierAvatar | null = null;
  private crowd: Crowd | null = null;
  private traffic: Traffic | null = null;
  private rivals: { sim: SkierSim; pilot: Pilot; input: ReturnType<typeof neutralInput>; avatar: SkierAvatar; down: number }[] = [];
  private course: CourseSetup | null = null;
  private ride: LiftRide | null = null;
  private env: Environment = DEFAULT_ENV;
  private request: StartRequest | null = null;
  private last = 0;
  private time = 0;
  private finishDelay = 0;
  private crashTime = 0;
  private resScale = 1;
  private frameAvg = 8;
  private slowFor = 0;
  private fastFor = 0;
  private scaleCeiling = 1;
  private readonly head = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly n = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly hud: HudData;
  private readonly trackerView: TrackerView = {
    status: 'off',
    message: '',
    latencyMs: 0,
    video: null,
    landmarks: null,
    pose: null,
  };
  private pisteTimer = 0;
  private readonly prev: V3 = { x: 0, y: 0, z: 0 };
  private drag: { x: number; y: number } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    uiRoot: HTMLElement,
  ) {
    this.ui = new GameUI(uiRoot, this.handlers(), DEFAULT_SETTINGS);
    this.renderer = new WorldRenderer(canvas, this.ui.settings.quality);
    this.rig = new CameraRig(this.renderer.camera);
    this.input = new Input((a) => this.action(a));
    this.applySettings(this.ui.settings);
    this.hud = {
      mode: 'free',
      state: new SkierSim({ height: () => 0, surface: (_x, _z, o) => o, snow: (_x, _z, o) => o }).state,
      altitude: 0,
      slopeDeg: 0,
      piste: null,
      runTime: 0,
      runDistance: 0,
      runDrop: 0,
      topSpeed: 0,
      race: null,
      lesson: null,
      lift: null,
      prompt: null,
      tracker: null,
      fps: 0,
      others: new Float32Array(160),
      othersCount: 0,
    };
    addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === 'play') this.pause();
    });
    this.bindPointer();
    this.resize();
  }

  async boot(): Promise<void> {
    const ids = (await (await fetch(`${import.meta.env.BASE_URL}resorts/index.json`)).json()) as ResortId[];
    const list = await Promise.all(
      ids.map(async (id): Promise<UIResorts> => {
        const base = `${import.meta.env.BASE_URL}resorts/${id}/`;
        const meta = (await (await fetch(base + 'meta.json')).json()) as ResortMeta;
        this.metas.set(id, meta);
        return { meta, preview: `${base}preview.webp` };
      }),
    );
    this.ui.setResorts(list);
    if (touchOnly()) {
      this.photoTitle();
      this.last = performance.now();
      requestAnimationFrame(this.frame);
      return;
    }
    const wanted = this.lastResort(ids);
    this.ui.showLoading(this.metas.get(wanted)?.name ?? '');
    await SkierAvatar.load();
    await this.loadWorld(wanted, DEFAULT_ENV);
    this.showTitle();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  private lastResort(ids: ResortId[]): ResortId {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('skier.resort');
    } catch {
      /* storage may be blocked */
    }
    return ids.includes(saved as ResortId) ? (saved as ResortId) : ids[0];
  }

  /* ---------------------------------------------------------------- world */

  private async loadWorld(id: ResortId, env: Environment): Promise<void> {
    this.env = env;
    if (this.world?.resort.meta.id === id) {
      this.world.terrain.conditions = env.snow;
      this.renderer.setEnvironment(env);
      this.lamps();
      return;
    }
    this.clearSession();
    this.world?.lifts.dispose();
    this.world?.props.dispose();
    this.world = null;
    const resort = await loadResort(id, (f) => this.ui.setProgress(f * 0.6));
    const terrain = new Terrain(resort, env.snow);
    await this.renderer.setResort(resort, terrain);
    this.renderer.setEnvironment(env);
    this.ui.setProgress(0.85);
    const opts = { patch: (m: THREE.Material) => this.renderer.patchMaterial(m), quality: this.ui.settings.quality };
    const lifts = new LiftSystem(this.renderer.scene, resort, terrain, opts);
    const props = new Props(this.renderer.scene, resort, terrain, opts);
    lifts.planExits(props.solids);
    const obstacles = new Obstacles(resort, lifts.solids, props.solids);
    const ground = new Ground(terrain, lifts);
    this.world = { resort, terrain, ground, obstacles, lifts, props };
    const height = (x: number, z: number) => ground.height(x, z);
    this.rig.sight = (ax, az, bx, bz, y) => obstacles.sight(ax, az, bx, bz, y, height);
    this.rig.branches = (ax, az, bx, bz) => obstacles.branches(ax, az, bx, bz);
    if (!this.avatar) {
      this.dress(false);
      this.crowd = new Crowd(this.renderer.scene, 60);
    }
    await Promise.all([lifts.ready, props.ready]);
    this.lamps();
    this.ui.setProgress(1);
    try {
      localStorage.setItem('skier.resort', id);
    } catch {
      /* storage may be blocked */
    }
  }

  /** Puts the player into a race suit with a bib or into free-skiing clothes. */
  private dress(race: boolean): void {
    if (this.avatar?.race === race) return;
    if (this.avatar) {
      this.renderer.scene.remove(this.avatar.object);
      this.avatar.dispose();
    }
    this.avatar = new SkierAvatar({ outfit: 0, seed: 1, race });
    this.avatar.object.traverse(this.patch);
    castShadows(this.avatar.object);
    this.renderer.scene.add(this.avatar.object);
  }

  /** Windows light up as the sun goes down. */
  private lamps(): void {
    const w = this.world!;
    sunDirection(w.resort.meta.lat, this.env.day, this.env.hour, this.tmp);
    w.props.setNight((0.12 - this.tmp.y) / 0.16);
  }

  private readonly patch = (o: THREE.Object3D) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    for (const k of Array.isArray(m) ? m : [m]) this.renderer.patchMaterial(k);
  };

  private clearSession(): void {
    this.traffic = null;
    this.race = null;
    this.school = null;
    this.course = null;
    this.ride = null;
    this.avatar?.setLift(null);
    for (const r of this.rivals) {
      this.renderer.scene.remove(r.avatar.object);
      r.avatar.dispose();
    }
    this.rivals = [];
    if (this.world) {
      this.world.props.showCourse(null);
      this.world.obstacles.course = [];
    }
    this.finishDelay = 0;
    this.crashTime = 0;
  }

  private showTitle(): void {
    const w = this.world;
    if (!w) return;
    this.clearSession();
    this.phase = 'title';
    const spawn = w.resort.meta.spawns[0];
    this.sim = new SkierSim(w.ground);
    this.sim.reset(spawn.x, spawn.z, spawn.heading);
    this.traffic = new Traffic(w.resort.meta, w.ground, w.obstacles, 14);
    this.ui.showTitle();
  }

  /** Title over a picture, before any resort is loaded. */
  private photoTitle(): void {
    this.phase = 'title';
    this.ui.photo = true;
    this.ui.showTitle();
  }

  private async start(req: StartRequest): Promise<void> {
    void this.audio.resume();
    this.request = req;
    const meta = this.metas.get(req.resort);
    if (this.world?.resort.meta.id !== req.resort) {
      this.phase = 'loading';
      this.ui.showLoading(meta?.name ?? '');
    }
    try {
      await SkierAvatar.load();
      await this.loadWorld(req.resort, req.env);
      this.ui.photo = false;
    } catch (e) {
      console.error(e);
      if (this.world) this.showTitle();
      else this.photoTitle();
      this.ui.toast(this.ui.settings.language === 'sk' ? 'Stredisko sa nepodarilo načítať. Skús to znova.' : 'The resort could not be loaded. Try again.', 'bad');
      return;
    }
    this.begin(req);
  }

  private begin(req: StartRequest): void {
    const w = this.world;
    if (!w) return;
    this.clearSession();
    this.mode = req.mode;
    this.dress(req.mode === 'race');
    const meta = w.resort.meta;
    this.sim = new SkierSim(w.ground, { params: { ski: req.ski } });
    let x = 0;
    let z = 0;
    let heading = 0;

    if (req.mode === 'race') {
      const course = meta.courses.find((c) => c.id === req.course) ?? meta.courses[0];
      this.course = setCourse({ ...course, line: this.belowStations(course.line) }, w.terrain);
      w.props.showCourse(this.course);
      w.obstacles.course = w.props.courseSolids;
      ({ x, z, heading } = this.course.start);
      this.race = new Race(this.course, (e, d) => this.raceEvent(e, d), `skier.best.${meta.id}.${course.id}`);
      this.race.add(this.ui.t('you'), this.sim.state, true);
      // Slalom and giant slalom are skied alone against the clock.
      const field = course.discipline === 'DH' || course.discipline === 'SG' ? Math.min(req.opponents, RACERS.length) : 0;
      for (let i = 0; i < field; i++) this.addRival(i, x, z, heading);
    } else {
      if (req.mode === 'school') {
        const lesson = LESSONS[req.lesson] ?? LESSONS[0];
        this.school = new School(lesson, req.lesson, this.ui.settings.language, w.terrain);
        const s = findSlope(meta, w.terrain, lesson.slopeDeg);
        if (s) ({ x, z, heading } = s);
        else ({ x, z, heading } = meta.spawns.find((p) => p.kind === 'school') ?? meta.spawns[0]);
      } else {
        ({ x, z, heading } = meta.spawns[req.spawn] ?? meta.spawns[0]);
      }
      if (req.traffic > 0) this.traffic = new Traffic(meta, w.ground, w.obstacles, req.traffic);
    }
    this.sim.reset(x, z, heading);
    this.sim.seen = this.avatar!.solver.shape;
    this.hud.mode = req.mode;
    this.hud.state = this.sim.state;
    this.resetRun();
    this.rig.snap(this.sim.state);
    this.input.clear();
    this.phase = 'play';
    this.ui.enterGame(req.mode);
  }

  /** Moves a race start that lies in the levelled snow of a lift station down the course to the natural slope. */
  private belowStations(line: number[]): number[] {
    const w = this.world!;
    const path = new Path(line);
    const p = { x: 0, z: 0, dx: 0, dz: 1 };
    const filled = (s: number) => {
      path.at(s, p);
      for (const k of [-7, 0, 7]) {
        const x = p.x - p.dz * k;
        const z = p.z + p.dx * k;
        if (w.ground.height(x, z) > w.terrain.height(x, z) + 0.05) return true;
      }
      return false;
    };
    let from = 0;
    for (let s = 0; s < 90; s += 3) if (filled(s)) from = s + 9;
    if (from === 0) return line;
    path.at(from, p);
    const out = [p.x, p.z];
    let s = 0;
    for (let i = 2; i < line.length; i += 2) {
      s += Math.hypot(line[i] - line[i - 2], line[i + 1] - line[i - 1]);
      if (s > from + 2) out.push(line[i], line[i + 1]);
    }
    return out;
  }

  private addRival(i: number, x: number, z: number, heading: number): void {
    const w = this.world!;
    const c = this.course!;
    const sim = new SkierSim(w.ground, { detail: 'lite', params: { ski: this.request!.ski } });
    // Rivals line up beside the start in two rows.
    const side = (i % 2 === 0 ? 1 : -1) * (2.2 + 1.8 * Math.floor(i / 2));
    sim.reset(x + Math.cos(heading) * side, z + Math.sin(heading) * side, heading);
    const pilot = new Pilot(c.raceLine, { skill: 0.96 - i * 0.055, style: 'race', width: 3, seed: 100 + i });
    const avatar = new SkierAvatar({ outfit: i + 1, seed: i + 7, race: true });
    avatar.object.traverse(this.patch);
    castShadows(avatar.object);
    this.renderer.scene.add(avatar.object);
    sim.seen = avatar.solver.shape;
    const input = neutralInput();
    input.assist = 0.9;
    this.rivals.push({ sim, pilot, input, avatar, down: 0 });
    this.race!.add(RACERS[i], sim.state, false);
  }

  private resetRun(): void {
    const h = this.hud;
    const s = this.sim!.state;
    h.runTime = h.runDistance = h.runDrop = h.topSpeed = 0;
    this.prev.x = s.com.x;
    this.prev.y = s.com.y;
    this.prev.z = s.com.z;
  }

  /* ----------------------------------------------------------------- loop */

  private readonly frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(0.1, Math.max(0.0005, raw));
    this.adapt(raw * 1000);
    this.tick(dt);
  };

  /** One frame of game time. Public so that checks can drive the game without waiting for the display. */
  tick(dt: number): void {
    const w = this.world;
    const sim = this.sim;
    if (!w || !sim) return;
    const frozen = this.phase === 'paused' || this.phase === 'loading' || (this.ui.mapOpen && !this.ride);
    const running = !frozen;
    const step = running ? dt : 0;
    this.time += step;

    if (step > 0) {
      if (this.phase === 'title') this.titleStep(step);
      else this.playStep(step);
      w.lifts.update(step, sim.state.com, this.renderer.camera);
      w.props.update(step, sim.state.com, this.renderer.camera);
      this.tracks();
    }
    this.view(dt, step);
    this.audio.update(sim.state, this.env, dt, { lift: w.lifts.noiseAt(sim.state.com.x, sim.state.com.y, sim.state.com.z) });
    this.renderer.update(step, this.time, sim.state.com);
    this.renderer.render();
    if (this.phase === 'play' || this.phase === 'results') this.updateHud(dt);
    this.updateTracker();
  }

  private titleStep(dt: number): void {
    const w = this.world!;
    const s = this.sim!.state;
    s.mode = 'idle';
    this.sim!.step(dt, this.control);
    this.traffic?.update(dt, s);
    void w;
  }

  private playStep(dt: number): void {
    const w = this.world!;
    const sim = this.sim!;
    const s = sim.state;
    const c = this.control;

    if (this.ride) {
      this.rideStep(dt);
    } else {
      this.input.read(dt, c);
      c.assist = this.ui.settings.assist;
      const p = this.tracker.pose;
      const camera = this.ui.settings.control === 'camera' && this.tracker.status !== 'off' && p.confidence > 0.25;
      c.pose = camera ? p : null;
      if (camera) {
        // Nobody can skate in a living room, so the skier pushes off alone on flat ground.
        if (s.speed < 1.5 && p.wedge < 0.3 && this.hud.slopeDeg < 5) c.push = true;
      }
      if (this.phase === 'results') {
        c.steer = c.tuck = 0;
        c.brake = 1;
        c.push = c.jump = false;
        c.pose = null;
      }

      if (this.race && !this.race.started) {
        // Held in the start gate.
        s.mode = 'idle';
      } else {
        sim.step(dt, c);
        this.collide();
      }
    }

    for (const r of this.rivals) {
      if (!this.race?.started) continue;
      r.pilot.drive(r.sim.state, w.ground, r.input);
      r.input.assist = 0.9;
      r.sim.step(dt, r.input);
      const o = r.sim.state;
      r.down = o.mode === 'crash' ? r.down + dt : 0;
      if (r.down > 3.5) {
        const p = this.race.path.at(this.race.path.project(o.com.x, o.com.z).s, this.at);
        r.sim.reset(p.x, p.z, Math.atan2(p.dx, -p.dz), 3);
      }
    }
    if (this.traffic) {
      const hit = this.traffic.update(dt, s);
      if (hit >= 0 && s.mode === 'ski' && s.speed > 2.5) this.ranInto(this.traffic.states[hit]);
    }
    if (this.race) {
      this.race.update(dt);
      this.gateContact();
      if ((this.race.phase === 'finished' || this.race.phase === 'dsq') && this.phase === 'play') {
        this.finishDelay += dt;
        if (this.finishDelay > 2.2) {
          this.phase = 'results';
          this.ui.showResults(this.race.results(), this.race.setup.course);
        }
      }
    }
    if (this.school && !this.ride) {
      const was = this.school.done;
      if (this.school.update(s, c, dt)) this.audio.play('finish');
      if (this.school.done && !was) {
        this.phase = 'results';
        this.ui.showLessonDone(this.school.view.index, this.school.stars);
      }
    }
    if (s.mode === 'crash') {
      if (this.crashTime === 0) this.audio.play('crash');
      this.crashTime += dt;
    } else this.crashTime = 0;

    if (!this.ride && s.mode !== 'idle') {
      const h = this.hud;
      const d = Math.hypot(s.com.x - this.prev.x, s.com.y - this.prev.y, s.com.z - this.prev.z);
      if (d < 20) {
        if (s.speed > 0.5) h.runTime += dt;
        h.runDistance += d;
        h.runDrop += Math.max(0, this.prev.y - s.com.y);
        h.topSpeed = Math.max(h.topSpeed, s.speed);
      }
      this.prev.x = s.com.x;
      this.prev.y = s.com.y;
      this.prev.z = s.com.z;
    }
  }

  private ranInto(o: SkierState): void {
    const s = this.sim!.state;
    const dx = s.com.x - o.com.x;
    const dz = s.com.z - o.com.z;
    const d = Math.hypot(dx, dz) || 1;
    this.sim!.crash('collision', { nx: dx / d, nz: dz / d, depth: 0.2, vx: o.vel.x, vz: o.vel.z });
  }

  private collide(): void {
    const sim = this.sim!;
    const s = sim.state;
    if (s.mode !== 'ski' && s.mode !== 'air' && s.mode !== 'crash') return;
    const ground = this.world!.ground.height(s.com.x, s.com.z);
    const hit = this.world!.obstacles.query(s.com.x, s.com.z, 0.28);
    if (!hit) return;
    if (hit.kind === 'building' && s.com.y - ground > 9) return;
    if (s.mode === 'crash') {
      sim.ragdoll.meet(s, hit.kind, hit);
      return;
    }
    const into = -(s.vel.x * hit.nx + s.vel.z * hit.nz);
    if (into > 3) sim.crash(hit.kind, hit);
    else {
      const k = 9000 * hit.depth + Math.max(0, into) * 900;
      sim.applyForce(hit.nx * k, 0, hit.nz * k);
    }
  }

  private gateContact(): void {
    const r = this.race;
    const c = this.course;
    if (!r?.started || !c) return;
    const test = (s: SkierState, player: boolean) => {
      if (s.mode === 'crash') return;
      const at = r.path.project(s.com.x, s.com.z).s;
      for (const g of c.gates) {
        if (g.at < at - 12 || g.at > at + 12) continue;
        for (const pole of [g.inner, g.outer]) {
          const d = Math.hypot(s.com.x - pole.x, s.com.z - pole.z);
          if (d > 0.5) continue;
          const k = g.index * 2 + (pole === g.outer ? 1 : 0);
          if (this.time - (this.poleHit.get(k) ?? -9) < 0.6) continue;
          this.poleHit.set(k, this.time);
          this.world!.props.hitGate(g.index, Math.min(1, s.speed / 20));
          if (player) this.audio.play('gate');
        }
      }
    };
    test(this.sim!.state, true);
    for (const o of this.rivals) test(o.sim.state, false);
  }

  private readonly groundAt = (x: number, z: number) => this.world!.ground.height(x, z);
  private readonly poleHit = new Map<number, number>();
  private readonly at = { x: 0, z: 0, dx: 0, dz: 1 };

  private raceEvent(e: string, _detail?: number): void {
    if (e === 'beep' || e === 'start' || e === 'finish') this.audio.play(e);
    else if (e === 'miss' || e === 'dsq') this.audio.play('miss');
  }

  /* ---------------------------------------------------------------- lifts */

  private rideStep(dt: number): void {
    const ride = this.ride!;
    const s = this.sim!.state;
    ride.update(dt);
    this.avatar!.setLift(ride.matrix, ride.lift.type, ride.phase);
    this.tmp.setFromMatrixPosition(ride.matrix);
    const jump = Math.hypot(this.tmp.x - s.com.x, this.tmp.z - s.com.z) > 4;
    s.mode = 'lift';
    s.com.x = ride.seated ? this.tmp.x : ride.com.x;
    s.com.y = ride.seated ? this.tmp.y + 0.35 : ride.com.y;
    s.com.z = ride.seated ? this.tmp.z : ride.com.z;
    s.vel.x = ride.velocity.x;
    s.vel.y = ride.velocity.y;
    s.vel.z = ride.velocity.z;
    s.speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    const m = ride.matrix.elements;
    s.heading = Math.atan2(-m[8], m[10]);
    if (!ride.done) return;
    this.ride = null;
    this.avatar!.setLift(null);
    const e = ride.exit;
    this.sim!.reset(e.x, e.z, e.heading, Math.max(2, s.speed));
    if (jump) this.rig.snap(this.sim!.state);
    this.resetRun();
  }

  private interact(): void {
    const w = this.world;
    const s = this.sim?.state;
    if (!w || !s || this.phase !== 'play') return;
    if (this.ride) {
      this.ride.skip();
      return;
    }
    if (this.mode === 'race') return;
    const near = w.lifts.nearest(s.com.x, s.com.z);
    if (!near || s.speed > 6) return;
    this.ride = w.lifts.board(near.index, s.com);
  }

  /* ----------------------------------------------------------------- view */

  private tracks(): void {
    const s = this.sim!.state;
    const r = this.renderer;
    const leave = (id: number, st: SkierState, spray: boolean) => {
      if (st.mode === 'crash' && spray) this.plough(id, st);
      if (st.mode !== 'ski') return;
      for (let k = 0; k < 2; k++) {
        const ski = st.skis[k];
        r.addTrack(id * 2 + k, ski);
        if (spray && ski.contact) r.addSpray(ski, st.vel);
      }
    };
    if (this.phase !== 'title' && !this.ride) leave(0, s, true);
    const cam = r.camera.position;
    this.rivals.forEach((o, i) => leave(1 + i, o.sim.state, true));
    this.traffic?.states.forEach((o, i) => {
      const d = Math.hypot(o.com.x - cam.x, o.com.z - cam.z);
      if (d < 160) leave(20 + i, o, d < 70);
    });
  }

  /** Snow thrown up by the parts of a sliding body that touch the ground, as from a ski set across the direction of travel. */
  private plough(id: number, s: SkierState): void {
    if (s.speed < 1.5) return;
    const g = this.world!.ground;
    const q = (this.ploughs[id] ??= {
      pos: { x: 0, y: 0, z: 0 }, fwd: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, right: { x: 0, y: 0, z: 0 },
      edge: 0, load: 0, slip: 0, flex: 0, contact: true, segments: new Float32Array(8 * SEG_STRIDE),
    });
    const v = 1 / s.speed, n = g.surface(s.com.x, s.com.z, this.slope), groomed = g.snow(s.com.x, s.com.z, this.snowAt).groomed;
    q.right.x = s.vel.x * v;
    q.right.y = s.vel.y * v;
    q.right.z = s.vel.z * v;
    q.up.x = n.nx;
    q.up.y = n.ny;
    q.up.z = n.nz;
    q.fwd.x = n.ny * q.right.z - n.nz * q.right.y;
    q.fwd.y = n.nz * q.right.x - n.nx * q.right.z;
    q.fwd.z = n.nx * q.right.y - n.ny * q.right.x;
    q.segments.fill(0);
    let k = 0;
    for (let i = 0; i < 45 && k < 8; i += 3) {
      const x = s.ragdoll[i], y = s.ragdoll[i + 1], z = s.ragdoll[i + 2], h = g.height(x, z);
      if (y - h > 0.17) continue;
      const o = k++ * SEG_STRIDE;
      q.segments[o] = x;
      q.segments[o + 1] = h;
      q.segments[o + 2] = z;
      q.segments[o + 3] = 0.012;
      q.segments[o + 5] = s.speed;
      q.segments[o + 6] = groomed;
    }
    /* Little enough that the body stays visible from behind. */
    for (let i = 0; i < k; i++) q.segments[i * SEG_STRIDE + 4] = (14 + 36 * groomed) / k;
    if (k > 0) this.renderer.addSpray(q, s.vel);
  }
  private readonly ploughs: SkiState[] = [];
  private readonly slope: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private readonly snowAt: SnowSample = { groomed: 1, loose: 0, density: 380, hardness: 4e7, shear: 9e4, mu: 0.035 };

  private view(dt: number, step: number): void {
    const w = this.world!;
    const s = this.sim!.state;
    const cam = this.renderer.camera;
    const av = this.avatar!;
    av.object.visible = this.phase !== 'title' && this.rig.mode !== 'first';
    if (step > 0) {
      // Poles of a lying skier need the real snow; the plane through the skis is of no use then.
      av.solver.ground = s.mode === 'crash' ? this.groundAt : null;
      av.update(s, step, this.control.pose);
      for (const r of this.rivals) r.avatar.update(r.sim.state, step);
      this.crowd!.update(this.traffic?.states ?? [], step, cam);
    }
    if (this.phase === 'title') {
      this.titleCamera(cam, w);
      return;
    }
    if (!this.drag) {
      const k = Math.exp(-dt * 1.6);
      if (s.speed > 1.5 && !this.ride) {
        this.rig.orbitYaw *= k;
        this.rig.orbitPitch *= k;
      }
    }
    const h = this.head.set(s.com.x, s.com.y + 0.62 - 0.35 * (s.flexion[0] + s.flexion[1]) * 0.5, s.com.z);
    if (dt > 0) this.rig.update(s, w.ground, dt, h);
  }

  private titleCamera(cam: THREE.PerspectiveCamera, w: World): void {
    const p = w.resort.meta.spawns[0];
    const a = this.time * 0.025;
    const r = 26;
    const heading = p.heading + 0.35 * Math.sin(a * 3);
    const x = p.x - Math.sin(heading) * r;
    const z = p.z + Math.cos(heading) * r;
    const y = Math.max(w.terrain.height(x, z) + 3.2, w.terrain.height(p.x, p.z) + 7);
    cam.position.set(x, y, z);
    cam.up.set(0, 1, 0);
    cam.lookAt(p.x + Math.sin(heading) * 60, w.terrain.height(p.x, p.z) - 2, p.z - Math.cos(heading) * 60);
    if (cam.fov !== 48) {
      cam.fov = 48;
      cam.updateProjectionMatrix();
    }
  }

  private updateHud(dt: number): void {
    const w = this.world!;
    const h = this.hud;
    const s = this.sim!.state;
    h.state = s;
    h.altitude = w.resort.meta.baseAltitude + s.com.y;
    w.ground.surface(s.com.x, s.com.z, this.n);
    h.slopeDeg = (Math.acos(Math.min(1, this.n.ny)) * 180) / Math.PI;
    this.pisteTimer -= dt;
    if (this.pisteTimer <= 0) {
      this.pisteTimer = 0.4;
      h.piste = this.findPiste(s.com.x, s.com.z);
      const near = !this.ride && this.mode !== 'race' && s.speed < 6 ? w.lifts.nearest(s.com.x, s.com.z) : null;
      h.prompt = this.ride
        ? null
        : near
          ? `[E] ${this.ui.t('act_use')}: ${w.resort.meta.lifts[near.index].name || this.ui.t('lift_' + w.resort.meta.lifts[near.index].type)}`
          : null;
    }
    h.race = this.race?.view ?? null;
    h.lesson = this.school?.view ?? null;
    if (this.ride) {
      h.lift ??= { name: '', progress: 0, remaining: 0 };
      h.lift.name = this.ride.lift.name;
      h.lift.progress = this.ride.progress;
      h.lift.remaining = this.ride.remaining;
    } else h.lift = null;
    h.tracker = this.ui.settings.control === 'camera' ? this.trackerView : null;
    h.fps = this.renderer.stats.fps;
    let n = 0;
    const put = (o: SkierState) => {
      if (n >= 80) return;
      h.others[n * 2] = o.com.x;
      h.others[n * 2 + 1] = o.com.z;
      n++;
    };
    this.traffic?.states.forEach(put);
    this.rivals.forEach((r) => put(r.sim.state));
    h.othersCount = n;
    this.ui.updateHud(h);
  }

  private findPiste(x: number, z: number): HudData['piste'] {
    const w = this.world!;
    if (w.terrain.pisteDistance(x, z) < -4) return null;
    let best: HudData['piste'] = null;
    let bd = Infinity;
    for (const p of w.resort.meta.pistes) {
      const l = p.line;
      for (let i = 0; i < l.length; i += 2) {
        const d = (l[i] - x) ** 2 + (l[i + 1] - z) ** 2;
        if (d < bd && d < (p.width * 0.5 + 14) ** 2) {
          bd = d;
          best = { name: p.name, ref: p.ref ?? '', difficulty: p.difficulty };
        }
      }
    }
    return best;
  }

  private updateTracker(): void {
    const v = this.trackerView;
    const t = this.tracker;
    v.status = t.status;
    v.message = t.error;
    v.latencyMs = t.latencyMs;
    v.video = t.status === 'off' ? null : t.video;
    v.landmarks = t.landmarks;
    v.pose = t.pose;
    if (t.status !== 'off') this.ui.updateTracker(v);
  }

  /** Dynamic resolution: gives up pixels before it gives up frames, and remembers what the GPU could not hold. */
  private adapt(ms: number): void {
    if (ms > 250) return;
    this.frameAvg += (ms - this.frameAvg) * 0.05;
    const slow = this.frameAvg > 18.5;
    this.slowFor = slow ? this.slowFor + ms : 0;
    this.fastFor = !slow && this.frameAvg < 17.5 ? this.fastFor + ms : 0;
    if (this.slowFor > 900 && this.resScale > 0.55) {
      this.scaleCeiling = this.resScale - 0.02;
      this.resScale = Math.max(0.55, this.resScale - 0.1);
      this.slowFor = 0;
      this.resize();
    } else if (this.fastFor > 9000 && this.resScale + 0.05 <= this.scaleCeiling) {
      this.resScale += 0.05;
      this.fastFor = 0;
      this.resize();
    }
  }

  private resize(): void {
    const dpr = Math.min(devicePixelRatio, 2) * this.ui.settings.resolution * this.resScale;
    this.renderer.resize(this.canvas.clientWidth || innerWidth, this.canvas.clientHeight || innerHeight, dpr);
  }

  /* -------------------------------------------------------------- actions */

  private action(a: Action): void {
    if (this.phase === 'title' || this.phase === 'loading' || this.ui.menuOpen) return;
    switch (a) {
      case 'pause':
        if (this.phase === 'play') this.pause();
        return;
      case 'map':
        if (this.phase === 'play') this.ui.toggleMap();
        return;
      case 'camera': {
        if (this.phase !== 'play') return;
        this.rig.mode = CAMERAS[(CAMERAS.indexOf(this.rig.mode) + 1) % CAMERAS.length];
        return;
      }
      case 'interact':
        return this.interact();
      case 'restart':
        if (this.request && (this.phase === 'play' || this.phase === 'results')) this.begin(this.request);
        return;
      case 'telemetry':
        this.ui.change({ telemetry: !this.ui.settings.telemetry });
        return;
    }
  }

  private pause(): void {
    this.phase = 'paused';
    this.input.clear();
    this.audio.suspend();
    this.ui.showPause();
  }

  private resume(): void {
    this.phase = 'play';
    void this.audio.resume();
    this.ui.hidePause();
    this.last = performance.now();
  }

  private applySettings(s: Settings): void {
    this.audio.setVolume(s.volume);
    this.rig.mode = s.camera;
    this.rig.shake = !s.reducedMotion;
    this.renderer.setQuality(s.quality);
    this.scaleCeiling = 1;
    this.resScale = 1;
    this.resize();
  }

  private handlers(): UIHandlers {
    return {
      onStart: (r) => void this.start(r),
      onPause: () => this.pause(),
      onResume: () => this.resume(),
      onRestart: () => this.request && this.begin(this.request),
      onQuit: () => {
        void this.audio.resume();
        this.showTitle();
      },
      onSettings: (s) => this.applySettings(s),
      onTrackerStart: () => this.tracker.start(),
      onTrackerStop: () => this.tracker.stop(),
      onCalibrate: () => this.tracker.calibrate(),
      onTeleport: (x, z) => this.teleport(x, z),
      onSkipLift: () => this.ride?.skip(),
      onSound: (n) => {
        void this.audio.resume().then(() => this.audio.play(n));
      },
    };
  }

  private teleport(x: number, z: number): void {
    const w = this.world;
    if (!w || !this.sim || this.mode !== 'free') return;
    this.ride = null;
    this.avatar?.setLift(null);
    w.terrain.surface(x, z, this.n);
    this.sim.reset(x, z, Math.atan2(this.n.nx, -this.n.nz));
    this.rig.snap(this.sim.state);
    this.resetRun();
    if (this.ui.mapOpen) this.ui.toggleMap();
  }

  private bindPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'play') return;
      this.drag = { x: e.clientX, y: e.clientY };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.rig.orbitYaw += (e.clientX - this.drag.x) * 0.005;
      this.rig.orbitPitch = Math.max(-0.9, Math.min(0.7, this.rig.orbitPitch - (e.clientY - this.drag.y) * 0.004));
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    });
    const end = () => {
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  get raceView(): RaceView | null {
    return this.race?.view ?? null;
  }
}
