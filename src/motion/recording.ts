import type { BodyTracker } from '.';
import { LANDMARKS, LM_STRIDE, type Neutral } from './solve';

const POINTS = LANDMARKS * LM_STRIDE;
/** Steps per unit: a pixel of a large picture and a tenth of a millimetre are kept. */
const SCALE = 8192;
const BLOCK = 900;

/** What the tracker saw over a while: points of the body and times, never a picture. */
export interface Recording {
  format: 1;
  started: string;
  browser: string;
  /** Milliseconds from the start at which the picture was taken, and how long the result took. */
  times: number[];
  delays: number[];
  /** '1' for every result with a person in it, '0' for the others. */
  seen: string;
  /** Points of all results with a person, 16-bit little endian, base64. */
  points: string;
  /** Changes of the switches of the tracker and of the game: milliseconds, name, new value. */
  events: [number, string, string | number][];
}

/** Collects results and changes until `finish`. */
export class Writer {
  private readonly times: number[] = [];
  private readonly delays: number[] = [];
  private readonly events: Recording['events'] = [];
  private readonly last = new Map<string, string | number>();
  private readonly blocks: Int16Array[] = [];
  private seen = '';
  private count = 0;

  constructor(private readonly t0: number) {}

  get frames(): number {
    return this.times.length;
  }

  add(data: Float32Array | null, t: number, delay: number): void {
    this.times.push(Math.round((t - this.t0) * 10) / 10);
    this.delays.push(Math.round(delay));
    this.seen += data ? '1' : '0';
    if (!data) return;
    const at = this.count % BLOCK;
    if (at === 0) this.blocks.push(new Int16Array(BLOCK * POINTS));
    const b = this.blocks[this.blocks.length - 1];
    for (let i = 0; i < POINTS; i++) b[at * POINTS + i] = Math.max(-32768, Math.min(32767, Math.round(data[i] * SCALE)));
    this.count++;
  }

  /** Notes a value when it differs from the one before. */
  note(t: number, name: string, value: string | number): void {
    if (this.last.get(name) === value) return;
    this.last.set(name, value);
    this.events.push([Math.round((t - this.t0) * 10) / 10, name, value]);
  }

  finish(started: string, browser: string): Recording {
    let text = '';
    let left = this.count * POINTS;
    for (const b of this.blocks) {
      const bytes = new Uint8Array(b.buffer, 0, Math.min(left, b.length) * 2);
      left -= b.length;
      for (let i = 0; i < bytes.length; i += 6144) text += btoa(String.fromCharCode(...bytes.subarray(i, i + 6144)));
    }
    return { format: 1, started, browser, times: this.times, delays: this.delays, seen: this.seen, points: text, events: this.events };
  }
}

/** Calls back for every result in turn; `data` is used again for the next one. */
export function play(r: Recording, result: (data: Float32Array | null, t: number, delay: number, index: number) => void): void {
  const bytes = atob(r.points);
  const data = new Float32Array(POINTS);
  let k = 0;
  for (let n = 0; n < r.times.length; n++) {
    const seen = r.seen[n] === '1';
    if (seen)
      for (let i = 0; i < POINTS; i++, k += 2) {
        const v = bytes.charCodeAt(k) | (bytes.charCodeAt(k + 1) << 8);
        data[i] = (v > 32767 ? v - 65536 : v) / SCALE;
      }
    result(seen ? data : null, r.times[n], r.delays[n], n);
  }
}

/**
 * Leads a recording through a tracker that has no camera, with the switches the game had set at that time.
 * `each` is called after every result with the time of the recording, ms.
 */
export function replay(r: Recording, b: BodyTracker, each: (t: number, seen: boolean) => void): void {
  let e = 0, aspect = 4 / 3, before = NaN, was = 0;
  b.status = 'searching';
  play(r, (data, t, delay) => {
    for (; e < r.events.length && r.events[e][0] <= t; e++) {
      const [, name, value] = r.events[e];
      if (name === 'aspect') aspect = Number(value);
      else if (name === 'rest') b.rest = value === 1;
      else if (name === 'hands') b.handsOn = value === 1;
      else if (name === 'slow') b.slowLeft = Number(value);
      else if (name === 'gain') b.gain = Number(value);
      else if (name === 'whole') {
        b.whole = value === 1;
        if (b.seeking) b.findPlace();
      } else if (name === 'seek' && value === 1) b.findPlace();
      // The stance found then counts only when the same points do not lead to one now.
      else if (name === 'neutral' && value && !b.calibrated) b.adopt(JSON.parse(String(value)) as Neutral);
    }
    const dt = Number.isNaN(before) ? 1 / 30 : Math.min(0.2, Math.max(0.005, (t - before) / 1000));
    before = t;
    b.latencyMs = was ? b.latencyMs + (delay - b.latencyMs) * 0.1 : delay;
    was = 1;
    b.take(data, aspect, dt, t + delay);
    each(t, data !== null);
  });
}
