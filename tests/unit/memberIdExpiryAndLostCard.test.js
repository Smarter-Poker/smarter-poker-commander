/**
 * 2026-12-18 member extras:
 *  - id_expired on the member payloads, decided by the venue's calendar day
 *    (src/lib/commander/memberIdExpiry.js), on GET /members/[id], the scan,
 *    the search and the list; never for a role that may not see id_expiry.
 *  - the Members page passes onReplaceLostCard to the shared Member Detail
 *    panel, wired to POST /members/[id]/rotate-qr with reason 'lost_card'
 *    behind a confirmation (src/lib/commander/memberLostCard.js).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { isIdExpired, withIdExpired } = await import('../../src/lib/commander/memberIdExpiry.js');
const { replaceLostMemberCard, LOST_CARD_REASON } = await import('../../src/lib/commander/memberLostCard.js');
const { businessDateKey, addDaysToKey } = await import('../../src/lib/commander/businessDate.js');
const { default: memberDetail } = await import('../../pages/api/members/[id].js');

const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('isIdExpired / withIdExpired', () => {
  it('expired only strictly before the venue day', () => {
    expect(isIdExpired('2026-12-17', '2026-12-18')).toBe(true);
    expect(isIdExpired('2026-12-18', '2026-12-18')).toBe(false);
    expect(isIdExpired('2026-12-18T00:00:00Z', '2026-12-19')).toBe(true);
    expect(isIdExpired(null, '2026-12-18')).toBe(false);
    expect(isIdExpired('garbage', '2026-12-18')).toBe(false);
  });
  it('adds the flag only where id_expiry survived the role filter', () => {
    expect(withIdExpired({ id: 1, id_expiry: '2020-01-01' }, '2026-12-18')).toEqual({ id: 1, id_expiry: '2020-01-01', id_expired: true });
    expect(withIdExpired({ id: 1, id_expiry: null }, '2026-12-18')).toEqual({ id: 1, id_expiry: null, id_expired: false });
    const lower = { id: 1 };
    expect(withIdExpired(lower, '2026-12-18')).toBe(lower);
  });
});

describe('GET /api/members/[id] carries id_expired by the venue day', () => {
  const VENUE = 51;
  const CASHIER = staffRow('cash-1', VENUE, 'cashier');
  const DEALER = staffRow('deal-1', VENUE, 'dealer');
  const ID = '44444444-4444-4444-8444-444444444444';
  let today;
  beforeEach(() => {
    today = businessDateKey(new Date(), 'America/Chicago', 0);
    harness.reset({
      commander_staff: [CASHIER, DEALER],
      commander_members: [{ id: ID, venue_id: VENUE, first_name: 'Ida', last_name: 'X', id_expiry: addDaysToKey(today, -1) }],
    });
  });

  it('true for yesterday at the venue, for a cashier', async () => {
    const res = await call(memberDetail, { query: { id: ID, venue_id: String(VENUE) }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member.id_expired).toBe(true);
  });

  it('false for today', async () => {
    harness.db.tables.commander_members[0].id_expiry = today;
    const res = await call(memberDetail, { query: { id: ID, venue_id: String(VENUE) }, headers: await staffHeader(CASHIER) });
    expect(res.body.data.member.id_expired).toBe(false);
  });

  it('absent for a role that may not see the expiry date', async () => {
    const res = await call(memberDetail, { query: { id: ID, venue_id: String(VENUE) }, headers: await staffHeader(DEALER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member).not.toHaveProperty('id_expired');
    expect(res.body.data.member).not.toHaveProperty('id_expiry');
  });
});

describe('every member payload the cashier reads is wired', () => {
  it('scan, search, list, detail and rotate-qr apply withIdExpired after the role filter', () => {
    expect(read('pages/api/members/scan.js')).toMatch(/withIdExpired\(memberRowFor\(_authResult/);
    const search = read('pages/api/members/search.js');
    expect(search).toMatch(/'id_expiry',\n\]\.join/);
    expect(search).toMatch(/withIdExpired\(memberSearchRowFor\(staff, row\), searchTodayKey\)/);
    expect(search).toMatch(/withIdExpired\(safeRow,/);
    expect(read('pages/api/members/index.js')).toMatch(/withIdExpired\(memberRowFor\(staff, m\), listTodayKey\)/);
    expect(read('pages/api/members/[id].js').match(/withIdExpired\(memberRowFor\(/g)).toHaveLength(3);
    expect(read('pages/api/members/[id]/rotate-qr.js')).toMatch(/withIdExpired\(memberRowFor\(terminalStaff, updated\)/);
  });
  it('the member page banner reads the server flag, not the device date', () => {
    const page = read('pages/commander/members/[id].js');
    expect(page).toMatch(/const isMemberIdExpired = m\?\.id_expired === true;/);
  });
});

describe('replaceLostMemberCard', () => {
  const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

  it('posts reason lost_card to rotate-qr and returns the new card', async () => {
    const fetcher = vi.fn(async () => ok({ success: true, data: { member: { id: 'm1', qr_code: 'CMD-1-new' }, new_qr: 'CMD-1-new', revoked_qr: 'CMD-1-old', card_version: 3 } }));
    const res = await replaceLostMemberCard(fetcher, 'm1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('/api/commander/members/m1/rotate-qr');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ reason: LOST_CARD_REASON });
    expect(LOST_CARD_REASON).toBe('lost_card');
    expect(res).toEqual({ ok: true, member: { id: 'm1', qr_code: 'CMD-1-new' }, newQr: 'CMD-1-new', revokedQr: 'CMD-1-old', cardVersion: 3 });
  });

  it('returns the server refusal as is and never retries', async () => {
    const fetcher = vi.fn(async () => ok({ success: false, code: 'CONCURRENT_ROTATION', error: 'Card Was Already Rotated By Another Terminal. Please Reload And Verify.' }, 409));
    const res = await replaceLostMemberCard(fetcher, 'm1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ ok: false, error: 'Card Was Already Rotated By Another Terminal. Please Reload And Verify.', code: 'CONCURRENT_ROTATION', status: 409 });
  });

  it('a network failure is reported as unknown, not as a failed rotation', async () => {
    const res = await replaceLostMemberCard(async () => { throw new TypeError('Failed to fetch'); }, 'm1');
    expect(res.ok).toBe(false);
    expect(res.code).toBe('NETWORK');
    expect(res.error).toMatch(/Reload The Member Before Trying Again/);
  });

  it('the Members page passes the handler, confirms first, and renders the confirmation', () => {
    const page = read('pages/commander/members.js');
    expect(page).toMatch(/onReplaceLostCard=\{canCreateMember \? handleReplaceLostCard : undefined\}/);
    const handler = page.slice(page.indexOf('const handleReplaceLostCard'), page.indexOf('const handleMemberCreated'));
    expect(handler.indexOf('await requestConfirm(')).toBeGreaterThan(-1);
    expect(handler.indexOf('await requestConfirm(')).toBeLessThan(handler.indexOf('replaceLostMemberCard(commanderFetch'));
    expect(handler).toMatch(/if \(!confirmed\) return;/);
    expect(handler).toMatch(/replacingCardRef\.current/);
    expect(page).toMatch(/<ConfirmDialog \/>/);
  });
});
