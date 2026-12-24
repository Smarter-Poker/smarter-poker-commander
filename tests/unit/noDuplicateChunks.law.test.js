/**
 * 19 client files were exact copies of others, and the list of files every page
 * downloads first grew with each one (2026-12-24, two pages over their limit).
 */
import { describe, it, expect, vi } from 'vitest';
import { duplicateChunks } from '../../scripts/check-first-load-budget.mjs';
import nextConfig from '../../next.config.js';

describe('one client file per piece of code', () => {
  it('names every group of files that hold the same code', () => {
    const code = { a: 'qr', b: 'icon', c: 'qr', d: 'page' };
    expect(duplicateChunks(Object.keys(code), (f) => code[f])).toEqual([['a', 'c']]);
  });

  it('merges again after the split, in the production browser build only', () => {
    const stages = [];
    const webpack = { optimize: { MergeDuplicateChunksPlugin: vi.fn(function Merge(o) { stages.push(o.stage); }) } };
    const run = (opts) => nextConfig.webpack({ plugins: [], module: { rules: [] } }, { webpack, ...opts }).plugins.length;
    expect(run({ dev: false, isServer: false })).toBe(1);
    expect(stages[0]).toBeGreaterThan(10);
    expect(run({ dev: true, isServer: false })).toBe(0);
    expect(run({ dev: false, isServer: true })).toBe(0);
  });

  it('an import that does not exist fails the build, in the browser and on the server', () => {
    for (const isServer of [true, false]) {
      const config = nextConfig.webpack({ plugins: [], module: { rules: [] } }, { dev: false, isServer, webpack: { optimize: { MergeDuplicateChunksPlugin: vi.fn() } } });
      expect(config.module.rules).toContainEqual(expect.objectContaining({ parser: { exportsPresence: 'error' } }));
    }
  });
});
