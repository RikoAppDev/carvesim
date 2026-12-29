# Skier: architecture

A browser ski simulator on real mountains. TypeScript, Three.js 0.188 (`WebGLRenderer`, WebGL2, own GLSL), own physics, Vite, pnpm.
WebGL2 is deliberate: it runs in every current browser, and all heavy work here (terrain, trails, particles) is solved with closed-form vertex maths and render-to-texture, so no compute shaders are needed.

Look: realistic alpine winter. Never stylised, cartoon or low-poly toy-like.

## Folders

| Folder | Content | May import |
|---|---|---|
| `src/core` | shared types and small maths | nothing |
| `src/world` | terrain sampling, decoding, synthetic test slope | core |
| `src/physics` | skier, ski and snow mechanics, ragdoll, AI pilot, solved runs between gates | core, world (no Three.js, no DOM) |
| `src/render` | renderer, terrain, snow, sky, trees, trails, particles, post | core, world, three |
| `src/character` | skier mesh, rig, crowd; pose solver with its movements: `poling`, `posture` (standing, steps, queue), `support` (hands on standing poles), `walking`, `riding` | core, three |
| `src/lifts`, `src/props` | lifts, stations, buildings, gates, nets, signs | core, world, three |
| `src/motion` | webcam body tracking | core, MediaPipe |
| `src/audio` | synthesised sound | core |
| `src/ui` | menus, HUD, map, texts (sk, en) | core |
| `src/game` | main loop, modes, input, integration | everything |
| `tools/terrain` | data pipeline (Python through `uv`) | - |
| `tools/check`, `tools/physics` | checks of the resort data, measurements of the skiing | - |
| `tools/character` | movements of the skier as contact sheets, and measures of joints, hands, feet, fit of the clothes and cost | - |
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
  /** Compiles everything in the scene and draws one hidden picture. Last step of building a resort. */
  prepare(): Promise<void>;
  /** The graphics card has let go of the context: at the moment of the loss, and as soon as there is a new one. */
  forget(): void;
  restore(canvas?: HTMLCanvasElement): Promise<void>;
  setEnvironment(env: Environment): void;
  setQuality(q: QualityLevel): void;
  resize(width: number, height: number, dpr: number): void;
  /** Persistent track in the snow. One call per ski per frame; `id` separates skiers and skis. */
  addTrack(id: number, ski: SkiState): void;
  /** Snow thrown up by an edge or a ski, driven by load and slip of the segments. */
  addSpray(ski: SkiState, vel: V3): void;
  /** Trees, walls and posts that keep skylight from the snow. Once per resort. */
  setStanding(things: Standing): void;
  /** Somebody who keeps skylight from the snow in the next picture. Once per picture for everybody. */
  addFigure(state: SkierState): void;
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
  findPlace(whole?: boolean): void;           // place and stance; `whole` = feet belong to the control
  calibrate(): Promise<boolean>;              // takes the stance of now, for those who press a key
  readonly advice: Advice; readonly stance: StanceFault | ''; readonly progress: number;   // the one next thing, 0..1 of the ring
  onReady: () => void;                        // neutral stance found, the body steers
  readonly hands: Hands; handsOn: boolean; onHand: (side: 'left' | 'right') => void; // a hand held up for a second
  readonly pose: BodyPose; readonly video: HTMLVideoElement; readonly landmarks: Float32Array;
  readonly status: 'off' | 'loading' | 'searching' | 'tracking' | 'error';
  readonly latencyMs: number;
  readonly error: '' | 'denied' | 'none' | 'busy' | 'lost' | 'tracker';
  onLost: () => void;                         // a running camera went away
}

