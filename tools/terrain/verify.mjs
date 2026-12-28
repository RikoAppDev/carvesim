// Decode a built resort with the game's own code and compare it with the reference copies written by build.py.
// Usage: node verify.mjs <resort>
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(spec, ctx, next) {
    return next(spec.startsWith('.') && !/\.\w+$/.test(spec) ? `${spec}.ts` : spec, ctx);
  },
});

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const { decodeResort, RESORT_FILES } = await import(join(root, 'src/world/codec.ts'));
const { isPacked } = await import(join(root, 'src/core/pack.ts'));
const { Terrain } = await import(join(root, 'src/world/terrain.ts'));

const id = process.argv[2];
const work = join(root, 'data-src/work', id);
const dir = existsSync(join(work, 'out')) ? join(work, 'out') : join(root, 'public/resorts', id);
const buf = (p) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
const t0 = performance.now();
const resort = await decodeResort(meta, Object.fromEntries(RESORT_FILES.map((f) => [f, buf(join(dir, f))])));
console.log('dir', dir, 'decode ms', Math.round(performance.now() - t0));

const r = resort.rasters;
let fail = false;
const report = (name, worst, limit) => {
  fail ||= !(worst <= limit);
  console.log(name, 'largest difference', worst, worst <= limit ? 'OK' : 'FAIL');
};
const heights = (name, got, file) => {
  const ref = new Int32Array(buf(join(work, file)));
  let w = ref.length === got.length ? 0 : Infinity;
  for (let i = 0; i < got.length; i++) w = Math.max(w, Math.abs(got[i] - ref[i] / 1000));
  // pack.ts rounds: 5 mm in open ground, 50 mm on the horizon.
  report(`${name} (m)`, w, !isPacked(new Uint8Array(buf(join(dir, `${name}.bin`)))) ? 0.001 : name === 'core' ? 0.0051 : 0.0501);
};
const bytes = (name, got, file) => {
  const ref = new Uint8Array(buf(join(work, file)));
  let w = ref.length === got.length ? 0 : Infinity;
  for (let i = 0; i < got.length; i++) w = Math.max(w, Math.abs(got[i] - ref[i]));
  report(name, w, 0);
};
heights('core', r.core, 'check_core.i32');
heights('far', r.far, 'check_far.i32');
bytes('pistedist', r.pisteDist, 'check_dist.u8');
bytes('pistedir', r.pisteDir, 'check_dir.u8');
bytes('canopy', r.canopy, 'check_canopy.u8');

const npy = Buffer.from(buf(join(work, 'check_trees.npy')));
const at = 10 + npy.readUInt16LE(8);
const ref = new Float64Array(npy.buffer.slice(npy.byteOffset + at, npy.byteOffset + npy.length));
const head = npy.subarray(10, at).toString('latin1');
const n = r.trees.length / 4;
const fortran = head.includes("'fortran_order': True");
let wp = ref.length === 3 * n ? 0 : Infinity;
let wh = 0;
for (let i = 0; i < n; i++) {
  const g = (k) => (fortran ? ref[k * n + i] : ref[3 * i + k]);
  wp = Math.max(wp, Math.abs(r.trees[4 * i] - g(0)), Math.abs(r.trees[4 * i + 1] - g(1)));
  wh = Math.max(wh, Math.abs(r.trees[4 * i + 2] - g(2)));
}
report('tree position (m)', +wp.toFixed(4), 0.051);
report('tree height (m)', +wh.toFixed(4), 0.101);

const terrain = new Terrain(resort);
const alt = (x, z) => terrain.height(x, z) + meta.baseAltitude;
for (const c of meta.courses) {
  const k = c.line.length;
  console.log(c.name, 'start', alt(c.line[0], c.line[1]).toFixed(1), 'finish', alt(c.line[k - 2], c.line[k - 1]).toFixed(1));
}
// The game mixes both grids near the border: look for kinks across it.
const g = meta.core;
const edge = g.x0 + (g.cols - 1) * g.cell;
let kink = 0;
for (let s = -edge + 200; s < edge - 200; s += 13) {
  for (const f of [(d) => alt(edge + d, s), (d) => alt(-edge - d, s), (d) => alt(s, edge + d), (d) => alt(s, -edge - d)]) {
    kink = Math.max(kink, Math.abs(f(0.5) - f(-0.5)));
  }
}
console.log('largest height change over 1 m across the core border', kink.toFixed(2), 'm');
process.exitCode = fail ? 1 : 0;
