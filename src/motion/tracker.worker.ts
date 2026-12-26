import { PoseLandmarker } from '@mediapipe/tasks-vision';
import loaderUrl from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import { LANDMARKS, LM_STRIDE } from './solve';

export interface FrameMessage {
  type: 'frame';
  bitmap: ImageBitmap;
  t: number;
}
export type ToWorker = { type: 'init'; base: string } | FrameMessage | { type: 'close' };
export type FromWorker =
  | { type: 'ready'; delegate: 'GPU' | 'CPU' }
  | { type: 'error'; message: string }
  | { type: 'pose'; t: number; ms: number; data: Float32Array | null };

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

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') {
    init(m.base).catch((err: unknown) => post({ type: 'error', message: String(err) }));
  } else if (m.type === 'frame') {
    const t0 = performance.now();
    try {
      const r = marker?.detectForVideo(m.bitmap, m.t);
      const img = r?.landmarks[0];
      const world = r?.worldLandmarks[0];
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
      post({ type: 'pose', t: m.t, ms: performance.now() - t0, data }, data ? [data.buffer] : []);
    } catch (err) {
      post({ type: 'error', message: String(err) });
    } finally {
      m.bitmap.close();
    }
  } else {
    marker?.close();
    marker = null;
    self.close();
  }
};
