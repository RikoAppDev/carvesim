import { files } from '../core/files';
import type { Resort, ResortId, ResortMeta } from '../core/types';
import { decodeResort, RESORT_FILES, unpackJob, type BandJob, type ResortFile } from './codec';
import UnpackWorker from './unpack.worker?worker&inline';

type Out = Float32Array | Uint8Array;

interface Task {
  job: BandJob;
  done: (o: Out) => void;
  fail: (e: Error) => void;
}

/** Unpacks bands side by side, so that the menu stays smooth meanwhile. Where workers are not allowed it happens here. */
const workers: Worker[] = [];
const open = new Map<number, Task>();
let next = 0;
let allowed = true;

function settle(t: Task): void {
  try {
    t.done(unpackJob(t.job));
  } catch (e) {
    t.fail(e as Error);
  }
}

function close(): void {
  for (const w of workers) w.terminate();
  workers.length = 0;
}

function hire(): void {
  try {
    for (let n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)); n > 0; n--) {
      const w = new UnpackWorker();
      w.onmessage = (e: MessageEvent<{ id: number; out?: Out; error?: string }>) => {
        const { id, out, error } = e.data;
        const t = open.get(id);
        open.delete(id);
        if (out) t?.done(out);
        else t?.fail(new Error(error));
        if (!open.size) close();
      };
      w.onerror = (e) => {
        e.preventDefault();
        allowed = false;
        close();
        for (const t of open.values()) settle(t);
        open.clear();
      };
      workers.push(w);
    }
  } catch {
    allowed = false;
    close();
  }
}

function unpack(job: BandJob): Promise<Out> {
  return new Promise((done, fail) => {
    const task = { job, done, fail };
    if (allowed && !workers.length) hire();
    if (!workers.length) return settle(task);
    const id = next++;
    open.set(id, task);
    // Only the rows of this band travel, not the whole grid behind them.
    const part = { ...job, data: job.data.slice(), mask: job.mask?.slice() ?? null };
    workers[id % workers.length].postMessage({ id, job: part }, [part.data.buffer, ...(part.mask ? [part.mask.buffer] : [])]);
  });
}

export const resortPath = (id: ResortId, file: string): string => `resorts/${id}/${file}`;

export const resortFiles = (id: ResortId): string[] => RESORT_FILES.map((f) => resortPath(id, f));

export function loadResort(meta: ResortMeta, rank: number): Promise<Resort> {
  const parts = Object.fromEntries(RESORT_FILES.map((f) => [f, files.get(resortPath(meta.id, f), rank)])) as Record<ResortFile, Promise<ArrayBuffer>>;
  return decodeResort(meta, parts, unpack);
}
