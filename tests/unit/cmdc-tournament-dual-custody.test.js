/**
 * Route audit 2026-12-10 (CMD-C). Dual custody did not reach tournament money.
 * The cage route asks for a manager or owner above the room's Dual Custody
 * Threshold before a void; a floor or cashier session could still void a paid
 * prize of any size (POST .../entries/[entryId]/pay with action void, or a
 * forced re-pay, which voids the earlier row), and a staff unregister before
 * the start voided the buy-in the same way (DELETE .../entries).
 * The rule now lives in src/lib/commander/dualCustody.js and all three apply
 * it to the person who approved (the PIN override when one is sent).
 * Real handlers, real auth.js, in-memory database.
 * Pre-fix run: the same file inside an export of the base commit.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { overrideHeader } from './helpers/cmdcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/twilio', () => ({ sendSMS: vi.fn(), isTwilioConfigured: () => false, sendSeatNotification: vi.fn() }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({ notifyNextAlternates: vi.fn(), notifyAlternates: vi.fn() }));

const { default: pay } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');
const { default: entries } = await import('../../pages/api/tournaments/[id]/entries.js');

const FLOOR = staffRow('floor-a', 12, 'floor');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const OTHER_ROOM_MANAGER = staffRow('mgr-b', 77, 'manager');

const payRow = (id, entryId, amount, extra = {}) => ({
  id, venue_id: 12, tournament_id: 't-1', type: 'cash_out', amount, payment_method: 'cash',
  player_name: 'Sam Second', idempotency_key: `tournament-payout:${entryId}`, voided_at: null,
  created_at: '2026-12-10T20:00:00Z', ...extra,
});

function seed({ threshold, settingsFail = false } = {}) {
  const db = resetWithExtras({
    commander_staff: [FLOOR, CASHIER, MANAGER, OTHER_ROOM_MANAGER],
    commander_venue_settings: [{
      venue_id: 12,
      desk_customization: threshold === undefined ? {} : { tc_config: { dual_custody_threshold: threshold } },
    }],
    commander_tournaments: [
      { id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', buyin_amount: 200, buyin_fee: 20 },
      { id: 't-2', venue_id: 12, name: 'Sunday 1K', status: 'registration', buyin_amount: 1000, buyin_fee: 100 },
    ],
    commander_tournament_entries: [
      { id: 'e-big', tournament_id: 't-1', player_name: 'Sam Second', status: 'cashed', payout_amount: 5000, payout_position: 2, finish_position: 2, payout_status: 'paid', paid_at: '2026-12-10T20:00:00Z' },
      { id: 'e-small', tournament_id: 't-1', player_name: 'Tia Third', status: 'cashed', payout_amount: 300, payout_position: 3, finish_position: 3, payout_status: 'paid', paid_at: '2026-12-10T20:01:00Z' },
      // The route reads the tournament through an embed; the in-memory database does not join.
      { id: 'e-reg', tournament_id: 't-2', player_id: null, player_name: 'Rae Registered', status: 'registered', commander_tournaments: { venue_id: 12, status: 'registration' } },
    ],
    commander_cash_transactions: [
      payRow('tx-big', 'e-big', 5000),
      payRow('tx-small', 'e-small', 300, { player_name: 'Tia Third' }),
      { id: 'tx-buyin', venue_id: 12, tournament_id: 't-2', type: 'buy_in', amount: 1100, player_name: 'Rae Registered', idempotency_key: 'tournament_register:e-reg', voided_at: null, created_at: '2026-12-10T17:00:00Z' },
    ],
  });
  if (settingsFail) db.failTables.commander_venue_settings = true;
  return db;
}

beforeEach(() => { seed(); });

const tx = (id) => harness.db.tables.commander_cash_transactions.find((r) => r.id === id);
const entry = (id) => harness.db.tables.commander_tournament_entries.find((r) => r.id === id);

const voidPay = async (row, entryId, extraHeaders = {}) => call(pay, {
  method: 'POST', query: { id: 't-1', entryId }, headers: { ...(await staffHeader(row)), ...extraHeaders },
  body: { action: 'void', reason: 'Wrong Player' },
});
const rePay = async (row, entryId, extraHeaders = {}) => call(pay, {
  method: 'POST', query: { id: 't-1', entryId }, headers: { ...(await staffHeader(row)), ...extraHeaders },
  body: { action: 'pay', force: true },
});
const unregister = async (row, extraHeaders = {}) => call(entries, {
  method: 'DELETE', query: { id: 't-2' }, headers: { ...(await staffHeader(row)), ...extraHeaders },
  body: { entry_id: 'e-reg' },
});

describe('voiding a paid tournament prize obeys the room dual custody threshold', () => {
  for (const [label, row] of [['cashier', CASHIER], ['floor', FLOOR]]) {
    it(`restricted: a ${label} session cannot void a 5,000 prize payment alone`, async () => {
      const res = await voidPay(row, 'e-big');
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('MANAGER_APPROVAL_REQUIRED');
      expect(tx('tx-big').voided_at).toBeNull();
      expect(entry('e-big').payout_status).toBe('paid');
    });
  }

  it('restricted: a cashier session cannot force a re-pay over the threshold (it voids the earlier payment)', async () => {
    const res = await rePay(CASHIER, 'e-big');
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(tx('tx-big').voided_at).toBeNull();
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(3);
  });

  it('restricted: an override from another room is refused', async () => {
    const res = await voidPay(CASHIER, 'e-big', await overrideHeader(OTHER_ROOM_MANAGER));
    expect(res.statusCode).toBe(403);
    expect(tx('tx-big').voided_at).toBeNull();
  });

  it('restricted: a threshold that cannot be read refuses the void', async () => {
    seed({ settingsFail: true });
    const res = await voidPay(CASHIER, 'e-small');
    expect(res.statusCode).toBe(503);
    expect(tx('tx-small').voided_at).toBeNull();
  });

  it('allowed: a manager session voids the 5,000 payment', async () => {
    const res = await voidPay(MANAGER, 'e-big');
    expect(res.statusCode).toBe(200);
    expect(tx('tx-big').voided_at).toBeTruthy();
    expect(entry('e-big').payout_status).toBe('voided');
  });

  it('allowed: a cashier session with a manager PIN override voids it, recorded under the manager', async () => {
    const res = await voidPay(CASHIER, 'e-big', await overrideHeader(MANAGER));
    expect(res.statusCode).toBe(200);
    expect(tx('tx-big').voided_at).toBeTruthy();
    expect(tx('tx-big').voided_by).toBe('mgr-a');
  });

  it('allowed: a cashier session still voids a 300 payment alone (at or below the threshold)', async () => {
    const res = await voidPay(CASHIER, 'e-small');
    expect(res.statusCode).toBe(200);
    expect(tx('tx-small').voided_at).toBeTruthy();
  });

  it('allowed: the room threshold from Settings is the one applied', async () => {
    seed({ threshold: 10000 });
    const res = await voidPay(CASHIER, 'e-big');
    expect(res.statusCode).toBe(200);
    expect(tx('tx-big').voided_at).toBeTruthy();
  });
});

describe('a staff unregister before the start obeys the same threshold for the buy-in it voids', () => {
  it('restricted: a cashier session cannot refund a 1,100 buy-in alone, and nothing changes', async () => {
    const res = await unregister(CASHIER);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(tx('tx-buyin').voided_at).toBeNull();
    expect(entry('e-reg').status).toBe('registered');
  });

  it('restricted: a threshold that cannot be read refuses the refund and leaves the entry', async () => {
    seed({ settingsFail: true });
    const res = await unregister(CASHIER);
    expect(res.statusCode).toBe(503);
    expect(entry('e-reg').status).toBe('registered');
  });

  it('allowed: a manager session unregisters and the buy-in is voided', async () => {
    const res = await unregister(MANAGER);
    expect(res.statusCode).toBe(200);
    expect(tx('tx-buyin').voided_at).toBeTruthy();
    expect(entry('e-reg').status).toBe('cancelled');
  });

  it('allowed: a cashier session with a manager PIN override does too, recorded under the manager', async () => {
    const res = await unregister(CASHIER, await overrideHeader(MANAGER));
    expect(res.statusCode).toBe(200);
    expect(tx('tx-buyin').voided_by).toBe('mgr-a');
    expect(entry('e-reg').status).toBe('cancelled');
  });

  it('allowed: a 200 buy-in is refunded by a cashier session alone', async () => {
    tx('tx-buyin').amount = 200;
    const res = await unregister(CASHIER);
    expect(res.statusCode).toBe(200);
    expect(tx('tx-buyin').voided_at).toBeTruthy();
  });
});
