/**
 * THE PIN GATE READS THE PATH, NOT THE FRAGMENT (2026-12-11)
 *
 * CommanderLayout stripped only the query from router.asPath, so
 * '/commander/settings#anything' matched no sensitive route and a gated page
 * opened without a PIN. Settings tabs now use fragments, which is how it was
 * found. This law fails if any asPath read in the layout keeps the fragment.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSensitiveRoute } from '../../src/lib/commander/roleAccess';

const src = readFileSync(
  join(__dirname, '..', '..', 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx'),
  'utf8',
);

describe('PIN gate path normalisation', () => {
  it('never splits asPath on the query alone', () => {
    expect(src).not.toMatch(/asPath\.split\(\s*['"]\?['"]\s*\)/);
    expect(src.match(/asPath\.split\(\/\[\?#\]\/\)\[0\]/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('a fragment does not change which route is sensitive', () => {
    for (const route of ['/commander/settings', '/commander/close-day', '/commander/exports', '/commander/reports']) {
      const stripped = `${route}#security`.split(/[?#]/)[0];
      expect(isSensitiveRoute(stripped)).toBe(isSensitiveRoute(route));
      expect(isSensitiveRoute(route)).toBe(true);
    }
  });
});
