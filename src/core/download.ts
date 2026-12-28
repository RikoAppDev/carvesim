/** Downloads that survive a bad line: in order of need, resumed where they broke off, repeated until nothing helps. */

export interface Listed {
  url: string;
  /** Length after the browser has undone the compression of the transfer, 0 = not known. */
  size: number;
}

export type Trouble = 'line' | 'gone';

export interface DownloadOptions {
  /** Where a file lies. */
  list: (path: string) => Listed;
  fetch?: typeof fetch;
  parallel?: number;
  /** Time without a byte after which a request is given up and repeated, ms. */
  patience?: number;
  /** Time without a byte on the whole line after which the player is told, ms. */
  giveUp?: number;
  /** Called with a file that came in pieces, which the browser does not keep as a whole. */
  keep?: (url: string, data: ArrayBuffer) => void;
  /** Pauses before the second, third ... attempt, ms. The last one stays. */
  pauses?: readonly number[];
}

interface Item extends Listed {
  path: string;
  rank: number;
  order: number;
  parts: Uint8Array[];
  got: number;
  /** Requests that brought a part of it. */
  pieces: number;
  /** Bytes of the running answer that are here already, from an earlier attempt. */
  skip: number;
  state: 'waiting' | 'running' | 'pausing' | 'done';
  /** Attempts in a row that brought nothing. */
  tries: number;
  /** The server has said no, not the line. */
  refused: number;
  last: number;
  stop: AbortController | null;
  promise: Promise<ArrayBuffer>;
  resolve: (b: ArrayBuffer) => void;
}

class Refused extends Error {}

const RESTS = -Infinity;

const now = () => performance.now();

export class Downloads {
  /** Set while nothing is tried any more, until `retry`. */
  trouble: Trouble | null = null;
  /** Called when bytes arrive and when `trouble` changes. */
  onchange: (() => void) | null = null;

  private readonly items = new Map<string, Item>();
  private readonly o: Required<DownloadOptions>;
  private order = 0;
  private lastByte = 0;
  private lastLook = 0;
  private watch: ReturnType<typeof setInterval> | null = null;

  constructor(options: DownloadOptions) {
    this.o = { fetch: (...a) => fetch(...a), parallel: 6, patience: 8000, giveUp: 21000, keep: () => undefined, pauses: [400, 900, 1800, 3000, 4500], ...options };
  }

  /** The contents of a file. The promise never fails: it waits until the line is back. A higher `rank` goes first. */
  get(path: string, rank = 0): Promise<ArrayBuffer> {
    const old = this.items.get(path);
    if (old) {
      if (rank > old.rank) {
        old.rank = rank;
        this.pump();
      }
      return old.promise;
    }
    let resolve!: Item['resolve'];
    const promise = new Promise<ArrayBuffer>((r) => (resolve = r));
    const item: Item = {
      ...this.o.list(path), path, rank, order: this.order++, parts: [], got: 0, pieces: 0, skip: 0, state: 'waiting', tries: 0, refused: 0, last: 0, stop: null, promise, resolve,
    };
    this.items.set(path, item);
    if (!this.watch) {
      this.lastByte = this.lastLook = now();
      this.watch = setInterval(() => this.look(), 250);
    }
    this.pump();
    return promise;
  }

  /** Stops files that nobody needs at the moment. What has arrived stays; the next `get` goes on from there. */
  rest(paths: readonly string[]): void {
    for (const p of paths) {
      const i = this.items.get(p);
      if (!i || i.state === 'done') continue;
      i.stop?.abort('later');
      i.stop = null;
      i.skip = 0;
      i.rank = RESTS;
      i.state = 'waiting';
    }
    this.pump();
  }

  /** Gives back the memory of files that have been used. */
  drop(paths: readonly string[]): void {
    for (const p of paths) if (this.items.get(p)?.state === 'done') this.items.delete(p);
  }

  /** Bytes of these files that are still to come; files that nobody has asked for count in full. */
  missing(paths: readonly string[]): number {
    let n = 0;
    for (const p of paths) {
      const i = this.items.get(p);
      if (i?.state === 'done') continue;
      n += i ? Math.max(1, i.size - i.got + i.skip) : this.o.list(p).size;
    }
    return n;
  }

  /** Every byte that has come over the line, also those that had to come twice. */
  arrived = 0;

  retry(): void {
    this.trouble = null;
    this.lastByte = this.lastLook = now();
    for (const i of this.items.values()) {
      i.tries = i.refused = 0;
      if (i.state === 'pausing') i.state = 'waiting';
    }
    this.onchange?.();
    this.pump();
  }

  private pump(): void {
    if (this.trouble) return;
    const all = [...this.items.values()];
    const waiting = all.filter((i) => i.state === 'waiting' && i.rank > RESTS).sort((a, b) => b.rank - a.rank || a.order - b.order);
    const running = all.filter((i) => i.state === 'running').sort((a, b) => a.rank - b.rank || b.order - a.order);
    let free = this.o.parallel - running.length;
    for (const i of waiting) {
      if (free <= 0) {
        // Something more urgent takes the place of the least urgent one, which goes on later from where it is.
        const least = running.shift();
        if (!least || least.rank >= i.rank) break;
        least.stop?.abort('later');
        least.state = 'waiting';
        least.skip = 0;
        free++;
      }
      free--;
      void this.run(i);
    }
  }

