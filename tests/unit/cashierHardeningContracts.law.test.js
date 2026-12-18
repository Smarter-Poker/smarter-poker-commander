/**
 * CASHIER HARDENING LAW, MODULE-LEVEL HALF (2026-12-17)
 *
 * Two classes from the 2026-12-17 Cashier repair that a source scan cannot
 * hold on its own (docs/postmortems/2026-12-17-cashier-repair.md):
 *
 *  6. Truncation is never silent. A list that can leave rows out says so in
 *     the answer. (The tournament list returned a venue's 50 OLDEST events
 *     with nothing to say rows were missing; the ledger returned its first
 *     page with no way to read the rest.)
 *  7. One field name on both sides. Four defects were a client reading a
 *     field the server never sends (`verification_url` for `url`, `addon_cost`
 *     for `addon_amount`, a `member_id` column for `metadata.member_id`). Each
 *     pair is read from BOTH sides here, so renaming either one fails.
 *
 * The source-scanning half is cashierHardening.law.test.js.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (c, pre) => pre + ' '.repeat(c.length - pre.length));

const state = vi.hoisted(() => ({ sb: null, staff: null }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => state.sb }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
// The real module stays underneath: the receipt signer derives its key there.
vi.mock('../../src/lib/commander/auth', async (importOriginal) => ({
  ...(await importOriginal()),
  guardStaff: async () => state.staff,
  guardWriteStaff: async (req) => (req.method === 'GET' ? true : state.staff),
  guardCageSecondFactor: async () => true,
  verifyStaffSession: async () => ({ staff: state.staff }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {} }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));
vi.mock('../../src/lib/commander/errorMonitoring', () => ({ captureException: () => {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

function makeRes() {
  return {
    statusCode: 200, body: null, headers: {}, headersSent: false,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.body = b; this.headersSent = true; return this; },
  };
}

/* ====================================================================== */
/* 6. TRUNCATION IS NEVER SILENT                                          */
/* ====================================================================== */

/**
 * A Supabase stand-in for the tournament list that answers every read of
 * commander_tournaments with the first `limit` of `rows` and the full count,
 * whatever the filters. The filters are pinned in
 * tournamentListDefaultWindow.test.js; this law is about the SHAPE of every
 * answer, so each response path is reached with a list longer than its limit.
 */
function tournamentListFake(rows, { withCount = true, refuseWindow = false } = {}) {
  const from = (table) => {
    let limit = null;
    let refused = false;
    let restRead = false;
    const builder = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') {
          return (ok, fail) => Promise.resolve().then(() => {
            if (table !== 'commander_tournaments') return { data: [], error: null };
            if (refused) return { data: null, error: { code: 'PGRST100', message: 'failed to parse logic tree' } };
            // The default window is two disjoint reads; the rows here are all
            // current, so the "everything else" read is empty.
            const all = restRead ? [] : rows;
            const data = limit == null ? all.slice() : all.slice(0, limit);
            return { data, error: null, ...(withCount ? { count: all.length } : {}) };
          }).then(ok, fail);
        }
        return (...args) => {
          if (prop === 'limit') limit = args[0];
          if (prop === 'or' && refuseWindow && /scheduled_start/.test(String(args[0]))) refused = true;
          if (prop === 'or' && /^status\.in\.\(completed,cancelled\)/.test(String(args[0]))) restRead = true;
          return builder;
        };
      },
    });
    return builder;
  };
  return { from, rpc: async () => ({ data: [], error: null }) };
}

const tournamentRow = (n) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  venue_id: 42, name: `Event ${n}`, status: 'registration',
  scheduled_start: new Date(Date.UTC(2026, 11, 17, 12, 0, n)).toISOString(),
  buyin_amount: 100, guaranteed_pool: 0, settings: {},
  poker_venues: { id: 42, name: 'Test Room', is_active: true },
});

// Every way a non-manager caller can ask the venue list for JSON.
const LIST_QUERIES = [
  ['the plain list', {}],
  ['a status filter', { status: 'scheduled,registration,running' }],
  ['a sort', { sort: 'scheduled_start' }],
  ['a date range', { from_date: '2026-12-01', to_date: '2026-12-31' }],
  ['a festival summary', { festival_summary: '1' }],
  ['a schedule embed', { schedule_embed: '1' }],
  ['a festival summary with a filter', { festival_summary: '1', status: 'registration' }],
];

