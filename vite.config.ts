import { defineConfig } from 'vitest/config';

const flag = process.argv.indexOf('--port');
const port = flag > 0 ? Number(process.argv[flag + 1]) : 5190;

export default defineConfig({
  // One dependency cache per port: several dev servers may run side by side (start the others with --bypass-lock).
  cacheDir: `node_modules/.vite-${port}`,
  server: { port, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 60000 },
});
