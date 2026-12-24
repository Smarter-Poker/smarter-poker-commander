import { defineConfig } from 'vitest/config';

/** Tests that need a live PostgreSQL; each is started by its scripts/ci/test-*.sh. */
export default defineConfig({
  ...(process.env.TMPDIR ? { cacheDir: `${process.env.TMPDIR}/vite-postgres` } : {}),
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    include: ['tests/postgres/**/*.test.js'],
    setupFiles: ['tests/setup/serviceRoleKey.js'],
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
