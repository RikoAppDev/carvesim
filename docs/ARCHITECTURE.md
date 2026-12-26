# Skier: architecture

A browser ski simulator on real mountains. TypeScript, Three.js 0.188 (`WebGLRenderer`, WebGL2, own GLSL), own physics, Vite, pnpm.
WebGL2 is deliberate: it runs in every current browser, and all heavy work here (terrain, trails, particles) is solved with closed-form vertex maths and render-to-texture, so no compute shaders are needed.

Look: realistic alpine winter. Never stylised, cartoon or low-poly toy-like.

## Folders

| Folder | Content | May import |
|---|---|---|
| `src/core` | shared types and small maths | nothing |
| `src/world` | terrain sampling, decoding, synthetic test slope | core |
| `src/physics` | skier, ski and snow mechanics, ragdoll, AI pilot | core, world (no Three.js, no DOM) |
| `src/render` | renderer, terrain, snow, sky, trees, trails, particles, post | core, world, three |
| `src/character` | skier mesh, rig, pose solver, crowd | core, three |
| `src/lifts`, `src/props` | lifts, stations, buildings, gates, nets, signs | core, world, three |
| `src/motion` | webcam body tracking | core, MediaPipe |
| `src/audio` | synthesised sound | core |
| `src/ui` | menus, HUD, map, texts (sk, en) | core |
| `src/game` | main loop, modes, input, integration | everything |
| `tools/terrain` | data pipeline (Python through `uv`) | - |
| `tools/check`, `tools/physics` | checks of the resort data, measurements of the skiing | - |
| `tools/textures`, `tools/fonts` | scripts behind the tree and rock textures and the interface font | - |

## Module entry points

```ts
// src/physics/index.ts
export class SkierSim {
  constructor(terrain: TerrainSampler, opts?: { detail?: 'full' | 'lite'; params?: Partial<SkierParams> });
  readonly state: SkierState;                 // live object, reused, never reallocated
  reset(x: number, z: number, heading: number, speed?: number): void;
  step(dt: number, input: ControlInput): void; // any dt; fixed substeps inside, state interpolated to now
  crash(reason: string): void;
  /** External force on the CoM (drag lift, collision), N, for the next step call. */
  applyForce(x: number, y: number, z: number): void;
}
export class Pilot {                          // AI skier: follows a line with a given skill
  constructor(line: number[], opts: { skill: number; style: 'school' | 'cruise' | 'carve' | 'race'; width: number; seed: number });
  drive(state: SkierState, terrain: TerrainSampler, out: ControlInput): void;
}
export function neutralInput(): ControlInput;

// src/render/index.ts
export class WorldRenderer {
  constructor(canvas: HTMLCanvasElement, quality: QualityLevel);
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  setResort(resort: Resort, terrain: Terrain): Promise<void>;
  setEnvironment(env: Environment): void;
  setQuality(q: QualityLevel): void;
  resize(width: number, height: number, dpr: number): void;
  /** Persistent track in the snow. One call per ski per frame; `id` separates skiers and skis. */
  addTrack(id: number, ski: SkiState): void;
  /** Snow thrown up by an edge or a ski, driven by load and slip of the segments. */
  addSpray(ski: SkiState, vel: V3): void;
  update(dt: number, time: number, focus: V3): void;
  render(): void;
  readonly stats: { fps: number; cpuMs: number; drawCalls: number; triangles: number };
}

// src/character/index.ts
export class SkierAvatar {
  static load(): Promise<void>;               // shared assets, once
  constructor(opts: { outfit: number; seed: number; race?: boolean });
  readonly object: THREE.Object3D;
  update(state: SkierState, dt: number, pose?: BodyPose | null): void;
  setLift(seat: THREE.Matrix4 | null, kind?: LiftType): void;  // sits or stands on a lift
}
export class Crowd {                          // many AI skiers, instanced, LOD
  constructor(scene: THREE.Object3D, max: number);
  update(states: readonly SkierState[], dt: number, camera: THREE.Camera): void;
}

// src/motion/index.ts
export class BodyTracker {
  start(): Promise<void>; stop(): void;
  calibrate(): Promise<boolean>;              // neutral stance, about 2 s
  readonly pose: BodyPose; readonly video: HTMLVideoElement; readonly landmarks: Float32Array;
  readonly status: 'off' | 'loading' | 'searching' | 'tracking' | 'error';
  readonly latencyMs: number;
}

// src/audio/index.ts
export class AudioEngine {
  resume(): Promise<void>; setVolume(master: number): void;
  update(state: SkierState, env: Environment, dt: number, near?: { lift: number }): void;
  play(name: 'gate' | 'start' | 'beep' | 'finish' | 'crash' | 'click' | 'miss'): void;
}
```

## Ragdoll points

0 head, 1 neck, 2 pelvis, 3 L shoulder, 4 L elbow, 5 L hand, 6 R shoulder, 7 R elbow, 8 R hand, 9 L hip, 10 L knee, 11 L ankle, 12 R hip, 13 R knee, 14 R ankle.

## Budgets (2560 x 1440, quality high)

| Part | Budget |
|---|---|
| Whole frame | 8.3 ms (120 fps); must hold 60 fps on a 4-year-old laptop at medium |
| Main thread total | 4 ms |
| Player physics | 0.5 ms |
| 40 AI skiers physics | 1.2 ms |
| Render submission | 1.5 ms, under 150 draw calls |
| GPU | 7 ms |
| Garbage per frame | none in steady state: reuse vectors and typed arrays |
| Resort download | 15 MB; code without MediaPipe under 1 MB gzip |

Hitches count more than averages: no frame above 25 ms while skiing.

## Style

- Comments only where the code cannot say it: units, sources of formulas, non-obvious maths.
- Assets: own work, CC0, MIT or CC BY, with the credit in `public/CREDITS.md`.
