/**
 * Round 3 lane 8 (2026-12-11): the accounting routes on the real auth.js and
 * the in-memory database, with a fetch double standing in for Intuit / Xero.
 * Restricted cases first in each block: who is refused, what is refused, and
 * that nothing was sent or written when it is.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { moneyDaySeed, VENUE } from './helpers/accountingFixture';
import { fetchDouble } from './helpers/fetchDouble';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, financial: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
const audit = vi.hoisted(() => ({ calls: [] }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async (action, params) => { audit.calls.push({ action, params }); return null; }),
  logAudit: vi.fn(async () => null),
  AuditActions: {},
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const KEYS = {
  QBO_CLIENT_ID: 'qbo-id', QBO_CLIENT_SECRET: 'qbo-secret', XERO_CLIENT_ID: 'xero-id', XERO_CLIENT_SECRET: 'xero-secret',
  ACCOUNTING_TOKEN_KEY: crypto.randomBytes(32).toString('base64'), COMMANDER_PUBLIC_ORIGIN: 'https://commander.smarter.poker',
};
const setKeys = (on) => { for (const [k, v] of Object.entries(KEYS)) { if (on) process.env[k] = v; else delete process.env[k]; } };

const { default: status } = await import('../../pages/api/accounting/status.js');
const { default: connect } = await import('../../pages/api/accounting/connect.js');
const { default: callback } = await import('../../pages/api/accounting/callback.js');
const { default: accounts } = await import('../../pages/api/accounting/accounts.js');
const { default: post } = await import('../../pages/api/accounting/post.js');
const { default: disconnect } = await import('../../pages/api/accounting/disconnect.js');
const { encryptToken, decryptToken, signOAuthState, verifyOAuthState } = await import('../../src/lib/commander/accountingTokens.js');
const { businessDateKey, addDaysToKey } = await import('../../src/lib/commander/businessDate.js');
const {
  DEFAULT_ACCOUNTS,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  buildCloseDayAccountingSummary,
} = await import('../../src/lib/commander/accountingExport.js');

const OWNER = staffRow('11111111-0000-0000-0000-000000000001', VENUE, 'owner', { display_name: 'Olive Owner' });
const MANAGER = staffRow('11111111-0000-0000-0000-000000000002', VENUE, 'manager', { display_name: 'Max Manager' });
const FLOOR = staffRow('11111111-0000-0000-0000-000000000003', VENUE, 'floor');
const DEALER = staffRow('11111111-0000-0000-0000-000000000004', VENUE, 'dealer');
const OTHER_MANAGER = staffRow('11111111-0000-0000-0000-000000000005', 99, 'manager');

const QBO_ACCOUNTS = Object.keys(DEFAULT_ACCOUNTS).map((k, i) => ({ Id: String(100 + i), Name: `Books ${DEFAULT_ACCOUNTS[k].name}`, AcctNum: DEFAULT_ACCOUNTS[k].code, AccountType: 'Other' }));
const FULL_MAP = Object.fromEntries(Object.keys(DEFAULT_ACCOUNTS).map((k, i) => [k, { id: String(100 + i), code: DEFAULT_ACCOUNTS[k].code, name: `Books ${DEFAULT_ACCOUNTS[k].name}` }]));

let today;
let fetch;
let journalPosts;
let qboOutcome;

const seal = (provider, kind, value) => encryptToken(value, { venueId: VENUE, provider, kind });
function connection(provider, extra = {}) {
  return {
    venue_id: VENUE, provider, external_org_id: provider === 'quickbooks' ? '9130' : 'tenant-1', org_name: 'Club Twelve Books',
    access_token_enc: seal(provider, 'access', 'AT-LIVE'), refresh_token_enc: seal(provider, 'refresh', 'RT-LIVE'),
    token_expires_at: new Date(Date.now() + 3600e3).toISOString(), account_map: {}, connected_by: OWNER.id,
    connected_at: new Date().toISOString(), disconnected_at: null, ...extra,
  };
}

function seed(extra = {}) {
  const db = harness.reset({
    ...moneyDaySeed(today),
    commander_staff: [OWNER, MANAGER, FLOOR, DEALER, OTHER_MANAGER],
    commander_subscriptions: [],
    commander_day_closes: [{ id: 'close-1', venue_id: VENUE, close_date: today, totals: { cash_variance: -2.5 }, created_at: new Date().toISOString() }],
    commander_accounting_connections: [],
    commander_accounting_posts: [],
    ...extra,
  });
  // The partial unique index: one pending-or-posted row per venue, provider and day.
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    if (name !== 'commander_accounting_posts') return b;
    const baseInsert = b.insert;
    b.insert = (payload) => {
      const rows = db.tables.commander_accounting_posts || [];
      const clash = rows.some((r) => String(r.venue_id) === String(payload.venue_id) && r.provider === payload.provider
        && r.business_date === payload.business_date && ['pending', 'posted'].includes(r.status));
      if (clash) {
        const done = { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        return { select: () => ({ then: (ok, bad) => Promise.resolve(done).then(ok, bad) }), then: (ok, bad) => Promise.resolve(done).then(ok, bad) };
      }
      return baseInsert.call(b, { created_at: new Date().toISOString(), ambiguous: false, ...payload });
    };
    return b;
  };
  return db;
}

beforeEach(() => {
  setKeys(true);
  today = businessDateKey(new Date(), 'America/Chicago', 0);
  audit.calls = [];
  journalPosts = 0;
  qboOutcome = () => ({ json: { JournalEntry: { Id: '148' } } });
  fetch = fetchDouble([
    ['POST https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', (k, init) => {
      const form = Object.fromEntries(new URLSearchParams(init.body));
      return form.grant_type === 'refresh_token'
        ? { json: { access_token: 'AT-REFRESHED', refresh_token: 'RT-ROTATED', expires_in: 3600 } }
        : { json: { access_token: 'AT-NEW', refresh_token: 'RT-NEW', expires_in: 3600 } };
    }],
    ['GET https://quickbooks.api.intuit.com/v3/company/9130/companyinfo/9130', () => ({ json: { CompanyInfo: { CompanyName: 'Club Twelve Books' } } })],
    ['GET https://quickbooks.api.intuit.com/v3/company/9130/query', () => ({ json: { QueryResponse: { Account: QBO_ACCOUNTS } } })],
    ['POST https://quickbooks.api.intuit.com/v3/company/9130/journalentry', () => { journalPosts += 1; return qboOutcome(); }],
    ['POST https://developer.api.intuit.com/v2/oauth2/tokens/revoke', () => ({ status: 200 })],
  ]);
  vi.stubGlobal('fetch', fetch);
  seed();
});
afterEach(() => { vi.unstubAllGlobals(); setKeys(true); });

const asStaff = async (row) => staffHeader(row);
const bodyText = (res) => JSON.stringify(res.body);

describe('GET /api/accounting/status', () => {
  it('restricted: a dealer session and another venue are refused', async () => {
    expect((await call(status, { query: { venue_id: VENUE }, headers: await asStaff(DEALER) })).statusCode).toBe(403);
    expect((await call(status, { query: { venue_id: VENUE }, headers: await asStaff(OTHER_MANAGER) })).statusCode).toBe(403);
    expect((await call(status, { query: { venue_id: VENUE } })).statusCode).toBe(401);
  });

  it('without app keys: Needs App Keys, naming only the env settings', async () => {
    setKeys(false);
    const res = await call(status, { query: { venue_id: VENUE }, headers: await asStaff(FLOOR) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const qbo = res.body.data.providers.find((p) => p.provider === 'quickbooks');
    expect(qbo).toMatchObject({ configured: false, connected: false });
    expect(qbo.missing_env).toEqual(['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN']);
    expect(res.body.data.can_manage).toBe(false);
  });

  it('connected: names the organisation and never returns a token', async () => {
    seed({ commander_accounting_connections: [connection('quickbooks')] });
    const res = await call(status, { query: { venue_id: VENUE }, headers: await asStaff(OWNER) });
    const qbo = res.body.data.providers.find((p) => p.provider === 'quickbooks');
    expect(qbo).toMatchObject({ configured: true, connected: true, org_name: 'Club Twelve Books' });
    expect(res.body.data).toMatchObject({ post_date: today, can_manage: true, can_disconnect: true });
    expect(bodyText(res)).not.toMatch(/AT-LIVE|RT-LIVE|token_enc|v1\./);
  });
});

describe('GET /api/accounting/connect', () => {
  it('restricted: a floor session cannot start a connection', async () => {
    const res = await call(connect, { query: { provider: 'quickbooks', venue_id: VENUE }, headers: await asStaff(FLOOR) });
    expect(res.statusCode).toBe(403);
  });

  it('restricted: without keys it answers NOT_CONFIGURED', async () => {
    setKeys(false);
    const res = await call(connect, { query: { provider: 'xero', venue_id: VENUE }, headers: await asStaff(MANAGER) });
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('NOT_CONFIGURED');
  });

  it('allowed: a manager gets the provider sign-in with a signed state for this venue', async () => {
    const res = await call(connect, { query: { provider: 'quickbooks', venue_id: VENUE }, headers: await asStaff(MANAGER) });
    expect(res.statusCode).toBe(200);
    const u = new URL(res.body.data.authorize_url);
    expect(u.origin).toBe('https://appcenter.intuit.com');
    expect(verifyOAuthState(u.searchParams.get('state'))).toMatchObject({ ok: true, venueId: String(VENUE), provider: 'quickbooks', staffId: MANAGER.id });
    const redirect = await call(connect, { query: { provider: 'xero', venue_id: VENUE, redirect: '1' }, headers: await asStaff(MANAGER) });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location.startsWith('https://login.xero.com/identity/connect/authorize?')).toBe(true);
  });
});

describe('GET /api/accounting/callback', () => {
  const stateFor = (staff, now = Date.now()) => signOAuthState({ venueId: VENUE, provider: 'quickbooks', staffId: staff.id, now });

  it('restricted: a tampered state stores nothing and calls no provider', async () => {
    const good = stateFor(MANAGER);
    const [payload, sig] = good.split('.');
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString());
    body.v = '99';
    const forged = `${Buffer.from(JSON.stringify(body)).toString('base64url')}.${sig}`;
    const res = await call(callback, { query: { code: 'C', realmId: '9130', state: forged } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/commander/exports?accounting=connect-failed&reason=STATE_TAMPERED');
    expect(fetch.calls).toHaveLength(0);
    expect(harness.db.tables.commander_accounting_connections).toHaveLength(0);
  });

  it('restricted: an expired state is refused', async () => {
    const res = await call(callback, { query: { code: 'C', realmId: '9130', state: stateFor(MANAGER, Date.now() - 11 * 60 * 1000) } });
    expect(res.headers.location).toBe('/commander/exports?accounting=connect-failed&reason=STATE_EXPIRED');
    expect(fetch.calls).toHaveLength(0);
  });

  it('restricted: a staff member no longer a manager cannot finish a connection', async () => {
    const state = stateFor(MANAGER);
    harness.db.tables.commander_staff.find((s) => s.id === MANAGER.id).role = 'floor';
    const res = await call(callback, { query: { code: 'C', realmId: '9130', state } });
    expect(res.headers.location).toBe('/commander/exports?accounting=quickbooks-failed&reason=NOT_ALLOWED');
    expect(fetch.calls).toHaveLength(0);
  });

  it('allowed: stores the tokens encrypted and goes back to Exports', async () => {
    const res = await call(callback, { query: { code: 'C', realmId: '9130', state: stateFor(MANAGER) } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/commander/exports?accounting=quickbooks-connected');
    const row = harness.db.tables.commander_accounting_connections[0];
    expect(row).toMatchObject({ venue_id: VENUE, provider: 'quickbooks', external_org_id: '9130', org_name: 'Club Twelve Books', connected_by: MANAGER.id, disconnected_at: null });
    expect(JSON.stringify(row)).not.toMatch(/AT-NEW|RT-NEW/);
    expect(decryptToken(row.access_token_enc, { venueId: VENUE, provider: 'quickbooks', kind: 'access' })).toBe('AT-NEW');
    expect(decryptToken(row.refresh_token_enc, { venueId: VENUE, provider: 'quickbooks', kind: 'refresh' })).toBe('RT-NEW');
    expect(audit.calls.map((c) => c.action.action)).toEqual(['accounting_connect']);
    expect(JSON.stringify(audit.calls)).not.toMatch(/AT-NEW|RT-NEW/);
  });

  it('the provider\'s Deny comes back as failed', async () => {
    const res = await call(callback, { query: { error: 'access_denied', state: stateFor(MANAGER) } });
    expect(res.headers.location).toBe('/commander/exports?accounting=quickbooks-failed&reason=DENIED');
  });
});

describe('PUT /api/accounting/accounts', () => {
  beforeEach(() => { seed({ commander_accounting_connections: [connection('quickbooks')] }); });

  it('restricted: an account id that is not in the provider chart is refused', async () => {
    const res = await call(accounts, { method: 'PUT', headers: await asStaff(MANAGER), body: { provider: 'quickbooks', venue_id: VENUE, account_map: { cashClearing: '999' } } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_PROVIDER_ACCOUNT');
  });

  it('restricted: a map missing an account the day uses is refused', async () => {
    const res = await call(accounts, { method: 'PUT', headers: await asStaff(MANAGER), body: { provider: 'quickbooks', venue_id: VENUE, account_map: { cashClearing: '100' } } });
    expect(res.statusCode).toBe(422);
    expect(res.body.error.code).toBe('UNMAPPED_ACCOUNTS');
  });

  it('allowed: stores the provider\'s own names for the chosen ids', async () => {
    const choice = Object.fromEntries(Object.keys(FULL_MAP).map((k) => [k, { id: FULL_MAP[k].id, name: 'Typed In The Browser' }]));
    const res = await call(accounts, { method: 'PUT', headers: await asStaff(MANAGER), body: { provider: 'quickbooks', venue_id: VENUE, account_map: choice } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_accounting_connections[0].account_map).toEqual(FULL_MAP);
    const got = await call(accounts, { query: { provider: 'quickbooks', venue_id: VENUE }, headers: await asStaff(MANAGER) });
    // moneyDaySeed has zero promo drops/payouts, so promoFundLiability & promoPayoutExpense are omitted from needed_keys.
    expect(got.body.data.needed_keys.sort()).toEqual(
      Object.keys(DEFAULT_ACCOUNTS).filter((k) => k !== 'promoFundLiability' && k !== 'promoPayoutExpense').sort()
    );
    expect(got.body.data.provider_accounts).toHaveLength(Object.keys(DEFAULT_ACCOUNTS).length);
    expect(bodyText(got)).not.toMatch(/AT-LIVE|RT-LIVE/);
  });
});

describe('POST /api/accounting/post', () => {
  const mapped = (extra = {}) => seed({ commander_accounting_connections: [connection('quickbooks', { account_map: FULL_MAP, ...extra })] });
  const send = async (staff = MANAGER, body = {}) => call(post, { method: 'POST', headers: await asStaff(staff), body: { provider: 'quickbooks', venue_id: VENUE, date: today, ...body } });
  const posts = () => harness.db.tables.commander_accounting_posts;

  it('restricted: floor staff and another venue cannot post', async () => {
    mapped();
    expect((await send(FLOOR)).statusCode).toBe(403);
    expect((await send(OTHER_MANAGER)).statusCode).toBe(403);
    expect(journalPosts).toBe(0);
  });

  it('restricted: an unmapped account refuses before anything is written or sent', async () => {
    mapped({ account_map: { ...FULL_MAP, cashOverShort: undefined } });
    const res = await send();
    expect(res.statusCode).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'UNMAPPED_ACCOUNTS', missing: ['Cash Over / Short'] });
    expect(posts()).toHaveLength(0);
    expect(fetch.calls).toHaveLength(0);
  });

  it('restricted: a day with no money lines is refused', async () => {
    mapped();
    const res = await send(MANAGER, { date: '2026-01-05' });
    expect(res.statusCode).toBe(422);
    expect(res.body.error.code).toBe('EMPTY_DAY');
    expect(posts()).toHaveLength(0);
  });

  it('restricted: today is refused until Close Day is recorded, and the future always', async () => {
    mapped();
    harness.db.tables.commander_day_closes = [];
    expect((await send()).body.error.code).toBe('DAY_NOT_CLOSED');
    expect((await send(MANAGER, { date: addDaysToKey(today, 1) })).body.error.code).toBe('FUTURE_DATE');
    expect(journalPosts).toBe(0);
  });

  it('restricted: not configured and not connected are refused', async () => {
    seed();
    expect((await send()).body.error.code).toBe('NOT_CONNECTED');
    setKeys(false);
    expect((await send()).statusCode).toBe(503);
  });

  it('allowed: posts the server-computed journal once and records the reference', async () => {
    mapped();
    const res = await send(MANAGER, { lines: [{ debit: 1e9, credit: 0 }], total_debits: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'posted', provider_ref: '148', line_count: 12 });
    const row = posts()[0];
    expect(row).toMatchObject({ status: 'posted', provider_ref: '148', venue_id: VENUE, provider: 'quickbooks', business_date: today, posted_by: MANAGER.id, line_count: 12 });
    const sent = JSON.parse(fetch.calls.find((c) => c.url.includes('/journalentry')).body);
    const cents = (t) => sent.Line.filter((l) => l.JournalEntryLineDetail.PostingType === t).reduce((s, l) => s + Math.round(l.Amount * 100), 0);
    expect(cents('Debit')).toBe(cents('Credit'));
    expect(cents('Debit') / 100).toBe(row.total_debits);
    // The browser's numbers were not used: 1e9 appears nowhere.
    expect(sent.Line.some((l) => l.Amount >= 1e9)).toBe(false);
    // The recorded variance for the closed day is booked.
    expect(sent.Line.some((l) => l.Description.startsWith('Cage Cash Short Variance') && l.Amount === 2.5)).toBe(true);
    expect(audit.calls.map((c) => c.action.action)).toEqual(['accounting_post']);
  });

  it('restricted: a day already posted is not posted twice', async () => {
    mapped();
    expect((await send()).statusCode).toBe(200);
    const again = await send(OWNER);
    expect(again.statusCode).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_POSTED');
    expect(journalPosts).toBe(1);
    expect(posts()).toHaveLength(1);
  });

  it('restricted: a post already in progress is not started again', async () => {
    mapped();
    harness.db.tables.commander_accounting_posts.push({ id: 'p0', venue_id: VENUE, provider: 'quickbooks', business_date: today, status: 'pending', idempotency_key: 'cc-k-000001', created_at: new Date().toISOString() });
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('POST_IN_PROGRESS');
    expect(journalPosts).toBe(0);
  });

  it('a provider rejection is recorded as failed and the day can be posted again with a new key', async () => {
    mapped();
    qboOutcome = () => ({ status: 400, json: { Fault: { Error: [{ Message: 'Invalid Reference Id' }] } } });
    const failed = await send();
    expect(failed.statusCode).toBe(502);
    expect(failed.body.error).toMatchObject({ code: 'PROVIDER_FAILED', retryable: true });
    expect(posts()[0]).toMatchObject({ status: 'failed', ambiguous: false });
    expect(posts()[0].error).toContain('Invalid Reference Id');
    qboOutcome = () => ({ json: { JournalEntry: { Id: '149' } } });
    const retry = await send();
    expect(retry.statusCode).toBe(200);
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toMatchObject({ status: 'posted', provider_ref: '149' });
    expect(posts()[1].idempotency_key).not.toBe(posts()[0].idempotency_key);
  });

  it('an uncertain failure (provider did not answer) is retried with the SAME idempotency key', async () => {
    mapped();
    qboOutcome = () => { throw new Error('socket hang up'); };
    expect((await send()).statusCode).toBe(502);
    expect(posts()[0]).toMatchObject({ status: 'failed', ambiguous: true });
    qboOutcome = () => ({ json: { JournalEntry: { Id: '150' } } });
    expect((await send()).statusCode).toBe(200);
    const keys = fetch.calls.filter((c) => c.url.includes('/journalentry')).map((c) => new URL(c.url).searchParams.get('requestid'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(posts()[1].idempotency_key).toBe(posts()[0].idempotency_key);
  });

  it('an expired access token is refreshed first and the rotated pair is stored encrypted', async () => {
    mapped({ token_expires_at: new Date(Date.now() - 1000).toISOString() });
    const res = await send();
    expect(res.statusCode).toBe(200);
    const order = fetch.calls.map((c) => (c.url.includes('tokens/bearer') ? 'refresh' : c.url.includes('/journalentry') ? 'post' : 'other'));
    expect(order).toEqual(['refresh', 'post']);
    expect(fetch.calls[1].headers.Authorization).toBe('Bearer AT-REFRESHED');
    const row = harness.db.tables.commander_accounting_connections[0];
    expect(decryptToken(row.refresh_token_enc, { venueId: VENUE, provider: 'quickbooks', kind: 'refresh' })).toBe('RT-ROTATED');
    expect(JSON.stringify(row)).not.toContain('RT-ROTATED');
  });

  it('a refused refresh records a failed attempt and asks for Connect Again', async () => {
    mapped({ token_expires_at: new Date(Date.now() - 1000).toISOString() });
    vi.stubGlobal('fetch', fetchDouble([['POST https://oauth.platform.intuit.com', () => ({ status: 400, json: { error: 'invalid_grant' } })]]));
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('RECONNECT_REQUIRED');
    expect(posts()[0]).toMatchObject({ status: 'failed' });
  });

  it('posts balanced GL 2300 jackpot drops and GL 5150 promo payouts to QuickBooks matching Close Day CSV byte-for-byte', async () => {
    const nowIso = new Date().toISOString();
    seed({
      commander_accounting_connections: [connection('quickbooks', { account_map: FULL_MAP })],
      commander_jackpot_ledger: [
        { id: 'jl-1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 45025, balance_after_cents: 145025, created_at: nowIso },
      ],
      commander_promotion_awards: [
        { id: 'aw-1', venue_id: VENUE, award_type: 'high_hand', prize_value: 200.5, status: 'paid', paid_at: nowIso, notes: '', metadata: {} },
      ],
      commander_high_hands: [
        { id: 'hh-1', venue_id: VENUE, prize_amount: 125.25, status: 'paid', updated_at: nowIso, created_at: nowIso },
      ],
    });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'posted',
      line_count: 16,
      jackpot_drops: 450.25,
      promo_payouts: 325.75,
    });
    const sent = JSON.parse(fetch.calls.find((c) => c.url.includes('/journalentry')).body);
    const cents = (t) => sent.Line
      .filter((l) => l.JournalEntryLineDetail.PostingType === t)
      .reduce((s, l) => s + Math.round(l.Amount * 100), 0);
    expect(cents('Debit')).toBe(cents('Credit'));
    const dropCredit = sent.Line.find((l) => l.JournalEntryLineDetail.AccountRef.value === FULL_MAP.promoFundLiability.id);
    const payoutDebit = sent.Line.find((l) => l.JournalEntryLineDetail.AccountRef.value === FULL_MAP.promoPayoutExpense.id);
    expect(dropCredit).toMatchObject({ Amount: 450.25, JournalEntryLineDetail: { PostingType: 'Credit' } });
    expect(payoutDebit).toMatchObject({ Amount: 325.75, JournalEntryLineDetail: { PostingType: 'Debit' } });

    // Match Close Day CSV line-by-line to the exact cent
    const closeDaySummary = buildCloseDayAccountingSummary({
      todayKey: today,
      venueName: 'Club Twelve',
      dayStats: { time_revenue: 48, membership_revenue: 120, tournament_revenue: 40, comps_awarded: 26 },
      cageStats: { total_buy_ins: 1068.25, buy_ins_only: 900.25, total_cash_outs: 650.1 },
      promotionsTieOut: { jackpot_drops_total: 450.25, total_promo_payouts: 325.75 },
      hasActualCash: true,
      cashVariance: -2.5,
    });
    const csvLines = buildQuickBooksJournalCsv(closeDaySummary, { date: today, venueName: 'Club Twelve' }).split('\n').slice(1);
    expect(csvLines).toHaveLength(sent.Line.length);
    for (let i = 0; i < sent.Line.length; i += 1) {
      const cols = csvLines[i].split(',');
      const csvDebit = cols[3] ? Math.round(Number(cols[3]) * 100) : 0;
      const csvCredit = cols[4] ? Math.round(Number(cols[4]) * 100) : 0;
      const sentCents = Math.round(sent.Line[i].Amount * 100);
      if (sent.Line[i].JournalEntryLineDetail.PostingType === 'Debit') {
        expect(csvDebit).toBe(sentCents);
        expect(csvCredit).toBe(0);
      } else {
        expect(csvCredit).toBe(sentCents);
        expect(csvDebit).toBe(0);
      }
      expect(cols[5]).toBe(sent.Line[i].Description);
    }
  });

  it('posts balanced GL 2300 and GL 5150 to Xero matching Close Day Xero CSV byte-for-byte', async () => {
    const nowIso = new Date().toISOString();
    const xeroFetch = fetchDouble([
      ['POST https://api.xero.com/api.xro/2.0/ManualJournals', () => ({ json: { ManualJournals: [{ ManualJournalID: 'xero-mj-901' }] } })],
    ]);
    vi.stubGlobal('fetch', xeroFetch);
    seed({
      commander_accounting_connections: [connection('xero', { account_map: FULL_MAP })],
      commander_jackpot_ledger: [
        { id: 'jl-x1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 31050, balance_after_cents: 31050, created_at: nowIso },
      ],
      commander_high_hands: [
        { id: 'hh-x1', venue_id: VENUE, prize_amount: 175.0, status: 'paid', updated_at: nowIso, created_at: nowIso },
      ],
    });
    const res = await send(MANAGER, { provider: 'xero' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      provider: 'xero',
      provider_ref: 'xero-mj-901',
      status: 'posted',
      line_count: 16,
      jackpot_drops: 310.5,
      promo_payouts: 175,
    });
    const sentBody = JSON.parse(xeroFetch.calls.find((c) => c.url.includes('/ManualJournals')).body);
    const xeroLines = sentBody.ManualJournals[0].JournalLines;
    const netCents = xeroLines.reduce((s, l) => s + Math.round(l.LineAmount * 100), 0);
    expect(netCents).toBe(0);
    expect(xeroLines.find((l) => l.AccountCode === '2300')).toMatchObject({ LineAmount: -310.5 });
    expect(xeroLines.find((l) => l.AccountCode === '5150')).toMatchObject({ LineAmount: 175 });

    const closeDaySummary = buildCloseDayAccountingSummary({
      todayKey: today,
      venueName: 'Club Twelve',
      dayStats: { time_revenue: 48, membership_revenue: 120, tournament_revenue: 40, comps_awarded: 26 },
      cageStats: { total_buy_ins: 1068.25, buy_ins_only: 900.25, total_cash_outs: 650.1 },
      promotionsTieOut: { jackpot_drops_total: 310.5, total_promo_payouts: 175 },
      hasActualCash: true,
      cashVariance: -2.5,
    });
    const xeroCsvRows = buildXeroJournalCsv(closeDaySummary, { date: today, venueName: 'Club Twelve' }).split('\n').slice(1);
    expect(xeroCsvRows).toHaveLength(xeroLines.length);
    for (let i = 0; i < xeroLines.length; i += 1) {
      const cols = xeroCsvRows[i].split(',');
      expect(cols[2]).toBe(xeroLines[i].Description);
      expect(cols[3]).toBe(xeroLines[i].AccountCode);
      expect(Math.round(Number(cols[5]) * 100)).toBe(Math.round(xeroLines[i].LineAmount * 100));
    }
  });

  it('refuses with 422 UNMAPPED_ACCOUNTS when GL 2300 or GL 5150 is unmapped on a day with promo activity', async () => {
    const nowIso = new Date().toISOString();
    const withoutPromoAccounts = { ...FULL_MAP };
    delete withoutPromoAccounts.promoFundLiability;
    delete withoutPromoAccounts.promoPayoutExpense;
    seed({
      commander_accounting_connections: [connection('quickbooks', { account_map: withoutPromoAccounts })],
      commander_jackpot_ledger: [
        { id: 'jl-u1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 10000, balance_after_cents: 10000, created_at: nowIso },
      ],
      commander_high_hands: [
        { id: 'hh-u1', venue_id: VENUE, prize_amount: 50, status: 'paid', updated_at: nowIso, created_at: nowIso },
      ],
    });
    const res = await send();
    expect(res.statusCode).toBe(422);
    expect(res.body.error.code).toBe('UNMAPPED_ACCOUNTS');
    expect(res.body.error.missing).toEqual(
      expect.arrayContaining(['Promotional Jackpot Fund Liability', 'Promotions & Jackpot Payouts'])
    );
    expect(journalPosts).toBe(0);
  });
});

describe('POST /api/accounting/disconnect', () => {
  beforeEach(() => { seed({ commander_accounting_connections: [connection('quickbooks', { account_map: FULL_MAP })] }); });

  it('restricted: a manager cannot disconnect', async () => {
    const res = await call(disconnect, { method: 'POST', headers: await asStaff(MANAGER), body: { provider: 'quickbooks', venue_id: VENUE } });
    expect(res.statusCode).toBe(403);
    expect(harness.db.tables.commander_accounting_connections[0].access_token_enc).toBeTruthy();
  });

  it('allowed: the owner revokes, clears both tokens, keeps the map and the history', async () => {
    const res = await call(disconnect, { method: 'POST', headers: await asStaff(OWNER), body: { provider: 'quickbooks', venue_id: VENUE } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ provider: 'quickbooks', connected: false, revoked: true });
    const row = harness.db.tables.commander_accounting_connections[0];
    expect(row).toMatchObject({ access_token_enc: null, refresh_token_enc: null, token_expires_at: null, account_map: FULL_MAP });
    expect(row.disconnected_at).toBeTruthy();
    expect(JSON.parse(fetch.calls[0].body)).toEqual({ token: 'RT-LIVE' });
    expect(audit.calls.map((c) => c.action.action)).toEqual(['accounting_disconnect']);
  });

  it('a provider that does not answer the revoke does not keep the tokens here', async () => {
    vi.stubGlobal('fetch', fetchDouble([['POST https://developer.api.intuit.com', () => { throw new Error('down'); }]]));
    const res = await call(disconnect, { method: 'POST', headers: await asStaff(OWNER), body: { provider: 'quickbooks', venue_id: VENUE } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.revoked).toBe(false);
    expect(harness.db.tables.commander_accounting_connections[0].access_token_enc).toBeNull();
  });
});
