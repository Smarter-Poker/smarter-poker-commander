/**
 * A name is not an identity (2026-12-17).
 *
 * Three cashier features matched a player by display name, so two members
 * with the same name saw each other's data: the Title 31 alert, the chip
 * pre-order pickup banner and Player History. Each endpoint now answers for
 * one member by id, offers same-name rows only when the caller opts in, marks
 * them, and never offers a row that is tied to a different member by id.
 * Also pinned here: ledger paging, the opening bank draft label and the
 * League Escrow deep link.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const state = vi.hoisted(() => ({ sb: null, staff: null, audit: [] }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => state.staff,
  guardCageSecondFactor: async () => true,
}));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: async (action, params) => { state.audit.push({ action, params }); },
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const OTHER_ROOM = '33333333-3333-4333-8333-333333333333';
const S_ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const S_BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const S_WALKIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DAY = '2026-12-02';

function makeRes() {
  return {
    statusCode: 200, body: null, headers: {}, headersSent: false,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
  };
}

const tx = (id, over) => ({
  id, venue_id: 10, type: 'buy_in', amount: 1000, payment_method: 'cash', player_name: 'John Smith',
  notes: null, session_id: null, voided_at: null, prepaid_receipt_id: null, prepaid_void_receipt_id: null,
  created_at: `${DAY}T18:00:00.000Z`, ...over,
});

/** Two members named John Smith, plus a walk-up row that names nobody by id. */
function seed(extra = {}) {
  const sb = createMaxRowsSupabase({
    commander_members: [
      { id: ALICE, venue_id: 10, first_name: 'John', last_name: 'Smith' },
      { id: BOB, venue_id: 10, first_name: 'John', last_name: 'Smith' },
      { id: OTHER_ROOM, venue_id: 77, first_name: 'Far', last_name: 'Away' },
    ],
    commander_table_sessions: [
      { id: S_ALICE, venue_id: 10, member_id: ALICE },
      { id: S_BOB, venue_id: 10, member_id: BOB },
      { id: S_WALKIN, venue_id: 10, member_id: null },
    ],
    commander_cash_transactions: [
      tx('t-alice-session', { amount: 2500, session_id: S_ALICE, created_at: `${DAY}T18:01:00.000Z` }),
      tx('t-alice-tagged', { amount: 1000, notes: `Rebuy [MEMBER:${ALICE}]`, created_at: `${DAY}T18:02:00.000Z` }),
      tx('t-bob-session', { amount: 9000, session_id: S_BOB, created_at: `${DAY}T18:03:00.000Z` }),
      tx('t-bob-tagged', { amount: 2000, notes: `[MEMBER:${BOB}]`, created_at: `${DAY}T18:04:00.000Z` }),
      tx('t-name-only', { amount: 700, created_at: `${DAY}T18:05:00.000Z` }),
      tx('t-walkin-session', { amount: 300, session_id: S_WALKIN, created_at: `${DAY}T18:06:00.000Z` }),
      tx('t-bob-membership', { amount: 50, type: 'membership', created_at: `${DAY}T18:07:00.000Z` }),
      tx('t-someone-else', { amount: 4000, player_name: 'Jane Doe', created_at: `${DAY}T18:08:00.000Z` }),
    ],
    commander_floor_calls: [],
    ...extra,
  });
  // The settlement-link function: here Alice has no membership or card receipts.
  sb.rpcCalls = [];
  sb.rpc = async (name, args) => {
    sb.rpcCalls.push([name, args]);
    // commander_member_cash_tag (migration 20261218024235): this venue's member by id, else ''.
    if (name === 'commander_member_cash_tag') {
      const hit = sb.tables.commander_members.find((m) => String(m.venue_id) === String(args.p_venue_id)
        && String(m.id) === String(args.p_member_id || '').trim().toLowerCase());
      return { data: hit ? `[MEMBER:${hit.id}]` : '', error: null };
    }
    return { data: [], error: null };
  };
  return sb;
}

beforeEach(() => {
  // Each handler keeps its Supabase client for the life of the module.
  vi.resetModules();
  state.staff = { id: 's-1', venue_id: 10, role: 'cashier', display_name: 'Cage' };
  state.audit = [];
  state.sb = seed();
});

