# Resort data format

One folder per resort: `public/resorts/<id>/`. Types are in `src/core/types.ts`, decoding in `src/world/codec.ts`, packing in `src/core/pack.ts`.

| File | Content | Values |
|---|---|---|
| `meta.json` | `ResortMeta` | plain JSON, coordinates rounded to 0.1 m |
| `core.bin` | elevation, `meta.core` grid, 2 m cell | millimetres above `baseAltitude`; steps of 1 mm on the pistes and up to 6 m beside them, 10 mm elsewhere |
| `far.bin` | horizon elevation, `meta.far` grid, about 30–40 m cell, about 40 x 40 km | millimetres above `baseAltitude` in steps of 100 mm |
| `pistedist.bin` | signed distance to the piste edge | `128 + 4 * metres`, clamped 0..255, positive inside |
| `pistedir.bin` | grooming direction | `angle / PI * 256`, undirected line, `atan2(z, x)` |
| `canopy.bin` | mean canopy height | 0.25 m steps, whole metres only, 0 = no forest |
| `trees.bin` | single trees | gzip of planes: x lo, x hi, z lo, z hi (0.1 m from the core origin), height (0.2 m), seed; sorted by 64 m cell |

World frame: metres, X east, Z south, Y up, origin at the centre of the core area, local tangent plane at that point.
Rows go north to south, columns west to east. The far grid must agree with the core grid inside the core area.

## Packed grids

The five grids are losslessly packed integers; only the two height grids are rounded before.

| Part | Content |
|---|---|
| magic | `CSG1` |
| header | variable-length integers: columns, rows, unit, fine step, coarse step, mask limit, bands, then the length of each band |
| band | rows that can be unpacked without the others: a map of empty 16 x 16 tiles where that pays, frequency tables, the coded stream |

A sample is predicted from its neighbours above and to the left by five simple predictors, weighted by how well each did next to it, and only the difference is stored. Differences are range coded (rANS, 12-bit tables) in 60 contexts chosen by how rough the ground around is. The decoder ends in a known state, so damage is noticed.

`core.bin` has two steps: fine where `pistedist.bin` is at least the mask limit, coarse elsewhere. So `pistedist.bin` is needed first. It has four bands, which the game unpacks side by side in workers.

| | sample | surface | slope | curvature |
|---|---|---|---|---|
| pistes and 6 m beside | exact | 0.2 mm rms, 3.6 mm at most, at the outer edge only | 0.01° rms | 0.0001 1/m rms |
| open ground | 5 mm at most | 1.5 mm rms, 5 mm at most | 0.07° rms, 0.2° at most | 0.0012 1/m rms, 0.0045 at most |
| horizon | 50 mm at most | 14 mm rms | 0.03° rms | 0.00003 1/m rms |

`pnpm data:pack [resort...]` packs what `build.py` has written, prints these errors and leaves packed files alone, because rounding twice would add up. `install.py` calls it. `node tools/terrain/pack.ts plain <file>` writes the form of `build.py`: heights as Lorenzo residual `v - (left + up - upLeft)`, zigzag, three byte planes; bytes as horizontal delta per row. The game reads that form too, compressed with gzip.

## Names in the build

`vite build` (`tools/build/site.ts`) puts the first 8 digits of the SHA-256 of each file into its name, for example `core.07810449.bin`, and gives the program the list with the lengths. `vercel.json` lets browsers keep such files for good. A program therefore never meets files of another version. `public/models/skier.bin` is rearranged and compressed at the same moment (`src/core/mesh-pack.ts`).

## Freeride starts

A freeride entry of `spawns` has `slope`, the slope at the start in degrees, and `line`, a skiable way down as x, z pairs in steps of 6 m. `pnpm data:freeride [resort...]` finds both and moves the start to the nearest suitable place; it is the last step after `build.py` and `install.py`. The line:

- starts on 20 to 38 degrees and is free of rock, trees and ground above 42 degrees for 6 m on both sides, over 300 m or down to gentle ground;
- runs down the face that the heading of the start points to, at least 28 m from groomed runs;
- was skied 16 times by the leisure pilot without touching anything.

A line without a fault stays as it is; `force` searches again. The game searches itself when a freeride start has no line, but without the test rides.

`pnpm check:spawns` checks every start of every resort in `index.json`, `pnpm check:walk` sends a skier back to a run from 15 places per resort at three depths of new snow. For one resort: `RESORT=jasna pnpm check:spawns`.

## Surface

The surface the game uses is the uniform cubic B-spline of these samples plus the snow relief from `src/world/relief.ts`.