describe('6. truncation is never silent: the tournament list', () => {
  const ask = async (query, { staff = true, ...fake } = {}) => {
    vi.resetModules();
    state.staff = staff ? { id: 's-1', venue_id: 42, role: 'cashier' } : null;
    state.sb = tournamentListFake(Array.from({ length: 12 }, (_, n) => tournamentRow(n + 1)), fake);
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '42', limit: '5', ...query } }, res);
    return res;
  };

  for (const [label, query] of LIST_QUERIES) {
    for (const staff of [true, false]) {
      it(`${label}, ${staff ? 'venue staff' : 'signed out'}: 12 rows through a limit of 5 says truncated`, async () => {
        const res = await ask(query, { staff });
        expect(res.statusCode).toBe(200);
        expect(res.body.data.tournaments.length).toBeLessThanOrEqual(5);
        expect(res.body.data.truncated).toBe(true);
        expect(typeof res.body.data.list_window).toBe('string');
      });
    }
  }

  it('still says so when the database returns no count, and when the windowed read is refused', async () => {
    for (const [, query] of LIST_QUERIES) {
      const uncounted = await ask(query, { withCount: false });
      expect(uncounted.body.data.truncated, JSON.stringify(query)).toBe(true);
      const fallback = await ask(query, { refuseWindow: true });
      expect(fallback.statusCode).toBe(200);
      expect(fallback.body.data.truncated, JSON.stringify(query)).toBe(true);
    }
    expect((await ask({}, { refuseWindow: true })).body.data.list_window).toBe('plain_fallback');
  });

  // The cross-venue list (no venue_id, the player hub): same rule, same fields.
  const CROSS_QUERIES = [
    ['the plain list', {}],
    ['a festival summary', { festival_summary: '1' }],
    ['a schedule embed', { schedule_embed: '1' }],
  ];
  const askCross = async (count, query, fake = {}) => {
    vi.resetModules();
    state.staff = null;
    state.sb = tournamentListFake(Array.from({ length: count }, (_, n) => tournamentRow(n + 1)), fake);
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { limit: '5', ...query } }, res);
    return res;
  };

  for (const [label, query] of CROSS_QUERIES) {
    it(`cross-venue ${label}: 12 rows through a limit of 5 says truncated, a list that fits says it is not`, async () => {
      const cut = await askCross(12, query);
      expect(cut.statusCode).toBe(200);
      expect(cut.body.data.tournaments.length).toBeGreaterThan(0);
      expect(cut.body.data.tournaments.length).toBeLessThanOrEqual(5);
      expect(cut.body.data.truncated).toBe(true);
      expect(cut.body.data.list_window).toBe('cross_venue');
      // An anonymous caller is told the list is cut, not how many events exist.
      expect(cut.body.data).not.toHaveProperty('total_count');
      expect((await askCross(12, query, { withCount: false })).body.data.truncated).toBe(true);
      const fits = await askCross(2, query);
      expect(fits.body.data.tournaments).toHaveLength(2);
      expect(fits.body.data.truncated).toBe(false);
    });
  }

  it('a list that fits says truncated: false (the flag is an answer, not a constant)', async () => {
    vi.resetModules();
    state.staff = { id: 's-1', venue_id: 42, role: 'cashier' };
    state.sb = tournamentListFake([tournamentRow(1), tournamentRow(2)]);
    const { default: handler } = await import('../../pages/api/tournaments/index.js');
    for (const [, query] of LIST_QUERIES) {
      const res = makeRes();
      await handler({ method: 'GET', headers: {}, query: { venue_id: '42', limit: '5', ...query } }, res);
      expect(res.body.data.truncated, JSON.stringify(query)).toBe(false);
    }
  });

  /**
   * Source half: every 200 JSON answer inside listTournaments either spreads
   * the truncation fields, pages by cursor (manager view), or is on the list
   * below. Shown to fail: the helper is run on a response without them.
   */
  const unlabelledListResponses = (fnSource) => {
    const out = [];
    const re = /return res\.status\(200\)\.json\(/g;
    for (const m of fnSource.matchAll(re)) {
      let depth = 0;
      let end = m.index + m[0].length;
      for (; end < fnSource.length; end += 1) {
        const c = fnSource[end];
        if (c === '(' || c === '{') depth += 1;
        else if (c === ')' || c === '}') { if (depth === 0) break; depth -= 1; }
      }
      const body = fnSource.slice(m.index, end);
      // listMeta: the venue list. crossListMeta: the cross-venue (player hub) list.
      if (!/\.\.\.\((?:listMeta|crossListMeta) \|\| \{\}\)/.test(body) && !/\bnext_cursor\b/.test(body)) out.push(body.replace(/\s+/g, ' ').slice(0, 120));
    }
    return out;
  };

  // The reviewed exceptions. Only shrinks. Empty since 2026-12-17: the
  // cross-venue list (no venue_id, player hub) now reports truncation too.
  const UNLABELLED_LIST_RESPONSES = [];

  it('every JSON answer of the list handler carries the truncation fields, outside the reviewed list', () => {
    const bad = "async function listTournaments(req, res) {\n  return res.status(200).json({ success: true, data: { tournaments: rows } });\n}";
    expect(unlabelledListResponses(bad)).toHaveLength(1);
    expect(unlabelledListResponses(bad.replace('tournaments: rows', 'tournaments: rows, ...(listMeta || {})'))).toEqual([]);

    const src = stripComments(read('pages/api/tournaments/index.js'));
    const start = src.indexOf('async function listTournaments(');
    const end = src.indexOf('\nasync function ', start + 10);
    expect(start).toBeGreaterThan(-1);
    const found = unlabelledListResponses(src.slice(start, end === -1 ? undefined : end));
    const unlisted = found.filter((body) => !UNLABELLED_LIST_RESPONSES.some((entry) => body.includes(entry.has)));
    expect(unlisted).toEqual([]);
    const stale = UNLABELLED_LIST_RESPONSES.filter((entry) => !found.some((body) => body.includes(entry.has)));
    expect(stale.map((entry) => entry.has)).toEqual([]);
    expect(UNLABELLED_LIST_RESPONSES.length).toBeLessThanOrEqual(0);
    // Both list metas are built from a measured cut, never a constant.
    expect(src).toMatch(/const crossListMeta = \{\s*list_window: 'cross_venue',\s*truncated: crossCounted \? count > crossReturned : crossReturned >= limit,/);
  });
});

