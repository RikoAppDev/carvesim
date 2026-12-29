import * as THREE from 'three';
import { AudioEngine } from '../audio';
import { Crowd, PATROL_OUTFIT, PLAYER_OUTFIT, SkierAvatar } from '../character';
import { fetchJson, files, RESORTS } from '../core/files';
import { pause, sliced } from '../core/slices';
import { SEG_STRIDE, type Environment, type LiftType, type Resort, type ResortId, type ResortMeta, type SkierState, type SkiState, type SnowSample, type SurfaceSample, type V3 } from '../core/types';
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
import { stationZones } from '../lifts/layout';
import { LiftSystem, type LiftCue, type LiftRide, type LiftSay } from '../lifts';
import { newPose } from '../lifts/loop';
import { BodyTracker } from '../motion';
import { byHand, walkByBody } from '../motion/walk';
import { neutralInput, Pilot, raceParams, SkierSim } from '../physics';
import { Props } from '../props';
import { cleared } from '../props/aisle';
import { castShadows, WorldRenderer } from '../render';
import { sunDirection } from '../render/atmosphere';
import { firstLevel, Pace } from '../render/power';
import { formatTime, GameUI, LESSONS } from '../ui';
import { StayAwake } from '../ui/awake';
import { touchOnly } from '../ui/device';
import { LostCard, Readout } from '../ui/lost';
import { liftTargets } from '../ui/map';
import { TouchLayer } from '../ui/touch';
import { loadResort, resortPath } from '../world/load';
import { Terrain } from '../world/terrain';
import { CameraRig, NEAR } from './camera';
import { Contact, encounter, type Site } from './contact';
import { newSight } from './eyes';
import { Path, setCourse, type CourseSetup } from './gates';
import { Haul, RANK, weightOf } from './haul';
import { Input, type Action } from './input';
import { padPrompt } from './pad';
import { felled, Ground } from './ground';
import { meetLift } from './liftside';
import { Impacts } from './impacts';
import { Look, type Rule } from './look';
import { Obstacles, stems } from './obstacles';
import { Occluders } from './occluders';
import { GateOpponents } from './opponents';
import { handPrompt, type Offer } from './offer';
import { OnFoot } from './onfoot';
import { Patrol } from './patrol';
import { Race, startOf } from './race';
import { findSlope, School } from './school';
import { besideLifts, Escort } from './escort';
import { overShoulder } from './shoulder';
import { findFreeride, spawnNear, standingRoom, startAt, type Site as Ways, type Start } from './spawns';
import { Stage, type Playing, type Question } from './stage';
import { allMoves, newScene, setOff, touchPrompt, type TouchMove } from './touch';
import { finishLane, keepRoom, stopBehind, Traffic } from './traffic';

type Phase = 'title' | 'loading' | 'stage' | 'play' | 'paused' | 'results';

interface World {
  resort: Resort;
  terrain: Terrain;
  /** Terrain plus the levelled snow at lift stations: what skiers and cameras touch. */
  ground: Ground;
  obstacles: Obstacles;
  /** What can stand between the camera and the skier. */
  occluders: Occluders;
  lifts: LiftSystem;
  props: Props;
  /** What bodies can touch. */
  site: Site;
}

/** Seconds of the way ahead in which another piste counts as near. */
const AHEAD = 4;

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
  language: 'en',
  quality: 'high',
  resolution: 1,
  volume: 0.8,
  assist: 0.7,
  control: 'keys',
  cameraPicture: 'video',
  camera: 'chase',
  units: 'metric',
  telemetry: false,
  rules: true,
  lifts: 'hand',
  steer: 'right',
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
};

/** Not every visitor lets a page store something. */
const storage = (): Storage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

const CAMERAS: CameraMode[] = ['chase', 'first', 'drone', 'side'];

/** Lift cues which in front of the camera ask for a movement instead of a key, and the text that does. */
const CAMERA_CUE: Partial<Record<LiftCue, string>> = {
  queue: 'wait',
  fast: 'wait',
  gate: 'wait',
  ready: 'ready',
  now: 'now',
  letgo: 'letgo',
  drag: 'drag',
  belt: 'belt',
  doors: 'doors',
};
const NOBODY: readonly SkierState[] = [];
/** Remembers that somebody has turned the view on this device, or has been told how. */
const LOOKED = 'skier.look.v1';
/** Seconds of standing before the hint how to look around, and for which it stays. */
const HINT_AFTER = 2.5;
const HINT_FOR = 8;
/** Turn of the view after which nobody has to be told any more, rad. */
const ENOUGH = 0.2;
/** Seconds before a carrier picks the player up at which the view goes to it. */
const COMES = 3.5;
/** On a chair the view comes from the outer side, past the back of the chair, rad. */
const BESIDE = -0.95;
/** From the eyes nobody looks further round than this. */
const NECK = 2.6;

export class Game {
  readonly renderer: WorldRenderer;
  readonly ui: GameUI;
  readonly audio = new AudioEngine();
  readonly tracker = new BodyTracker();
  readonly rig: CameraRig;
  /** The view as the player turns it. */
  readonly look = new Look();
  sim: SkierSim | null = null;
  world: World | null = null;
  phase: Phase = 'loading';
  mode: GameMode = 'free';
  race: Race | null = null;
  school: School | null = null;

