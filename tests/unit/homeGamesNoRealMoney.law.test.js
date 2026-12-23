/**
 * Home Games never touches real money (owner, April 2026; the live
 * platform_policies row home_games.money_policy is 'coordination_only').
 * Escrow was removed on 2026-04-21. The Commander extraction still carried
 * the routes, and on 2026-07-25 their missing table was put back as a wiring
 * fix, so a card could be charged again. Nothing had failed: no test knew it
 * was gone on purpose.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : /\.(jsx?|tsx?|mjs)$/.test(name) ? [path] : [];
});
const homeGames = [...files('pages/api/home-games'), ...files('src/lib/home-games')];

describe('Home Games and real money', () => {
  it('has no escrow route', () => expect(existsSync('pages/api/escrow')).toBe(false));
  it('no Home Games code imports Stripe, creates a charge or uses the escrow table', () => {
    expect(homeGames.length).toBeGreaterThan(10);
    for (const file of homeGames)
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/from ['"]stripe['"]|paymentIntents|refunds\.create|commander_escrow_transactions/);
  });
  it('nothing writes the escrow table', () => {
    for (const file of [...files('pages/api'), ...files('src/lib')])
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/from\(['"]commander_escrow_transactions['"]\)\s*\.(insert|update|upsert|delete)/);
  });
  it('the World Hub contract names no escrow route', () =>
    expect(readFileSync('tests/contracts/home-games-hub-contract.json', 'utf8')).not.toMatch(/escrow/i));
});
