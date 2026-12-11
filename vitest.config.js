import { defineConfig } from 'vitest/config';

/**
 * Added 2026-07-27 (audit hardening phase).
 *
 * Two things this fixes:
 *  1. `npm test` previously found no unit tests at all, so the CI "Test" step
 *     was decorative. It is now a real gate.
 *  2. Without an explicit include, vitest picks up tests/e2e/pin-gate.spec.ts
 *     and dies on its `@playwright/test` import. Playwright specs are run
 *     separately via `npm run test:e2e`, so they are excluded here.
 */
export default defineConfig({
  // Components compile with the automatic JSX runtime, as Next.js builds them
  // (tsconfig "jsx": "react-jsx"). Render tests opt into jsdom per file with
  // `// @vitest-environment jsdom`; every other test stays on node.
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.js'],
    // Routes refuse to run without the service-role key (never the anon key).
    setupFiles: ['tests/setup/serviceRoleKey.js'],
    exclude: ['node_modules/**', 'tests/e2e/**', '.next/**'],
    reporters: 'default',
  },
});
