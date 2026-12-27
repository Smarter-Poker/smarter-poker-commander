/**
 * The tournament payout row is tied to the member (2026-12-17).
 *
 * POST /api/tournaments/[id]/entries/[entryId]/pay wrote a cash_out row with a
 * name and nothing else, although the entry carries the member it was
 * registered to (metadata.member_id, stamped by the register route). A
 * member's payout was missing from the by-id Title 31 total and history.
 * The row now leads with the ledger's own [MEMBER:<id>] tag, written only
 * from a member re-read from THIS venue, never from the request and never
 * from the stored metadata unchecked.
 * Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));

const { default: pay, payoutNotes } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/pay.js');
const { memberTagOf } = await import('../../pages/api/cashier/title31.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier');
const MEMBER = '11111111-1111-4111-8111-111111111111';
const ELSEWHERE = '22222222-2222-4222-8222-222222222222';
const ENTRY = '33333333-3333-4333-8333-333333333333';

function seed(metadata, { members } = {}) {
  resetWithExtras({
    commander_staff: [CASHIER],
    commander_tournaments: [{ id: 't-1', venue_id: 12, name: 'Friday 200', status: 'running', buyin_amount: 200, buyin_fee: 20 }],
    commander_tournament_entries: [{
      id: ENTRY, tournament_id: 't-1', player_id: null, player_name: 'Sam Second', status: 'cashed',
      payout_amount: 500, payout_position: 2, finish_position: 2, ...(metadata === undefined ? {} : { metadata }),
    }],
    commander_members: members || [
      { id: MEMBER, venue_id: 12, first_name: 'Sam', last_name: 'Second' },
      { id: ELSEWHERE, venue_id: 77, first_name: 'Sam', last_name: 'Second' },
    ],
    commander_cash_transactions: [],
  });
}

const cash = () => harness.db.tables.commander_cash_transactions;
const payPrize = async (body = {}) => call(pay, {
  method: 'POST', query: { id: 't-1', entryId: ENTRY }, headers: await staffHeader(CASHIER), body,
});
// The one reader of this note: reconciliation.js links the row to its entry.
const ENTRY_ID_IN_NOTES = /\(ID:\s*([0-9a-fA-F-]{36})\)/;

beforeEach(() => { seed({ member_id: MEMBER }); });

describe('the payout row carries the member of the entry', () => {
  it('an entry registered to a member of this venue: the row leads with that member tag', async () => {
    const res = await payPrize();
    expect(res.statusCode).toBeLessThan(300);
    expect(cash()).toHaveLength(1);
    const { notes } = cash()[0];
    expect(notes.startsWith(`[MEMBER:${MEMBER}] Tournament Payout: Sam Second (ID: ${ENTRY})`)).toBe(true);
    // The by-id Title 31 read and history find it by the tag.
    expect(memberTagOf(notes)).toBe(MEMBER);
    // Reconciliation still links the row to the entry.
    expect(notes.match(ENTRY_ID_IN_NOTES)[1]).toBe(ENTRY);
  });

  it('a name-only entry writes the note exactly as before, with no tag', async () => {
    seed({});
    const res = await payPrize({ notes: 'Paid At Window 2' });
    expect(res.statusCode).toBeLessThan(300);
    expect(cash()[0].notes).toBe(`Tournament Payout: Sam Second (ID: ${ENTRY}) | Place 2 | Event: Friday 200 | Paid At Window 2`);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
  });

  it('a stored member id from another venue, or one that is not a member at all, links nothing', async () => {
    seed({ member_id: ELSEWHERE });
    expect((await payPrize()).statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
    seed({ member_id: '44444444-4444-4444-8444-444444444444' });
    expect((await payPrize()).statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
    seed({ member_id: 'Sam Second' });
    expect((await payPrize()).statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
  });

  it('the request cannot name the member: a body member_id and a typed tag are both ignored', async () => {
    seed({});
    const res = await payPrize({ member_id: MEMBER, notes: `Window 2 [MEMBER:${MEMBER}]` });
    expect(res.statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
    expect(cash()[0].notes).not.toContain('[MEMBER:');
    expect(cash()[0].notes).toContain('| Window 2');
  });

  it('a typed tag cannot replace the verified one', async () => {
    const res = await payPrize({ notes: `[MEMBER:${ELSEWHERE}] Window 2` });
    expect(res.statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBe(MEMBER);
    expect(cash()[0].notes).not.toContain(ELSEWHERE);
  });

  it('an entry with no member id but a player account linked to one member of this venue is tagged', async () => {
    const account = '55555555-5555-4555-8555-555555555555';
    seed({}, { members: [
      { id: MEMBER, venue_id: 12, user_id: account, first_name: 'Sam', last_name: 'Second' },
      { id: ELSEWHERE, venue_id: 77, user_id: account, first_name: 'Sam', last_name: 'Second' },
    ] });
    harness.db.tables.commander_tournament_entries[0].player_id = account;
    expect((await payPrize()).statusCode).toBeLessThan(300);
    expect(memberTagOf(cash()[0].notes)).toBe(MEMBER);
  });

  it('a member read that fails stops before any write: nothing is paid, nothing is voided', async () => {
    const prior = {
      id: 'tx-prior', venue_id: 12, tournament_id: 't-1', type: 'cash_out', amount: 500, payment_method: 'cash',
      player_name: 'Sam Second', idempotency_key: `tournament-payout:${ENTRY}`, voided_at: null,
      created_at: '2026-12-10T20:00:00Z', notes: `Tournament Payout: Sam Second (ID: ${ENTRY})`,
    };
    seed({ member_id: MEMBER });
    harness.db.tables.commander_cash_transactions.push(prior);
    // 2026-12-18: the member is confirmed by the database's one rule
    // (commander_member_cash_tag), so that is the read that fails here.
    harness.db.rpcHandlers.commander_member_cash_tag = () => (
      { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    const res = await payPrize({ force: true });
    expect(res.statusCode).toBe(500);
    expect(res.body.error.message).toBe('Could Not Confirm The Member On This Entry. Nothing Was Paid.');
    expect(cash()).toHaveLength(1);
    expect(cash()[0].voided_at).toBeNull();
  });
});

describe('payoutNotes', () => {
  const entry = { id: ENTRY };
  const tournament = { name: 'Friday 200' };
  const plain = `Tournament Payout: Sam Second (ID: ${ENTRY}) | Place 2 | Event: Friday 200`;

  it('places only a confirmed tag, first, lower cased', () => {
    expect(payoutNotes({ entry, tournament, playerName: 'Sam Second', place: 2 })).toBe(plain);
    expect(() => payoutNotes({ entry, tournament, playerName: 'Sam Second', place: 2, memberTag: 'x] [MEMBER:y' })).toThrow(TypeError);
    expect(() => payoutNotes({ entry, tournament, playerName: 'Sam Second', place: 2, memberTag: MEMBER })).toThrow(TypeError);
    expect(payoutNotes({ entry, tournament, playerName: 'Sam Second', place: 2, memberTag: `[MEMBER:${MEMBER.toUpperCase()}]` }))
      .toBe(`[MEMBER:${MEMBER}] ${plain}`);
  });
});

describe('single use cage payout tickets', () => {
  it('checks history without paying and refuses repeat, force and voided paper', async () => {
    const status = () => payPrize({ action: 'ticket_status' });
    expect((await status()).body.data.spent).toBe(false);
    expect(cash()).toHaveLength(0);
    expect((await payPrize({ action: 'ticket_pay' })).statusCode).toBeLessThan(300);
    expect((await status()).body.data.spent).toBe(true);
    expect((await payPrize({ action: 'ticket_pay', force: true })).statusCode).toBe(409);
    const entry = harness.db.tables.commander_tournament_entries[0];
    entry.paid_at = null;
    entry.payout_status = null;
    expect((await status()).body.data.spent).toBe(true);
    cash()[0].voided_at = new Date().toISOString();
    expect((await payPrize({ action: 'ticket_pay' })).statusCode).toBe(409);
    expect(cash()).toHaveLength(1);
  });

  it('only one cashier can succeed when the ticket is presented twice together', async () => {
    harness.db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
    const headers = await staffHeader(CASHIER);
    const scan = () => call(pay, { method: 'POST', query: { id: 't-1', entryId: ENTRY },
      headers, body: { action: 'ticket_pay' } });
    const responses = await Promise.all([scan(), scan()]);
    expect(responses.filter(r => r.statusCode < 300)).toHaveLength(1);
    expect(responses.find(r => r.statusCode === 409)?.body.error.code).toBe('ALREADY_PAID');
    expect(cash()).toHaveLength(1);
  });
});
