// Bundles a TypeScript measurement script with Vite and runs it in Node.
// Usage: node tools/physics/run.mjs <script name without .ts> [args...]
import { build } from 'vite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const name = process.argv[2];
const outDir = path.join(root, 'node_modules/.cache/physics', `${name}-${process.pid}`);
process.argv.splice(2, 1);
await build({
  root,
  configFile: false,
  logLevel: 'error',
  publicDir: false,
  build: { ssr: path.join(here, `${name}.ts`), outDir, emptyOutDir: true, minify: false, target: 'node22', rollupOptions: { output: { entryFileNames: 'out.mjs' } } },
});
globalThis.PROJECT_ROOT = root;
await import(pathToFileURL(path.join(outDir, 'out.mjs')).href);
const fs = await import('node:fs/promises');
await fs.rm(outDir, { recursive: true, force: true });
