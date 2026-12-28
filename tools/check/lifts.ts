import { Object3D } from 'three';
import type { Resort } from '../../src/core/types';
import { felled, Ground } from '../../src/game/ground';
import { LiftSystem } from '../../src/lifts';
import { stationZones } from '../../src/lifts/layout';
import { Props } from '../../src/props';
import { cleared } from '../../src/props/aisle';
import { Terrain } from '../../src/world/terrain';

/** A page without pixels: signs are laid out, nothing is painted. */
function blankPage(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.document) return;
  const context = (canvas: object) =>
    new Proxy({ canvas, measureText: () => ({ width: 10 }), getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) } as Record<string, unknown>, {
      get: (t, k: string) => t[k] ?? (() => context(canvas)),
      set: () => true,
    });
  g.ImageData = class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) {
      this.data = new Uint8ClampedArray(width * height * 4);
    }
  };
  g.document = {
    fonts: { check: () => true },
    createElement: () => {
      const canvas: Record<string, unknown> = { width: 1, height: 1, style: {} };
      canvas.getContext = () => context(canvas);
      return canvas;
    },
  };
}

/** The lifts of a resort with everything solid around them, built in the order of the game. */
export function buildLifts(resort: Resort) {
  blankPage();
  const terrain = new Terrain(resort);
  const lifts = new LiftSystem(new Object3D(), resort, terrain, { quality: 'high' });
  lifts.ready.catch(() => undefined);
  const ground = new Ground(terrain, lifts);
  resort.rasters.trees = felled(resort.rasters.trees, ground, lifts.envelope, resort.meta.baseAltitude);
  resort.meta.buildings = cleared(resort.meta.buildings, (x, z) => ground.height(x, z), lifts.envelope, stationZones(resort));
  const props = new Props(new Object3D(), resort, terrain, ground, { quality: 'high', envelope: lifts.envelope });
  props.ready.catch(() => undefined);
  lifts.planExits(props.solids, props.markers.circles());
  return { terrain, lifts, ground, props };
}
