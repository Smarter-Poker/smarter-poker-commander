/**
 * POST /api/commander/tournaments/[id]/register - `idempotency_key` (2026-12-17).
 *
 * The real handler over the in-memory database. A repeated keyed attempt must
 * answer with the ORIGINAL entry (200, replayed: true) and must never create a
 * second entry or a second buy-in row, for a linked player, a member card, a
 * name-only walk-up and a re-entry, sequentially and concurrently.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call } from './helpers/w2cHarness';

const venue = 41;
const eventId = '00aaaaaa-1111-4111-8111-111111111111';
const staff = { id: '00bbbbbb-2222-4222-8222-222222222222', role: 'cashier', venue_id: venue };
const playerId = '00cccccc-3333-4333-8333-333333333333';
const memberId = '00dddddd-4444-4444-8444-444444444444';
const bustedId = '00eeeeee-5555-4555-8555-555555555555';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => staff, guardWriteStaff: async () => staff, guardManager: async () => staff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));

const { default: register, registrationEntryIdForKey } = await import('../../pages/api/tournaments/[id]/register');

const entries = () => harness.db.tables.commander_tournament_entries || [];
const cash = () => harness.db.tables.commander_cash_transactions || [];
const submit = (body) => call(register, { method: 'POST', query: { id: eventId }, body: { payment_method: 'cash', ...body } });

beforeEach(() => {
  harness.reset({
    commander_staff: [staff],
    commander_tournaments: [{ id: eventId, venue_id: venue, name: 'Nightly', status: 'registration', buyin_amount: 100, buyin_fee: 20 }],
    commander_members: [{ id: memberId, venue_id: venue, user_id: null, phone: null, membership_status: 'active', notes: null }],
    commander_tournament_entries: [],
    commander_cash_transactions: [],
  });
  // The two constraints the fix relies on, both already live: the entries
  // primary key and the partial unique index on the cash idempotency key.
  harness.db.uniqueKeys = { commander_tournament_entries: ['id'], commander_cash_transactions: ['idempotency_key'] };
});

function expectOneRegistration(first, second) {
  expect(first.statusCode).toBe(201);
  expect(first.body.data.replayed).toBeUndefined();
  expect(second.statusCode).toBe(200);
  expect(second.body.success).toBe(true);
  expect(second.body.data.replayed).toBe(true);
  expect(second.body.data.entry.id).toBe(first.body.data.entry.id);
  expect(entries().filter((e) => e.status !== 'eliminated')).toHaveLength(1);
  expect(cash()).toHaveLength(1);
  expect(Number(cash()[0].amount)).toBe(120);
  expect(cash()[0].notes).toContain(`(ID: ${first.body.data.entry.id})`);
  expect(cash()[0].idempotency_key).toBe(`tournament_register:${first.body.data.entry.id}`);
}

describe('tournament register idempotency_key', () => {
  it('derives a stable v4-shaped entry id per tournament and key', () => {
    const id = registrationEntryIdForKey(eventId, 'reg_abc');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(registrationEntryIdForKey(eventId, 'reg_abc')).toBe(id);
    expect(registrationEntryIdForKey(eventId, 'reg_abd')).not.toBe(id);
    expect(registrationEntryIdForKey('00aaaaaa-1111-4111-8111-111111111112', 'reg_abc')).not.toBe(id);
  });

  it('case 3: a name-only walk-up sent twice with one key is one entry and one buy-in', async () => {
    const body = { player_name: 'Walk Up', idempotency_key: 'reg_walkup_1' };
    expectOneRegistration(await submit(body), await submit(body));
  });

  it('case 3 control: the same walk-up with no key is still two entries and two buy-ins', async () => {
    // The memory DB treats two missing keys as equal; the live index is
    // partial (WHERE idempotency_key IS NOT NULL), so unkeyed rows never collide.
    harness.db.uniqueKeys = { commander_tournament_entries: ['id'] };
    const body = { player_name: 'Walk Up' };
    expect((await submit(body)).statusCode).toBe(201);
    expect((await submit(body)).statusCode).toBe(201);
    expect(entries()).toHaveLength(2);
    expect(cash()).toHaveLength(2);
  });

  it('case 1: a linked player sent twice with one key replays instead of answering Already Registered', async () => {
    const body = { player_id: playerId, player_name: 'Linked Player', idempotency_key: 'reg_linked_1' };
    expectOneRegistration(await submit(body), await submit(body));
    const other = await submit({ ...body, idempotency_key: 'reg_linked_2' });
    expect(other.statusCode).toBe(400);
    expect(other.body.error.code).toBe('ALREADY_REGISTERED');
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(1);
  });

  it('case 2: a member card with no account sent twice with one key replays', async () => {
    const body = { member_id: memberId, player_name: 'Card Holder', idempotency_key: 'reg_member_1' };
    const first = await submit(body);
    expectOneRegistration(first, await submit(body));
    expect(first.body.data.entry.metadata.member_id).toBe(memberId);
  });

  it('case 4: a re-entry sent twice with one key is one new entry and one buy-in', async () => {
    entries().push({ id: bustedId, tournament_id: eventId, player_name: 'Busted', status: 'eliminated', finish_position: 9 });
    const body = { player_name: 'Busted', reentry_of: bustedId, idempotency_key: 'reg_reentry_1' };
    const first = await submit(body);
    const second = await submit(body);
    expectOneRegistration(first, second);
    expect(second.body.data.is_reentry).toBe(true);
    expect(second.body.data.reentry_of).toBe(bustedId);
    expect(entries()).toHaveLength(2);
  });

  it('two simultaneous requests with one key commit one entry and one buy-in, and neither reads as a failure', async () => {
    const body = { player_name: 'Double Tap', idempotency_key: 'reg_race_1' };
    const results = await Promise.all([submit(body), submit(body)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(results.every((r) => r.body.success === true)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.entry.id)).size).toBe(1);
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(1);
  });

  it('a retry after the entry committed but the buy-in write failed completes the one buy-in', async () => {
    const body = { player_name: 'Timeout', idempotency_key: 'reg_partial_1' };
    harness.db.failTables.commander_cash_transactions = true;
    const first = await submit(body);
    expect(first.statusCode).toBe(500);
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(0);
    // Still failing: the replay must not claim success without the charge.
    expect((await submit(body)).statusCode).toBe(500);
    delete harness.db.failTables.commander_cash_transactions;
    const retry = await submit(body);
    expect(retry.statusCode).toBe(200);
    expect(retry.body.data.replayed).toBe(true);
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(1);
    expect((await submit(body)).statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
  });

  it('replays the original after registration has closed', async () => {
    const body = { player_name: 'Late Retry', idempotency_key: 'reg_closed_1' };
    const first = await submit(body);
    harness.db.tables.commander_tournaments[0].status = 'completed';
    const second = await submit(body);
    expectOneRegistration(first, second);
    expect((await submit({ player_name: 'New Player', idempotency_key: 'reg_closed_2' })).body.error.code).toBe('REGISTRATION_CLOSED');
  });

  it('refuses a key reused for a different player and a key whose registration was cancelled', async () => {
    await submit({ player_name: 'First Player', idempotency_key: 'reg_reuse_1' });
    const reused = await submit({ player_name: 'Second Player', idempotency_key: 'reg_reuse_1' });
    expect(reused.statusCode).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    entries()[0].status = 'cancelled';
    const cancelled = await submit({ player_name: 'First Player', idempotency_key: 'reg_reuse_1' });
    expect(cancelled.statusCode).toBe(409);
    expect(cancelled.body.error.code).toBe('REGISTRATION_CANCELLED');
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(1);
  });

  it('rejects an unusable key before anything is written', async () => {
    for (const bad of ['', '   ', 42, 'k'.repeat(201)]) {
      const res = await submit({ player_name: 'Bad Key', idempotency_key: bad });
      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');
    }
    expect(harness.db.writes).toEqual([]);
  });

  it('keeps the first-time response shape and leaves an unkeyed buy-in row without a key', async () => {
    const res = await submit({ player_name: 'Plain' });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.entry.player_name).toBe('Plain');
    expect('replayed' in res.body.data).toBe(false);
    expect('idempotency_key' in cash()[0]).toBe(false);
    expect(res.body.data.entry.metadata.idempotency_key).toBeUndefined();
  });
});
