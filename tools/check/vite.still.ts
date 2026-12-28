import { defineConfig } from 'vite';
import { site } from '../build/site.ts';

const root = new URL('../..', import.meta.url).pathname.replace(/%20/g, ' ');

const flag = process.argv.indexOf('--port');
const port = flag > 0 ? Number(process.argv[flag + 1]) : 5190;

/** Dev server that keeps the version it started with, for long checks while the code is being edited. */
export default defineConfig({
  root,
  plugins: [site(root)],
  cacheDir: `${root}node_modules/.vite-still-${port}`,
  server: { port, strictPort: true, hmr: false, watch: null },
  worker: { format: 'es' },
});