  private async run(i: Item): Promise<void> {
    const stop = new AbortController();
    i.stop = stop;
    i.state = 'running';
    i.last = now();
    const mine = () => i.stop === stop && i.state === 'running';
    const before = i.got;
    try {
      const res = await this.o.fetch(i.url, {
        signal: stop.signal,
        // Text travels compressed, where a piece from the middle is of no use.
        headers: i.got > 0 && !i.path.endsWith('.json') ? { Range: `bytes=${i.got}-` } : undefined,
        // The browser may have kept a refusal, or an answer that ended too early.
        cache: i.refused > 0 || i.tries > 1 ? 'reload' : 'default',
      });
      if (!mine()) return;
      i.last = now();
      if (res.status === 416) {
        i.parts = [];
        i.got = 0;
        throw new Refused(`${i.path}: shorter than expected`);
      }
      if (!res.ok) {
        const no = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        throw new (no ? Refused : Error)(`${i.path}: HTTP ${res.status}`);
      }
      if (res.status === 206 && res.headers.has('content-encoding')) {
        i.parts = [];
        i.got = 0;
        throw new Error(`${i.path}: compressed range`);
      }
      // Without ranges, or with an answer that was compressed, the file comes from the beginning again.
      const from = res.status === 206 ? Number(/^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '')?.[1] ?? -1) : 0;
      if (from < 0 || from > i.got) throw new Error(`${i.path}: wrong range`);
      i.skip = i.got - from;
      if (i.skip > 0) i.pieces = 0;
      i.pieces++;
      if (!res.body) this.take(i, new Uint8Array(await res.arrayBuffer()));
      else {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (!mine()) return;
          if (done) break;
          this.take(i, value);
        }
      }
      if (i.skip > 0 || (i.size > 0 && i.got < i.size)) throw new Error(`${i.path}: broke off`);
      if (i.size > 0 && i.got > i.size) {
        i.parts = [];
        i.got = i.skip = 0;
        throw new Refused(`${i.path}: ${i.size} bytes expected`);
      }
      this.finish(i);
    } catch (e) {
      if (!mine()) return;
      i.stop = null;
      i.skip = 0;
      i.tries = i.got > before ? 1 : i.tries + 1;
      if (e instanceof Refused) i.refused++;
      if (i.refused >= 4) {
        i.state = 'waiting';
        return this.fail('gone');
      }
      // The same bytes again and again keep the line busy, but they never end.
      if (i.tries >= 8) {
        i.state = 'waiting';
        return this.fail('line');
      }
      const { pauses } = this.o;
      const pause = pauses[Math.min(i.tries, pauses.length) - 1];
      i.state = 'pausing';
      setTimeout(() => {
        if (i.state !== 'pausing') return;
        i.state = 'waiting';
        this.pump();
      }, pause * (0.8 + 0.4 * Math.random()));
    }
    this.pump();
  }

  private take(i: Item, b: Uint8Array): void {
    i.last = this.lastByte = now();
    this.arrived += b.length;
    const known = Math.min(i.skip, b.length);
    i.skip -= known;
    if (known < b.length) {
      i.parts.push(known ? b.subarray(known) : b);
      i.got += b.length - known;
    }
    this.onchange?.();
  }

  private finish(i: Item): void {
    const out = new Uint8Array(i.got);
    let at = 0;
    for (const p of i.parts) {
      out.set(p, at);
      at += p.length;
    }
    i.parts = [];
    i.stop = null;
    i.state = 'done';
    if (i.pieces > 1) this.o.keep(i.url, out.buffer);
    i.resolve(out.buffer);
    if (![...this.items.values()].some((x) => x.state !== 'done') && this.watch) {
      clearInterval(this.watch);
      this.watch = null;
    }
    this.onchange?.();
  }

  private look(): void {
    const t = now();
    // The computer was asleep or the page hidden: that time does not count.
    const slept = t - this.lastLook - 2000;
    this.lastLook = t;
    const all = [...this.items.values()];
    if (slept > 0) {
      this.lastByte += slept;
      for (const i of all) i.last += slept;
    }
    if (this.trouble) return;
    if (!all.some((i) => i.state !== 'done' && i.rank > RESTS)) this.lastByte = t;
    const quiet = t - this.lastByte;
    if (quiet > this.o.giveUp) return this.fail('line');
    for (const i of all) {
      if (i.state !== 'running') continue;
      // While others get their bytes this one may only be last in the queue of the server.
      if (t - i.last > (quiet > this.o.patience ? 1 : 3) * this.o.patience) i.stop?.abort(new Error('nothing came'));
    }
  }

  private fail(why: Trouble): void {
    if (this.trouble) return;
    this.trouble = why;
    for (const i of this.items.values()) {
      if (i.state === 'done') continue;
      i.stop?.abort('failed');
      i.stop = null;
      i.skip = 0;
      i.state = 'waiting';
    }
    this.onchange?.();
  }
}

/** Share of a way whose length may change: every byte moves it on, none moves it back, and it ends at 1 with the last one. */
export class Meter {
  value = 0;
  private seen: number;

  constructor(arrived = 0) {
    this.seen = arrived;
  }

  update(arrived: number, missing: number): number {
    const d = arrived - this.seen;
    this.seen = arrived;
    if (missing <= 0) this.value = 1;
    else if (d > 0) this.value = 1 - ((1 - this.value) * missing) / (missing + d);
    return this.value;
  }
}
