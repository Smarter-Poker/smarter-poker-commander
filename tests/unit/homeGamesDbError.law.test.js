/**
 * LAW (2026-12-18): every Home Games database refusal reaches the player as a
 * client answer, never HTTP 500.
 *
 * ONBOARDING_REQUIRED was raised on every new account's join for eight months
 * and the join route answered "Internal Server Error", because routes mapped
 * only the codes someone had listed (13 of 20 Home Games routes mapped none).
 * src/lib/home-games/homeGamesDbError.js now maps any raised UPPER_CODE, and
 * every 500 in a Home Games route is preceded by it. This law runs every code
 * the Home Games database raises (tests/fixtures/home-games-raised-codes.json,
 * kept current by World Hub's home-games-refusal-codes law) through the
 * mapper, and reads every route for an unguarded 500.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { mapHomeGamesDbError, respondToHomeGamesDbError, statusForRefusal } from '../../src/lib/home-games/homeGamesDbError';

const { codes } = JSON.parse(readFileSync(join(__dirname, '../fixtures/home-games-raised-codes.json'), 'utf8'));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

describe('every raised Home Games code is a client answer', () => {
  it('knows the codes the database raises, including tonight\'s', () => {
    expect(codes.length).toBeGreaterThan(250);
    for (const c of ['ONBOARDING_REQUIRED', 'FEATURE_PAUSED', 'HOST_VERIFICATION_REQUIRED', 'AGE_REVIEW_PENDING', 'SEAT_TAKEN']) expect(codes).toContain(c);
  });
  it.each(['P0001', '42501', '22023', 'P0002'])('every code raised with SQLSTATE %s maps below 500', (sqlstate) => {
    for (const code of codes) {
      const mapped = mapHomeGamesDbError({ code: sqlstate, message: code, details: null, hint: null });
      expect(mapped, code).not.toBeNull();
      expect(mapped.status, code).toBeGreaterThanOrEqual(400);
      expect(mapped.status, code).toBeLessThan(500);
    }
  });
  it('reads the common shapes as the right status', () => {
    expect(statusForRefusal('ONBOARDING_REQUIRED', 'P0001')).toBe(403);
    expect(statusForRefusal('FEATURE_PAUSED', 'P0001')).toBe(403);
    expect(statusForRefusal('AGE_REVIEW_PENDING', 'P0001')).toBe(403);
    expect(statusForRefusal('GROUP_NOT_FOUND', 'P0001')).toBe(404);
    expect(statusForRefusal('SEAT_TAKEN', 'P0001')).toBe(409);
    expect(statusForRefusal('INVALID_LAYOUT', 'P0001')).toBe(400);
    expect(statusForRefusal('AUTH_REQUIRED', 'P0001')).toBe(401);
    expect(statusForRefusal('GROUP_QUOTA_EXCEEDED', 'P0001')).toBe(429);
  });
  it('answers with the contract body', () => {
    const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    expect(respondToHomeGamesDbError(res, { code: 'P0001', message: 'FEATURE_PAUSED', details: 'fill_my_game', hint: 'Paused' })).toBe(true);
    expect(res.code).toBe(403);
    expect(res.body).toEqual({ success: false, error: 'FEATURE_PAUSED', details: 'fill_my_game', message: 'Paused' });
  });
  it('leaves genuine server faults to 500', () => {
    expect(mapHomeGamesDbError({ code: '08006', message: 'connection failure' })).toBeNull();
    expect(mapHomeGamesDbError({ code: '42P01', message: 'relation "x" does not exist' })).toBeNull();
    expect(mapHomeGamesDbError({ code: 'P0001', message: 'Something odd happened' })).toBeNull();
    expect(mapHomeGamesDbError(new Error('fetch failed'))).toBeNull();
    expect(mapHomeGamesDbError(null)).toBeNull();
  });
});

describe('every Home Games route asks the mapper before it answers 500', () => {
  const files = walk(join(__dirname, '../../pages/api/home-games'));
  it('finds the routes', () => expect(files.length).toBeGreaterThanOrEqual(20));
  it.each(files.map((f) => [f.split('pages/api/')[1], f]))('%s', (_name, file) => {
    const lines = readFileSync(file, 'utf8').split('\n');
    const bad = [];
    lines.forEach((line, i) => {
      if (!/status\(500\)/.test(line)) return;
      const before = lines.slice(Math.max(0, i - 2), i + 1).join('\n');
      if (!/respondToHomeGamesDbError\(res,/.test(before)) bad.push(`${i + 1}: ${line.trim().slice(0, 100)}`);
    });
    expect(bad).toEqual([]);
  });
});
