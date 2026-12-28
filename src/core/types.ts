/**
 * Shared contracts. World frame: right-handed, metres, Y up, X east, Z south (north = -Z).
 * y = altitude - Resort.baseAltitude. Angles in radians, forces in newtons, SI everywhere.
 * Heading 0 looks along -Z (north) and grows clockwise seen from above: fwd = (sin h, 0, -cos h).
 */

import type { ByteGrid, HeightGrid } from '../world/grids';

export interface V3 {
  x: number;
  y: number;
  z: number;
}

/* ------------------------------------------------------------------ world */

export type ResortId = 'jasna' | 'wengen' | 'kitzbuhel' | 'verbier' | 'stmoritz';
export type Difficulty = 'novice' | 'easy' | 'intermediate' | 'advanced' | 'expert' | 'freeride';
export type LiftType = 'gondola' | 'cable_car' | 'chair_lift' | 'drag_lift' | 'magic_carpet' | 'funicular';

/** Sample (i, j) sits at x = x0 + i * cell, z = z0 + j * cell; row-major, index = j * cols + i. */
export interface GridMeta {
  cols: number;
  rows: number;
  cell: number;
  x0: number;
  z0: number;
}

export interface Piste {
  id: string;
  name: string;
  ref?: string;
  difficulty: Difficulty;
  groomed: boolean;
  /** Metres, full width. */
  width: number;
  /** Centre line from top to bottom: x0, z0, x1, z1, ... about every 10 m. */
  line: number[];
  length: number;
  drop: number;
}

export interface Lift {
  id: string;
  name: string;
  type: LiftType;
  /** Bottom to top: x, z pairs. First and last are stations, the rest are pylons. */
  line: number[];
  /** Persons per carrier. */
  seats: number;
  /** Persons per hour, if OSM knows it. */
  capacity?: number;
  /** Rope speed, m/s. */
  speed: number;
}

export interface Building {
  /** Footprint x, z pairs, not closed. */
  poly: number[];
  /** Eaves height above ground, metres. */
  height: number;
  name?: string;
  kind: 'hut' | 'house' | 'station' | 'hotel' | 'church' | 'other';
}

export type RaceDiscipline = 'DH' | 'SG' | 'GS' | 'SL';

export interface RaceCourse {
  id: string;
  name: string;
  discipline: RaceDiscipline;
  /** Racing-line corridor centre, start to finish: x, z pairs. */
  line: number[];
  /** Named sections, position as distance from start in metres. */
  sections: { name: string; at: number }[];
  length: number;
  drop: number;
  /** Altitudes above sea level at equal steps from start to finish, metres. */
  profile?: number[];
  /** Real reference run to compare with, if a citable one exists. */
  reference?: { time: number; note: string };
}

export interface ResortMeta {
  id: ResortId;
  name: string;
  country: string;
  region: string;
  lat: number;
  lon: number;
  baseAltitude: number;
  minAltitude: number;
  maxAltitude: number;
  core: GridMeta;
  far: GridMeta;
  pistes: Piste[];
  lifts: Lift[];
  buildings: Building[];
  courses: RaceCourse[];
  /** Named peaks and places for the map and signs. */
  places: { name: string; x: number; z: number; altitude?: number; kind: 'peak' | 'village' | 'hut' | 'pass' }[];
  /** Good spots to start: x, z, heading. */
  spawns: {
    name: string;
    x: number;
    z: number;
    heading: number;
    kind: 'piste' | 'freeride' | 'race' | 'school';
    /** Freeride: slope at the start in degrees and a skiable line down from there, x, z pairs. */
    slope?: number;
    line?: number[];
  }[];
  /** Data credits that must be shown. */
  attribution: string[];
}

/** Raw rasters as delivered by the pipeline; see docs/DATA-FORMAT.md. */
export interface ResortRasters {
  /** Core elevation (y, metres), ResortMeta.core grid. */
  core: HeightGrid;
  /** Horizon elevation, ResortMeta.far grid. */
  far: Float32Array;
  /** Core grid. Signed distance to the piste edge: (v - 128) * 0.25 m, positive inside. */
  pisteDist: ByteGrid;
  /** Core grid. Grooming direction: v / 256 * PI, angle of the undirected line in the XZ plane, atan2(z, x). */
  pisteDir: ByteGrid;
  /** Core grid. 0 = no forest, else mean canopy height in 0.25 m. */
  canopy: ByteGrid;
  /** Trees: x, z, height, seed (0..1), four floats each. */
  trees: Float32Array;
}

export interface Resort {
  meta: ResortMeta;
  rasters: ResortRasters;
}

/* ------------------------------------------------------------------- snow */

export interface SnowConditions {
  /** Loose snow on top off-piste, metres (0..1). */
  freshDepth: number;
  /** Air temperature, Celsius. */
  temperature: number;
  /** 0 = soft groomed snow, 1 = water-injected race ice. */
  pisteHardness: number;
}

