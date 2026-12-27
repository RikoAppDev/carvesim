# Resort data format

One folder per resort: `public/resorts/<id>/`. Types are in `src/core/types.ts`, decoding in `src/world/codec.ts`.

| File | Content | Encoding (then gzip level 9) |
|---|---|---|
| `meta.json` | `ResortMeta` | plain JSON, coordinates rounded to 0.1 m |
| `core.bin` | elevation, `meta.core` grid, 2 m cell | int32 millimetres above `baseAltitude`; Lorenzo residual `v - (left + up - upLeft)` with 0 outside the grid; zigzag; three byte planes low, mid, high |
| `far.bin` | horizon elevation, `meta.far` grid, about 30–40 m cell, about 40 x 40 km | same as `core.bin` |
| `pistedist.bin` | signed distance to the piste edge | `128 + 4 * metres`, clamped 0..255, positive inside; horizontal byte delta per row |
| `pistedir.bin` | grooming direction | `angle / PI * 256`, undirected line, `atan2(z, x)`; horizontal byte delta per row |
| `canopy.bin` | mean canopy height | 0.25 m steps, 0 = no forest; horizontal byte delta per row |
| `trees.bin` | single trees | planes: x lo, x hi, z lo, z hi (0.1 m from the core origin), height (0.2 m), seed; sorted by 64 m cell |

World frame: metres, X east, Z south, Y up, origin at the centre of the core area, local tangent plane at that point.
Rows go north to south, columns west to east. The far grid must agree with the core grid inside the core area.

## Freeride starts

A freeride entry of `spawns` has `slope`, the slope at the start in degrees, and `line`, a skiable way down as x, z pairs in steps of 6 m. `pnpm data:freeride [resort...]` finds both and moves the start to the nearest suitable place; it is the last step after `build.py` and `install.py`. The line:

- starts on 20 to 38 degrees and is free of rock, trees and ground above 42 degrees for 6 m on both sides, over 300 m or down to gentle ground;
- runs down the face that the heading of the start points to, at least 28 m from groomed runs;
- was skied 16 times by the leisure pilot without touching anything.

A line without a fault stays as it is; `force` searches again. The game searches itself when a freeride start has no line, but without the test rides.

`pnpm check:spawns` checks every start of every resort in `index.json`, `pnpm check:walk` sends a skier back to a run from 15 places per resort at three depths of new snow. For one resort: `RESORT=jasna pnpm check:spawns`.

## Surface

The surface the game uses is the uniform cubic B-spline of these samples plus the snow relief from `src/world/relief.ts`.
