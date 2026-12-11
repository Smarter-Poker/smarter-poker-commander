/**
 * LAW: what players see as "live" is live. The public Live Games feed lists
 * only listed rooms (never a hidden internal room) and only games opened in the
 * last day; the public waitlist shows only the last day's names. 2026-12-07:
 * a hidden test room appeared on the main site, and a real room's public list
 * showed names from February 28.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

describe('public live feeds', () => {
  it('Live Games lists listed rooms only, and only today', () => {
    const src = fs.readFileSync('pages/api/games/live.js', 'utf8');
    expect(src).toMatch(/poker_venues!inner \(/);
    expect(src).toMatch(/\.eq\('poker_venues\.is_active', true\)/);
    expect(src).toMatch(/const LIVE_FRESH_MS = 24 \* 60 \* 60 \* 1000;/);
    expect((src.match(/\.gte\('created_at', new Date\(Date\.now\(\) - LIVE_FRESH_MS\)\.toISOString\(\)\)/g) || []).length).toBe(2);
  });
  it('the public waitlist shows only the last day', () => {
    const src = fs.readFileSync('pages/api/waitlist/venue/[venueId].js', 'utf8');
    const reader = fs.readFileSync('src/lib/commander/publicWaitlistAccess.js', 'utf8');
    expect(src).toMatch(/await readPublicWaitlist\(/);
    expect(reader).toMatch(/const since = new Date\(now - 24 \* 60 \* 60 \* 1000\)\.toISOString\(\)/);
    expect(reader).toContain(".gte('created_at', since)");
  });
  it('a hidden room has no public waiting list', () => {
    const src = fs.readFileSync('pages/api/waitlist/venue/[venueId].js', 'utf8');
    expect(src).toMatch(/\.eq\('is_active', true\)\s*\.maybeSingle\(\);\s*if \(venueErr\) throw venueErr;\s*if \(!hasPublicWaitlist\(listedVenue\)\)/);
  });
});