describe('Title 31 answers for one member by id', () => {
  const call = async (query) => {
    const { default: handler } = await import('../../pages/api/cashier/title31.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: DAY, ...query } }, res);
    return res;
  };

  it('the venue list is unchanged when no member is asked for', async () => {
    const res = await call({});
    expect(res.statusCode).toBe(200);
    expect(res.body.data.member_id).toBeUndefined();
    // The list still groups by name: 2500+1000+9000+2000+700+300, plus the 50 membership sale.
    expect(res.body.data.players.find((p) => p.player_name === 'John Smith').cash_in).toBe(15550);
  });

  it('returns only the rows tied to that member by id, with the room counts', async () => {
    const res = await call({ member_id: ALICE });
    expect(res.statusCode).toBe(200);
    const { data } = res.body;
    expect(data.member_id).toBe(ALICE);
    expect(data.players).toHaveLength(1);
    expect(data.member).toMatchObject({
      player_id: ALICE, player_key: `id:${ALICE}`, cash_in: 3500, cash_out: 0, transaction_count: 2,
      tier: 'mtl', matched_by: 'member',
    });
    // Bob, the namesake, put in 11,000: none of it reaches Alice.
    expect(data.member.cash_in).not.toBeGreaterThan(3500);
    expect(data).toMatchObject({ business_date: DAY, ctr_count: 1, mtl_count: 1, watch_threshold: 2000 });
    expect(data.name_match).toBeUndefined();
    expect(data.combined).toBeUndefined();
    expect(state.sb.rpcCalls[0]).toEqual(['commander_member_cashier_history', { p_venue: '10', p_member: ALICE, p_limit: 500 }]);
  });

  it('the namesake gets his own row', async () => {
    const res = await call({ member_id: BOB });
    expect(res.body.data.member).toMatchObject({ player_id: BOB, cash_in: 11000, tier: 'ctr', matched_by: 'member' });
  });

  it('same-name rows are opt in, marked, and never include another member\'s rows', async () => {
    const res = await call({ member_id: ALICE, include_name_matches: '1', player_name: ' john smith ' });
    expect(res.statusCode).toBe(200);
    const { data } = res.body;
    expect(data.member.cash_in).toBe(3500);
    // The walk-up row and the session with no member: 700 + 300. Not Bob's
    // session, tag or membership sale.
    expect(data.name_match).toMatchObject({ player_id: null, cash_in: 1000, transaction_count: 2, matched_by: 'name' });
    expect(data.combined).toMatchObject({ player_id: ALICE, cash_in: 4500, transaction_count: 4, matched_by: 'member+name' });
  });

  it('a membership or card receipt the settlement links tie to the member counts as the member\'s', async () => {
    state.sb.rpc = async () => ({ data: [{ id: 't-bob-membership' }], error: null });
    const res = await call({ member_id: BOB });
    expect(res.body.data.member.cash_in).toBe(11050);
  });

  it('refuses a bad id, an unknown member, another room\'s member and an unusable name', async () => {
    expect((await call({ member_id: 'John Smith' })).statusCode).toBe(400);
    expect((await call({ member_id: [ALICE] })).statusCode).toBe(400);
    expect((await call({ member_id: '44444444-4444-4444-8444-444444444444' })).statusCode).toBe(404);
    expect((await call({ member_id: OTHER_ROOM })).statusCode).toBe(404);
    expect((await call({ member_id: OTHER_ROOM, include_name_matches: '1' })).statusCode).toBe(404);
    expect((await call({ member_id: ALICE, include_name_matches: '1', player_name: ['John Smith'] })).statusCode).toBe(400);
    expect((await call({ member_id: ALICE, include_name_matches: '1', player_name: 'x'.repeat(121) })).statusCode).toBe(400);
  });

  // 2026-12-17 (identity gaps): this used to be a 400 ("Player Name Required
  // For Name Matches"). The name now comes from the member record, so the
  // screen sends no name in the request address.
  it('same-name rows need no name in the request: the member record supplies it', async () => {
    const res = await call({ member_id: ALICE, include_name_matches: '1' });
    expect(res.statusCode).toBe(200);
    const { data } = res.body;
    expect(data.member.cash_in).toBe(3500);
    expect(data.name_match).toMatchObject({ player_id: null, player_name: 'John Smith', cash_in: 1000, transaction_count: 2, matched_by: 'name' });
    expect(data.combined).toMatchObject({ player_id: ALICE, cash_in: 4500, transaction_count: 4, tier: 'mtl', matched_by: 'member+name' });
    // Bob's 11,050 is tied to Bob by id and is in neither figure.
    expect(data.combined.cash_in).toBeLessThan(5000);
  });

  it('the record name is matched whatever the case or spacing the row was written with', async () => {
    state.sb.tables.commander_cash_transactions.push(
      tx('t-shouted', { amount: 400, player_name: '  JOHN   SMITH ', created_at: `${DAY}T18:09:00.000Z` }),
      tx('t-johnny', { amount: 800, player_name: 'John Smithe', created_at: `${DAY}T18:10:00.000Z` }),
    );
    const res = await call({ member_id: ALICE, include_name_matches: '1' });
    expect(res.body.data.name_match.cash_in).toBe(1400);
  });

  it('a name an older client still sends is one more name, never instead of the record\'s', async () => {
    const res = await call({ member_id: ALICE, include_name_matches: '1', player_name: 'Jane Doe' });
    expect(res.statusCode).toBe(200);
    // John Smith's unlinked 1,000 plus Jane Doe's unlinked 4,000.
    expect(res.body.data.name_match.cash_in).toBe(5000);
  });

  it('unlinked same-name cash alone can cross a threshold, and a namesake\'s linked cash never does', async () => {
    state.sb.tables.commander_cash_transactions = [
      tx('t-old-walkup-1', { amount: 6000, created_at: `${DAY}T18:01:00.000Z` }),
      tx('t-old-walkup-2', { amount: 4500, created_at: `${DAY}T18:02:00.000Z` }),
      tx('t-bob-tagged', { amount: 9000, notes: `[MEMBER:${BOB}]`, created_at: `${DAY}T18:03:00.000Z` }),
    ];
    const res = await call({ member_id: ALICE, include_name_matches: '1' });
    const { data } = res.body;
    expect(data.member).toBeNull();
    expect(data.name_match).toMatchObject({ cash_in: 10500, tier: 'ctr' });
    expect(data.combined).toMatchObject({ player_id: ALICE, cash_in: 10500, tier: 'ctr', matched_by: 'member+name' });
  });

  it('a tournament buy-in tagged for the member counts as the member\'s by id', async () => {
    state.sb.tables.commander_cash_transactions.push(tx('t-alice-tournament', {
      amount: 120, player_name: 'J. Smith',
      notes: `[MEMBER:${ALICE}] Tournament: Nightly (Buy-In: $100, Fee: $20) (ID: 99999999-9999-4999-8999-999999999999)`,
      created_at: `${DAY}T18:11:00.000Z`,
    }));
    const res = await call({ member_id: ALICE });
    expect(res.body.data.member).toMatchObject({ cash_in: 3620, transaction_count: 3 });
  });

  it('a member with no name on record matches nothing by name', async () => {
    state.sb.tables.commander_members.find((m) => m.id === ALICE).first_name = '';
    state.sb.tables.commander_members.find((m) => m.id === ALICE).last_name = null;
    const res = await call({ member_id: ALICE, include_name_matches: '1' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.name_match).toBeNull();
    expect(res.body.data.combined).toMatchObject({ cash_in: 3500, matched_by: 'member' });
  });

  it('a member with no cash activity has no row, not somebody else\'s', async () => {
    state.sb.tables.commander_cash_transactions = state.sb.tables.commander_cash_transactions
      .filter((row) => !row.id.startsWith('t-alice'));
    const res = await call({ member_id: ALICE });
    expect(res.body.data.member).toBeNull();
    expect(res.body.data.players).toEqual([]);
  });

  it('a failed session lookup is an error, never a guess', async () => {
    const from = state.sb.from;
    state.sb.from = (table) => (table === 'commander_table_sessions'
      ? { select() { return this; }, eq() { return this; }, in: async () => ({ data: null, error: { message: 'down' } }) }
      : from(table));
    expect((await call({ member_id: ALICE })).statusCode).toBe(500);
  });
});

describe('Player History answers for one member by id', () => {
  const call = async (query) => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', ...query } }, res);
    return res;
  };

  it('includes rows tagged for the member and nothing matched by name', async () => {
    state.sb.rpc = async () => ({
      data: [{ id: 't-alice-session', type: 'buy_in', amount: 2500, notes: null, created_at: `${DAY}T18:01:00.000Z`, voided_at: null, payment_method: 'cash' }],
      error: null,
    });
    const res = await call({ member_id: ALICE, player_name: 'John Smith' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.map((row) => row.id)).toEqual(['t-alice-tagged', 't-alice-session']);
    expect(res.body.data.every((row) => row.matched_by === undefined)).toBe(true);
    expect(Object.keys(res.body)).toEqual(['success', 'data']);
  });

  it('same-name rows are opt in, marked, and exclude rows tied to another member', async () => {
    state.sb.rpc = async () => ({
      data: [{ id: 't-alice-session', type: 'buy_in', amount: 2500, notes: null, created_at: `${DAY}T18:01:00.000Z`, voided_at: null, payment_method: 'cash' }],
      error: null,
    });
    const res = await call({ member_id: ALICE, include_name_matches: '1', player_name: 'John Smith' });
    expect(res.statusCode).toBe(200);
    const byId = Object.fromEntries(res.body.data.map((row) => [row.id, row.matched_by]));
    expect(byId).toEqual({
      't-alice-session': 'member',
      't-alice-tagged': 'member',
      't-name-only': 'name',
      't-walkin-session': 'name',
    });
    expect(res.body.member_matched_count).toBe(2);
    expect(res.body.name_matched_count).toBe(2);
    expect(res.body.data.find((row) => row.id === 't-name-only')).not.toHaveProperty('session_id');
  });

  // 2026-12-17 (identity gaps): was a 400 without player_name.
  it('same-name rows need no name in the request: the member record supplies it', async () => {
    state.sb.tables.commander_cash_transactions.push(
      tx('t-lower', { amount: 40, player_name: 'john smith', created_at: `${DAY}T18:09:00.000Z` }),
      tx('t-wild', { amount: 41, player_name: 'John Smithers', created_at: `${DAY}T18:10:00.000Z` }),
    );
    const res = await call({ member_id: ALICE, include_name_matches: '1' });
    expect(res.statusCode).toBe(200);
    const byId = Object.fromEntries(res.body.data.map((row) => [row.id, row.matched_by]));
    expect(byId).toEqual({
      't-alice-tagged': 'member',
      't-name-only': 'name',
      't-walkin-session': 'name',
      't-lower': 'name',
    });
    // Nothing of Bob's, by session, tag or membership sale.
    expect(res.body.data.some((row) => row.id.startsWith('t-bob'))).toBe(false);
    expect((await call({ member_id: OTHER_ROOM, include_name_matches: '1' })).statusCode).toBe(404);
    expect((await call({ member_id: ALICE, include_name_matches: '1', player_name: ['x'] })).statusCode).toBe(400);
  });
});

describe('the ledger pages', () => {
  const call = async (query) => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: DAY, ...query } }, res);
    return res;
  };

  it('a caller that sends no offset gets the response it always got', async () => {
    const res = await call({ limit: '3' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(3);
    expect(res.body.total_count).toBe(8);
    expect(res.body).not.toHaveProperty('page');
  });

  it('offset walks every row exactly once, newest first, and says when to stop', async () => {
    const seen = [];
    let offset = 0;
    for (let guard = 0; guard < 10 && offset !== null; guard += 1) {
      const res = await call({ limit: '3', offset: String(offset) });
      expect(res.statusCode).toBe(200);
      expect(res.body.page).toMatchObject({ limit: 3, offset, total: 8, returned: res.body.data.length });
      expect(res.body.total_count).toBe(8);
      // The day's summary is for the whole day on every page.
      expect(res.body.summary.buy_ins_only).toBe(19500);
      seen.push(...res.body.data.map((row) => row.id));
      expect(res.body.page.has_more).toBe(res.body.page.next_offset !== null);
      offset = res.body.page.next_offset;
    }
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
    expect(seen[0]).toBe('t-someone-else');
    expect(seen[7]).toBe('t-alice-session');
  });

  it('past the end is an empty page, and a bad offset is refused', async () => {
    const past = await call({ limit: '3', offset: '50' });
    expect(past.body.data).toEqual([]);
    expect(past.body.page).toMatchObject({ returned: 0, has_more: false, next_offset: null });
    expect((await call({ offset: '-1' })).statusCode).toBe(400);
    expect((await call({ offset: 'abc' })).statusCode).toBe(400);
    expect((await call({ offset: ['0'] })).statusCode).toBe(400);
  });
});

