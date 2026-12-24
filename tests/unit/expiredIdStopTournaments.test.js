/**
 * Expired-ID hard stop on the tournament money routes (2026-12-22):
 * registration (buy-in), rebuy and payout. A member whose ID has expired is
 * refused before any entry or cash row is written; an updated ID lets the
 * next attempt through. Real auth.js over the in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const auditSpy = vi.fn(async () => 'audit-row');
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: (...args) => auditSpy(...args),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => {}),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

const { default: registerHandler } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: rebuyHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/rebuy.js');
const { default: payHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');

const VENUE = 412;
const TOURN = '11111111-1111-4111-8111-999999999901';
const MEMBER = '33333333-3333-4333-8333-999999999901';
const PAYEE = '33333333-3333-4333-8333-999999999902';
const ENTRY = '22222222-2222-4222-8222-999999999901';
const MANAGER = staffRow('77777777-7777-4777-8777-999999999902', VENUE, 'manager', { display_name: 'Mona Manager' });
const CASHIER = staffRow('77777777-7777-4777-8777-999999999901', VENUE, 'cashier', { display_name: 'Cage Kim' });

function seed() {
  return harness.reset({
    poker_venues: [{ id: VENUE, name: 'Stop Club', is_active: true, timezone: 'America/Chicago' }],
    commander_staff: [CASHIER, MANAGER],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: {} }],
    commander_members: [
      { id: MEMBER, venue_id: VENUE, first_name: 'Ed', last_name: 'Expired', membership_status: 'active', id_expiry: '2020-01-31', notes: null },
      { id: PAYEE, venue_id: VENUE, first_name: 'Pat', last_name: 'Payee', membership_status: 'active', id_expiry: '2020-01-31', notes: null },
    ],
    commander_tournaments: [{
      id: TOURN, venue_id: VENUE, name: 'Stop Deepstack', status: 'registration',
      buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, max_entries: 50, late_reg_open: true,
      allows_rebuys: true, rebuy_amount: 100, rebuy_chips: 20000, max_rebuys: 3, current_level: 0,
      blind_structure: [{ small_blind: 100, big_blind: 200, duration: 20 }], settings: {},
    }],
    commander_tournament_entries: [{
      id: ENTRY, tournament_id: TOURN, player_id: null, player_name: 'Pat Payee', status: 'active',
      current_chips: 20000, rebuy_count: 0, payout_amount: 500, payout_status: null, metadata: { member_id: PAYEE },
    }],
    commander_cash_transactions: [],
  });
}

const cashRows = (db) => (db.tables.commander_cash_transactions || []);

beforeEach(() => { auditSpy.mockClear(); });

describe('tournament registration', () => {
  const register = async (headers, body = {}) => call(registerHandler, {
    method: 'POST', query: { id: TOURN }, headers,
    body: { player_name: 'Ed Expired', member_id: MEMBER, payment_method: 'cash', ...body },
  });

  it('refuses a cash buy-in for an expired member before any entry or cash row', async () => {
    const db = seed();
    const entriesBefore = db.tables.commander_tournament_entries.length;
    const res = await register(await staffHeader(CASHIER));
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(cashRows(db)).toHaveLength(0);
    expect(db.tables.commander_tournament_entries).toHaveLength(entriesBefore);
  });

  it('a member lookup that fails is a 503 before any entry or cash row', async () => {
    const db = seed();
    db.rpcHandlers.commander_member_cash_tag = () => ({ data: null, error: { message: 'statement timeout' } });
    const entriesBefore = db.tables.commander_tournament_entries.length;
    const res = await register(await staffHeader(CASHIER));
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('ID_EXPIRY_CHECK_UNAVAILABLE');
    expect(cashRows(db)).toHaveLength(0);
    expect(db.tables.commander_tournament_entries).toHaveLength(entriesBefore);
  });

  it('a cashier cannot override it', async () => {
    const db = seed();
    const res = await register(await staffHeader(CASHIER), { id_expired_override_reason: 'Renewal receipt seen' });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(cashRows(db)).toHaveLength(0);
  });

  it('a manager PIN override with a reason registers once, audited and marked', async () => {
    const db = seed();
    const managerSession = (await staffHeader(MANAGER))['x-staff-session'];
    const res = await register(
      { ...(await staffHeader(CASHIER)), 'x-staff-override': managerSession },
      { id_expired_override_reason: 'Renewal receipt seen' },
    );
    expect(res.statusCode).toBeLessThan(300);
    const row = cashRows(db).find((r) => r.type === 'buy_in');
    expect(row.notes).toContain('[ID EXPIRED OVERRIDE]');
    expect(row.notes).toContain(`[MEMBER:${MEMBER}]`);
    const audit = auditSpy.mock.calls.find(([action]) => action.action === 'id_expired_override');
    expect(audit[1]).toMatchObject({ staffId: MANAGER.id, targetId: MEMBER, metadata: { type: 'buy_in', amount: 120, reason: 'Renewal receipt seen' } });
  });

  it('an updated ID clears the stop for the next attempt', async () => {
    const db = seed();
    expect((await register(await staffHeader(CASHIER))).statusCode).toBe(409);
    db.tables.commander_members[0].id_expiry = '2031-06-30';
    const res = await register(await staffHeader(CASHIER));
    expect(res.body?.error?.code).not.toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(res.statusCode).toBeLessThan(300);
    expect(cashRows(db).filter((r) => r.type === 'buy_in' && String(r.notes).includes(`[MEMBER:${MEMBER}]`))).toHaveLength(1);
  });
});

describe('rebuy and payout', () => {
  it('a rebuy for an expired member is refused before the charge function runs', async () => {
    const db = seed();
    db.tables.commander_tournament_entries[0].payout_amount = null; // still playing for it
    const res = await call(rebuyHandler, { method: 'POST', query: { id: TOURN, entryId: ENTRY }, headers: await staffHeader(CASHIER), body: {} });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(db.rpcCalls.map((c) => c.fn)).not.toContain('commander_txn_tournament_rebuy');
    expect(cashRows(db)).toHaveLength(0);
  });

  it('a cash payout to an expired member is refused and writes no cash_out row', async () => {
    const db = seed();
    const res = await call(payHandler, { method: 'POST', query: { id: TOURN, entryId: ENTRY }, headers: await staffHeader(CASHIER), body: {} });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(cashRows(db)).toHaveLength(0);
    expect(db.tables.commander_tournament_entries[0].payout_status).toBeNull();
  });
});
