import { defineConfig } from 'vitest/config';

/** Slow checks on the real resort data. Run: pnpm check:data, pnpm check:race */
export default defineConfig({
  root: new URL('../..', import.meta.url).pathname.replace(/%20/g, ' '),
  test: { include: ['tools/check/*.check.ts'], testTimeout: 120000, fileParallelism: true, reporters: ['verbose'] },
});