describe('a cage write records the selected member by id', () => {
  const post = async (body) => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const res = makeRes();
    await handler({
      method: 'POST', headers: { 'x-idempotency-key': `key-${Math.random().toString(36).slice(2)}-abcdefgh` },
      query: {}, body: { venue_id: 10, player_name: 'John Smith', type: 'buy_in', amount: 500, ...body },
    }, res);
    return res;
  };
  const saved = () => state.sb.tables.commander_cash_transactions.at(-1);

  it('stores the ledger member tag after the room confirms the member', async () => {
    const res = await post({ member_id: ALICE.toUpperCase(), notes: 'Table 4' });
    expect(res.statusCode).toBe(201);
    // 2026-12-18: the one placement rule (cashMemberTag.placeMemberTag) puts the tag first.
    expect(saved().notes).toBe(`[MEMBER:${ALICE}] Table 4`);
    // The database's one rule decided it, for this room.
    expect(state.sb.rpcCalls.find(([name]) => name === 'commander_member_cash_tag'))
      .toEqual(['commander_member_cash_tag', { p_venue_id: 10, p_member_id: ALICE, p_player_id: null }]);
    expect(state.audit.at(-1).params.metadata.member_id).toBe(ALICE);
    // And Title 31 now finds it by id.
    const { default: title31 } = await import('../../pages/api/cashier/title31.js');
    const t31 = makeRes();
    await title31({ method: 'GET', headers: {}, query: { venue_id: '10', date: saved().created_at || DAY, member_id: ALICE } }, t31);
    expect(t31.statusCode).toBeLessThan(500);
  });

  it('refuses an id that is not a member of this room, and writes nothing', async () => {
    const before = state.sb.tables.commander_cash_transactions.length;
    expect((await post({ member_id: 'not-an-id' })).statusCode).toBe(400);
    expect((await post({ member_id: OTHER_ROOM })).statusCode).toBe(404);
    expect((await post({ member_id: '44444444-4444-4444-8444-444444444444' })).statusCode).toBe(404);
    expect(state.sb.tables.commander_cash_transactions).toHaveLength(before);
  });

  it('a note cannot claim a member: only the verified id writes the tag', async () => {
    const forged = await post({ notes: `Walk Up [MEMBER:${BOB}]` });
    expect(forged.statusCode).toBe(201);
    expect(saved().notes).toBe('Walk Up');
    const replaced = await post({ member_id: ALICE, notes: `Walk Up [MEMBER:${BOB}]` });
    expect(replaced.statusCode).toBe(201);
    expect(saved().notes).toBe(`[MEMBER:${ALICE}] Walk Up`);
  });

  it('a tag lookup that fails is a 503 and writes nothing, never an untagged row', async () => {
    const before = state.sb.tables.commander_cash_transactions.length;
    state.sb.rpc = async () => ({ data: null, error: { message: 'statement timeout' } });
    const res = await post({ member_id: ALICE, notes: 'Table 4' });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('MEMBER_CHECK_UNAVAILABLE');
    expect(state.sb.tables.commander_cash_transactions).toHaveLength(before);
  });

  it('a note that starts with [PROMO PAYOUT] keeps its prefix and the tag goes last', async () => {
    const res = await post({ member_id: ALICE, notes: '[PROMO PAYOUT] High Hand' });
    expect(res.statusCode).toBe(201);
    expect(saved().notes).toBe(`[PROMO PAYOUT] High Hand [MEMBER:${ALICE}]`);
  });

  it('a write with no member is stored exactly as before', async () => {
    const res = await post({ notes: 'Plain' });
    expect(res.statusCode).toBe(201);
    expect(saved().notes).toBe('Plain');
    expect(state.audit.at(-1).params.metadata).not.toHaveProperty('member_id');
  });
});

