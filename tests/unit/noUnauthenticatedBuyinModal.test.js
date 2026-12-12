/**
 * The vendored AddBuyinModal is gone (2026-12-11).
 *
 * It posted a seated player's buy-in to /api/commander/sessions/<id>/buyin
 * with plain fetch(): no staff session header, no bearer token, no 401
 * self-heal. Nothing imported it. Deleted upstream first
 * (Smarter-Poker/commander-shared#133, CLAUDE.md law 3.5), then here: the
 * shim, the vendored copy, and its UPSTREAM_SYNC pin moved to the upstream
 * commit without it.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '../..');
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : /\.(jsx?|tsx?|mjs)$/.test(n) ? [p] : [];
});

describe('no unauthenticated buy-in modal', () => {
  it('the shim and the vendored copy are deleted', () => {
    expect(existsSync(join(ROOT, 'src/components/commander/modals/AddBuyinModal.jsx'))).toBe(false);
    expect(existsSync(join(ROOT, 'vendor/commander-shared/src/components/commander/modals/AddBuyinModal.jsx'))).toBe(false);
  });

  it('nothing imports it', () => {
    const hits = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'pages'))]
      .filter((f) => readFileSync(f, 'utf8').includes('AddBuyinModal'));
    expect(hits).toEqual([]);
  });

  it('its sync pin names an upstream commit, so the ratchet does not see an upstream-only file', () => {
    const record = JSON.parse(readFileSync(join(ROOT, 'vendor/commander-shared/UPSTREAM_SYNC.json'), 'utf8'));
    expect(record.files['components/commander/modals/AddBuyinModal.jsx']).toMatch(/^[0-9a-f]{40}$/);
  });
});
