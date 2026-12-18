/**
 * Cancelling one registration moves exactly that entry's money (2026-12-18).
 *
 * The unregister route picked the buy-in to refund by PLAYER NAME, cancelled
 * the entry before voiding the money, and only logged a failed void. Two
 * same-name players had each other's buy-in voided, and a half finished
 * cancellation could never be finished. Real handlers, in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const logAction = vi.fn(async () => null);
vi.mock('../../src/lib/commander/audit', () => ({ logAction: (...a) => logAction(...a), AuditActions: {} }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

let secondFactorOk = true;
vi.mock('../../src/lib/commander/auth', async (original) => ({
  ...await original(),
  guardCageSecondFactor: async (_req, res) => {
    if (!secondFactorOk) res.status(403).json({ success: false, error: { code: 'SECOND_FACTOR_REQUIRED' } });
    return secondFactorOk;
  },
}));

const { default: entries } = await import('../../pages/api/tournaments/[id]/entries.js');
const { default: register } = await import('../../pages/api/tournaments/[id]/register.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier');
const DEALER = staffRow('dealer-a', 12, 'dealer');
const buyIn = (id, entryId, extra = {}) => ({
  id, venue_id: 12, tournament_id: 't-1', type: 'buy_in', amount: 120, player_name: 'John Smith', voided_at: null,
  created_at: '2026-12-18T17:00:00Z', notes: `Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: ${entryId})`,
  idempotency_key: `tournament_register:${entryId}`, ...extra,
});
const reg = (id, extra = {}) => ({
  id, tournament_id: 't-1', player_name: 'John Smith', player_id: null, status: 'registered', metadata: {},
  commander_tournaments: { venue_id: 12, status: 'registration' }, ...extra,
});
const tx = (id) => harness.db.tables.commander_cash_transactions.find((r) => r.id === id);
const entry = (id) => harness.db.tables.commander_tournament_entries.find((r) => r.id === id);
const cancel = async (body, row = CASHIER, handler = entries) => call(handler, {
  method: 'DELETE', query: { id: 't-1' }, headers: await staffHeader(row), body,
});

beforeEach(() => {
  secondFactorOk = true;
  logAction.mockClear();
  resetWithExtras({
    commander_staff: [CASHIER, DEALER],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_day_closes: [],
    commander_tournaments: [{ id: 't-1', venue_id: 12, name: 'Nightly', status: 'registration', buyin_amount: 100, buyin_fee: 20 }],
    commander_tournament_entries: [reg('e-old'), reg('e-new')],
    // The other John Smith paid LAST, which is the row the name match picked.
    commander_cash_transactions: [buyIn('tx-old', 'e-old'), buyIn('tx-new', 'e-new', { created_at: '2026-12-18T18:00:00Z' })],
  });
});

describe('cancel one registration', () => {
  it('voids that entry\'s buy-in, never the same-name player\'s, and records who, why and how much', async () => {
    const res = await cancel({ entry_id: 'e-old', reason: 'Wrong Player' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.refund).toEqual({ voided_count: 1, refunded_amount: 120 });
    expect(tx('tx-old').voided_at).toBeTruthy();
    expect(tx('tx-old').void_reason).toContain('Wrong Player');
    expect(tx('tx-new').voided_at).toBeNull();
    expect(entry('e-old').status).toBe('cancelled');
    expect(entry('e-new').status).toBe('registered');
    expect(logAction.mock.calls[0][1].metadata).toMatchObject({ reason: 'Wrong Player', refunded_amount: 120, buy_in_kept: false });
  });

  it('every row of the entry goes back: buy-in and add-on', async () => {
    harness.db.tables.commander_cash_transactions.push(buyIn('tx-add', 'e-old', { amount: 50, idempotency_key: null, notes: '[MEMBER:m] Tournament Add-on: John Smith (ID: e-old)' }));
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.body.data.refund).toEqual({ voided_count: 2, refunded_amount: 170 });
  });

  it('a failed void cancels nothing, and the retry finishes the job', async () => {
    harness.db.failTables.commander_cash_transactions = true;
    expect((await cancel({ entry_id: 'e-old' })).statusCode).toBe(503);
    expect(entry('e-old').status).toBe('registered');
    delete harness.db.failTables.commander_cash_transactions;
    // An earlier attempt voided the money and stopped before the entry.
    Object.assign(tx('tx-old'), { voided_at: '2026-12-18T19:00:00Z', void_reason: 'Registration Cancelled Before Start' });
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.refund).toEqual({ voided_count: 1, refunded_amount: 120 });
    expect(entry('e-old').status).toBe('cancelled');
    const again = await cancel({ entry_id: 'e-old' });
    expect(again.body.data.already_cancelled).toBe(true);
    expect(tx('tx-new').voided_at).toBeNull();
  });

  it('a buy-in that names no entry is never guessed; cancelling without a refund leaves it live', async () => {
    Object.assign(tx('tx-old'), { idempotency_key: null, notes: 'Tournament: Nightly (Buy-In: $100, Fee: $20)' });
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('REFUND_NOT_LINKED');
    expect(entry('e-old').status).toBe('registered');
    const kept = await cancel({ entry_id: 'e-old', keep_buy_in: true });
    expect(kept.statusCode).toBe(200);
    expect(kept.body.data.buy_in_kept).toBe(true);
    expect(tx('tx-old').voided_at).toBeNull();
  });

  it('a closed business day is refused before anything changes', async () => {
    harness.db.tables.commander_day_closes.push({ id: 'c', venue_id: 12, close_date: '2026-12-01' });
    tx('tx-old').created_at = '2026-12-01T18:00:00Z';
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('DAY_CLOSED');
    expect(tx('tx-old').voided_at).toBeNull();
    expect(entry('e-old').status).toBe('registered');
  });

  it('the cage second factor applies to the refund, as on the cashier void, and a refusal writes nothing', async () => {
    secondFactorOk = false;
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(tx('tx-old').voided_at).toBeNull();
    expect(entry('e-old').status).toBe('registered');
  });

  it('a finished entry is a result, not a registration', async () => {
    entry('e-old').status = 'eliminated';
    const res = await cancel({ entry_id: 'e-old' });
    expect(res.body.error.code).toBe('ENTRY_NOT_LIVE');
    expect(entry('e-old').status).toBe('eliminated');
  });

  it('the player_id route is the same unregister: same role rule, same refund', async () => {
    entry('e-old').player_id = 'p-1';
    expect((await cancel({ player_id: 'p-1' }, DEALER, register)).statusCode).toBe(403);
    expect(entry('e-old').status).toBe('registered');
    const res = await cancel({ player_id: 'p-1' }, CASHIER, register);
    expect(res.statusCode).toBe(200);
    expect(tx('tx-old').voided_at).toBeTruthy();
    expect((await cancel({ player_id: 'p-1' }, CASHIER, register)).statusCode).toBe(404);
  });
});

describe('law', () => {
  const read = (p) => readFileSync(join(__dirname, '../..', p), 'utf8');
  it('refund rows are chosen by entry, never by player name', () => {
    const src = read('src/lib/commander/tournamentRefunds.js');
    const pick = src.slice(src.indexOf('export function pickRefundRows'), src.indexOf('async function readEventCageRows'));
    expect(pick).not.toMatch(/player_name|playerName/);
    expect(src).not.toMatch(/playerName/);
  });
  it('the money is voided before the entry is cancelled, and register.js has no second unregister', () => {
    const src = read('pages/api/tournaments/[id]/entries.js');
    expect(src.indexOf('await voidCageRows(')).toBeGreaterThan(0);
    expect(src.indexOf('await voidCageRows(')).toBeLessThan(src.indexOf("update({ status: 'cancelled'"));
    const unregister = read('pages/api/tournaments/[id]/register.js').split('async function handleUnregister')[1];
    expect(unregister).not.toMatch(/\.update\(/);
    expect(unregister).toMatch(/unregisterPlayer\(req, res, tournamentId, \{ staff \}\)/);
  });
});
