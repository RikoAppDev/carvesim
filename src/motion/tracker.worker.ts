import { PoseLandmarker } from '@mediapipe/tasks-vision';
import loaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { LANDMARKS, LM_STRIDE } from './solve';

export interface FrameMessage {
  type: 'frame';
  bitmap: ImageBitmap;
  t: number;
}
export type ToWorker = { type: 'init'; base: string } | FrameMessage | { type: 'people'; n: number } | { type: 'close' };
export type FromWorker =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'error'; message: string }
  | { type: 'pose'; t: number; ms: number; people: number; data: Float32Array | null };

/* The library reports usage statistics to its maker. Nothing may leave the computer in this mode: only own files load. */
const load = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), self.location.origin);
  return url.origin === self.location.origin || url.protocol === 'data:' || url.protocol === 'blob:'
    ? load(input, init)
    : Promise.reject(new TypeError(`request to ${url.host} blocked`));
};

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
let marker: PoseLandmarker | null = null;

const own = (path: string) => new URL(path, self.location.origin).href;

async function init(base: string): Promise<void> {
  const { default: factory } = (await import(/* @vite-ignore */ own(loaderUrl))) as { default: unknown };
  let gpu: unknown;
  for (const delegate of ['GPU', 'CPU'] as const) {
    try {
      /* Every attempt uses the factory up, so the library cannot load it a second time by itself. */
      (self as unknown as { ModuleFactory: unknown }).ModuleFactory = factory;
      marker = await PoseLandmarker.createFromOptions({ wasmLoaderPath: '', wasmBinaryPath: own(wasmBinaryPath) }, {
        baseOptions: { modelAssetPath: `${base}mediapipe/pose_landmarker_lite.task`, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      post({ type: 'ready', delegate });
      return;
    } catch (e) {
      if (delegate === 'CPU') throw new Error(`${String(e)}; GPU: ${String(gpu)}`);
      gpu = e;
    }
  }
}

/** The player is the one who stands large and in the middle. Others count when they are really somebody else. */
function pick(all: readonly (readonly { x: number; y: number }[])[]): { main: number; people: number } {
  const size = (p: (typeof all)[number]) => Math.hypot(p[11].x + p[12].x - p[23].x - p[24].x, p[11].y + p[12].y - p[23].y - p[24].y) / 2;
  const mid = (p: (typeof all)[number]) => (p[11].x + p[12].x + p[23].x + p[24].x) / 4;
  let main = 0;
  for (let i = 1; i < all.length; i++) if (size(all[i]) * (1 - Math.abs(mid(all[i]) - 0.5)) > size(all[main]) * (1 - Math.abs(mid(all[main]) - 0.5))) main = i;
  let people = all.length ? 1 : 0;
  for (let i = 0; i < all.length; i++) if (i !== main && size(all[i]) > 0.5 * size(all[main]) && Math.abs(mid(all[i]) - mid(all[main])) > 0.35 * size(all[main])) people++;
  return { main, people };
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') {
    init(m.base).catch((err: unknown) => post({ type: 'error', message: String(err) }));
  } else if (m.type === 'frame') {
    const t0 = performance.now();
    try {
      const r = marker?.detectForVideo(m.bitmap, m.t);
      const { main, people } = r ? pick(r.landmarks) : { main: 0, people: 0 };
      const img = r?.landmarks[main];
      const world = r?.worldLandmarks[main];
      let data: Float32Array | null = null;
      if (img && world) {
        data = new Float32Array(LANDMARKS * LM_STRIDE);
        for (let i = 0; i < LANDMARKS; i++) {
          const o = i * LM_STRIDE;
          data[o] = img[i].x;
          data[o + 1] = img[i].y;
          data[o + 2] = img[i].visibility ?? 0;
          data[o + 3] = world[i].x;
          data[o + 4] = world[i].y;
          data[o + 5] = world[i].z;
        }
      }
      post({ type: 'pose', t: m.t, ms: performance.now() - t0, people, data }, data ? [data.buffer] : []);
    } catch (err) {
      post({ type: 'error', message: String(err) });
    } finally {
      m.bitmap.close();
    }
  } else if (m.type === 'people') {
    void marker?.setOptions({ numPoses: m.n });
  } else {
    marker?.close();
    marker = null;
    self.close();
  }
};