The pose steers only when the tracker is calibrated; otherwise the keys do. Leaving the webcam mode turns the camera off. On foot (`src/motion/walk.ts`) a side lean turns and a forward bend walks. The way from the first picture to the run is described under [In front of the camera](#in-front-of-the-camera).

// src/audio/index.ts
export class AudioEngine {
  unlock(): Promise<void>; resume(): Promise<void>; suspend(): void; setVolume(master: number): void;
  update(state: SkierState, env: Environment, dt: number, near?: { lift: number; wind: number; rollers: number }, around?: readonly (readonly SkierState[])[]): void;
  play(name: Sound, force?: number): void;
}
```

Sounds that happen once (landing, a ski set down, bindings, knocks of a fall, lift gate, seat, bar) are found in the state by `src/audio/events.ts`, so whoever moves the skier need not know about sound. `suspend` silences the run but not the menus; a hidden page is silent altogether; no sample leaves the engine above -1 dBFS.

## Loading

| File | Content |
|---|---|
| `src/core/download.ts` | `Downloads`: queue by rank, 8 s limit without a byte, repeats with growing pauses, resumes with ranges, gives up after 21 s of silence or 8 attempts at one file that bring nothing new; `Meter`: a share that only grows |
| `src/core/files.ts` | `files`, the one queue of the game; `fetchFile`, `fetchJson`, `fetchImage`. Everything in `public/` that the game reads goes through it. Files that came in pieces are kept in the cache storage `pieces`, because browsers would load them again |
| `src/game/haul.ts` | what a resort needs until it can be skied, as progress in bytes |
| `src/world/load.ts` | unpacks the grids in workers while other files still arrive |
| `tools/build/` | names with hashes, page with its styles inside, `guard.js` and `start.js`, which fetch a broken page or program again |
| `tools/check/slow.mjs` | serves `dist` over a slow or shaky line with the headers of `vercel.json` |

Building a resort takes seconds of processor time on a phone, so everything long is a generator (`Work` in `src/core/slices.ts`) that yields every few milliseconds: grids, land textures, trees, lifts, houses, signs. `sliced` drives it while the page answers in between, `finish` runs it at once. A new builder that takes more than about 10 ms on a laptop has to yield too. Programs are compiled side by side before their first use (`ready` in `src/render/pass.ts`, `WorldRenderer.prepare`). `Game.alone` keeps building a resort and filling a new context apart.

The title stands in front of a picture (`#backdrop`) until the resort behind it is built. `Game.bring` is the only way to a resort: a start joins the download that is on its way, another resort stops it and keeps what has arrived. Promises of downloads never fail; `files.trouble` tells the menus that the line is gone.

## Display of the run

The picture belongs to the slope. The middle 70 % of the width between 25 % and 75 % of the height stays free of everything that stands, and nothing ever covers the skier.

| Element | Where | When |
|---|---|---|
| speed | upper left on a phone, lower left on a large screen | while moving; standing for 0.8 s puts altitude and slope in its place |
| clock, gap and place | at the speed | in a race; gap and place for 3 s at a split |
| way of a lift | in the place of the speed | on a lift |
| small map | upper right on a phone, lower right on a large screen | faint above 30 km/h unless another piste is near; not on a lift and not in a lesson |
| the line | upper edge | one message, hint or request at a time |
| stick | lower right corner | while there is something to steer; the setting `steer` puts it on the left and the button on the right |
| one button | the other lower corner | the jump, or what is most likely done next |

`src/ui/notices.ts` decides what stands on the line and knows nothing of the page. Messages (`GameUI.say`) come by rank: danger, race, rule, information. They stay for 2.5 s at most, the same rule is not repeated for 30 s, information waits until the skier is slower than 30 km/h. Hints stand until they are taken back: `GameUI.hint(name, text, { draw })` shows one, `GameUI.hint(name, null)` belongs to the moment in which the player has done it. `src/ui/hud.ts` draws the numbers and the line, `src/ui/hud.css` places them. Numbers have a dark edge instead of a box, so they can be read on snow and on rock.

## Fingers

| File | Content |
|---|---|
| `src/game/touch.ts` | `TouchState`: what the fingers on the glass mean, without browser. The stick stays in its corner; a finger that comes down within 1.7 radii of its middle steers. Everywhere else, and anywhere on a lift after the queue (`roam`), a finger looks around, and one on a button steers as long as no other one is on the stick. `nextMove`: the one thing most likely done next. `allMoves`: everything else, for the pause. `OneButton`: keeps that button without flicker and removes what a lift asked for in the frame in which it is over, also from under a finger. `setOff`: a push at a start first turns the skier into the run. `FirstRide`: the three hints of the first run |
| `src/ui/touch.ts` | `TouchLayer`: events of the browser, stick and buttons. Moves only `transform` and `opacity`, writes nothing that has not changed |
| `src/game/look.ts` | `Look`: the view as fingers, mouse and right stick turn it. Whoever turns it owns it (`mine`): it stays on a lift, while standing, lying and walking, and goes back 0.6 s after the last touch while skiing, within a second of setting off, and at a `call` (the chair comes, bar up, getting off, the player does something). `Game.turnView` holds these rules and the views that the game leads by itself |
| `src/game/input.ts` | keys, gamepad and fingers become one `ControlInput`; the last one used decides which signs are shown |
| `src/game/camera.ts` | `upright`: how much taller than wide the picture is. It moves the camera closer and opens the lens so that the skier, the slope ahead and the horizon fit |
| `src/game/occluders.ts` | `Occluders`: everything that can hide the skier or that the camera can run into, as upright boxes and capsules: trunks, buildings, nets with their bulge, stations, boards, and the carriers of lifts now and 0.4 and 0.8 s later. `free` casts a ball, `gap` measures the distance, `hidden` tests a line |
| `src/game/framing.ts` | `Framing`: keeps the skier in sight. It weighs 24 level views and 12 from high up, swings to an open side before something comes in between, comes nearer in front of the rest, and cuts when he is lost for 0.16 s. With nothing in the way it changes nothing. Where every view leads through a net, `CameraRig.veil` thins it out (`thinInSight` in `src/props/kit/material.ts`) |
| `src/game/shoulder.ts` | `overShoulder`: from the eyes, how far the view turns to a chair or bow that comes from behind, no further than it takes to see it. People nearer to the eye than a metre fade out (`faded` in `src/character/crowd.ts`) |
| `src/render/adaptation.ts` | `Adaptation`: weight of each picture in the exposure. After every cut of the camera (`WorldRenderer.cut`) the first pictures count in full, so that the exposure starts at its final value |
| `src/ui/phone.css` | classes on the page: `tall` (a phone upright), `wide` (on its side), `large` (everything else), `coarse` (fingers are the only pointer); `fingers` on the interface while fingers steer. Menus on small screens are here, the run is in `hud.css` |
| `src/ui/awake.ts` | keeps the screen on while somebody skis |

The stick answers on a curve: 7 % of the way is dead, half the steering lies at 70 %. It never moves. Nobody hits its middle without looking, so a thumb that comes down up to 0.35 radii beside it starts neutral there. In the air only a movement away from the middle turns or tucks, so letting the stick go does not spin the skier. A finger that the system takes away counts as lifted. Going to the background, turning the phone while moving, and a lost gamepad pause the game.

## In front of the camera

The player stands 2.5 m from the screen and never touches the computer, so everything there is said, confirmed and stopped without keys.

| File | Content |
|---|---|
| `src/motion/solve.ts` | 33 points to `Measure` (angles and lengths in trunk lengths) and, against a neutral stance, to `BodyPose` |
| `src/motion/framing.ts` | `Advisor`: the one thing that is wrong with the place, most important first |
| `src/motion/stance.ts` | `Calibrator`: refuses a stance that is not upright, names the reason, takes the average of a calm second and a half; `Centre` follows a slow drift while the player stands or skis straight |
| `src/motion/gestures.ts` | raised hands, held for a second |
| `src/motion/picture.ts` | brightness, taller camera formats, cameras that follow the face by themselves |
| `src/motion/figure.ts` | a body seen through a lens, for tests and measurements without a camera |
| `src/game/stage.ts` | `Stage`: place, practice, countdown, run, and the questions answered with a hand |
| `src/ui/stage.ts`, `setup.ts`, `signs.ts`, `camera.css` | the large layer: letters of 6 % of the picture height, one sentence at a time |
| `src/motion/recording.ts`, `src/game/recorder.ts` | with `?debug` the key N writes down the points of the body, never pictures, and saves them as a file |

`node tools/physics/run.mjs body` measures braking and turning of a figure in front of a noisy camera. `node tools/physics/run.mjs replay <file> [out.html]` plays a recording through the recognition as it is now and draws what it has seen.

A plough brakes by the distance of the feet, because the tracker does not see the heels. Spread arms are the stop that works without feet in the picture and without room for a turn.

The tracker is a guess from a flat picture and errs in two ways that the code puts right. Dark or loose clothes make it take the front of a body for its back: a real turn is seen from the side on the way, a mistake jumps at once and is turned round again (`turnRound`). Of feet below the picture it makes shorter legs inside the picture, so `advise` trusts the feet only when the tracker is sure of them.

## On foot and back to the run

| File | Content |
|---|---|
| `src/world/rock.ts` | bare rock at a point, the same rule as the snow shader; `Terrain.snow` turns it into high friction |
| `src/physics/walk.ts` | `Walker`: planted feet, speed from slope and snow, taking the skis off and putting them on |
| `src/game/spawns.ts` | places to stand: starts, jumps on the map, getting up between trees, search for a freeride line |
| `src/game/way.ts` | `WayFinder`: A* on a 2 m raster within 400 m, 3 ms per frame; `Guide` follows the way |
| `src/game/onfoot.ts` | the key for the skis, the way to the run on foot or left out in the dark (`skip`: when no way is found within 1.5 s, the nearest safe start), the mountain rescue |

Lifts: one clock per lift moves all its carriers, so slowing down can never make one of them jump.

| file | purpose |
|---|---|
| `src/lifts/loop.ts`, `drive.ts` | table of positions on the loop; stopping (1 m/s² at the rope) and starting again |
| `src/lifts/corral.ts`, `gates.ts` | lanes, gates and loading line from type, seats and capacity; what is drawn and what is solid |
| `src/lifts/queue.ts`, `people.ts` | who stands where, who goes to which carrier, side steps into a gap of the lane beside; reused figures for the crowd renderer |
| `src/lifts/ride.ts` | the player from the queue to the snow at the top: board, ride, get off in the window of ±0.9 s, or miss it |
| `src/lifts/alight.ts` | `Alighting`: the others on their way out of a cabin: in a file through the door, to a place beside the way, onto the skis, down to the run |
| `src/lifts/unload.ts` | way off the ramp: past the turning carriers, 1.5 m clear on either side, at 4 to 15 km/h without a key |
| `src/lifts/exit.ts` | planned way from the place of getting off to the piste, by either side of the wheel |
| `src/lifts/envelope.ts` | clearance envelope of all carriers after the Austrian and Bavarian rules named there; whatever is placed asks it first |
| `src/lifts/attendant.ts` | slows or stops a lift for somebody in the way; the carrier that still arrives pushes and does not pass through |
| `src/game/escort.ts` | leads a skier who got up in a station out of it by holding the keys |

`check:clearance` moves every carrier along all lifts, `check:getoff` rides them with every way of getting off, `check:guard` puts somebody in the way of the carriers, `check:company` skips rides and looks for the people who shared them, `check:afoot` follows everybody who walks out of a cabin: the legs move with the way, nobody stands in somebody else, the skis are put on and do not appear.

In mode `lift` `state.lift` tells the pose solver the phase, the seat and how far sitting down and the bar have moved (0 to 1); limbs are not animated in `src/lifts`.

In mode `walk` `state.skis[k]` is the pose of a boot (sole centre), `lifted` marks the swinging foot. `gait.phase` runs over two steps, the left foot swings in the first half; `gait.speed` is negative when walking backwards.

`state.carry` runs from 0 to 1 while the skis come off (2.6 s) and back to 0 while they go on (2.8 s); in between `state.laid` holds the skis on the snow. Share of that time at which the feet move:

| | first foot | second foot | bending down to the skis |
|---|---|---|---|
| off | 0.18 | 0.38 | 0.56 to 0.96, picks them up |
| on | 0.46 | 0.66 | 0 to 0.44, lays them down |

A skier who was put somewhere (start, restart, jump on the map, skis just put on, back up after a fall) is held at rest until the player steers, pushes, brakes or jumps, or until he has speed. A script that wants him to slide off without a key has to give him a speed.

While the skier is slow, branches between him and the camera thin out (`WorldRenderer.reveal`, `uFocus` in the tree shader); trunks stay.

## View from the eyes

`EyeView` (`src/game/eyes.ts`) is the camera in the head, `CameraRig` leads into it and out of it. `SkierAvatar.sight()` tells where the drawn eyes, ski tips and grips are, so the camera follows the drawn figure and not an estimate from the centre of mass.

- Place: the drawn eyes. Only what the head does beyond the speed of the skier is softened (60 1/s), so nothing lags behind at speed.
- Direction: a neck of its own. It goes along with 75 % of the twist between trunk and travel, looks a quarter of a second ahead on the arc, tilts with 28 % of the lean and never turns by itself faster than 74 degrees per second.
- Picture: the lower edge lies just below ski tips and grips, the upper one above the horizon. That takes 82 to 94 degrees on a slope; where both do not fit, the horizon stays. All angles are in `FRAME`.
- Body: `SkierAvatar.wear()` draws clothes and gear without head, goggles and neck. The whole meshes leave layer 0 but keep `SHADOW_LAYER`, so the shadow has a head. New meshes for the wearer must not get `SHADOW_LAYER`, or their shadow is drawn twice.
- On the way in, between helmet and eyes, only the skis are drawn: the camera would look into the collar.
- In a fall the camera leaves the head within 0.45 s and shows the skier from behind until the skis are back under the body.
- The near plane is 3 cm in the head and 15 cm outside. The depth buffer is reversed floating point, so the distance loses nothing.

## Ragdoll points

0 head, 1 neck, 2 pelvis, 3 L shoulder, 4 L elbow, 5 L hand, 6 R shoulder, 7 R elbow, 8 R hand, 9 L hip, 10 L knee, 11 L ankle, 12 R hip, 13 R knee, 14 R ankle.

## Braking and quick turns

`SkierSim` reads the brake in two ways, and `brakeTurn` (0 to 1) goes over from one to the other.

- **Stop**: without steering, for a stop shown to the camera, or below about 25 km/h the skis go across the path. The side is the steering key, else the turn that is running, else uphill, else the last turn. Who lets go wants to go on in the direction in which the stop began (`bound`, `minds`) and steers against what the stop has added.
- **Drifted turn**: with steering at speed the skis point 27 degrees or more further into the turn than the path runs. The snow pushes at right angles to them, so one force both bends the path and brakes. Where the edges cannot carry both, the turn comes first. When the brake is let go the skis swing back under the body, no faster than the body allows (`RETURN`), and the edges bite after 0.2 to 0.4 s.
- **From edge to edge**: `leanStart` and `leanStop` of the ski in `params.ts` say how fast the body starts and ends a lean. On the way across, the skis carry little, so the slower values of an ordinary ski count there, and the body rolls no faster than the load on the legs can hold it on its arc.

`node tools/physics/run.mjs steering course|mix|change|tap|stop` measures this on even slopes, `checks` how far a skier comes in one and two seconds, and `person` whether somebody who sees with a delay and does not know the line gets through the gates (`why=1` names the gates and the falls).

## Opponents in slalom and giant slalom

In the downhill the opponents are simulated skiers with a `Pilot`. Between gates they ski a run that was solved before the start:

| file | purpose |
|---|---|
| `src/physics/gateline.ts` | `GateMap`: way of the feet round the turning poles, least squares with continuous curvature on the real snow |
| `src/physics/gaterun.ts` | `GateRun`: speed from gravity, air, friction, pushes and drifts within the measured grip (`HOLD`, `ROLL`); centre of mass as a balanced inverted pendulum; `write(state, t)` fills the whole `SkierState` |
| `src/game/gatefield.ts` | five racers of different skill, line and limits; a faster one holds back behind the one ahead |
| `src/game/opponents.ts` | `GateOpponents`: refines one run per frame during the countdown, moves the racers, and hands them over |

As soon as somebody touches a racer or is about to be in the way, `SkierSim.resume(run.flow)` goes on from the same position, speed, edges and posture. The racer is an ordinary skier of `Traffic` from then on, is out of the race (`Race.retire`) and skis down beside the gates.

`node tools/physics/run.mjs gates SL seed=2` measures the runs against snow, grip, balance and legs, `grip` measures what the skis hold. After a change of the ski model run `grip` and correct `HOLD` and `ROLL`.

## Falls

The falling body is an articulated tree of 16 rigid segments (`articulated.ts`), shaped, jointed and put on the snow in `fallbody.ts`. `reflexes.ts` moves it only by joint torques within human limits; `getup.ts` plans the way back onto the skis. `ragdoll.ts` is the door for everybody else:

- `meet(state, kind, hit)` puts a trunk, pole, marker or person in the way, in any step; `clear()` takes it away; `mesh` is the safety net the body lies in.
- `rest` tells when the body has come to rest, which skis are still on and where the others lie. With `SkierSim.getsUp = false` the skier stays down until `standUp()`.
- `lite` halves the rate of the steps for the crowd.

`node tools/physics/run.mjs falls 200` checks 200 random falls against the limits of joints, snow, time and head contact.
`node tools/physics/run.mjs ../character/garment` measures how deep trousers, boots and jacket go through each other in every movement.

The skirt of the jacket is corrected in the vertex shader (`src/character/drape.ts`): it hangs from the hips, never sinks below the trousers under it, and goes with the thigh when the hip bends. A new shader for the jacket has to include the same rule, otherwise the trousers come through.

## Light on the snow

Snow in the shade shows nothing but skylight, so skylight has a direction, a horizon and bodies that block it:

| file | purpose |
|---|---|
| `src/render/skylight.ts` | per place and colour channel the vector B = integral of L(w) w dw over the hemisphere above the slope: sky above the real horizon, lit slopes below it. The irradiance of any furrow is dot(B, n). Two grids of 400 x 400, refreshed in slices when the hour or the weather changes |
| `src/render/contact-shade.ts` | share of the sky that bodies take from the snow: a texture array with windows of 8 m (player), 72 m (figures) and 336 m (trees, walls, posts), filled with closed-form occluders |
| `src/render/snow-material.ts` | corduroy, seams, worn snow and tracks as slopes and openness; every place multiplies B by its openness and the contact shade |
| `src/render/detail.ts` | tiled heights of the snow surface; the third layer is a piste after a day of skiing, laid along the fall line in patches |

The snow shader uses 15 of the 16 texture units that WebGL2 guarantees for one shader stage. The 32 units for both stages together are what `WorldRenderer.units` tells the library to count against. Something new has to share a texture with something that is there.

`tGroom` holds the distance from the middle of the groomed run at each node: 15 bits in steps of 4 mm, 0 for none. The top bit marks the run that lies on top where two meet; its last pass ends in a clean edge.

Trees beyond 640 m are blended with their true coverage instead of masked, because a crown there is only a few pixels wide.

## Phones

The level `mobile` (`src/render/quality.ts`) is chosen by itself on touch devices (`firstLevel` in `src/render/power.ts`). Their chips draw in tiles and share memory and heat with the processor, so what counts is pixels, bytes per pixel and loads and stores of targets, not triangles.

| Subject | Rule |
|---|---|
| Picture | 0.7 million pixels at most, 1.46 per point of a 390 x 844 screen, the canvas has the same size, ten bits per colour (`packHdr`, `uPack`), four samples resolved inside the tile, no enlarging pass |
| Targets | shadow maps have 16 bits and no colours (`depthOnly` in `Cascades`). No pass calls `invalidateFramebuffer`: the browser clears the canvas itself, and ANGLE on Metal, which is what Safari and Chrome on a Mac draw with, ends the pass at each call, which costs more than the fetch it saves |
| Heights | 16 bits with base and step per block of 8 x 8 (`HeightGrid`, `R16UI` in the shader): 1 to 3 mm. Bytes that repeat live in `ByteGrid` |
| Memory of the page | whatever has reached the graphics card is let go of. `onlyOnCard(texture, fill)` in `src/core/pictures.ts` keeps a function that makes it again, `onlyOnGpu` does the same for houses |
| Houses | outer shapes in far blocks, everything else only around the camera (`Buildings.update`) |
| Shadows | `Cascades` collects casters in a flat list by kind; each kind has its own depth material, because the library builds the key of a program anew when one material changes between single, instanced and skinned meshes |

No extension is taken for granted. Without targets of 32-bit floats the sweep of the mountain shadow writes the bits of floats as integers; no texture of 32-bit floats is ever filtered by the card; without `EXT_clip_control` depth runs the usual way; without WebGL2 or any float target `src/ui/lost.ts` says so instead of an empty page.

`Pace` in `src/render/power.ts` is the regulator. It learns the pace of the display (30 to 165 Hz, also when it changes), compares it with the work of processor and graphics card for one picture (`GpuWatch` measures the latter with fences where there is no timer query), and takes away 6 % of each side, or other skiers when the processor is what cannot follow. After the first 14 s it takes at most one step in 20 s; a step that has failed twice is never tried again.

A lost context: `Game.drop` stops the run and shows the message, `WorldRenderer.forget` lets go of all objects at once, because the browser refuses to delete them once there is a new context; shared things that may be outside the scene at that moment register with `letGo`. `Game.mend` fills the new one from what is in the page, without a download, tracks included. If the browser never gives the context back, the button moves the game to a new canvas.

With `?debug` the game shows level, step, resolution, pictures per second, work of processor and graphics card, losses and memory.

| Part (390 x 844 at 3 device pixels) | Budget |
|---|---|
| Shaded pixels over all passes | 3 million |
| Texture reads | 23 million |
| Loads and stores of targets | 30 MB |
| Main thread at a fourth of a laptop's speed | 10 ms, 14 ms for 95 % |
| Page and graphics card together | 350 MB, 500 MB while loading |
| Longest task while loading, at a fourth of the speed | 0.5 s |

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
| First visit until the start | 11.5 MB for Jasná; code without MediaPipe under 1 MB gzip |

Hitches count more than averages: no frame above 25 ms while skiing.

## Style

- Comments only where the code cannot say it: units, sources of formulas, non-obvious maths.
- Assets: own work, CC0, MIT or CC BY, with the credit in `public/CREDITS.md`.
