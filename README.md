# CarveSim

A realistic ski simulator that runs in the browser. Real mountains from elevation surveys, real pistes and lifts from OpenStreetMap, skis and snow computed with physics. The game speaks Slovak and English.

![Skiing down a groomed piste](docs/screenshot.jpg)

[Slovensky](README.sk.md)

## Run it

You need Node.js 22 or newer and pnpm.

```
pnpm install
pnpm build
pnpm preview
```

For development use `pnpm dev`. On a Mac you can double-click `Hraj.command` after `pnpm install`. A browser with WebGL2 is enough; it runs best in Chrome.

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
| Join the queue of a lift; again: skip the waiting or the ride | E | X |
| Move up in the queue, get off at the red line | ↑ or W | right trigger |
| Take the skis off or put them on | F | B |
| Walk back to the run | hold F | hold B |
| Map, view, restart, pause | M, C, R, Esc | View, Y, hold RB, Menu |

### Skiing with a webcam

Turn on camera control in the settings, stand about two metres away and hold still for a moment. Leaning turns, squatting lowers the stance, a wide stance makes a snowplough, a jump is a jump. The picture is processed only on your computer and never sent anywhere.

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
