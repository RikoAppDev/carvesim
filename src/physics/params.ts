import type { SkiType } from '../core/ui';

/** Geometry and stiffness of one ski. SI units. */
export interface SkiPreset {
  name: string;
  /** Overall length, m. */
  length: number;
  /** Sidecut radius, m. */
  radius: number;
  /** Width under the boot, m. */
  waist: number;
  /** Distance from the boot centre to the front end of the running edge, m. */
  front: number;
  /** Distance from the boot centre to the rear end of the running edge, m. */
  rear: number;
  /** Height of the unloaded centre above the contact points, m. */
  camber: number;
  /** Tip height of the shovel above the running surface, m. */
  tip: number;
  /** Flexural rigidity E*I under the boot, N m2. */
  stiffness: number;
  /** Mass of ski, plate and binding, kg. */
  mass: number;
  /**
   * Penetration at which a slightly rounded, vibrating edge carries half of the ideal platform force, m.
   * Small for race-tuned edges.
   */
  bluntness: number;
  /** Extra equilibrium friction factor of the base (race wax and structure below 1). */
  glide: number;
  /** Technique that goes with the ski: largest lean (rad), turning rate (rad/s) at full steer, speed from which turns are only carved (m/s). */
  maxLean: number;
  turnRate: number;
  carveFrom: number;
  /** The same speed while the turns follow each other quickly, m/s, and the largest lean in them, rad. */
  swingTo: number;
  swingLean: number;
  /** Angular acceleration with which a change of lean begins and ends, rad/s2. */
  leanStart: number;
  leanStop: number;
}

/*
 * Lengths, radii and waists follow the current FIS limits (GS 30 m, DH 50 m).
 * E*I: 300-450 N m2 under the boot and a few tens at the ends, the usual range of three-point and
 * SMAD tests (Truong et al., "A method for measuring the bending and torsional stiffness distributions of alpine skis").
 */
export const SKIS: Record<SkiType, SkiPreset> = {
  allmountain: {
    name: 'All-mountain 172', length: 1.72, radius: 15.5, waist: 0.076, front: 0.79, rear: 0.71,
    camber: 0.004, tip: 0.05, stiffness: 330, mass: 3.4, bluntness: 0.0013, glide: 1, maxLean: 0.72, turnRate: 1.9, carveFrom: 12.9, swingTo: 18, swingLean: 0.72, leanStart: 8, leanStop: 4.5,
  },
  slalom: {
    name: 'Slalom 165', length: 1.65, radius: 13, waist: 0.067, front: 0.76, rear: 0.7,
    camber: 0.005, tip: 0.045, stiffness: 380, mass: 4, bluntness: 0.0005, glide: 0.95, maxLean: 1.08, turnRate: 3.4, carveFrom: 11, swingTo: 18, swingLean: 0.95, leanStart: 14, leanStop: 9,
  },
  giant: {
    name: 'Giant slalom 190', length: 1.9, radius: 30, waist: 0.066, front: 0.88, rear: 0.8,
    camber: 0.004, tip: 0.045, stiffness: 430, mass: 4.6, bluntness: 0.0005, glide: 0.92, maxLean: 1.08, turnRate: 2.6, carveFrom: 11.5, swingTo: 18, swingLean: 0.72, leanStart: 14, leanStop: 9,
  },
  downhill: {
    name: 'Downhill 218', length: 2.18, radius: 50, waist: 0.068, front: 1.02, rear: 0.92,
    camber: 0.004, tip: 0.05, stiffness: 520, mass: 5.4, bluntness: 0.0005, glide: 0.88, maxLean: 1.04, turnRate: 2, carveFrom: 11.5, swingTo: 18, swingLean: 0.62, leanStart: 14, leanStop: 9,
  },
  freeride: {
    name: 'Freeride 186', length: 1.86, radius: 20, waist: 0.108, front: 0.8, rear: 0.74,
    camber: 0.002, tip: 0.07, stiffness: 300, mass: 4, bluntness: 0.0015, glide: 1, maxLean: 0.7, turnRate: 1.8, carveFrom: 12.9, swingTo: 18, swingLean: 0.7, leanStart: 8, leanStop: 4.5,
  },
};

export interface SkierParams {
  ski: SkiType;
  /** Skier without feet, shanks and equipment, kg. */
  bodyMass: number;
  /** Boot, foot and the lower half of the shank, kg per leg (the ski is added from its preset). */
  bootMass: number;
  /** Drag area Cd*A standing in a relaxed stance, m2. */
  cdaUpright: number;
  /** Drag area in a downhill tuck, m2. */
  cdaTuck: number;
  /** Peak force of both legs together, multiples of body weight. */
  legStrength: number;
  /** Largest hip, knee and ankle angulation, rad. */
  maxAngulation: number;
  /** Largest lean the skier aims for at full steer, rad. Default from the ski: race skis come with race technique. */
  maxLean: number;
  /** Fastest turning of the path at full steer, rad/s. */
  turnRate: number;
  /** Speed from which full steering gives a purely carved turn, m/s. */
  carveFrom: number;
  /** The same speed in the rhythm of short swings, m/s, and the largest lean in them, rad. */
  swingTo: number;
  swingLean: number;
  /** Angular acceleration with which a change of lean begins and ends, rad/s2. Default from the ski. */
  leanStart: number;
  leanStop: number;
  /** Peak yaw torque of one leg, N m. */
  yawTorque: number;
  /** Air density override, kg/m3; computed from altitude and temperature when null. */
  airDensity: number | null;
  /** Distance between the boots in a parallel stance, m. */
  stance: number;
}

/*
 * Drag areas: 0.3-0.95 m2 over all postures (Thompson, Friess and Knapp 2001); 0.15-0.22 m2 in a race tuck.
 * Leg strength: isometric leg extension of trained skiers is about 3-4 body weights for both legs.
 */
export const DEFAULT_PARAMS: SkierParams = {
  ski: 'allmountain',
  bodyMass: 74,
  bootMass: 4.6,
  cdaUpright: 0.58,
  cdaTuck: 0.185,
  legStrength: 3.6,
  maxAngulation: 0.52,
  maxLean: 0.72,
  turnRate: 1.9,
  carveFrom: 12.9,
  swingTo: 18,
  swingLean: 0.72,
  leanStart: 8,
  leanStop: 4.5,
  yawTorque: 55,
  airDensity: null,
  stance: 0.32,
};

/** Between gates the turns stay carved, however quickly they follow each other. */
export const raceParams = (ski: SkiType): Partial<SkierParams> => ({ ski, swingTo: SKIS[ski].carveFrom, swingLean: SKIS[ski].maxLean });

export const G = 9.81;