describe('chip pre-orders are recorded and found by member id', () => {
  const run = async (method, payload) => {
    const { default: handler } = await import('../../pages/api/cashier/chip-preorder.js');
    const res = makeRes();
    await handler({
      method, headers: {},
      query: method === 'GET' ? { venue_id: '10', ...payload } : {},
      body: method === 'GET' ? undefined : { venue_id: 10, ...payload },
    }, res);
    return res;
  };
  const order = (over) => run('POST', { player_name: 'John Smith', denominations: { 25: 4 }, ...over });

  it('stores the member id, returns it, and keeps it through a stage change', async () => {
    const created = await order({ member_id: ALICE.toUpperCase() });
    expect(created.statusCode).toBe(201);
    expect(created.body.data.order.member_id).toBe(ALICE);
    const id = state.sb.tables.commander_floor_calls[0].id;
    state.sb.tables.commander_floor_calls[0].id = '99999999-9999-4999-8999-999999999999';
    expect(id).toBeTruthy();
    const racked = await run('PATCH', { id: '99999999-9999-4999-8999-999999999999', stage: 'racked' });
    expect(racked.statusCode).toBe(200);
    expect(racked.body.data.order.member_id).toBe(ALICE);
    expect((await run('GET', {})).body.data.orders[0].member_id).toBe(ALICE);
  });

  it('an order with no member is still accepted and reports member_id null', async () => {
    const created = await order({});
    expect(created.statusCode).toBe(201);
    expect(created.body.data.order.member_id).toBeNull();
  });

  it('refuses an id that is not a member of this room', async () => {
    expect((await order({ member_id: 'John Smith' })).statusCode).toBe(400);
    expect((await order({ member_id: OTHER_ROOM })).statusCode).toBe(404);
    expect(state.sb.tables.commander_floor_calls).toHaveLength(0);
  });

  it('the pickup lookup returns only that member\'s orders; name matches are opt in and marked', async () => {
    await order({ member_id: ALICE });
    await order({ member_id: BOB });
    await order({});
    await order({ player_name: 'Jane Doe' });

    const own = await run('GET', { member_id: ALICE });
    expect(own.statusCode).toBe(200);
    expect(own.body.data.orders.map((o) => [o.member_id, o.matched_by])).toEqual([[ALICE, 'member']]);
    expect(own.body.data.summary.total_orders).toBe(1);

    const withNames = await run('GET', { member_id: ALICE, include_name_matches: '1', player_name: 'JOHN SMITH' });
    expect(withNames.body.data.orders.map((o) => [o.member_id, o.matched_by])).toEqual([[ALICE, 'member'], [null, 'name']]);

    const everyone = await run('GET', {});
    expect(everyone.body.data.orders).toHaveLength(4);
    expect(everyone.body.data.orders.every((o) => o.matched_by === undefined)).toBe(true);

    expect((await run('GET', { member_id: 'John Smith' })).statusCode).toBe(400);

    // 2026-12-17 (identity gaps): was a 400 without player_name. The member
    // record supplies the name, so the pickup lookup sends none.
    const noName = await run('GET', { member_id: ALICE, include_name_matches: '1' });
    expect(noName.statusCode).toBe(200);
    expect(noName.body.data.orders.map((o) => [o.member_id, o.matched_by])).toEqual([[ALICE, 'member'], [null, 'name']]);
    expect(noName.body.data.orders.some((o) => o.player_name === 'Jane Doe')).toBe(false);
    expect((await run('GET', { member_id: OTHER_ROOM, include_name_matches: '1' })).statusCode).toBe(404);
    expect((await run('GET', { member_id: ALICE, include_name_matches: '1', player_name: ['x'] })).statusCode).toBe(400);
  });
});