describe('6. truncation is never silent: the cashier ledger', () => {
  const DAY = '2026-12-02';
  const ledgerRow = (n) => ({
    id: `tx-${String(n).padStart(3, '0')}`, venue_id: 10, type: 'buy_in', amount: 100, payment_method: 'cash',
    player_name: 'Walk Up', notes: null, session_id: null, voided_at: null,
    prepaid_receipt_id: null, prepaid_void_receipt_id: null,
    created_at: `${DAY}T18:${String(n).padStart(2, '0')}:00.000Z`,
  });
  const ask = async (query) => {
    const { default: handler } = await import('../../pages/api/cashier.js');
    const res = makeRes();
    await handler({ method: 'GET', headers: {}, query: { venue_id: '10', date: DAY, ...query } }, res);
    return res;
  };

  beforeEach(() => {
    vi.resetModules();
    state.staff = { id: 's-1', venue_id: 10, role: 'cashier', display_name: 'Cage' };
    state.sb = createMaxRowsSupabase({
      commander_members: [],
      commander_table_sessions: [],
      commander_cash_transactions: Array.from({ length: 7 }, (_, n) => ledgerRow(n + 1)),
      commander_floor_calls: [],
    });
    state.sb.rpc = async () => ({ data: [], error: null });
  });

  it('a paged read says whether there is more, and the last page says there is not', async () => {
    const first = await ask({ limit: '3', offset: '0' });
    expect(first.statusCode).toBe(200);
    expect(first.body.data).toHaveLength(3);
    expect(first.body.page).toMatchObject({ returned: 3, total: 7, has_more: true, next_offset: 3 });
    const last = await ask({ limit: '3', offset: '6' });
    expect(last.body.page).toMatchObject({ returned: 1, total: 7, has_more: false, next_offset: null });
  });

  it('a read with no offset still reports the full count beside the rows it returned', async () => {
    const res = await ask({ limit: '3' });
    expect(res.body.data).toHaveLength(3);
    expect(res.body.total_count).toBe(7);
  });

  it('the Transaction Log reads the count and asks for the next page by offset', () => {
    const page = stripComments(read('pages/commander/cashier.js'));
    expect(page).toMatch(/total_count/);
    expect(page).toMatch(/offset:\s*String\(transactions\.length\)/);
    expect(page).toMatch(/json\?\.page\?\.total/);
    // The server names the same fields the page reads.
    const api = stripComments(read('pages/api/cashier.js'));
    for (const field of ['total_count', 'has_more', 'next_offset']) expect(api).toMatch(new RegExp(`\\b${field}\\b`));
  });
});

/* ====================================================================== */
/* 7. ONE FIELD NAME ON BOTH SIDES                                        */
/* ====================================================================== */

