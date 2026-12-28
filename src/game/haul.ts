import { SKIER_FILES } from '../character/model';
import { files } from '../core/files';
import { Meter, type Downloads } from '../core/download';
import type { ResortId } from '../core/types';
import type { LoadView } from '../core/ui';
import { KIT_FILES } from '../props/kit/material';
import { TREE_FILES } from '../render/forest';
import { ROCK_FILES } from '../render/snow-material';
import { resortFiles, resortPath } from '../world/load';

/** Order of the downloads: what the player looks at, what the next run needs, what may be wanted later. */
export const RANK = { eye: 30, run: 20, later: 0 };

/** Files that every resort shares: the skier, snow, rock, trees and buildings. */
const SHARED: readonly string[] = [...SKIER_FILES, ...ROCK_FILES, ...TREE_FILES, ...KIT_FILES];

/** Part of the bar that belongs to the download; the rest is for building the resort. */
const DOWNLOAD = 0.92;

/** Bytes that still have to come before a resort can be skied. */
export const weightOf = (id: ResortId, furnished: boolean, queue: Downloads = files): number => queue.missing([...resortFiles(id), ...(furnished ? [] : SHARED)]);

/** Everything that has to arrive and be built before a resort can be skied, as one share that only grows. */
export class Haul {
  /** Share of the building work that is done. */
  built = 0;
  readonly shared: readonly string[];
  readonly paths: readonly string[];
  private readonly meter: Meter;
  private readonly from: number;

  constructor(
    readonly id: ResortId,
    readonly name: string,
    /** The shared files are in use already. */
    furnished: boolean,
    private readonly queue: Downloads = files,
  ) {
    this.shared = furnished ? [] : SHARED;
    this.paths = [resortPath(id, 'meta.json'), ...resortFiles(id), ...this.shared];
    this.from = queue.arrived;
    this.meter = new Meter(this.from);
  }

  view(): LoadView {
    const missing = this.queue.missing(this.paths);
    const got = this.queue.arrived - this.from;
    const share = this.meter.update(this.queue.arrived, missing);
    return { name: this.name, share: DOWNLOAD * share + (missing > 0 ? 0 : (1 - DOWNLOAD) * this.built), got, total: got + missing, building: missing <= 0 };
  }
}