describe('the pre-order panel sends the selected member', () => {
  const src = read('src/components/commander/cashier/ChipPreorderQueuePanel.jsx');
  it('takes the cashier\'s member and posts its id only for a real member record', () => {
    expect(src).toContain('export default function ChipPreorderQueuePanel({ venueId, member = null } = {})');
    expect(src).toContain('MEMBER_ID_RE.test(String(member.id ||');
    expect(src).toContain('...(sendMemberId ? { member_id: sendMemberId } : {})');
  });
});

describe('the opening bank the bar adds up is never mistaken for the recorded one', () => {
  it('says whether it is showing the recorded bank, a device-only draft, or nothing', async () => {
    const { resolveOpeningBank } = await import('../../src/components/commander/cashier/cashierUtils');
    expect(resolveOpeningBank(1000, '1000')).toEqual({ amount: 1000, recorded: 1000, source: 'recorded' });
    expect(resolveOpeningBank('1000.004', '1000')).toMatchObject({ recorded: 1000, source: 'recorded' });
    expect(resolveOpeningBank(1000, '1250')).toEqual({ amount: 1250, recorded: 1000, source: 'draft' });
    // A recorded bank with the field cleared is still a draft of zero, not the record.
    expect(resolveOpeningBank(1000, '')).toEqual({ amount: 0, recorded: 1000, source: 'draft' });
    expect(resolveOpeningBank(0, '0')).toEqual({ amount: 0, recorded: 0, source: 'recorded' });
    expect(resolveOpeningBank(null, '250')).toEqual({ amount: 250, recorded: null, source: 'draft' });
    expect(resolveOpeningBank(undefined, '0')).toEqual({ amount: 0, recorded: null, source: 'none' });
    expect(resolveOpeningBank(null, 'abc')).toEqual({ amount: 0, recorded: null, source: 'none' });
    expect(resolveOpeningBank(null, '-40')).toMatchObject({ amount: 0, source: 'none' });
    expect(resolveOpeningBank(-5, '80')).toEqual({ amount: 80, recorded: null, source: 'draft' });
  });

  it('the bar labels a draft, shows the recorded bank beside it and offers it back', () => {
    const src = read('src/components/commander/cashier/CageReconciliationBar.jsx');
    expect(src).toContain('const bank = resolveOpeningBank(recordedBank, openingBankInput);');
    expect(src).toContain('Draft On This Device Only, Not Saved');
    expect(src).toContain('`Recorded At Open Day: ${formatCurrency(bank.recorded)}`');
    expect(src).toContain('Use Recorded Bank');
    expect(src).toContain('window.sessionStorage.removeItem(storageKey);');
  });

  it('the only writer of the day\'s opening bank is still Open Day', () => {
    // If a route that saves a cashier's opening bank appears, the bar should
    // save through it instead of holding a draft. This pins what exists today.
    expect(read('pages/api/open-day.js')).toContain("rpc('fn_commander_open_day'");
    expect(read('pages/api/cashier.js')).not.toContain('fn_commander_open_day');
  });
});

describe('the League Escrow link opens its league', () => {
  const src = read('pages/commander/leagues.js');
  it('the panel links by league_id and the page reads it', () => {
    expect(read('src/components/commander/cashier/CageLeagueEscrowPanel.jsx'))
      .toContain('/commander/leagues?league_id=${encodeURIComponent(lg.id)}');
    expect(src).toContain('router.query.league_id');
  });
  it('opens the league through the page\'s own expand state, once, after the list loads', () => {
    expect(src).toContain('if (!linkedLeagueId || leaguesLoading || leaguesError) return;');
    expect(src).toContain('if (appliedLeagueLink.current === linkedLeagueId) return;');
    expect(src).toContain("setLeagueStatusFilter('all');\n    setLeagueExpandedId(linked.id);");
    expect(src).toContain('id={`league-row-${league.id}`}');
    expect(src).toContain("showToast('error', 'The Linked League Was Not Found In This Room')");
  });
});
