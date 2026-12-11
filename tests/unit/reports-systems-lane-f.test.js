/**
 * Player Reputation contracts (Reports & Systems, lane F, 2026-12-11).
 * Each case names a defect that reached staff.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
const api = read('pages/api/reputation.js');
const page = read('pages/commander/reputation.js');

describe('reputation API', () => {
  it('reviews the roster member the dialog picked, not a platform user id', () => {
    // The dialog sent player_id = user_id for any linked member and the handler
    // read player_id first, so the roster lookup answered 404 for them.
    expect(api).toMatch(/sanitizeId\(req\.body\?\.member_id \|\| req\.body\?\.player_id\)/);
    expect(api).not.toMatch(/\.eq\('user_id'/);
  });

  it('never answers 500 after the review row is written', () => {
    const afterInsert = api.slice(api.indexOf("if (reviewErr) throw reviewErr;"));
    expect(afterInsert).not.toMatch(/throw (upsertErr|venueReviewsRes\.error|allReviewsRes\.error)/);
    expect(afterInsert).toMatch(/res\.status\(201\)/);
  });

  it('scopes every read and write to the staff venue and to managers', () => {
    expect(api).toMatch(/denyUnlessRole\(res, staff, MANAGER_ROLES, 'Player Reputation'\)/);
    expect(api.match(/denyCrossVenue\(/g).length).toBeGreaterThanOrEqual(2);
    expect(api).toMatch(/venue_id: staffVenueId,/);
    const reads = api.match(/\.from\('commander_player_reputation'\)\s*\.select\([^)]*\)\s*\.eq\('venue_id', (venueId|staffVenueId)\)/g) || [];
    expect(reads.length).toBe(3);
  });

  it('says when the venue list is not the whole history', () => {
    expect(api).toMatch(/const VENUE_REVIEW_WINDOW = 1000;/);
    expect(api).toMatch(/truncated: rows\.length >= VENUE_REVIEW_WINDOW/);
  });
});

describe('reputation page', () => {
  it('shows no verification badge the API never returns', () => {
    expect(page).not.toMatch(/id_verified|payment_verified|phone_verified|ID Verified/);
  });

  it('starts a review unrated and omits unrated categories from the request', () => {
    expect(page).toMatch(/reliability: 0, sportsmanship: 0, etiquette: 0, communication: 0/);
    expect(page).toMatch(/if \(Number\.isInteger\(n\) && n >= 1 && n <= 5\) body\[key\] = n;/);
    expect(page).not.toMatch(/user_id/);
  });

  it('keeps staff and waitlist walk-ins out of the member picker', () => {
    expect(page).toMatch(/m\._from_waitlist \|\| String\(m\.id\)\.startsWith\('wl-'\)/);
    expect(page).toMatch(/m\._is_staff && String\(m\.id\) === String\(m\._staff_id\)/);
  });

  it('puts no icon above a summary tile', () => {
    const tiles = page.match(/<CommanderMetricCard[^>]*\/>/g) || [];
    expect(tiles.length).toBe(4);
    for (const tile of tiles) expect(tile).not.toMatch(/header=/);
  });

  it('offers every context the API accepts', () => {
    for (const value of ['cash_game', 'tournament', 'home_game', 'general']) {
      expect(page).toContain(`value: '${value}'`);
      expect(api).toContain(`'${value}'`);
    }
  });
});
