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
import { dealerPortraits, dealerPortraitUrl, matchStaffForDealerRow } from '../../src/lib/commander/dealerPortrait';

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

  it('uses the account the employee signs in with before the stand-in account on the staff record', async () => {
    const mine = 'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/avatars/u-real/avatar.jpg';
    const db = makeDb({ profiles: [{ id: 'u-lisa', avatar_url: AVATAR }, { id: 'u-real', avatar_url: mine }] });
    expect(await dealerPortraitUrl(db, { venueId: VENUE, staff: { ...staffLisa, linked_user_id: 'u-real' } })).toBe(mine);
  });

  it('answers a whole room in three reads, however many dealers are down', async () => {
    const db = makeDb({
      commander_dealers: ['1', '2', '3'].map((n) => ({ id: `dlr-${n}`, venue_id: VENUE, employee_id: `st-${n}`, user_id: null, name: `D ${n}` })),
      commander_staff: ['1', '2', '3'].map((n) => ({ ...staffLisa, id: `st-${n}`, user_id: `u-${n}`, display_name: `D ${n}` })),
      profiles: [{ id: 'u-1', avatar_url: AVATAR }, { id: 'u-3', avatar_url: AVATAR }],
    });
    const map = await dealerPortraits(db, { venueId: VENUE, dealerIds: ['dlr-1', 'dlr-2', 'dlr-3', null] });
    expect([...map.keys()]).toEqual(['dlr-1', 'dlr-3']);
    expect(db.reads).toHaveLength(3);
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

  it('the Table Tablets page draws the dealer from the rotations feed, which carries the picture', () => {
    const feed = read('pages/api/dealers/rotations.js');
    expect(feed).toContain('dealer_photo_url: pictures.get(');
    expect(feed).toContain('if (!staff.isTvDevice) {');
    const page = read('pages/commander/table-tablets.js');
    expect(page).toContain('avatar_url: r.dealer_photo_url || null');
    // commander_dealers has no photo column; reading one is the 2026-12-22 fault.
    expect(page).not.toContain('commander_dealers?.photo_url');
  });

  it('both tablet screens draw the dealer from photo_url', () => {
    expect(read('pages/commander/dealer/[tableNumber].js')).toContain('avatar_url: currentDealer?.photo_url');
    expect(read('pages/commander/tablet/[tableNumber].js')).toContain('avatar_url: dealer?.photo_url');
  });
});