  /** Leads whoever plays in front of the camera; off with every other control. */
  readonly stage: Stage;
  private offer: Offer = '';
  private readonly playing: Playing = { speed: 0, wild: false, prompt: false, waits: false };
  private readonly input: Input;
  private readonly control = neutralInput();
  private readonly metas = new Map<ResortId, UIResorts>();
  private readonly described = new Map<ResortId, Promise<ResortMeta>>();
  /** The resort on its way, and the end of the last work on the world. */
  private coming: { haul: Haul; done: Promise<boolean> } | null = null;
  private working: Promise<unknown> = Promise.resolve();
  private busy = false;
  /** Settings were changed while the renderer could not take them. */
  private late = false;
  /** Bytes have arrived since the last picture, or the line has failed. */
  private news = false;
  /** Pictures of the living title still to be drawn before it shows. */
  private unveil = 0;
  private avatar: SkierAvatar | null = null;
  private crowd: Crowd | null = null;
  /** Cuts of the camera that the exposure knows of. */
  private cuts = 0;
  /** Shoulder over which the player looks for the chair, 0 while not looking. */
  private side: 1 | -1 | 0 = 0;
  private traffic: Traffic | null = null;
  private me: Contact | null = null;
  private readonly impacts: Impacts;
  private patrol: Patrol | null = null;
  /** Without a pilot they belong to the field of a slalom or giant slalom. */
  private rivals: { sim: SkierSim; contact: Contact; pilot: Pilot | null; input: ReturnType<typeof neutralInput>; avatar: SkierAvatar; down: number; start: number }[] = [];
  private field: GateOpponents | null = null;
  private course: CourseSetup | null = null;
  private ride: LiftRide | null = null;
  /** Lift whose queue the player has just left; he joins it again only after he has moved away. */
  private passed = -1;
  /** After getting off: seconds for which the key that did it does not push yet, and for which the view turns to the way on. */
  private letGo = 0;
  private showWay = 0;
  private way = 0;
  private crouch = 0;
  private steered = 0;
  private readonly seen: SkierState[] = [];
  private foot: OnFoot | null = null;
  /** At a start the skier stands still until the player does something. */
  private held = false;
  private escort: Escort | null = null;
  /** Freeride line that the small map shows. */
  private line: number[] = [];
  private env: Environment = DEFAULT_ENV;
  private request: StartRequest | null = null;
  private last = 0;
  private time = 0;
  private finishDelay = 0;
  private crashTime = 0;
  private liftBump = 0;
  private toldLocked = false;
  private toldWalk = false;
  private control0: Settings['control'] = 'keys';
  private readonly around: (readonly SkierState[])[] = [NOBODY, NOBODY];
  private pace: Pace;
  /** Level and resolution to which `pace` belongs. */
  private paced = '';
  /** The canvas has to change its size before the next picture. */
  private refit = false;
  private readonly lost: LostCard;
  private readonly readout: Readout | null;
  private losses = 0;
  /** Counts the losses and returns of the graphics card, to tell the latest one. */
  private turn = 0;
  private readonly sight = newSight();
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
  private readonly touch: TouchLayer;
  private readonly scene = newScene();
  private readonly looked = { x: 0, y: 0 };
  private readonly rule: Rule = { stay: false, lead: 0 };
  /** Moment of a ride that asks for attention, counted up, and whether the player did something on the lift. */
  private moment = 0;
  private acting = false;
  /** Seconds for which the hint how to look around is still to be shown, and the hint while it is there. */
  private untold = storage()?.getItem(LOOKED) ? 0 : HINT_FOR;
  private tip: string | null = null;
  private rest = 0;
  private readonly awake = new StayAwake();
  /** What a button asks for in the queue, and for how many seconds. */
  private wish: 'fast' | 'leave' | null = null;
  private wishFor = 0;
  /** Way ahead of a player who waits at a start, for fingers only. */
  private ahead: number | null = null;
  /** Lift whose queue is near. */
  private stationType: LiftType | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    uiRoot: HTMLElement,
  ) {
    this.ui = new GameUI(uiRoot, this.handlers(), { ...DEFAULT_SETTINGS, quality: firstLevel(touchOnly(), DEFAULT_SETTINGS.quality, storage()) });
    this.renderer = new WorldRenderer(canvas, this.ui.settings.quality);
    this.pace = new Pace(this.renderer.lean);
    const front = (uiRoot.firstElementChild as HTMLElement | null) ?? uiRoot;
    this.lost = new LostCard(front);
    this.readout = new URLSearchParams(location.search).has('debug') ? new Readout(front) : null;
    this.rig = new CameraRig(this.renderer.camera);
    this.impacts = new Impacts(this.renderer, this.audio, true);
    this.input = new Input((a) => this.action(a));
    this.touch = new TouchLayer(canvas, this.input.touch, {
      live: () => this.phase === 'play' && !this.ui.menuOpen,
      act: (m) => this.move(m),
      pause: () => this.action('pause'),
      used: (on) => {
        this.input.usingTouch = on;
        if (on) this.input.usingGamepad = false;
        this.rig.small = on;
        this.ui.touchUsed(on);
      },
      hint: (s) => this.ui.teach(s),
    });
    this.ui.host(this.touch);
    this.tracker.onLost = () => {
      if (!this.stage.playing && !this.stage.busy) this.ui.toast(this.ui.t('tr_err_lost'), 'bad');
    };
    this.stage = new Stage(
      this.tracker,
      {
        freeze: () => {
          if (this.phase !== 'loading') this.phase = 'stage';
          this.input.clear();
          this.audio.suspend();
        },
        run: () => {
          this.phase = 'play';
          this.pace.start(performance.now());
          void this.audio.resume();
        },
        loaded: () => (this.phase === 'stage' ? 1 : Math.min(0.99, this.coming?.haul.view().share ?? 0.99)),
        counts: () => this.race?.phase === 'countdown',
        pause: () => this.pause(),
        act: () => this.action(this.ride || this.offer === '' ? 'interact' : this.offer),
        answer: (q, side) => this.answer(q, side),
        play: (n) => void this.audio.unlock().then(() => this.audio.play(n)),
      },
      this.ui.stageMemory,
      (m) => this.ui.keepStage(m),
    );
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
      course: null,
      lesson: null,
      lift: null,
      prompt: null,
      urgent: false,
      junction: false,
      guide: null,
      tracker: null,
      fps: 0,
      others: new Float32Array(160),
      othersCount: 0,
    };
    addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === 'play') this.pause();
    });
    /* On a phone a call, a notification or the way to another app takes the glass away from the game. */
    const away = () => {
      this.input.clear();
      if (this.phase === 'play' && this.input.usingTouch && touchOnly()) this.pause();
    };
    addEventListener('pagehide', away);
    addEventListener('blur', away);
    /* Turning the phone takes both hands: nobody can steer meanwhile. */
    matchMedia('(orientation: portrait)').addEventListener('change', () => {
      this.input.touch.release();
      if (this.phase === 'play' && this.input.usingTouch && !this.ride && this.sim && this.sim.state.speed > 1) this.pause();
    });
    this.bindCanvas();
    this.resize();
  }

  /** The title is there at once; on a computer the resort follows behind it. */
  boot(): void {
    files.onchange = () => (this.news = true);
    addEventListener('online', () => files.trouble && files.retry());
    this.showTitle();
    this.last = performance.now();
    requestAnimationFrame(this.frame);
    const id = this.ui.plan.resort;
    if (!id) return;
    void this.describe(id, RANK.eye);
    if (!touchOnly()) void this.bring(id).catch((e) => this.failed(e));
  }

  /** Fetches the description of a resort once. */
  private describe(id: ResortId, rank: number): Promise<ResortMeta> {
    const path = resortPath(id, 'meta.json');
    const old = this.described.get(id);
    if (old) {
      if (!this.metas.has(id)) void files.get(path, rank);
      return old;
    }
    const p = fetchJson<ResortMeta>(path, rank).then((meta) => {
      this.metas.set(id, { meta, preview: resortPath(id, 'preview.webp') });
      files.drop([path]);
      this.ui.setResorts(RESORTS.flatMap((r) => this.metas.get(r.id) ?? []));
      return meta;
    });
    this.described.set(id, p);
    return p;
  }

  private browse(id: ResortId): void {
    if (files.trouble && RESORTS.some((r) => !this.metas.has(r.id))) files.retry();
    void this.describe(id, RANK.eye + 1);
    for (const r of RESORTS) void this.describe(r.id, RANK.eye);
  }

  /* ---------------------------------------------------------------- world */

  /** Downloads and builds a resort. False when the player has chosen another one meanwhile. */
  private bring(id: ResortId): Promise<boolean> {
    if (files.trouble) files.retry();
    if (this.coming?.haul.id === id) return this.coming.done;
    const old = this.coming?.haul;
    if (this.world?.resort.meta.id === id) {
      this.coming = null;
      if (old) files.rest(old.paths);
      this.report();
      return Promise.resolve(true);
    }
    const haul = new Haul(id, RESORTS.find((r) => r.id === id)?.name ?? id, this.crowd !== null);
    if (old) files.rest(old.paths.filter((p) => !haul.paths.includes(p)));
    const c = { haul, done: Promise.resolve(false) };
    this.coming = c;
    c.done = this.carry(c);
    this.report();
    return c.done;
  }

  private async carry(c: { haul: Haul }): Promise<boolean> {
    const { haul } = c;
    const wanted = () => this.coming === c;
    try {
      const shared = haul.shared.map((p) => files.get(p, RANK.run));
      const arrived = this.describe(haul.id, RANK.eye).then((meta) => loadResort(meta, RANK.run));
      const [resort] = await Promise.all([arrived, SkierAvatar.load(), ...shared]);
      const built = await this.alone(async () => {
        if (!wanted()) return false;
        this.step(haul, 0.3);
        await this.build(resort, haul);
        return true;
      });
      if (!built) return false;
      files.drop(haul.paths);
      if (!wanted()) return false;
      this.coming = null;
      this.report();
      if (this.phase === 'title') this.titleScene();
      if (!touchOnly()) for (const r of RESORTS) void this.describe(r.id, RANK.later);
      return true;
    } catch (e) {
      files.drop(haul.paths);
      if (!wanted()) return false;
      this.coming = null;
      this.report();
      throw e;
    }
  }

  /** Building a resort and filling a new context both pause in between, and neither may see the other half done. */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const p = this.working.then(work);
    this.working = p.catch(() => undefined);
    return p;
  }

  private step(haul: Haul, built: number): void {
    haul.built = built;
    this.report();
  }

  /** Tells the player how far the download is. */
  private report(): void {
    this.news = false;
    this.ui.setLoad(this.coming?.haul.view() ?? null, files.trouble);
  }

  private async build(resort: Resort, haul: Haul): Promise<void> {
    const { env } = this;
    this.busy = true;
    try {
      this.ui.backdrop(true, true);
      this.clearSession();
      this.sim = null;
      this.world?.lifts.dispose();
      this.world?.props.dispose();
      this.world = null;
      await pause();
      this.audio.prepare();
      await pause();
      const terrain = new Terrain(resort, env.snow);
      const opts = { patch: (m: THREE.Material) => this.renderer.patchMaterial(m), quality: this.ui.settings.quality, later: true };
      await pause();
      const lifts = new LiftSystem(this.renderer.scene, resort, terrain, opts);
      await sliced(lifts.raising);
      const ground = new Ground(terrain, lifts);
      await pause();
      resort.rasters.trees = felled(resort.rasters.trees, ground, lifts.envelope, resort.meta.baseAltitude);
      resort.meta.buildings = cleared(resort.meta.buildings, (x, z) => ground.height(x, z), lifts.envelope, stationZones(resort));
      await this.renderer.setResort(resort, terrain, lifts.banks);
      this.renderer.setEnvironment(env);
      this.step(haul, 0.7);
      const props = new Props(this.renderer.scene, resort, terrain, ground, { ...opts, envelope: lifts.envelope });
      await sliced(props.raising);
      lifts.planExits(props.solids, props.markers.circles());
      lifts.say = (key) => this.liftSays(key);
      await pause();
      const height = (x: number, z: number) => ground.height(x, z);
      const obstacles = new Obstacles(resort, await sliced(stems(resort, height)), lifts.solids, props.markers, props.bodies.list);
      this.renderer.setStanding(obstacles);
      this.rig.sight = (ax, az, bx, bz, y) => obstacles.sight(ax, az, bx, bz, y, height);
      const occluders = new Occluders(obstacles, lifts, height);
      this.rig.surround(occluders, height, (ax, az, bx, bz) => obstacles.branches(ax, az, bx, bz));
      if (!this.crowd) {
        await pause();
        this.dress(false);
        await pause();
        this.crowd = new Crowd(this.renderer.scene, 140);
      }
      await Promise.all([lifts.ready, props.ready, pause()]);
      if (!this.renderer.down) await this.renderer.prepare();
      this.world = { resort, terrain, ground, obstacles, occluders, lifts, props, site: { obstacles, markers: props.markers, height } };
      this.setConditions(this.env);
    } finally {
      this.busy = false;
      if (this.late) this.applySettings(this.ui.settings);
    }
    this.step(haul, 1);
  }

  private setConditions(env: Environment): void {
    this.env = env;
    const w = this.world;
    if (!w) return;
    w.terrain.conditions = env.snow;
    this.renderer.setEnvironment(env);
    this.lamps();
  }

  /** Puts the player into a race suit with a bib or into free-skiing clothes. */
  private dress(race: boolean, guards = false): void {
    if (this.avatar?.race === race && this.avatar.guards === guards) return;
    if (this.avatar) {
      this.renderer.scene.remove(this.avatar.object);
      this.avatar.dispose();
    }
    this.avatar = new SkierAvatar({ outfit: PLAYER_OUTFIT, seed: 1, race, guards });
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
    this.patrol?.close();
    this.patrol = null;
    this.traffic = null;
    this.race = null;
    this.school = null;
    this.course = null;
    this.ride = null;
    this.foot?.cancel();
    this.foot = null;
    this.held = false;
    this.line = [];
    this.avatar?.setLift(null);
    for (const r of this.rivals) {
      this.renderer.scene.remove(r.avatar.object);
      r.avatar.dispose();
    }
    this.rivals = [];
    this.field = null;
    if (this.world) {
      this.world.props.showCourse(null);
      this.world.props.reset();
      this.world.obstacles.setCourse([], []);
    }
    this.impacts.blow = null;
    this.finishDelay = 0;
    this.crashTime = 0;
  }

  private showTitle(): void {
    this.phase = 'title';
    this.stage.close();
    this.ui.showTitle();
    if (this.world && !this.busy) this.titleScene();
    else this.ui.backdrop(true, true);
    this.report();
  }

  /** The living scene behind the title. */
  private titleScene(): void {
    const w = this.world;
    if (!w) return;
    this.clearSession();
    const spawn = w.resort.meta.spawns[0];
    this.sim = new SkierSim(w.ground);
    this.sim.reset(spawn.x, spawn.z, spawn.heading);
    this.me = null;
    this.traffic = new Traffic(w.resort.meta, w.ground, w.obstacles, 14);
    w.lifts.setDemand(14, this.env.hour);
    this.unveil = 2;
  }

  /** A resort could be downloaded but not used. */
  private failed(e: unknown): void {
    console.error(e);
    this.ui.toast(this.ui.t('load_broken'), 'bad');
  }

  private async start(req: StartRequest): Promise<void> {
    void this.audio.resume();
    this.request = req;
    this.phase = 'loading';
    if (this.byBody) this.stage.enter();
    try {
      this.env = req.env;
      if (!(await this.bring(req.resort)) || this.request !== req) return;
    } catch (e) {
      if (this.request !== req) return;
      this.showTitle();
      this.failed(e);
      return;
    }
    this.setConditions(req.env);
    this.ui.backdrop(false, true);
    this.begin(req);
  }

  private begin(req: StartRequest): void {
    const w = this.world;
    if (!w) return;
    this.clearSession();
    this.mode = req.mode;
    const meta = w.resort.meta;
    const event = req.mode === 'race' ? (meta.courses.find((c) => c.id === req.course) ?? meta.courses[0]) : null;
    this.dress(!!event, event?.discipline === 'SL');
    this.sim = new SkierSim(w.ground, { params: req.mode === 'race' ? raceParams(req.ski) : { ski: req.ski } });
    let x = 0;
    let z = 0;
    let heading = 0;
    let start: Start | null = null;

    if (req.mode === 'race') {
      const course = event!;
      this.course = setCourse({ ...course, line: this.belowStations(course.line) }, w.terrain);
      w.props.showCourse(this.course, (a, b, r) => !!w.obstacles.query(a, b, r));
      w.obstacles.setCourse(w.props.courseBodies.list, w.props.nets);
      ({ x, z, heading } = this.course.start);
      this.race = new Race(this.course, (e, d) => this.raceEvent(e, d), `skier.best.${meta.id}.${course.id}`);
      this.race.add(this.ui.t('you'), this.sim.state, true);
      const field = Math.min(req.opponents, RACERS.length);
      if (course.discipline === 'DH' || course.discipline === 'SG') for (let i = 0; i < field; i++) this.addRival(i, field, x, z, heading);
      else if (field > 0) {
        this.field = new GateOpponents(this.course, meta, w.ground, w.obstacles, w.props.markers, field, Math.floor(Math.random() * 1e4), (s) => this.race?.retire(s));
        this.field.list.forEach((o, i) => this.enter(i, o.sim, o.agent.contact, null, o.start));
      }
    } else {
      if (req.mode === 'school') {
        const lesson = LESSONS[req.lesson] ?? LESSONS[0];
        this.school = new School(lesson, req.lesson, this.ui.settings.language, w.terrain, this.byBody);
        const s = findSlope(meta, w.terrain, lesson.slopeDeg);
        if (s) ({ x, z, heading } = s);
        else ({ x, z, heading } = meta.spawns.find((p) => p.kind === 'school') ?? meta.spawns[0]);
      } else {
        start = this.spawnStart(meta.spawns[req.spawn] ?? meta.spawns[0]);
      }
      if (req.traffic > 0) this.traffic = new Traffic(meta, w.ground, w.obstacles, this.others(req.traffic), w.props.markers, this.renderer.lean);
    }
    w.lifts.setDemand(req.mode === 'race' ? 0 : req.traffic, this.env.hour);
    this.sim.seen = this.avatar!.solver.shape;
    this.sim.room = (px, pz, h, from) => standingRoom(besideLifts(this.site(), w.lifts), px, pz, h, from);
    this.escort = req.mode === 'race' ? null : new Escort(() => this.site(), w.lifts);
    this.me = new Contact(this.sim, w.site, this.impacts);
    if (req.mode === 'free') this.patrol = this.watch(w, this.sim.state);
    this.hud.mode = req.mode;
    this.hud.state = this.sim.state;
    /* Racers and pupils look down the course, everybody else stands across the slope. */
    this.place(start ?? { x, z, heading, aim: heading, line: [] });
    if (req.mode !== 'race') this.foot = this.onFoot();
    this.input.clear();
    void this.audio.resume();
    this.phase = this.byBody ? 'stage' : 'play';
    this.pace.start(performance.now());
    this.ui.enterGame(req.mode);
    if (touchOnly()) this.touch.show(true);
    if (this.byBody && !this.stage.busy) this.stage.enter();
  }

  private site(): Ways {
    const w = this.world!;
    const others = this.traffic?.states ?? [];
    return {
      terrain: w.terrain,
      ground: w.ground,
      solid: (x, z, radius) => {
        const hit = w.obstacles.query(x, z, radius);
        if (hit) return hit;
        for (const o of others) {
          const dx = x - o.com.x;
          const dz = z - o.com.z;
          const reach = radius + 0.3;
          if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
          const d = Math.hypot(dx, dz) || 1e-3;
          if (d >= reach) continue;
          this.person.nx = dx / d;
          this.person.nz = dz / d;
          this.person.depth = reach - d;
          return this.person;
        }
        return null;
      },
    };
  }
  private readonly person = { nx: 0, nz: 0, depth: 0 };

  /** Where a session begins that starts at an entry of the list. */
  private spawnStart(s: ResortMeta['spawns'][number]): Start {
    const site = this.site();
    if (s.kind === 'freeride' && !s.line) {
      const f = findFreeride(site, s.x, s.z, s.heading);
      if (f) Object.assign(s, { x: f.x, z: f.z, slope: Math.round(f.slope), line: f.line });
    }
    return startAt(site, s.x, s.z, s.heading, s.line);
  }

  /** Puts the player at a place, at rest until the first key. */
  private place(p: Start): void {
    const sim = this.sim!;
    this.ride = null;
    this.avatar?.setLift(null);
    sim.state.lift = null;
    sim.reset(p.x, p.z, p.heading);
    this.me?.reset();
    this.line = p.line;
    this.held = true;
    this.rig.aim = this.ahead = p.aim;
    this.anew(sim.state);
    this.resetRun();
  }

  private onFoot(): OnFoot {
    const w = this.world!;
    const foot = new OnFoot(this.site(), w.resort.meta, this.sim!, {
      t: (k) => this.ui.t(k === 'foot_steep' && this.input.usingTouch ? 'foot_steep_touch' : k),
      toast: (text, tone) => this.ui.toast(text, tone),
      curtain: (a, text) => this.ui.curtain(a, text),
      place: (p) => this.place(p),
      ready: (aim) => {
        this.held = true;
        this.rig.aim = this.ahead = aim;
        this.showWay = 0;
        this.resetRun();
      },
    });
    foot.walker.onStep = (_k, x, _y, z, yaw, sink) => {
      this.world!.ground.snow(x, z, this.snowAt);
      this.renderer.addPrint(x, z, Math.sin(yaw), -Math.cos(yaw), Math.max(0.012, sink), this.snowAt.groomed);
      if (!foot.hidden) this.audio.play('step');
    };
    return foot;
  }

  /** The rules on the slope and what follows when they are broken. */
  private watch(w: World, player: SkierState): Patrol {
    return new Patrol({ meta: w.resort.meta, ground: w.ground, obstacles: w.obstacles, rescue: w.props.rescue }, this.traffic, player, {
      t: (k) => this.ui.t(k),
      say: (n) => this.ui.say(n),
      shout: () => this.audio.play('shout'),
      dress: (who, patrol) => this.crowd?.dress(who, patrol ? PATROL_OUTFIT : null),
      dayOver: (entries) => {
        this.phase = 'results';
        this.ui.showDayOver(entries);
        this.ask('day', this.ui.t('day_over'));
      },
      hurt: (blow) => {
        this.phase = 'paused';
        this.input.clear();
        this.audio.suspend();
        this.ui.showHurt(blow);
        this.ask('hurt', this.ui.t('hard_hit'));
      },
    });
  }

  /** The bottom station of the nearest lift that starts below the player. */
  private takeDown(): void {
    const w = this.world;
    const s = this.sim?.state;
    if (!w || !s) return;
    this.patrol?.close();
    let best = Infinity;
    let to: { x: number; z: number } | null = null;
    for (const t of liftTargets(w.resort.meta)) {
      if (t.kind !== 'lift_bottom') continue;
      const above = w.terrain.height(t.x, t.z) - s.com.y;
      const d = Math.hypot(t.x - s.com.x, t.z - s.com.z) + (above > -15 ? 1e5 : 0);
      if (d >= best) continue;
      best = d;
      to = t;
    }
    if (to) this.teleport(to.x, to.z);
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

  private addRival(i: number, field: number, x: number, z: number, heading: number): void {
    const w = this.world!;
    const c = this.course!;
    const sim = new SkierSim(w.ground, { detail: 'lite', params: raceParams(this.request!.ski) });
    // Rivals line up beside the start in two rows and leave one after the other, the fastest first.
    const side = (i % 2 === 0 ? 1 : -1) * (2.2 + 1.8 * Math.floor(i / 2));
    sim.reset(x + Math.cos(heading) * side, z + Math.sin(heading) * side, heading);
    const pilot = new Pilot(c.raceLine, { skill: 0.96 - i * 0.055, style: 'race', width: 3, seed: 100 + i, lane: finishLane(i) });
    this.enter(i, sim, new Contact(sim, w.site), pilot, startOf(i, field));
  }

  /** Gives an opponent a figure and a place in the race. */
  private enter(i: number, sim: SkierSim, contact: Contact, pilot: Pilot | null, start: number): void {
    const avatar = new SkierAvatar({ outfit: i + 1, seed: i + 7, race: true, guards: this.avatar?.guards });
    avatar.object.traverse(this.patch);
    castShadows(avatar.object);
    this.renderer.scene.add(avatar.object);
    sim.seen = avatar.solver.shape;
    const input = neutralInput();
    input.assist = 0.9;
    this.rivals.push({ sim, contact, pilot, input, avatar, down: 0, start });
    this.race!.add(RACERS[i], sim.state, false, start);
  }

  private resetRun(): void {
    const h = this.hud;
    const s = this.sim!.state;
    h.runTime = h.runDistance = h.runDrop = h.topSpeed = 0;
    h.piste = null;
    this.pisteTimer = 0;
    this.prev.x = s.com.x;
    this.prev.y = s.com.y;
    this.prev.z = s.com.z;
  }

  /* ----------------------------------------------------------------- loop */

  private readonly frame = (now: number) => {
    requestAnimationFrame(this.frame);
    if (this.news) this.report();
    if (this.renderer.down || !this.pace.begin(now)) return;
    if (this.refit) this.resize();
    const dt = Math.min(0.1, Math.max(0.0005, (now - this.last) / 1000));
    this.last = now;
    const from = performance.now();
    this.tick(dt);
    if (!this.world) this.pace.idle();
    else if (this.phase === 'play' || this.phase === 'results') this.adapt(performance.now() - from);
    this.readout?.update(now, this.numbers);
  };

  /** One frame of game time. Public so that checks can drive the game without waiting for the display. */
  tick(dt: number): void {
    if (this.byBody) this.stage.update(dt, this.doing());
    this.updateTracker();
    const w = this.world;
    const sim = this.sim;
    if (!w || !sim) return;
    const frozen = this.phase === 'paused' || this.phase === 'loading' || this.phase === 'stage' || (this.ui.mapOpen && !this.ride);
    const running = !frozen;
    const step = running ? dt : 0;
    this.time += step;

    if (step > 0) {
      if (this.phase === 'title') this.titleStep(step);
      else this.playStep(step);
      w.lifts.player = this.ride || this.phase === 'title' ? null : sim.state;
      w.lifts.update(step, sim.state.com, this.renderer.camera);
      if (this.race) w.props.countdown(-this.race.clock);
      w.props.update(step, sim.state.com, this.renderer.camera);
      this.tracks();
    }
    this.view(dt, step);
    this.around[0] = w.lifts.people.states;
    this.around[1] = this.traffic?.states ?? NOBODY;
    this.audio.update(sim.state, this.env, dt, w.lifts.sound(sim.state.com.x, sim.state.com.y, sim.state.com.z), this.around);
    if (this.input.usingGamepad && !this.toldLocked && this.audio.locked) {
      this.toldLocked = true;
      this.ui.toast(this.ui.t('sound_locked'), 'info');
    }
    this.renderer.update(step, this.time, sim.state.com);
    this.renderer.render();
    if (this.unveil > 0 && this.phase === 'title' && --this.unveil === 0) this.ui.backdrop(false);
    if (this.phase === 'play' || this.phase === 'results') this.updateHud(dt);
    // Neither a resting thumb nor a player in front of the camera counts as use of the device.
    this.awake.want(this.phase === 'stage' || (this.phase === 'play' && (this.input.usingTouch || this.byBody)));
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

    const me = this.me!;
    /* Two skiers who race towards each other move in smaller steps, so that they meet where they meet. */
    const parts = this.ride || !this.traffic ? 1 : this.traffic.parts(dt, s);
    this.impacts.update(dt);
    const down = s.mode === 'crash';
    /* Somebody ran into the player who stood at a start or was on foot. */
    if (me.stagger > 0 || down) this.held = false;
    if (down && this.foot?.active) this.foot.cancel();
    /** The skis carry the player; otherwise the feet do, or nothing moves them. */
    let skiing = false;

    if (this.ride) {
      this.rideStep(dt);
    } else {
      this.input.air = s.mode === 'air';
      this.input.read(dt, c);
      if (this.letGo > 0) {
        this.letGo = c.push || c.tuck > 0.3 ? this.letGo - dt : 0;
        c.push = false;
        c.tuck = 0;
      }
      c.assist = this.ui.settings.assist;
      const p = this.tracker.pose;
      const camera = this.byCamera && p.confidence > 0.25;
      const hand = byHand(c);
      c.pose = camera && !hand ? p : null;
      if (camera) {
        if (this.foot?.active) {
          walkByBody(p, c);
          if (!this.toldWalk) this.ui.toast(this.ui.t('tr_foot'));
          this.toldWalk = true;
        } else if (!hand) c.push = p.push;
      }
      if (this.ahead !== null && this.input.usingTouch && (s.speed > 4 || down || this.foot?.active || setOff(c, s.heading, this.ahead))) this.ahead = null;
      if (this.escort && !this.foot?.active) this.held = this.escort.update(s, c, dt, this.held);
      this.patrol?.hold(c);
      if (this.race && this.race.phase !== 'countdown' && this.race.phase !== 'running') {
        // Whoever does nothing behind the finish line stops there.
        c.tuck = 0;
        if (Math.abs(c.steer) < 0.1) c.brake = 1;
      }
      if (this.phase === 'results') {
        c.steer = c.tuck = 0;
        c.brake = 1;
        c.push = c.jump = false;
        c.pose = null;
      }

      if (this.held && (s.speed > 0.1 || c.push || c.back || c.jump || Math.abs(c.steer) + c.brake + c.wedge + c.tuck > 0.05 || (c.pose && (c.pose.turn !== 0 || c.pose.hop || c.pose.wedge > 0.3 || c.pose.flexion > 0.5)))) this.held = false;
      me.rest(dt);
      if (this.foot?.update(dt, c)) {
        if (this.foot.active) {
          this.held = false;
          this.rig.aim = null;
        }
      } else if (this.held || (this.race && !this.race.started)) {
        // Held in the start gate, or standing where the player has put him.
        s.mode = 'idle';
        if (this.held && this.world!.lifts.contact(s)?.kind === 'carrier') this.held = false;
      } else {
        skiing = true;
        me.advance(dt / parts, c);
      }
    }

    if (this.race) this.field?.update(dt, this.race.clock, me);
    for (const r of this.rivals) {
      const { pilot } = r;
      if (!pilot || !this.race || this.race.clock < r.start) continue;
      pilot.around(r.sim.state, s);
      for (const q of this.rivals) if (q !== r) pilot.around(r.sim.state, q.sim.state);
      pilot.drive(r.sim.state, w.ground, r.input);
      r.input.assist = 0.9;
      stopBehind(this.race.setup.finish, r.sim.state, r.input, this.rivals.indexOf(r));
      keepRoom(r.sim.state, s, r.input, true);
      for (const q of this.rivals) if (q !== r) keepRoom(r.sim.state, q.sim.state, r.input, this.rivals.indexOf(q) < this.rivals.indexOf(r));
      r.contact.advance(dt, r.input);
      const o = r.sim.state;
      r.down = o.mode === 'crash' ? r.down + dt : 0;
      if (r.down > 3.5) {
        const p = this.race.path.at(this.race.path.project(o.com.x, o.com.z).s, this.at);
        r.sim.reset(p.x, p.z, Math.atan2(p.dx, -p.dz), 3);
        r.contact.reset();
      }
    }
    if (!this.field && this.rivals.length && this.race!.clock >= this.rivals[0].start)
      for (let i = 0; i < this.rivals.length; i++) {
        encounter(me, this.rivals[i].contact, dt);
        for (let j = i + 1; j < this.rivals.length; j++) encounter(this.rivals[i].contact, this.rivals[j].contact, dt);
      }
    const patrol = this.ui.settings.rules ? this.patrol : null;
    if (!patrol) this.patrol?.close();
    if (this.traffic) {
      const there = this.ride || this.foot?.hidden || this.foot?.carried ? null : me;
      this.traffic.update(dt / parts, s, there, patrol?.events);
      for (let k = 1; k < parts; k++) {
        if (skiing) me.advance(dt / parts, c);
        else me.rest(dt / parts);
        this.traffic.update(dt / parts, s, there, patrol?.events);
      }
    }
    // Back on the feet: he waits for the player instead of sliding off again.
    if (down && skiing && s.mode !== 'crash') this.held = true;
    if (skiing) this.atLift();
    if (patrol?.update(dt, !this.ride && (s.mode as string) !== 'walk', this.held, this.impacts.blow)) this.impacts.blow = null;
    if (this.race) {
      this.race.update(dt);
      this.gateContact();
      if ((this.race.phase === 'finished' || this.race.phase === 'dsq') && this.phase === 'play') {
        this.finishDelay += dt;
        if (this.finishDelay > 2.2) {
          this.phase = 'results';
          this.ui.showResults(this.race.results(), this.race.setup.course);
          const me = this.race.results().find((r) => r.player);
          if (me?.time) this.ask('results', formatTime(me.time, this.ui.settings.language), `${this.ui.t('place')} ${me.rank}`);
          else this.ask('results', this.ui.t('no_finish'));
        }
      }
    }
    if (this.school && !this.ride) {
      const was = this.school.done;
      if (this.school.update(s, c, dt)) this.audio.play('finish');
      if (this.school.done && !was) {
        this.phase = 'results';
        this.ui.showLessonDone(this.school.view.index, this.school.stars);
        this.ask(LESSONS[this.school.view.index + 1] ? 'lesson' : 'school', '★'.repeat(this.school.stars), this.school.view.title);
      }
    }
    if (s.mode === 'crash') {
      if (this.crashTime === 0) {
        this.audio.play('crash');
        if (s.crashReason === 'collision') this.audio.play('person');
      }
      this.crashTime += dt;
    } else this.crashTime = 0;

    if (s.mode === 'walk') {
      this.prev.x = s.com.x;
      this.prev.y = s.com.y;
      this.prev.z = s.com.z;
    } else if (!this.ride && s.mode !== 'idle') {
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

  /** Hinged gate poles: they fold away and take a little speed with them. */
  private gateContact(): void {
    const r = this.race;
    const c = this.course;
    if (!r?.started || !c) return;
    const test = (b: Contact, player: boolean) => {
      const s = b.sim.state;
      const at = r.path.project(s.com.x, s.com.z).s;
      const dx = s.com.x - b.fromX;
      const dz = s.com.z - b.fromZ;
      const l = dx * dx + dz * dz;
      for (const g of c.gates) {
        if (g.at < at - 12 || g.at > at + 12) continue;
        for (let e = 0; e < 2; e++) {
          const pole = e ? g.outer : g.inner;
          const t = l > 0 ? Math.max(0, Math.min(1, ((pole.x - b.fromX) * dx + (pole.z - b.fromZ) * dz) / l)) : 0;
          if (Math.hypot(b.fromX + dx * t - pole.x, b.fromZ + dz * t - pole.z) > 0.45) continue;
          const k = g.index * 2 + e;
          if (this.time - (this.poleHit.get(k) ?? -9) < 0.6) continue;
          this.poleHit.set(k, this.time);
          this.world!.props.hitGate(g.index, Math.min(1, s.speed / 20));
          /* About half a kilogram of the pole is brought to the speed of the shin or the arm. */
          if (s.mode === 'ski' && !b.fixed) b.shove(-s.vel.x * 0.5, -s.vel.z * 0.5, 0.4 * s.speed);
          if (player) this.audio.play('gate');
        }
      }
    };
    test(this.me!, true);
    for (const o of this.rivals) test(o.contact, false);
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
    const c = this.control;
    const { settings } = this.ui;
    this.input.air = false;
    this.input.read(dt, c);
    const p = this.tracker.pose;
    const camera = this.byCamera && p.confidence > 0.25;
    c.pose = null;
    const i = ride.input;
    i.go = c.push || c.tuck > 0.5;
    i.left = c.steer < -0.5 && this.steered >= -0.5;
    i.right = c.steer > 0.5 && this.steered <= 0.5;
    this.steered = c.steer;
    i.out = c.brake > 0.5;
    if (this.wishFor > 0) {
      this.wishFor -= dt;
      if (this.wish === 'leave') i.out = true;
      else i.left = !i.right;
      if (this.wish === 'fast') this.wishFor = 0;
    }
    // In front of the camera the player stands up from a crouch; the queue moves by itself.
    this.crouch = camera ? Math.max(p.flexion, this.crouch - 0.12 * dt) : 0;
    if (this.crouch - p.flexion > 0.22) i.go = true;
    const acts = i.go || i.left || i.right || i.out;
    if (acts && !this.acting) this.look.call();
    this.acting = acts;
    i.auto = settings.lifts === 'auto' || this.mode === 'school' || (camera && (ride.phase === 'queue' || ride.phase === 'board'));
    ride.update(dt);
    const cabin = ride.lift.type !== 'chair_lift' && ride.lift.type !== 'drag_lift' && ride.lift.type !== 'magic_carpet';
    this.avatar!.setLift(ride.steps(s, dt) ? null : ride.matrix, ride.lift.type, cabin ? 'ride' : ride.phase === 'queue' ? 'board' : ride.phase);
    s.mode = 'lift';
    s.lift = ride.stance;
    s.com.x = ride.com.x;
    s.com.y = ride.com.y;
    s.com.z = ride.com.z;
    s.vel.x = ride.velocity.x;
    s.vel.y = ride.velocity.y;
    s.vel.z = ride.velocity.z;
    s.speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    s.time += dt;
    const m = ride.matrix.elements;
    s.heading = Math.atan2(-m[8], m[10]);
    if (!ride.done) return;
    this.ride = null;
    s.lift = null;
    this.avatar!.setLift(null);
    const e = ride.exit;
    this.sim!.reset(e.x, e.z, e.heading, e.speed);
    this.me!.reset();
    this.letGo = 1.2;
    if (ride.phase === 'exit') {
      this.way = ride.hint;
      this.showWay = 4;
      this.passed = -1;
      if (cabin && this.foot) {
        this.foot.arrive(e.x, ride.com.y, e.z, e.heading, ride.hint);
        this.showWay = 9;
      }
    } else this.passed = this.world!.resort.meta.lifts.indexOf(ride.lift);
    this.resetRun();
  }

  /** The player glides into a queue, or touches somebody in it or a carrier. */
  private atLift(): void {
    const { lifts, resort } = this.world!;
    const s = this.sim!.state;
    if (this.mode === 'race' || (s.mode !== 'ski' && s.mode !== 'idle' && s.mode !== 'crash')) return;
    const i = s.mode === 'crash' ? -1 : lifts.entrance(s);
    if (i < 0) this.passed = -1;
    else if (i !== this.passed) return this.takeLift(i);
    const hit = lifts.contact(s);
    if (!hit) return;
    const into = meetLift(this.me!, hit, resort.meta.lifts[hit.lift].type === 'gondola');
    if ((s.mode as string) !== 'crash' && into > 0.5 && this.time - this.liftBump > 0.5) {
      this.liftBump = this.time;
      this.audio.play(hit.kind === 'person' ? 'person' : 'bump', Math.min(0.7, 0.15 + into / 5));
    }
    if (hit.kind === 'person' && into > 0.5) this.liftSays('skis');
  }

  private takeLift(index: number): void {
    const s = this.sim!.state;
    this.passed = -1;
    this.crouch = 0;
    this.held = false;
    this.moment = 0;
    this.rig.aim = null;
    this.ride = this.world!.lifts.board(index, { x: s.com.x, z: s.com.z, heading: s.heading, speed: s.speed });
    const m = this.ride.matrix.elements;
    if (Math.hypot(m[12] - s.com.x, m[14] - s.com.z) < 4) return;
    s.com.x = this.ride.com.x;
    s.com.y = this.ride.com.y;
    s.com.z = this.ride.com.z;
    s.heading = Math.atan2(-m[8], m[10]);
    s.speed = 0;
    this.anew(s);
  }

  /** The view jumps to the skier. The camera is there at once, because lifts and props show what is near it. */
  private anew(s: SkierState): void {
    this.look.cut();
    this.rig.snap(s);
    const c = this.renderer.camera;
    c.position.set(s.com.x, s.com.y + 0.7, s.com.z);
    c.rotation.set(0, -s.heading, 0);
    c.updateMatrixWorld();
  }

  private skipLift(): void {
    const ride = this.ride;
    const s = this.sim?.state;
    if (!ride || !s) return;
    const { x, z } = ride.com;
    const walks = ride.phase === 'exit';
    ride.skip();
    if (walks) {
      if (!ride.done) return;
      const e = ride.exit;
      this.letGo = 1.2;
      this.passed = -1;
      this.place({ x: e.x, z: e.z, heading: e.heading, aim: ride.hint, line: [] });
      return;
    }
    // Too far to follow: the view starts anew.
    if (Math.hypot(ride.com.x - x, ride.com.z - z) < 3) return;
    const m = ride.matrix.elements;
    s.com.x = ride.com.x;
    s.com.y = ride.com.y;
    s.com.z = ride.com.z;
    s.heading = Math.atan2(-m[8], m[10]);
    this.anew(s);
  }

  private liftSays(key: LiftSay): void {
    if (this.phase !== 'play' || this.time - (this.said.get(key) ?? -9) < 4) return;
    this.said.set(key, this.time);
    const bad = key === 'skis' || key === 'way' || key === 'missed';
    this.ui.say({ key: `say_${key}`, text: this.ui.t(`say_${key}`), kind: bad ? 'rule' : 'info', tone: bad ? 'bad' : 'info' });
  }
  private readonly said = new Map<LiftSay, number>();
  private readonly offered: TouchMove[] = [];

  /** Text for what to do on the lift now. */
  private liftPrompt(cue: LiftCue | null, type: LiftType): string | null {
    if (!cue) return null;
    if (this.ui.settings.lifts === 'auto' && cue !== 'stopped') return null;
    const body = this.byCamera ? CAMERA_CUE[cue] : undefined;
    if (body) return this.ui.t(`cue_${body}_camera`);
    if (this.input.usingTouch) for (const key of [`cue_${cue}_${type}_touch`, `cue_${cue}_touch`]) if (this.ui.t(key) !== key) return this.ui.t(key);
    const own = `cue_${cue}_${type}`;
    const text = this.ui.t(own);
    return text === own ? this.ui.t(`cue_${cue}`) : text;
  }

  /** The player has chosen to ski in front of the camera. */
  private get byBody(): boolean {
    return this.ui.settings.control === 'camera';
  }

  private doing(): Playing {
    const p = this.playing;
    const s = this.sim?.state;
    if (!s) return p;
    p.speed = this.ride ? 0 : s.speed;
    p.wild = s.mode === 'crash' || s.mode === 'air' || !!this.foot?.carried;
    p.prompt = this.ride ? this.ride.canSkip : this.offer !== '';
    p.waits = !this.ride && !this.foot?.active && !p.wild && s.speed < 0.4 && !(this.race && !this.race.started);
    return p;
  }

  private ask(q: Question, title: string, sub = ''): void {
    if (this.byBody) this.stage.ask(q, title, sub);
  }

  /** A raised hand has answered the open screen: right goes on, left is the way out. */
  private answer(q: Question, side: 'left' | 'right'): void {
    const { ui } = this;
    if (side === 'right') {
      if (q === 'pause' || q === 'hurt') ui.resume();
      else if (q === 'map') ui.back();
      else if (q === 'results' || q === 'day') ui.restart();
      else ui.go(q === 'lesson' ? 'next' : q === 'school' ? 'free' : 'same');
    } else if (q === 'hurt') {
      this.takeDown();
      ui.resume();
    } else if (q === 'lesson' || q === 'school') ui.restart();
    else {
      ui.quit();
      this.ask('title', '');
    }
  }

  /** The body controls the skier: camera chosen, running and calibrated. An uncalibrated pose would hold the skis straight against the keys. */
  private get byCamera(): boolean {
    return this.ui.settings.control === 'camera' && this.tracker.status !== 'off' && this.tracker.calibrated;
  }

  private interact(): void {
    const w = this.world;
    const s = this.sim?.state;
    if (!w || !s || this.phase !== 'play') return;
    if (this.ride) return this.skipLift();
    if (this.mode === 'race') return;
    const { foot } = this;
    const near = s.speed > 6 ? null : w.lifts.nearest(s.com.x, s.com.z);
    if (near && !foot?.active && !foot?.carried) return this.takeLift(near.index);
    if (foot?.skip()) this.pisteTimer = 0;
    else if (foot?.active) this.ui.toast(this.ui.t(near ? 'foot_lift' : 'foot_on_run'));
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
    av.object.visible = this.phase !== 'title';
    if (step > 0) {
      // Poles, boots and the skis on a chair touch the real snow, not the plane through the skis.
      av.solver.ground = this.groundAt;
      av.update(s, step, this.control.pose);
      for (const r of this.rivals) r.avatar.update(r.sim.state, step);
      const all = this.seen;
      all.length = 0;
      if (this.traffic) for (const o of this.traffic.states) all.push(o);
      if (w.lifts.people) for (const o of w.lifts.people.states) all.push(o);
      this.crowd!.update(all, step, cam);
    }
    if (av.object.visible) this.renderer.addFigure(s);
    for (const r of this.rivals) this.renderer.addFigure(r.sim.state);
    for (const o of this.seen) this.renderer.addFigure(o);
    if (this.phase === 'title') {
      this.titleCamera(cam, w);
      return;
    }
    this.turnView(dt, s);
    if (dt > 0) this.rig.update(s, w.ground, dt, av.sight(this.sight));
    if (this.rig.cuts !== this.cuts) {
      this.cuts = this.rig.cuts;
      this.renderer.cut();
    }
    av.wear(this.rig.inside ? this.rig.eyes : null, this.rig.dressed);
    this.renderer.reveal = this.rig.reveal;
    const eye = cam.position;
    w.props.thin(s.com.x - eye.x, s.com.y - eye.y, s.com.z - eye.z, this.rig.veil);
  }

  /** Everything that turns the view away from the direction of travel: the player, the ride on a lift, the way on after it. */
  private turnView(dt: number, s: SkierState): void {
    const { look, looked, ride, rig, rule, input } = this;
    const { touch } = input;
    // In a queue the stick still changes the lane.
    touch.roam(ride !== null && ride.phase !== 'queue');
    touch.look(looked);
    if (looked.x !== 0 || looked.y !== 0) look.finger(looked.x, looked.y, touch.narrow);
    const stick = input.lookX !== 0 || input.lookY !== 0;
    if (stick) look.stick(input.lookX, input.lookY, dt);

    rule.stay = ride !== null || s.speed <= 1.5 || (s.mode !== 'ski' && s.mode !== 'air');
    rule.lead = 0;
    if (ride) {
      const moment = this.calls(ride);
      if (moment > this.moment) look.call();
      this.moment = moment;
      // In front of the eyes of the player himself: a look over the shoulder.
      if (ride.lift.type === 'chair_lift' && ride.phase !== 'queue' && rig.mode === 'chase') rule.lead = BESIDE;
      if (ride.aside !== null) rule.lead = rig.mode === 'chase' ? ride.aside : rig.mode === 'first' ? this.shoulder(ride) : 0;
    } else if (this.showWay > 0) {
      // After getting off the view looks along the way to the piste until the player steers.
      this.showWay = this.control.steer !== 0 || s.mode === 'crash' ? 0 : this.showWay - dt;
      rule.lead = Math.max(-1.1, Math.min(1.1, Math.atan2(Math.sin(this.way - s.heading), Math.cos(this.way - s.heading))));
    } else if (s.speed > 1.5 || this.showWay === 0) {
      if (Math.abs(look.yaw) < 0.02) this.showWay = -1;
    } else rule.lead = null;

    look.most = rig.mode === 'first' ? NECK : Infinity;
    look.low = rig.lowest;
    look.high = rig.highest;
    if (look.update(dt, !!this.drag || touch.looking || stick, rule)) look.take(rig.yield());
    if (look.turned > ENOUGH) this.learned();
    rig.orbitYaw = look.yaw;
    rig.orbitPitch = look.pitch;
    rig.dragged = look.mine;
    rig.leaves = !ride || ride.phase === 'exit' ? 0 : ride.phase === 'ride' ? Math.max(0.01, ride.remaining) : Infinity;
  }

  /** From the eyes: the turn to the chair or the bow that comes, over the nearer shoulder. */
  private shoulder(ride: LiftRide): number {
    const { lifts, resort } = this.world!;
    const l = lifts.lifts[resort.meta.lifts.indexOf(ride.lift)];
    const p = l.queue.player;
    if (ride.stance.look === 0 || !p || !l.loop) {
      this.side = 0;
      return 0;
    }
    const s = this.sim!.state;
    const at = l.loop.at(l.loop.tBoard - Math.max(0, l.queue.tau(p.arrival)) * l.drive.rate, this.comes);
    const bearing = Math.atan2(at.x - s.com.x, s.com.z - at.z) - s.heading;
    const turn = Math.atan2(Math.sin(bearing), Math.cos(bearing));
    const c = this.renderer.camera;
    const half = Math.atan(Math.tan((c.fov * Math.PI) / 360) * c.aspect);
    // The shoulder stays the same while the carrier swings round behind the back.
    if (this.side === 0) this.side = turn < 0 ? -1 : 1;
    return overShoulder(turn, this.side, half);
  }
  private readonly comes = newPose();

  /** How far a ride has come in what the player has to see: the carrier comes, the bar goes up, getting off. */
  private calls(ride: LiftRide): number {
    if (ride.phase === 'exit') return 5;
    switch (ride.cue) {
      case 'now':
      case 'letgo':
      case 'doors':
        return 4;
      case 'ready':
      case 'early':
      case 'drag':
      case 'belt':
        return 3;
      case 'bar':
        return 2;
    }
    const { lifts, resort } = this.world!;
    const { queue } = lifts.lifts[resort.meta.lifts.indexOf(ride.lift)];
    const p = queue.player;
    return p && ride.phase === 'board' && !queue.c.foot && queue.tau(p.arrival) < COMES ? 1 : 0;
  }

  /** The hint how to look around is not needed any more. */
  private learned(): void {
    if (this.untold <= 0) return;
    this.untold = 0;
    try {
      storage()?.setItem(LOOKED, '1');
    } catch {
      // Not allowed here.
    }
  }

  /** Tells once in the ski school how to look around: on the first quiet part of a ride or while standing, when nothing else is said. */
  private hint(dt: number, h: HudData, s: SkierState): void {
    const { ride } = this;
    if (h.prompt === this.tip) h.prompt = null;
    this.tip = null;
    if (this.untold <= 0 || h.touch || this.mode !== 'school') return;
    this.rest = !ride && s.speed < 0.4 && s.mode !== 'crash' ? this.rest + dt : 0;
    const quiet = ride ? ride.phase === 'ride' && ride.cue === null && ride.remaining > HINT_FOR : this.rest > HINT_AFTER;
    if (!quiet || h.prompt !== null || this.byBody || this.phase !== 'play') return;
    this.untold -= dt;
    if (this.untold <= 0) {
      this.untold = 1;
      this.learned();
      return;
    }
    h.prompt = this.tip = this.ui.t(h.pad ? 'look_hint_pad' : 'look_hint');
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
      cam.near = NEAR;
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
      this.offer = '';
      h.piste = this.findPiste(s.com.x, s.com.z);
      h.junction = this.mode === 'free' && h.piste !== null && this.nearJunction(s, h.piste);
      const near = !this.ride && this.mode !== 'race' && s.speed < 6 ? w.lifts.nearest(s.com.x, s.com.z) : null;
      if (this.line.length && !this.nearLine(s.com.x, s.com.z)) this.line = [];
      h.prompt = this.ride
        ? null
        : this.patrol?.prompt
        ? this.patrol.prompt
        : near && !this.foot?.active && !this.foot?.carried
          ? `[E] ${this.ui.t('act_use')}: ${w.resort.meta.lifts[near.index].name || this.ui.t('lift_' + w.resort.meta.lifts[near.index].type)}`
          : (this.foot?.prompt() ?? null);
      if (this.byBody) ({ text: h.prompt, act: this.offer } = handPrompt(h.prompt, !!this.foot?.active));
    }
    const cue = this.ride?.cue ?? null;
    if (this.ride) h.prompt = this.liftPrompt(cue, this.ride.lift.type);
    h.urgent = cue === 'now' || cue === 'letgo' || cue === 'doors';
    h.pad = this.input.usingGamepad;
    if (h.pad && h.prompt) h.prompt = padPrompt(h.prompt);
    h.touch = this.input.usingTouch;
    this.survey(dt, s, w);
    if (h.touch) this.fingers(dt, h);
    else this.touch.show(false);
    h.guide = this.foot?.guide?.way.pts ?? (this.line.length ? this.line : null);
    h.race = this.race?.view ?? null;
    h.course = this.course;
    h.lesson = this.school?.view ?? null;
    if (this.ride) {
      h.lift ??= { type: 'chair_lift', name: '', progress: 0, remaining: 0, skip: null, seated: false };
      h.lift.type = this.ride.lift.type;
      h.lift.name = this.ride.lift.name;
      h.lift.progress = this.ride.progress;
      h.lift.remaining = this.ride.remaining;
      h.lift.skip = !this.ride.canSkip ? null : this.ride.phase === 'ride' ? 'ride' : this.ride.phase === 'exit' ? 'walk' : 'queue';
      h.lift.seated = this.ride.phase === 'ride';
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
    this.hint(dt, h, s);
    this.ui.updateHud(h);
  }

  /** What the player can do where they are. */
  private survey(dt: number, s: SkierState, w: World): void {
    const c = this.scene;
    const { ride, foot } = this;
    c.game = this.mode;
    c.mode = s.mode;
    c.speed = s.speed;
    c.waiting = this.race?.phase === 'countdown' || (this.patrol?.prompt ?? null) !== null;
    c.still = s.speed < 0.4 && s.mode !== 'crash' && s.mode !== 'air' && !c.waiting ? c.still + dt : 0;
    c.riding = ride !== null;
    c.seated = ride?.phase === 'ride' ? c.seated + dt : 0;
    c.cue = ride?.cue ?? null;
    c.canSkip = ride?.canSkip ?? false;
    c.leaving = ride?.phase === 'exit';
    c.auto = this.ui.settings.lifts === 'auto' || this.mode === 'school';
    c.foot = foot?.doing ?? 'skis';
    c.plough = this.school !== null && this.school.view.index < 4;
    if (this.pisteTimer !== 0.4) return;
    const near = !ride && this.mode !== 'race' && s.speed < 6 ? w.lifts.nearest(s.com.x, s.com.z) : null;
    c.station = near !== null;
    c.off = this.mode !== 'race' && w.terrain.pisteDistance(s.com.x, s.com.z) < -1;
    this.stationType = near ? w.resort.meta.lifts[near.index].type : null;
  }

  /** The one button says what is done next; hints name the way of the thumb and no keys. */
  private fingers(dt: number, h: HudData): void {
    const c = this.scene;
    if (h.prompt?.includes('[') && c.foot === 'led') h.prompt = this.ui.t('foot_self_touch');
    else if (h.prompt) h.prompt = touchPrompt(h.prompt);
    this.touch.update(dt, c, c.cue, this.ride?.lift.type ?? this.stationType);
  }

  /** Another piste runs close by or comes in within the next seconds. */
  private nearJunction(s: SkierState, here: NonNullable<HudData['piste']>): boolean {
    const ax = s.com.x + s.vel.x * AHEAD;
    const az = s.com.z + s.vel.z * AHEAD;
    for (const p of this.world!.resort.meta.pistes) {
      if (p.difficulty === 'freeride' || (p.name === here.name && (p.ref ?? '') === here.ref)) continue;
      const l = p.line;
      const r2 = (p.width * 0.5 + 25) ** 2;
      for (let i = 0; i < l.length; i += 2) if ((l[i] - s.com.x) ** 2 + (l[i + 1] - s.com.z) ** 2 < r2 || (l[i] - ax) ** 2 + (l[i + 1] - az) ** 2 < r2) return true;
    }
    return false;
  }

  private nearLine(x: number, z: number): boolean {
    for (let i = 0; i < this.line.length; i += 2) if ((this.line[i] - x) ** 2 + (this.line[i + 1] - z) ** 2 < 140 ** 2) return true;
    return false;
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
    v.advice = t.advice;
    v.stance = t.stance;
    v.calibrated = t.calibrated;
    this.ui.updateTracker(v);
    this.ui.stage.update(this.stage.view, v);
  }

  /** Gives up pixels, or other skiers, before pictures come late; see `Pace`. `work` is what this picture took here, ms. */
  private adapt(work: number): void {
    if (!this.pace.end(work, this.renderer.watch.take())) return;
    // A canvas that changes its size is empty, so that waits for the next picture.
    this.refit = true;
    if (this.request) this.traffic?.limit(this.others(this.request.traffic));
  }

  /** How many other skiers there are when the player asks for `n`. A small screen shows a narrower piece of the slope. */
  private others(n: number): number {
    return Math.round(n * (this.renderer.lean ? 0.7 : 1) * this.pace.crowd);
  }

  private resize(): void {
    this.refit = false;
    const { lean } = this.renderer;
    const { resolution } = this.ui.settings;
    const dpr = Math.min(devicePixelRatio, 2);
    this.renderer.resize(this.canvas.clientWidth || innerWidth, this.canvas.clientHeight || innerHeight, lean ? dpr : dpr * resolution, this.pace.scale * (lean ? resolution : 1));
  }

  private readonly numbers = (): string[] => {
    const { pace: p, renderer: r, canvas: c } = this;
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return [
      `${this.ui.settings.quality} ${c.width}x${c.height} ${Math.round(p.scale * 100)} %`,
      `${p.rate.toFixed(0)} of ${(1000 / p.cadence / p.every).toFixed(0)} fps  cpu ${p.work.toFixed(1)}  gpu ${p.gpu > 0 ? p.gpu.toFixed(1) : '-'} ms`,
      `skiers ${this.traffic?.states.length ?? 0}  lost ${this.losses}  gl ${r.stats.textureMB.toFixed(0)} MB  js ${heap ? (heap.usedJSHeapSize / 1048576).toFixed(0) : '-'} MB`,
    ];
  };

  /* -------------------------------------------------------- lost graphics */

  private bindCanvas(): void {
    const { canvas } = this;
    canvas.addEventListener('webglcontextlost', () => canvas === this.canvas && this.drop());
    canvas.addEventListener('webglcontextrestored', () => canvas === this.canvas && this.mend());
    this.bindPointer();
    this.touch.on(canvas);
  }

  /** The graphics card has let go of the game. The run stops where it is and goes on from there. */
  private drop(): void {
    this.losses++;
    this.turn++;
    this.renderer.forget();
    if (this.phase === 'play') this.pause();
    this.ui.backdrop(true, true);
    this.lost.show(this.ui.settings.language, () => {
      if (!this.renderer.renderer.getContext().isContextLost()) return;
      // The browser does not give this canvas back, so the picture moves to a new one.
      const fresh = this.canvas.cloneNode() as HTMLCanvasElement;
      this.canvas.replaceWith(fresh);
      // Safari counts the memory of a canvas until its size is gone.
      this.canvas.width = this.canvas.height = 0;
      this.canvas = fresh;
      this.mend(fresh);
      this.bindCanvas();
    });
  }

  private mend(canvas?: HTMLCanvasElement): void {
    const turn = ++this.turn;
    this.alone(async () => {
      if (turn !== this.turn) return;
      this.world?.props.restore();
      await this.renderer.restore(canvas);
      // Lost once more meanwhile: the next turn does it all again.
      if (turn !== this.turn) return;
      this.renderer.down = false;
      if (this.late) this.applySettings(this.ui.settings);
      this.resize();
      this.last = performance.now();
      this.pace.start(this.last);
      this.lost.close();
      if (this.world && this.phase !== 'loading') this.ui.backdrop(false);
    }).catch((e) => console.error(e));
  }

  /* -------------------------------------------------------------- actions */

  private action(a: Action): void {
    if (this.phase === 'title' || this.phase === 'loading' || this.ui.menuOpen) return;
    switch (a) {
      case 'padlost':
        if (this.phase !== 'play') return;
        this.pause();
        this.ui.toast(this.ui.t('pad_lost'), 'bad');
        return;
      case 'pause':
        if (this.phase === 'play' || this.phase === 'stage') this.pause();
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
      case 'feet':
      case 'way':
        if (this.phase !== 'play' || this.ride) return;
        if (a === 'feet') this.foot?.press();
        else this.foot?.hold();
        this.pisteTimer = 0;
        return;
      case 'restart':
        if (this.request && (this.phase === 'play' || this.phase === 'results')) this.begin(this.request);
        return;
      case 'telemetry':
        this.ui.change({ telemetry: !this.ui.settings.telemetry });
        return;
    }
  }

  /** A button on the picture. */
  private move(m: TouchMove): void {
    if (this.phase !== 'play') return;
    this.audio.play('click');
    if (m === 'board' || m === 'skipqueue' || m === 'skipride' || m === 'skipwalk') this.interact();
    else if (m === 'fast' || m === 'leave') {
      this.wish = m;
      this.wishFor = 0.7;
    } else if (m === 'feetoff' || m === 'feeton') this.action('feet');
    else if (m === 'way') {
      if (this.foot?.skip()) this.pisteTimer = 0;
    } else if (m === 'map' || m === 'camera' || m === 'restart') this.action(m);
  }

  private pause(): void {
    this.phase = 'paused';
    this.drag = null;
    this.input.clear();
    this.audio.suspend();
    this.ui.showPause();
    if (this.ui.mapOpen) this.ask('map', this.ui.t('map'));
    else this.ask('pause', this.ui.t('paused'));
  }

  private resume(): void {
    this.phase = 'play';
    this.input.releasePad();
    void this.audio.resume();
    this.ui.hidePause();
    this.last = performance.now();
    this.pace.start(this.last);
    if (this.byBody) this.stage.enter();
    else this.stage.close();
  }

  private applySettings(s: Settings): void {
    // Leaving the webcam mode turns the camera off.
    if (this.control0 === 'camera' && s.control !== 'camera') {
      this.tracker.stop();
      this.stage.close();
      if (this.phase === 'stage') this.phase = 'play';
    }
    this.control0 = s.control;
    this.audio.setVolume(s.volume);
    // The renderer is being filled; `build` comes back here at its end.
    this.late = this.busy || this.renderer.down;
    if (this.late) return;
    this.rig.mode = s.camera;
    this.input.touch.side = s.steer;
    this.rig.shake = !s.reducedMotion;
    this.renderer.setQuality(s.quality);
    const paced = `${s.quality} ${s.resolution}`;
    if (this.paced !== paced) {
      this.paced = paced;
      this.pace = new Pace(this.renderer.lean);
      this.pace.start(performance.now());
      if (this.request) this.traffic?.limit(this.others(this.request.traffic));
    }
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
        this.request = null;
        this.showTitle();
      },
      onSettings: (s) => this.applySettings(s),
      onTrackerStart: () =>
        this.tracker.start().then(() => {
          if (!this.stage.busy) this.tracker.findPlace();
        }),
      onTrackerStop: () => this.tracker.stop(),
      onCalibrate: () => this.tracker.calibrate(),
      onPractice: (on) => this.stage.practise(on),
      onTeleport: (x, z) => this.teleport(x, z),
      onSkipLift: () => this.skipLift(),
      offers: () => {
        allMoves(this.scene, this.offered);
        return this.offered;
      },
      onOffer: (m) => {
        this.ui.resume();
        this.move(m);
      },
      conduct: () => (this.patrol && this.ui.settings.rules ? this.patrol.conduct : null),
      onTakenDown: () => this.takeDown(),
      onBrowse: (id) => this.browse(id),
      weight: (id) => (this.world?.resort.meta.id === id ? 0 : weightOf(id, this.crowd !== null)),
      onRetry: () => {
        if (files.trouble === 'gone') location.reload();
        else files.retry();
      },
      onSound: (n) => {
        void this.audio.unlock().then(() => this.audio.play(n));
      },
    };
  }

  private teleport(x: number, z: number): void {
    const w = this.world;
    if (!w || !this.sim || this.mode !== 'free') return;
    this.foot?.cancel();
    const spawn = spawnNear(w.resort.meta, x, z);
    this.place(spawn ? this.spawnStart(spawn) : startAt(this.site(), x, z));
    this.input.clear();
    if (this.ui.mapOpen) this.ui.toggleMap();
  }

  /** The mouse turns the view; fingers have their own way to do it. */
  private bindPointer(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this.phase !== 'play' || e.pointerType !== 'mouse') return;
      this.drag = { x: e.clientX, y: e.clientY };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.drag || e.pointerType !== 'mouse') return;
      this.look.mouse(e.clientX - this.drag.x, e.clientY - this.drag.y);
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
    });
    const end = () => {
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('lostpointercapture', end);
  }

  get raceView(): RaceView | null {
    return this.race?.view ?? null;
  }
}
