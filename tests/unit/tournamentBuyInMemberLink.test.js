/**
 * A tournament buy-in is tied to the member who paid it (2026-12-17).
 *
 * POST /api/commander/tournaments/[id]/register wrote its
 * commander_cash_transactions row with a name and no member link, so a
 * member's tournament buy-ins were missing from the by-member Title 31 total
 * and from Player History. The row now carries the ledger's own
 * [MEMBER:<id>] tag (the cashier POST's helper), written only from the member
 * the route verified against this venue, on the first write and on the replay
 * that completes a missing buy-in row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, call } from './helpers/w2cHarness';

const venue = 41;
const eventId = '00aaaaaa-1111-4111-8111-111111111111';
const staff = { id: '00bbbbbb-2222-4222-8222-222222222222', role: 'cashier', venue_id: venue };
const memberId = '00dddddd-4444-4444-8444-444444444444';
const otherVenueMember = '00ffffff-6666-4666-8666-666666666666';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: async () => staff, guardWriteStaff: async () => staff, guardManager: async () => staff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn() }));

const { default: register, buyInChargeNotes } = await import('../../pages/api/tournaments/[id]/register');
const { memberTagFor, memberTagOf } = await import('../../pages/api/cashier/title31');
const { originalBuyIn } = await import('../../src/lib/commander/directorDesk');
const { stripInternalTags } = await import('../../src/lib/commander/cageTags');

const cash = () => harness.db.tables.commander_cash_transactions || [];
const entries = () => harness.db.tables.commander_tournament_entries || [];
const submit = (body) => call(register, { method: 'POST', query: { id: eventId }, body: { payment_method: 'cash', ...body } });

beforeEach(() => {
  harness.reset({
    commander_staff: [staff],
    commander_tournaments: [{ id: eventId, venue_id: venue, name: 'Nightly', status: 'registration', buyin_amount: 100, buyin_fee: 20 }],
    commander_members: [
      { id: memberId, venue_id: venue, user_id: null, phone: null, membership_status: 'active', notes: null },
      { id: otherVenueMember, venue_id: 99, user_id: null, phone: null, membership_status: 'active', notes: null },
    ],
    commander_tournament_entries: [],
    commander_cash_transactions: [],
  });
  harness.db.uniqueKeys = { commander_tournament_entries: ['id'], commander_cash_transactions: ['idempotency_key'] };
});

describe('the buy-in row carries the verified member', () => {
  it('a member card registration writes the ledger member tag on its buy-in row', async () => {
    const res = await submit({ member_id: memberId, player_name: 'Card Holder', idempotency_key: 'reg_link_1' });
    expect(res.statusCode).toBe(201);
    expect(cash()).toHaveLength(1);
    const entryId = res.body.data.entry.id;
    expect(cash()[0].notes).toBe(`${memberTagFor(memberId)} Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: ${entryId})`);
    // The same reader Title 31 and Player History use finds the member.
    expect(memberTagOf(cash()[0].notes)).toBe(memberId);
  });

  it('the readers that anchor on the end of the note still read it', async () => {
    const res = await submit({ member_id: memberId, player_name: 'Card Holder', idempotency_key: 'reg_link_2' });
    const row = { ...cash()[0], created_at: '2026-12-17T18:00:00Z', voided_at: null };
    const entryId = res.body.data.entry.id;
    // directorDesk.originalBuyIn (the receipt figures).
    expect(originalBuyIn(row, entryId)).toMatchObject({ buyin_amount: 100, buyin_fee: 20 });
    // entries/[entryId]/receipt.js: like('notes', '% (ID: <entry>)').
    expect(row.notes.endsWith(` (ID: ${entryId})`)).toBe(true);
    // Staff never see the tag.
    expect(stripInternalTags(row.notes)).toBe(`Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: ${entryId})`);
  });

  it('a walk-up with no member card writes the note exactly as before', async () => {
    const res = await submit({ player_name: 'Walk Up', idempotency_key: 'reg_link_3' });
    expect(res.statusCode).toBe(201);
    expect(cash()[0].notes).toBe(`Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: ${res.body.data.entry.id})`);
    expect(memberTagOf(cash()[0].notes)).toBeNull();
  });

  it('a member id the venue does not hold is refused and tags nothing', async () => {
    const res = await submit({ member_id: otherVenueMember, player_name: 'Elsewhere', idempotency_key: 'reg_link_4' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('MEMBER_NOT_IN_VENUE');
    expect(cash()).toHaveLength(0);
    expect(entries()).toHaveLength(0);
  });

  it('the replay that completes a missing buy-in row tags it with the member stored on the entry', async () => {
    const body = { member_id: memberId, player_name: 'Card Holder', idempotency_key: 'reg_link_5' };
    harness.db.failTables.commander_cash_transactions = true;
    expect((await submit(body)).statusCode).toBe(500);
    expect(entries()).toHaveLength(1);
    expect(cash()).toHaveLength(0);
    delete harness.db.failTables.commander_cash_transactions;
    // The row is tagged from the member the first attempt verified and stored
    // on the entry (metadata.member_id), not from this request's body.
    const retry = await submit(body);
    expect(retry.statusCode).toBe(200);
    expect(retry.body.data.replayed).toBe(true);
    expect(cash()).toHaveLength(1);
    expect(memberTagOf(cash()[0].notes)).toBe(memberId);
    expect((await submit(body)).statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
  });

  it('buyInChargeNotes places only a confirmed tag, first, in the ledger form', () => {
    const tournament = { name: 'Nightly', buyin_amount: 100, buyin_fee: 20 };
    const entry = { id: 'e-1' };
    const plain = 'Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: e-1)';
    expect(buyInChargeNotes({ tournament, entry })).toBe(plain);
    expect(buyInChargeNotes({ tournament, entry, memberTag: '' })).toBe(plain);
    expect(buyInChargeNotes({ tournament, entry, memberTag: null })).toBe(plain);
    // Only the database's answer is a tag: an id or forged text is refused, never written.
    expect(() => buyInChargeNotes({ tournament, entry, memberTag: 'wl-12' })).toThrow(TypeError);
    expect(() => buyInChargeNotes({ tournament, entry, memberTag: memberId })).toThrow(TypeError);
    expect(() => buyInChargeNotes({ tournament, entry, memberTag: 'John Smith] [MEMBER:x' })).toThrow(TypeError);
    // Stored lower case: the history read matches the tag with a case-sensitive LIKE.
    expect(buyInChargeNotes({ tournament, entry, memberTag: `[MEMBER:${memberId.toUpperCase()}]` })).toBe(`[MEMBER:${memberId}] ${plain}`);
  });

  it('a player account linked to exactly one member of this venue tags the row (the database rule)', async () => {
    const account = '00eeeeee-5555-4555-8555-555555555555';
    harness.db.tables.commander_members.find((m) => m.id === memberId).user_id = account;
    const res = await submit({ player_id: account, player_name: 'App Player', idempotency_key: 'reg_link_6' });
    expect(res.statusCode).toBe(201);
    expect(memberTagOf(cash()[0].notes)).toBe(memberId);
    expect(harness.db.rpcCalls.filter((c) => c.fn === 'commander_member_cash_tag').at(-1).args)
      .toMatchObject({ p_venue_id: venue, p_player_id: account });
  });

  it('a tag lookup that fails writes no buy-in row; the keyed retry completes it tagged', async () => {
    const body = { member_id: memberId, player_name: 'Card Holder', idempotency_key: 'reg_link_7' };
    const real = harness.db.rpcHandlers.commander_member_cash_tag;
    // 2026-12-22: the expired-ID stop (expiredIdStop.js) resolves the same tag
    // before any write; that first lookup answers, the buy-in row's own
    // lookup (after the entry is committed) is the one that fails here.
    let tagCalls = 0;
    harness.db.rpcHandlers.commander_member_cash_tag = (args) => (++tagCalls === 1
      ? real(args) : { data: null, error: { message: 'statement timeout' } });
    expect((await submit(body)).statusCode).toBe(500);
    expect(cash()).toHaveLength(0);
    harness.db.rpcHandlers.commander_member_cash_tag = real;
    const retry = await submit(body);
    expect(retry.statusCode).toBe(200);
    expect(cash()).toHaveLength(1);
    expect(memberTagOf(cash()[0].notes)).toBe(memberId);
  });

  it('source: the tag helper is the cashier ledger\'s, and only the verified member reaches it', () => {
    const src = readFileSync(resolve(process.cwd(), 'pages/api/tournaments/[id]/register.js'), 'utf8');
    // 2026-12-18: the one tag path (cashMemberTag.js) replaced the title31 helpers here.
    expect(src).toContain("import { resolveMemberCashTag, placeMemberTag } from '../../../../src/lib/commander/cashMemberTag';");
    expect(src).toContain('memberId: venueMemberId,');
    expect(src).toContain('memberId: savedMeta.member_id || null,');
    expect(src).not.toMatch(/memberId:\s*body\??\.member_id/);
    expect(src).not.toContain('`[MEMBER:');
  });
});
