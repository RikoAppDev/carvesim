import type { BodyPose, Environment, QualityLevel, ResortId, ResortMeta, SkierState } from './types';

export type GameMode = 'free' | 'race' | 'school';
export type SkiType = 'allmountain' | 'slalom' | 'giant' | 'downhill' | 'freeride';
export type CameraMode = 'chase' | 'first' | 'drone' | 'side';

export interface StartRequest {
  resort: ResortId;
  mode: GameMode;
  /** Index into ResortMeta.spawns for free skiing. */
  spawn: number;
  /** RaceCourse.id for races. */
  course: string | null;
  /** Lesson index for the school. */
  lesson: number;
  /** AI racers in a race, 0..7. */
  opponents: number;
  /** Other skiers on the pistes, 0..60. */
  traffic: number;
  ski: SkiType;
  env: Environment;
}

export interface Settings {
  language: 'sk' | 'en';
  quality: QualityLevel;
  /** Render scale, 0.5..1. */
  resolution: number;
  volume: number;
  /** 0 = pure physics, 1 = strong help. */
  assist: number;
  control: 'keys' | 'gamepad' | 'camera';
  /** What the camera window shows: the camera picture, or only a drawn skier that copies the movement. */
  cameraPicture: 'video' | 'figure';
  camera: CameraMode;
  units: 'metric' | 'imperial';
  /** Force vectors and technique numbers on screen. */
  telemetry: boolean;
  reducedMotion: boolean;
  /** Free skiing: incidents with others are judged and have consequences. */
  rules: boolean;
  /** Queueing, getting on and off a lift: by the player or without him. */
  lifts: 'hand' | 'auto';
  /** Side of a touch screen on which the buttons lie. */
  hand: 'right' | 'left';
}

/** A hard hit of the player: against what, and the speed across the surface, m/s. */
export interface HurtReport {
  kind: 'tree' | 'pylon' | 'building' | 'person';
  speed: number;
}

export interface TrackerView {
  status: 'off' | 'loading' | 'searching' | 'tracking' | 'error';
  message: string;
  latencyMs: number;
  video: HTMLVideoElement | null;
  /** 33 points as x, y (0..1, mirrored for display), visibility. */
  landmarks: Float32Array | null;
  pose: BodyPose | null;
}

/** Calls from the UI into the game. */
export interface UIHandlers {
  onStart(req: StartRequest): void;
  onPause(): void;
  onResume(): void;
  onRestart(): void;
  onQuit(): void;
  onSettings(s: Settings): void;
  onTrackerStart(): Promise<void>;
  onTrackerStop(): void;
  onCalibrate(): Promise<boolean>;
  /** Free skiing: jump to a spawn, a lift bottom or a lift top picked on the map. */
  onTeleport(x: number, z: number): void;
  onSkipLift(): void;
  /** After a hard hit: the patrol brings the player to the bottom station of a lift. */
  onTakenDown(): void;
  onSound(name: 'click' | 'beep'): void;
  /** The player looks at the plans of the resorts, at that of `id` first. */
  onBrowse(id: ResortId): void;
  /** The download has given up and the player wants another try. */
  onRetry(): void;
  /** Bytes that still have to come before this resort can be skied. */
  weight(id: ResortId): number;
}

export interface RaceView {
  phase: 'countdown' | 'running' | 'finished' | 'dsq';
  countdown: number;
  time: number;
  gate: number;
  gates: number;
  /** Last split: difference to the best run, s. */
  split: { index: number; delta: number } | null;
  position: number;
  racers: number;
  section: string;
  missed: number;
}

export interface ResultRow {
  rank: number;
  name: string;
  time: number | null;
  gap: number;
  topSpeed: number;
  player: boolean;
}

export interface LessonView {
  index: number;
  title: string;
  goal: string;
  steps: { text: string; done: boolean }[];
  /** Live coaching line, already translated. */
  tip: string;
  tone: 'good' | 'fix' | 'info';
  progress: number;
}

export interface HudData {
  mode: GameMode;
  state: SkierState;
  altitude: number;
  slopeDeg: number;
  piste: { name: string; ref: string; difficulty: string } | null;
  runTime: number;
  runDistance: number;
  runDrop: number;
  topSpeed: number;
  race: RaceView | null;
  lesson: LessonView | null;
  lift: { name: string; progress: number; remaining: number; /** What a skip leaves out now. */ skip: 'queue' | 'ride' | null; /** The player has to act at once. */ urgent: boolean } | null;
  /** Key hint shown while something can be done here, already translated. */
  prompt: string | null;
  /** Way or line to follow, x, z pairs, drawn thin on the small map. */
  guide: number[] | null;
  tracker: TrackerView | null;
  /** Hints name the buttons of the pad instead of keys. */
  pad?: boolean;
  /** Fingers steer: what can be done here has buttons of its own. */
  touch?: boolean;
  fps: number;
  /** Other skiers as x, z pairs for the map. */
  others: Float32Array;
  othersCount: number;
}

export interface UIResorts {
  meta: ResortMeta;
  /** Path of the hillshade preview in public/, any size, north up, covering the core grid. */
  preview: string;
}

/** How far a resort is on its way to the player. */
export interface LoadView {
  name: string;
  /** 0..1, never goes back. */
  share: number;
  /** Bytes. The total grows when something has to be sent again. */
  got: number;
  total: number;
  /** Everything is here, the resort is being built. */
  building: boolean;
}
