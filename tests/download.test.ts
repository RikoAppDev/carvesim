import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Downloads, Meter } from '../src/core/download';

const body = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);

interface Answer {
  /** Bytes sent before the line breaks; undefined = all. */
  cut?: number;
  status?: number;
  /** Nothing comes at all. */
  mute?: boolean;
  /** The server knows no ranges. */
  whole?: boolean;
  /** Pause before every piece, ms. */
  slow?: number;
}

/** A server with prepared answers; after the last one it behaves well. */
function server(files: Record<string, Uint8Array>, plan: Record<string, Answer[]> = {}) {
  const asked: { url: string; range: string | null; cache?: string }[] = [];
  const line = { up: true };
  const fetch = (async (url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('range');
    asked.push({ url, range, cache: init.cache });
    const a = plan[url]?.shift() ?? {};
    const gone = new Promise<never>((_, no) => init.signal!.addEventListener('abort', () => no(new Error('aborted'))));
    gone.catch(() => undefined);
    if (!line.up) throw new TypeError('Failed to fetch');
    if (a.mute) return gone;
    if (a.status) return new Response('no', { status: a.status });
    const file = files[url];
    const from = range && !a.whole ? Number(/\d+/.exec(range)![0]) : 0;
    const data = file.subarray(from);
    const end = a.cut ?? data.length;
    let at = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (a.slow) await Promise.race([new Promise((r) => setTimeout(r, a.slow)), gone]).catch((e) => c.error(e));
        if (at >= end) return a.cut === undefined ? c.close() : c.error(new TypeError('network error'));
        c.enqueue(data.slice(at, Math.min(at + 100, end)));
        at += 100;
      },
    });
    return new Response(stream, from ? { status: 206, headers: { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` } } : { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { asked, line, fetch };
}

const make = (files: Record<string, Uint8Array>, plan?: Record<string, Answer[]>, more = {}) => {
  const s = server(files, plan);
  const d = new Downloads({ list: (p) => ({ url: p, size: files[p]?.length ?? 50 }), fetch: s.fetch, ...more });
  return { ...s, d };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const settled = async (p: Promise<ArrayBuffer>, ms = 60000) => {
  let out: ArrayBuffer | null = null;
  void p.then((b) => (out = b));
  await vi.advanceTimersByTimeAsync(ms);
  return out ? new Uint8Array(out) : null;
};

describe('downloads', () => {
  it('goes on where the line broke', async () => {
    const files = { a: body(1000) };
    const { d, asked } = make(files, { a: [{ cut: 300 }, { cut: 200 }] });
    expect(await settled(d.get('a'))).toEqual(files.a);
    expect(asked.map((x) => x.range)).toEqual([null, 'bytes=300-', 'bytes=500-']);
    expect(d.arrived).toBe(1000);
  });

  it('tells the player when the same short answer comes again and again', async () => {
    const files = { 'a.json': body(1000) };
    const { d, asked } = make(files, { 'a.json': Array.from({ length: 9 }, () => ({ cut: 300 })) });
    const p = d.get('a.json');
    await vi.advanceTimersByTimeAsync(30000);
    expect(d.trouble).toBe('line');
    expect(asked.slice(0, 3).map((x) => x.cache)).toEqual(['default', 'default', 'reload']);
    d.retry();
    expect(await settled(p)).toEqual(files['a.json']);
  });

  it('hands over only files that came in pieces', async () => {
    const files = { a: body(1000), b: body(500), c: body(700) };
    const kept: [string, number][] = [];
    const { d } = make(files, { a: [{ cut: 300 }], c: [{ cut: 200 }, { whole: true }] }, { keep: (url: string, b: ArrayBuffer) => kept.push([url, b.byteLength]) });
    await settled(Promise.all(['a', 'b', 'c'].map((p) => d.get(p))).then(([a]) => a));
    expect(kept).toEqual([['a', 1000]]);
  });

  it('puts the file together when the server sends it from the beginning again', async () => {
    const files = { a: body(1000) };
    const { d } = make(files, { a: [{ cut: 450 }, { whole: true, cut: 300 }, { whole: true }] });
    expect(await settled(d.get('a'))).toEqual(files.a);
    expect(d.arrived).toBe(1750);
  });

  it('never asks for a piece of a text file', async () => {
    const files = { 'a.json': body(400) };
    const { d, asked } = make(files, { 'a.json': [{ cut: 200 }] });
    expect(await settled(d.get('a.json'))).toEqual(files['a.json']);
    expect(asked.map((x) => x.range)).toEqual([null, null]);
  });

  it('gives up a request without an answer and asks again', async () => {
    const files = { a: body(500) };
    const { d, asked } = make(files, { a: [{ mute: true }] });
    expect(await settled(d.get('a'), 7000)).toBeNull();
    expect(asked).toHaveLength(1);
    expect(await settled(d.get('a'), 4000)).toEqual(files.a);
    expect(d.trouble).toBeNull();
  });

  it('lets a slow file run as long as bytes arrive', async () => {
    const files = { a: body(1000) };
    const { d, asked } = make(files, { a: [{ slow: 5000 }] });
    expect(await settled(d.get('a'), 70000)).toEqual(files.a);
    expect(asked).toHaveLength(1);
  });

  it('tells within 30 s that the line is gone, and goes on after a retry', async () => {
    const files = { a: body(1000), b: body(300, 9) };
    const { d, line, asked } = make(files, { a: [{ cut: 400 }] });
    const a = d.get('a');
    const b = d.get('b');
    await vi.advanceTimersByTimeAsync(5);
    line.up = false;
    await vi.advanceTimersByTimeAsync(30000);
    expect(d.trouble).toBe('line');
    const tries = asked.length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(asked).toHaveLength(tries);
    line.up = true;
    d.retry();
    expect(d.trouble).toBeNull();
    expect(await settled(a)).toEqual(files.a);
    expect(await settled(b)).toEqual(files.b);
    expect(d.arrived).toBe(1300);
  });

  it('tells apart a file that is not there any more', async () => {
    const { d } = make({}, { a: Array(9).fill({ status: 404 }) });
    void d.get('a');
    await vi.advanceTimersByTimeAsync(12000);
    expect(d.trouble).toBe('gone');
  });

  it('takes the urgent file first and lets the other one continue afterwards', async () => {
    const files = { late: body(1000), now: body(200, 5) };
    const { d, asked } = make(files, { late: [{ slow: 100 }] }, { parallel: 1 });
    const late = d.get('late', 0);
    await vi.advanceTimersByTimeAsync(350);
    const first = d.get('now', 9);
    expect(await settled(first, 50)).toEqual(files.now);
    expect(await settled(late)).toEqual(files.late);
    expect(asked.map((x) => [x.url, x.range !== null])).toEqual([['late', false], ['now', false], ['late', true]]);
  });

  it('keeps what a resting file has, without disturbing or alarming anybody', async () => {
    const files = { a: body(1000) };
    const { d, asked } = make(files, { a: [{ slow: 100 }] });
    void d.get('a', 1);
    await vi.advanceTimersByTimeAsync(350);
    d.rest(['a']);
    const left = d.missing(['a']);
    await vi.advanceTimersByTimeAsync(60000);
    expect(d.trouble).toBeNull();
    expect(d.missing(['a'])).toBe(left);
    expect(left).toBeLessThan(1000);
    expect(await settled(d.get('a', 1))).toEqual(files.a);
    expect(asked[1].range).toBe(`bytes=${1000 - left}-`);
  });

  it('counts what is still to come', async () => {
    const files = { a: body(1000), b: body(300) };
    const { d } = make(files);
    expect(d.missing(['a', 'b'])).toBe(1300);
    await settled(d.get('b'), 100);
    expect(d.missing(['a', 'b'])).toBe(1000);
  });
});

describe('progress', () => {
  it('grows with every byte, never goes back and ends at one', async () => {
    const files = { a: body(3000), b: body(2000, 3) };
    const { d } = make(files, { a: [{ cut: 900 }, { whole: true, cut: 1500 }, { whole: true }], b: [{ cut: 700 }] });
    const meter = new Meter(d.arrived);
    const seen = [0];
    let before = 0;
    d.onchange = () => {
      const v = meter.update(d.arrived, d.missing(['a', 'b']));
      if (d.arrived > before) expect(v).toBeGreaterThan(seen.at(-1)!);
      else expect(v).toBeGreaterThanOrEqual(seen.at(-1)!);
      before = d.arrived;
      seen.push(v);
    };
    await settled(Promise.all([d.get('a'), d.get('b')]).then(([a]) => a));
    expect(seen.at(-1)).toBe(1);
    expect(d.arrived).toBeGreaterThan(5000);
  });

  it('is the share of the bytes when nothing goes wrong', () => {
    const m = new Meter(0);
    for (let got = 0; got <= 1000; got += 50) expect(m.update(got, 1000 - got)).toBeCloseTo(got / 1000, 9);
  });
});
