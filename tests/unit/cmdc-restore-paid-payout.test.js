/**
 * Route audit 2026-12-10 (CMD-C).
 * POST /api/tournaments/[id]/entries/[entryId]/restore with force: true clears
 * the recorded payout so a mis-busted money finisher can be put back in. It
 * never checked whether that payout had been PAID, and it answers any staff
 * session: a paid prize could be wiped off the entry (the cash row stays in
 * the drawer), and the player, live again, could bust and be paid a second
 * time. A paid payout is now refused until the payment is voided. An unpaid
 * one is cleared as before (the dealer tablet's Undo Bust).
 * Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/tournamentSeating', () => ({ claimOpenSeat: vi.fn(async () => null), LIVE_SEAT_STATUSES: ['seated', 'active'] }));

const { default: restore } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/restore.js');

const { default: pay } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');

const FLOOR = staffRow('floor-a', 12, 'floor');
const DEALER = staffRow('dealer-a', 12, 'dealer');

function seed(entryExtra = {}, cashRows = []) {
  const db = resetWithExtras({
    commander_staff: [FLOOR, DEALER],
    commander_tournaments: [{ id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', tournament_type: 'freezeout', buyin_amount: 200 }],
    commander_tournament_entries: [{
      id: 'e-1', tournament_id: 't-1', player_id: null, player_name: 'Sam Second', status: 'eliminated',
      finish_position: 2, payout_amount: 5000, payout_position: 2, payout_status: null, paid_at: null,
      table_number: 4, seat_number: 2, current_chips: 0, metadata: { chips_at_bust: 90000 }, ...entryExtra,
    }],
    commander_cash_transactions: cashRows,
    social_stories: [],
  });
  // restore.js looks for a promoted alternate with a jsonb `contains` filter.
  const baseFrom = db.client.from;
  db.client.from = (name) => { const b = baseFrom(name); b.contains = () => b.in('id', []); return b; };
  return db;
}

beforeEach(() => { seed(); });

const entry = () => harness.db.tables.commander_tournament_entries[0];
const undo = async (body, actor = FLOOR) => call(restore, {
  method: 'POST', query: { id: 't-1', entryId: 'e-1' }, headers: await staffHeader(actor), body,
});

describe('undoing a bust cannot wipe a prize that was already paid', () => {
  it('restricted: force on a PAID payout is refused and the entry keeps its payout', async () => {
    seed({ payout_status: 'paid', paid_at: '2026-12-10T20:00:00Z' });
    const res = await undo({ force: true });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('PAYOUT_PAID');
    expect(entry().status).toBe('eliminated');
    expect(entry().payout_amount).toBe(5000);
    expect(entry().payout_status).toBe('paid');
  });

  it('restricted: a live cash row for the prize counts as paid even when the entry flags are missing', async () => {
    seed({}, [{ id: 'tx-1', venue_id: 12, tournament_id: 't-1', type: 'cash_out', amount: 5000, idempotency_key: 'tournament-payout:e-1', voided_at: null }]);
    const res = await undo({ force: true });
    expect(res.statusCode).toBe(409);
    expect(entry().payout_amount).toBe(5000);
  });

  it('restricted: a payout ledger that cannot be read refuses the forced undo', async () => {
    harness.db.failTables.commander_cash_transactions = true;
    const res = await undo({ force: true });
    expect(res.statusCode).toBe(503);
    expect(entry().status).toBe('eliminated');
  });

  it('allowed: force on an UNPAID payout still puts the player back and clears it (Undo Bust)', async () => {
    const res = await undo({ force: true });
    expect(res.statusCode).toBe(200);
    expect(entry().status).toBe('active');
    expect(entry().payout_amount).toBeNull();
  });

  it('allowed: once the payment is voided the forced undo goes through', async () => {
    seed({ payout_status: 'voided', paid_at: null }, [{ id: 'tx-1', venue_id: 12, tournament_id: 't-1', type: 'cash_out', amount: 5000, idempotency_key: 'tournament-payout:e-1', voided_at: '2026-12-10T21:00:00Z' }]);
    const res = await undo({ force: true });
    expect(res.statusCode).toBe(200);
    expect(entry().status).toBe('active');
  });

  it('unchanged: without force a recorded payout still asks for confirmation', async () => {
    const res = await undo({});
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('PAYOUT_RECORDED');
  });

  it('restricted: non-director roles (dealer) are refused 403 before touching the entry', async () => {
    const res = await undo({ force: true }, DEALER);
    expect(res.statusCode).toBe(403);
    expect(entry().status).toBe('eliminated');
    expect(entry().payout_amount).toBe(5000);
  });
});

describe('paid tournament receipt readback', () => {
  const payment = {
    id: 'tx-paid', venue_id: 12, tournament_id: 't-1', type: 'cash_out',
    amount: 4999.50, payment_method: 'check', player_name: 'Sam Second',
    idempotency_key: 'tournament-payout:e-1:2', voided_at: null, created_at: '2026-12-10T20:00:00Z',
  };
  const read = async (actor = FLOOR) => call(pay, {
    method: 'POST', query: { id: 't-1', entryId: 'e-1' },
    headers: await staffHeader(actor), body: { action: 'receipt' },
  });

  it('returns the live paid amount, method and reference without touching the ledger or the entry', async () => {
    seed({ payout_status: 'paid', metadata: { payout_transaction_id: payment.id, payout_total_invested: 325.25 } }, [
      { ...payment, id: 'old', voided_at: '2026-12-10T19:59:00Z' },
      { ...payment, id: 'foreign', venue_id: 99 },
      payment,
    ]);
    const before = JSON.stringify(harness.db.tables);
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.body.data).toMatchObject({
      transaction_id: payment.id, amount: payment.amount, payment_method: payment.payment_method,
      paid_at: payment.created_at, position: 2, total_invested: 325.25,
    });
    expect(JSON.stringify(harness.db.tables)).toBe(before);
  });

  it('refuses voided or unverified payments and denies a dealer session', async () => {
    seed({ payout_status: 'voided' }, [{ ...payment, voided_at: '2026-12-10T20:01:00Z' }]);
    expect((await read()).statusCode).toBe(409);
    expect((await read(DEALER)).statusCode).toBe(403);
  });
});