describe('7. contract fields are the same word on both sides', () => {
  it('receipt signer: the client reads the field the signer returns', async () => {
    // Server side: what the signing module really returns.
    process.env.COMMANDER_STAFF_SESSION_SECRET = process.env.COMMANDER_STAFF_SESSION_SECRET || 'cashier-law-unit-test-secret-0123456789abcdef';
    const receipts = await import('../../src/lib/commander/receiptVerification.js');
    const signed = receipts.createSignedReceiptVerification({ kind: 'cashier', id: 'tx-1', venueId: '10', amount: 100 });
    const route = stripComments(read('pages/api/receipts/sign-cashier.js'));
    expect(route).toMatch(/createSignedReceiptVerification\(/);
    expect(route).toMatch(/data:\s*signed\b/);

    // Client side: the real reader, fed the real server shape.
    const { signCashierReceiptUrl } = await import('../../src/components/commander/cashier/cashierUtils.js');
    const answer = (data) => async () => ({ ok: true, json: async () => ({ success: true, data }) });
    expect(signed, 'the signer signed with the test key').not.toBeNull();
    expect(typeof signed.url).toBe('string');
    expect(signed.url.length).toBeGreaterThan(10);
    expect(signed).not.toHaveProperty('verification_url');
    expect(await signCashierReceiptUrl(answer(signed), 'tx-1', '10')).toBe(signed.url);
    expect(await signCashierReceiptUrl(answer({ token: 't', url: 'https://x.test/v/abc' }), 'tx-1', '10')).toBe('https://x.test/v/abc');
    // The 2026-12-17 defect: a reader of only the old name gets nothing from the real shape.
    const oldReader = (json) => json?.data?.verification_url || null;
    expect(oldReader({ success: true, data: { token: 't', url: 'https://x.test/v/abc' } })).toBeNull();
    // A failed signing is no link, not a broken one.
    expect(await signCashierReceiptUrl(async () => ({ ok: false, json: async () => ({}) }), 'tx-1', '10')).toBeNull();
  });

  it('tournament money columns: every one the cashier dialogs read exists on the table and is sent by the list', () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    const columns = new Set(Object.keys(manifest.tables.commander_tournaments));
    expect(columns.has('addon_amount')).toBe(true);
    expect(columns.has('rebuy_amount')).toBe(true);
    // The names the dialog used before the repair are not columns.
    expect(columns.has('addon_cost')).toBe(false);
    expect(columns.has('rebuy_cost')).toBe(false);

    const listSource = read('pages/api/tournaments/index.js');
    const moneyReads = (src) => [...stripComments(src).matchAll(/\b(?:tournament|selectedTournament|tourn|t)\??\.([a-z_]+_(?:amount|cost|fee|chips|pool|prizepool))\b/g)].map((m) => m[1]);
    // Shown to fail on the old name.
    expect(moneyReads('const amt = Number(tournament.addon_cost || 0);').filter((c) => !columns.has(c))).toEqual(['addon_cost']);

    const read_ = [];
    for (const file of [
      'src/components/commander/cashier/CashierSeatAndTournamentModal.jsx',
      'src/components/commander/cashier/CashierTournamentCashOutModal.jsx',
      'pages/commander/cashier.js',
    ]) {
      for (const column of moneyReads(read(file))) read_.push({ file, column });
    }
    expect(read_.map((r) => r.column)).toEqual(expect.arrayContaining(['addon_amount', 'rebuy_amount', 'buyin_amount']));
    expect(read_.filter((r) => !columns.has(r.column))).toEqual([]);
    // Staff get `*`; the public column list must name them too, or a signed-out display reads undefined.
    for (const column of new Set(read_.map((r) => r.column))) {
      expect(listSource, `${column} in the list's public columns`).toMatch(new RegExp(`\\b${column}\\b`));
    }
  });

  it('entry member id: written in metadata.member_id, read from metadata.member_id', async () => {
    const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
    const entryColumns = new Set(Object.keys(manifest.tables.commander_tournament_entries));
    // The defect: the reader looked for a column that does not exist.
    expect(entryColumns.has('member_id')).toBe(false);
    expect(entryColumns.has('metadata')).toBe(true);

    // Writer: the register route stamps the verified member inside metadata.
    const register = stripComments(read('pages/api/tournaments/[id]/register.js'));
    expect(register).toMatch(/metadata:\s*\{[\s\S]{0,900}?\.\.\.\(venueMemberId \? \{ member_id: venueMemberId \} : \{\}\)/);
    // Readers on the server use the same path.
    expect(stripComments(read('pages/api/tournaments/player-entries.js'))).toContain("'metadata->>member_id'");
    expect(register).toContain("'metadata->>member_id'");

    // Reader on the cashier: the real function, fed the shape the writer makes.
    const { cashierTournamentPayoutRows, cashierPayoutBelongsToPlayer } = await import('../../src/lib/commander/cashierTournamentPayouts.js');
    const MEMBER = '11111111-1111-4111-8111-111111111111';
    const rows = cashierTournamentPayoutRows({ name: 'Nightly', buyin_amount: 100 }, [
      { id: 'e-1', status: 'eliminated', payout_amount: 500, player_id: null, player_name: 'John Smith', metadata: { member_id: MEMBER } },
      { id: 'e-2', status: 'eliminated', payout_amount: 300, player_id: null, player_name: 'John Smith', metadata: {} },
    ]);
    expect(rows.find((r) => r.entry_id === 'e-1').member_id).toBe(MEMBER);
    expect(cashierPayoutBelongsToPlayer(rows.find((r) => r.entry_id === 'e-1'), { id: MEMBER, player_name: 'John Smith' })).toBe(true);
    // Same name, no id: not this member's payout.
    expect(cashierPayoutBelongsToPlayer(rows.find((r) => r.entry_id === 'e-2'), { id: MEMBER, player_name: 'John Smith' })).toBe(false);
    // The TD payouts page reads the same path.
    expect(read('pages/commander/td/[tournamentId]/payouts.js')).toMatch(/metadata\?\.member_id/);
  });

  it('register replay: the server says `replayed`, the dialog reads `replayed`, and the retry key has one name', async () => {
    const register = stripComments(read('pages/api/tournaments/[id]/register.js'));
    const dialog = stripComments(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx'));
    expect(register).toMatch(/data:\s*\{\s*entry: saved,\s*replayed: true,/);
    expect(dialog).toMatch(/\??\.replayed\b/);
    expect(register).toMatch(/body\??\.idempotency_key\b/);
    expect(dialog).toMatch(/\bidempotency_key:\s*idempotencyKey\b/);

    // Refusal codes: every code the dialog treats specially is one the route can send, and the reverse.
    const { registrationRefusal } = await import('../../src/lib/commander/cashierDialogRules');
    const special = ['ALREADY_REGISTERED', 'IDEMPOTENCY_KEY_REUSED', 'REGISTRATION_CANCELLED', 'INVALID_IDEMPOTENCY_KEY'];
    for (const code of special) {
      expect(register, code).toMatch(new RegExp(`code:\\s*'${code}'`));
      expect(registrationRefusal({ success: false, error: { code, message: 'Server Text' } }).message).not.toBe('Server Text');
    }
    // The dialog rules were split out of cashierFlow.js: both modules are scanned.
    const flow = `${read('src/lib/commander/cashierFlow.js')}\n${read('src/lib/commander/cashierDialogRules.js')}`;
    const handled = [...flow.matchAll(/code === '([A-Z_]+)'/g)].map((m) => m[1]);
    for (const code of handled) expect(register, `${code} is handled by the dialog but never sent`).toMatch(new RegExp(`code:\\s*'${code}'`));
    // A key the server will never accept again is dropped; an open outcome keeps it.
    expect(registrationRefusal({ error: { code: 'IDEMPOTENCY_KEY_REUSED' } }).resetKey).toBe(true);
    expect(registrationRefusal({ error: { code: 'ALREADY_REGISTERED' } }).resetKey).toBe(false);
    expect(registrationRefusal({ error: { code: 'SOMETHING_ELSE', message: 'Day Closed' } })).toMatchObject({ resetKey: false, message: 'Day Closed' });
  });

  it('list flags: the dialog reads the flags the list handler sends', () => {
    const list = stripComments(read('pages/api/tournaments/index.js'));
    const dialog = stripComments(read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx'));
    const flow = stripComments(`${read('src/lib/commander/cashierFlow.js')}\n${read('src/lib/commander/cashierDialogRules.js')}`);
    expect(list).toMatch(/\btruncated:/);
    expect(dialog).toMatch(/\.truncated\b/);
    expect(list).toMatch(/\bis_stale_schedule:/);
    expect(`${dialog}\n${flow}`).toMatch(/\bis_stale_schedule\b/);
    // Title 31 by member: the three row names the client reads are the three the route writes.
    const title31 = stripComments(read('pages/api/cashier/title31.js'));
    expect(title31).toMatch(/const data = \{ \.\.\.base, member_id: memberId, member,/);
    expect(title31).toMatch(/data\.name_match\s*=/);
    expect(title31).toMatch(/data\.combined\s*=/);
    for (const field of ['member', 'name_match', 'combined']) {
      expect(flow, field).toMatch(new RegExp(`data\\?\\.${field}\\b`));
    }
  });
});
