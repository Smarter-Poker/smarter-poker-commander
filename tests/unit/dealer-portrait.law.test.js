/**
 * The signed-in dealer's picture (owner report 2026-12-22: the tablet kept the
 * placeholder portrait after a dealer signed in).
 *
 * Causes pinned here:
 *  1. scan-in only read commander_staff.photo_url / commander_members.photo_url,
 *     which are empty for most staff, and ignored the profile picture.
 *  2. tablet-data returned the dealer with no picture, so each refresh put the
 *     placeholder back.
 *  3. tables/dealer-scan returned no picture.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dealerPortraitUrl, matchStaffForDealerRow } from '../../src/lib/commander/dealerPortrait';

const VENUE = 1996;
const AVATAR = 'https://smarter.poker/avatars/lisa.png';

function makeDb(tables, { failOn = null } = {}) {
  const reads = [];
  return {
    reads,
    from(name) {
      const filters = [];
      const q = {
        select() { return q; },
        eq(col, val) { filters.push((r) => String(r[col]) === String(val)); return q; },
        in(col, vals) { const set = new Set(vals.map(String)); filters.push((r) => set.has(String(r[col]))); return q; },
        limit() { return q; },
        maybeSingle() { return q.then((res) => ({ data: (res.data || [])[0] || null, error: res.error })); },
        then(resolve, reject) {
          reads.push(name);
          const out = failOn === name
            ? { data: null, error: { code: 'X', message: 'boom' } }
            : { data: (tables[name] || []).filter((r) => filters.every((f) => f(r))), error: null };
          return Promise.resolve(out).then(resolve, reject);
        },
      };
      return q;
    },
  };
}

const staffLisa = { id: 'st-lisa', venue_id: VENUE, is_active: true, user_id: 'u-lisa', linked_user_id: null, display_name: 'Lisa Chen', photo_url: null };

describe('dealerPortraitUrl', () => {
  it('uses the employee profile picture when the staff record has no photo of its own', async () => {
    const db = makeDb({ profiles: [{ id: 'u-lisa', avatar_url: AVATAR }] });
    expect(await dealerPortraitUrl(db, { venueId: VENUE, staff: staffLisa })).toBe(AVATAR);
  });

  it('prefers the staff record photo when there is one', async () => {
    const db = makeDb({ profiles: [{ id: 'u-lisa', avatar_url: AVATAR }] });
    const own = 'https://smarter.poker/staff/lisa-badge.jpg';
    expect(await dealerPortraitUrl(db, { venueId: VENUE, staff: { ...staffLisa, photo_url: own } })).toBe(own);
  });

  it('finds the picture from the roster row alone, which is all a tablet read has', async () => {
    const db = makeDb({
      commander_dealers: [{ id: 'dlr-1', venue_id: VENUE, employee_id: 'st-lisa', user_id: null, name: 'Lisa Chen' }],
      commander_staff: [staffLisa],
      profiles: [{ id: 'u-lisa', avatar_url: AVATAR }],
    });
    expect(await dealerPortraitUrl(db, { venueId: VENUE, dealerId: 'dlr-1' })).toBe(AVATAR);
  });

  it('never reads another room: a roster row from a different club answers nothing', async () => {
    const db = makeDb({
      commander_dealers: [{ id: 'dlr-1', venue_id: 7, employee_id: 'st-lisa', user_id: 'u-lisa', name: 'Lisa Chen' }],
      commander_staff: [staffLisa],
      profiles: [{ id: 'u-lisa', avatar_url: AVATAR }],
    });
    expect(await dealerPortraitUrl(db, { venueId: VENUE, dealerId: 'dlr-1' })).toBeNull();
  });

  it('answers null, and does not throw, when the picture read fails or nothing is on file', async () => {
    expect(await dealerPortraitUrl(makeDb({}, { failOn: 'profiles' }), { venueId: VENUE, staff: staffLisa })).toBeNull();
    expect(await dealerPortraitUrl(makeDb({ profiles: [] }), { venueId: VENUE, staff: staffLisa })).toBeNull();
    expect(await dealerPortraitUrl(makeDb({}), { venueId: null, staff: staffLisa })).toBeNull();
  });

  it('matches a roster row to staff by staff id, then account, then a unique exact name', () => {
    const rows = [staffLisa, { ...staffLisa, id: 'st-2', user_id: 'u-2', display_name: 'Sam Reeves' }];
    expect(matchStaffForDealerRow({ employee_id: 'st-2', name: 'x' }, rows)?.id).toBe('st-2');
    expect(matchStaffForDealerRow({ employee_id: 'DLR-105', user_id: 'u-lisa', name: 'x' }, rows)?.id).toBe('st-lisa');
    expect(matchStaffForDealerRow({ employee_id: null, user_id: null, name: ' lisa  chen ' }, rows)?.id).toBe('st-lisa');
    const twins = [staffLisa, { ...staffLisa, id: 'st-3', user_id: 'u-3' }];
    expect(matchStaffForDealerRow({ name: 'Lisa Chen' }, twins)).toBeNull();
  });
});

describe('source law: every dealer sign-in path and every tablet read carries the picture', () => {
  const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8');

  it('scan-in, dealer-scan and tablet-data all use the one portrait helper', () => {
    for (const rel of ['pages/api/dealer/scan-in.js', 'pages/api/tables/dealer-scan.js', 'pages/api/dealer/tablet-data.js']) {
      const src = read(rel);
      expect(src, rel).toContain("from '../../../src/lib/commander/dealerPortrait'");
      expect(src, rel).toContain('dealerPortraitUrl(');
    }
  });

  it('scan-in no longer reads the two empty photo columns directly', () => {
    expect(read('pages/api/dealer/scan-in.js')).not.toContain('staffBadge?.photo_url || member?.photo_url');
  });

  it('tablet-data puts photo_url on the dealer for staff screens and paired tablets, never the anonymous view', () => {
    const src = read('pages/api/dealer/tablet-data.js');
    const at = src.indexOf('dealer = trusted');
    const block = src.slice(at, at + 700);
    const [trustedShape, publicShape] = block.split(': {');
    expect(trustedShape).toContain('photo_url: dealerPhotoUrl');
    expect(publicShape).not.toContain('photo_url');
    expect(src).toContain('const dealerPhotoUrl = trusted && rotation.dealer_id');
  });

  it('both tablet screens draw the dealer from photo_url', () => {
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('avatar_url: currentDealer?.photo_url');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('avatar_url: dealer?.photo_url');
  });
});