/** Local state of the snowpack at a point. */
export interface SnowSample {
  /** 0 = wild snow, 1 = groomed. Smooth across the piste edge. */
  groomed: number;
  /** Depth of loose snow above the consolidated base, metres. */
  loose: number;
  /** Density of the loose layer, kg/m3. */
  density: number;
  /** Penetration resistance of the base, Pa per metre of depth. */
  hardness: number;
  /** Shear strength of the base, Pa. */
  shear: number;
  /** Kinetic friction coefficient of a waxed base. */
  mu: number;
}

export interface SurfaceSample {
  /** Height of the snow surface, metres. */
  h: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface TerrainSampler {
  height(x: number, z: number): number;
  /** C2 surface height and unit normal. */
  surface(x: number, z: number, out: SurfaceSample): SurfaceSample;
  snow(x: number, z: number, out: SnowSample): SnowSample;
}

/* ---------------------------------------------------------------- physics */

/** Normalised body pose from the webcam. Skier's own left and right. */
export interface BodyPose {
  /** 0..1, how much the tracker trusts this frame. */
  confidence: number;
  /** Whole-body inclination, positive to the skier's right. */
  lean: number;
  /** Hip-to-shoulder angle relative to the legs, positive to the right. */
  angulation: number;
  /** 0 = standing tall, 1 = deep crouch. */
  flexion: number;
  /** Torso pitch, positive forward. */
  torsoPitch: number;
  /** Shoulder line rotation relative to the hips, positive to the right. */
  twist: number;
  /** 0 = feet parallel, 1 = full wedge. */
  wedge: number;
  /** Upper arm and forearm directions in the torso frame (x right, y up, z back). */
  arms: { upperL: V3; foreL: V3; upperR: V3; foreR: V3 };
  /** True during the frame in which a hop take-off was detected. */
  hop: boolean;
  /** A clear lean while the skier stands: turns on the spot, -1..1, positive to the right. */
  turn: number;
  /** Whole body turned sideways: a hockey stop to that side, -1..1, positive to the right. */
  stop: number;
  /** Arms spread out: a full stop, 0..1. */
  brake: number;
  /** Both hands swing down and back: a push with the poles. */
  push: boolean;
}

export interface ControlInput {
  /** -1 full left .. +1 full right. */
  steer: number;
  /** 0..1 rotate the skis across the direction of travel and skid. */
  brake: number;
  /** 0..1 snowplough. */
  wedge: number;
  /** 0..1 downhill tuck. */
  tuck: number;
  /** Held = compress, release = extend and jump. */
  jump: boolean;
  /** Pole or skating push on flats. */
  push: boolean;
  /** Held while standing: steps back or up the slope. */
  back: boolean;
  /** Airborne body rotation, -1..1 yaw and pitch. */
  airYaw: number;
  airPitch: number;
  /** 0 = pure physics, 1 = strong balance help. */
  assist: number;
  /** Set when the webcam drives the skier; overrides steer, tuck and wedge. */
  pose: BodyPose | null;
}

/** Samples along one ski, tail to tip. Stride 7: x, y, z, depth (m), load (N), slip (m/s), groomed (0..1). */
export const SEG_STRIDE = 7;

export interface SkiState {
  /** Point of the running surface under the boot centre. */
  pos: V3;
  /** Unit frame of the ski: fwd towards the tip, up away from the base, right = fwd x up. */
  fwd: V3;
  up: V3;
  right: V3;
  /** Signed edge angle to the snow surface, positive when the right edge bites. */
  edge: number;
  /** Total normal load, N. */
  load: number;
  /** Mean sideways slip speed of the loaded edge, m/s. */
  slip: number;
  /** Ski centre deflection from bending, metres. */
  flex: number;
  contact: boolean;
  /** The skier has picked this ski up for a step. */
  lifted?: boolean;
  segments: Float32Array;
}

/** Phase of SkierState.stroke at which the poles leave the snow. */
export const POLE_RELEASE = 0.4;

/** 'walk': on foot, the skis are carried. */
export type SkierMode = 'ski' | 'air' | 'crash' | 'lift' | 'idle' | 'walk';

/** Steps of a skier who does not glide. */
export interface Gait {
  /** side: side steps across the slope, herringbone: up the slope with the tips apart, back: small steps backwards, turn: stepping round on the spot, walk: on foot. */
  kind: 'none' | 'side' | 'herringbone' | 'back' | 'turn' | 'walk';
  /** Phase of the cycle, 0..1: the left foot swings in the first half, the right one in the second. */
  phase: number;
  /** Direction of side steps and of turning, -1 left .. 1 right. */
  side: number;
  /** Speed over ground, m/s; on foot negative when walking backwards. */
  speed: number;
}

/** How a skier uses a lift. Written by the lifts for the player and for the people in the queue, read by the pose solver. */
export interface LiftStance {
  kind: LiftType;
  /** queue: in line, board: from the gate to the loading line, ride: on the carrier, exit: getting off. */
  phase: 'queue' | 'board' | 'ride' | 'exit';
  /** Seat centre, cabin floor or hip point as in LiftRide.matrix; null while the skis stand on the snow as in `skis`. */
  seat: Float32Array | null;
  /** 0 standing .. 1 sitting. */
  sit: number;
  /** Safety bar in front of the skier, 0 up .. 1 down. */
  bar: number;
  /** Looks back for the coming carrier, -1 over the left .. 1 over the right shoulder. */
  look: number;
  /** Stem of a T-bar for two: to the right of the skier, m; 0 or none when it is between the legs. */
  stem?: number;
}

export interface SkierState {
  time: number;
  mode: SkierMode;
  /** Centre of mass. */
  com: V3;
  vel: V3;
  speed: number;
  /** Heading of the skis (mean). */
  heading: number;
  /** Left, right. */
  skis: [SkiState, SkiState];
  /** Inclination of the boots-to-CoM axis from the surface normal, positive to the right. */
  lean: number;
  /** Extra edging from ankles, knees and hips relative to that axis. */
  angulation: number;
  /** 0 = legs extended, 1 = fully flexed. */
  flexion: [number, number];
  /** Fore-aft position of the CoM relative to the boots, metres, positive forward. */
  foreAft: number;
  /** Upper-body yaw relative to the skis, positive to the right. */
  counter: number;
  /** What the skier has learned, 0 = first day .. 1 = racer; none = a trained skier. */
  skill?: number;
  tuck: number;
  wedge: number;
  /** Felt load, multiples of g. */
  g: number;
  airTime: number;
  /** Signed turn curvature of the CoM path in the surface plane, 1/m, positive right. */
  curvature: number;
  /** 0 = clean carve, 1 = full skid. */
  skid: number;
  /** World-space force breakdown for telemetry and the school mode, N. */
  forces: { gravity: V3; snowNormal: V3; snowLateral: V3; friction: V3; drag: V3 };
  /** Pole plant pulse: 0..1 for left and right. */
  polePlant: [number, number];
  /** Phase of the double-pole push from one plant to the next, 0..1; the poles press up to POLE_RELEASE; -1 while the skier does not push. */
  stroke: number;
  /** How deep the skier crouches for a jump, 0..1. */
  spring: number;
  /** Steps while standing, climbing or walking. */
  gait: Gait;
  /** Skis: 0 = on the feet or in the snow, 1 = on the shoulder, in between while changing. */
  carry: number;
  /** Where the skis lie on the snow while `carry` is between 0 and 1: left, right. */
  laid?: [Pick<SkiState, 'pos' | 'fwd' | 'up' | 'right'>, Pick<SkiState, 'pos' | 'fwd' | 'up' | 'right'>];
  /** Set while the skier queues for, rides on or leaves a lift. */
  lift?: LiftStance | null;
  /** Crash ragdoll: 15 points as x, y, z, valid in 'crash' mode. Order in docs/ARCHITECTURE.md. */
  ragdoll: Float32Array;
  /** Bases of the falling body, laid out as BodyShape.frames; valid in 'crash' mode. */
  ragdollFrames?: Float32Array;
  /** Poles of the falling skier, laid out as BodyShape.poles; valid in 'crash' mode. */
  ragdollPoles?: Float32Array;
  crashReason: string;
}

/** The body as it is drawn. The pose solver fills it every frame, so that a fall starts from the pose the player sees. */
export interface BodyShape {
  /** False on a lift, in a fall and before the first frame. */
  live: boolean;
  /** The 15 ragdoll points relative to the centre of mass: x, y, z. */
  points: Float64Array;
  /** Pelvis, chest, head, left boot, right boot: right, up, back axes, 9 numbers each. */
  frames: Float64Array;
  /** Left and right pole: unit vectors from the grip to the tip. */
  poles?: Float64Array;
  /** Skis of somebody on foot: middle of the binding relative to the centre of mass, then right, up, back axes, 12 numbers each. */
  skis?: Float64Array;
}

/** What a skier ran into. The normal points from the obstacle to the skier, in the ground plane. */
export interface Impact {
  nx: number;
  nz: number;
  /** Overlap of the obstacle with a circle of 0.28 m around the centre of mass, metres. */
  depth: number;
  /** Velocity of a person who was hit, m/s. */
  vx?: number;
  vz?: number;
  /** Axis of the obstacle and its radius, m, where they are known: the body then meets it exactly there. */
  x?: number;
  z?: number;
  r?: number;
}

/* ------------------------------------------------------------ environment */

export interface Environment {
  /** Local solar time in hours, 0..24. */
  hour: number;
  /** Day of year, 1..365. */
  day: number;
  /** 0 clear .. 1 overcast. */
  clouds: number;
  /** 0..1 snowfall intensity. */
  snowfall: number;
  /** Meteorological visibility, metres. */
  visibility: number;
  /** Wind vector, m/s. */
  wind: V3;
  snow: SnowConditions;
}

export type QualityLevel = 'mobile' | 'low' | 'medium' | 'high' | 'ultra';

export const RAGDOLL_POINTS = 15;
