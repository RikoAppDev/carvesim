# CarveSim

A realistic ski simulator that runs in the browser. Real mountains from elevation surveys, real pistes and lifts from OpenStreetMap, skis and snow computed with physics. The game speaks English and Slovak.

![Skiing down a groomed piste](docs/screenshot.jpg)

[Slovensky](README.sk.md)

## Run it

You need Node.js 22 or newer and pnpm.

```
pnpm install
pnpm build
pnpm preview
```

For development use `pnpm dev`. On a Mac you can double-click `Hraj.command` after `pnpm install`. A browser with WebGL2 is enough; on a computer it runs best in Chrome. Phones and tablets have [touch controls](#touch).

## What is in it

| Mode | Content |
|---|---|
| Free skiing | a whole resort with working lifts, open terrain and other skiers |
| Races | downhill, giant slalom and slalom against up to five computer opponents or against the clock, split times |
| Ski school | eight lessons from the basic stance to a jump, with live advice on technique |

Resorts: Jasná, Wengen (Lauberhorn), Kitzbühel (Streif), Verbier (Bec des Rosses), St. Moritz (Corviglia).

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Turn | ← → or A D | left stick |
| Push off and skate, then tuck; uphill: herringbone steps | ↑ or W | right trigger |
| Skid to brake, with a turn key to that side; standing: side steps up the hill | ↓ or S | left trigger |
| Snowplough; standing across the hill: sideslip | Shift or Q | left bumper |
| Jump (hold and release) | Space | A |
| Join the queue of a lift; again: skip the waiting, the ride or the walk out | E | X |
| Off the runs, on foot or standing: skip to the run | E | X |
| Move up in the queue, get off at the red line | ↑ or W | right trigger |
| Take the skis off or put them on | F | B |
| Walk back to the run | hold F | hold B |
| Map, view, restart, pause | M, C, R, Esc | View, Y, hold RB, Menu |

### Touch

One thumb is enough. The other one can look around meanwhile.

| Action | Fingers |
|---|---|
| Turn | put the right thumb on the stick in the lower corner and slide it sideways; lift it and the skis run straight |
| Push off, then tuck; move up in a queue, get off a lift | slide up |
| Brake; all the way down: stop across the slope | slide down |
| Jump | hold and release the jump button, sliding on it steers |
| Look around | drag anywhere beside the stick, on a lift anywhere at all |
| Take a lift, get on and off, skip the ride or the walk, skip to the run, skis on | one button in the place of the jump button, when it is of use |
| Map | tap the small map |
| Skis off, view, leave a queue, rules on the slope | in the pause |
| Stick on the left, buttons on the right | *Steering thumb* in the settings |

A laptop with a touch screen shows these controls from the first touch in the game until the next key. So far they were tested with simulated fingers in Chromium, in WebKit and in Safari of the iPhone simulator, not yet on real phones.

### Skiing with a webcam

On a computer, open *Ski with your camera*, choose a run and step back. Put the laptop on a table 70 to 80 cm high with the screen upright and stand 2.5 to 3 m away, so that the camera sees you from head to toe. The game tells you what to correct, calibrates by itself as soon as you stand straight, lets you practise the moves and counts down. After that you need neither keys nor mouse.

| Move | What it does |
|---|---|
| Lean to a side | turn |
| Crouch and bend forward | tuck |
| Feet wide, heels out | plough |
| Turn the whole body sideways | hockey stop |
| Spread both arms | full stop |
| Swing both arms down | push off with the poles |
| Jump | jump |
| Hold a hand up for a second | pause; in menus the right hand confirms and the left one leaves |
| Leave the picture | pause; you go on when you are back |

With less room, from about 1.5 m, you can ski without your feet in the picture. The trunk steers and spread arms stop you; plough, hockey stop and jump are not available then. The picture is processed only on your computer and never sent anywhere.

## How it works

- **Skis and snow.** Each ski is a bending beam with its real sidecut. It presses into the snow piece by piece; the forces of every piece decide whether it carves or skids. The skier balances on two legs, 600 steps a second.
- **Body.** The posture is solved from the physics: the centre of mass of the drawn body lies where the physics needs it.
- **Mountains.** Terrain comes from national elevation surveys, prepared by the scripts in `tools/terrain`.
- **Graphics.** Three.js with own shaders for snow, tracks, spray, forest and sky.

More in `docs/ARCHITECTURE.md` and `docs/DATA-FORMAT.md`. Checks: `pnpm test`, `pnpm typecheck`, `pnpm check:spawns`, `pnpm check:walk`.

## How it was made

The game was built with AI: Claude Opus 5.6 wrote the code, Claude Sonnet 5.6 helped to find the elevation data and checked the repository.

## Licences

Copyright © 2026 RikoAppDev. The code and own artwork are open source under the [GNU Affero General Public License, version 3](LICENSE). You may use, study, change and share them. If you pass the game on, or let others play a changed version over a network, you must offer them the complete source code under the same licence. For other terms write to hello@rikoapp.dev.

Bug reports and ideas are welcome as issues. Please ask before you prepare a pull request.

The licence does not cover the data and assets of others: the resort data in `public/resorts` is under its own terms ([details](public/resorts/LICENSE.md)), and all sources are listed in [`public/CREDITS.md`](public/CREDITS.md).

Unofficial project, not affiliated with or endorsed by any resort, race organiser or federation. Names are used only to describe real places. The game is for fun and does not replace a ski instructor.
