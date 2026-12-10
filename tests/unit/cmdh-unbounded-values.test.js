/**
 * Route audit 2026-12-10 (CMD-H): values a caller sends that were stored or
 * acted on with no bound.
 *  - POST /api/create-subscription (no sign-in): `clubInfo.tables` drove a loop
 *    that built and inserted one table row per number given. The Register
 *    page offers 1 to 200.
 *  - POST /api/cashier: chip_count, notes and the player name were unbounded
 *    on every cage ledger row; PATCH void_reason too.
 *  - POST/PUT /api/comps/rates: comp value and multipliers took any number,
 *    negative multipliers included.
 * Pre-fix run: CMDH_PRE=<copy of the tree before this lane>.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdh, routePath } from './helpers/cmdhHarness';
import { signPhoneProof } from '../../src/lib/commander/phoneProof';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

const { default: createSubscription } = await import(routePath('pages/api/create-subscription.js'));
const { default: cashier } = await import(routePath('pages/api/cashier.js'));
const { default: compRates } = await import(routePath('pages/api/comps/rates.js'));

const CASHIER = staffRow('cash-a', 12, 'cashier');
const MANAGER = staffRow('mgr-a', 12, 'manager');

beforeEach(() => {
  const db = resetCmdh({
    commander_staff: [CASHIER, MANAGER],
    poker_venues: [{ id: 12, name: 'Room 12', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_cash_transactions: [],
    commander_comp_rates: [{ id: 'rate-1', venue_id: 12, name: 'Hourly', rate_type: 'hourly', comp_value: 1, is_active: true, is_default: true }],
    commander_subscriptions: [],
    commander_tables: [],
    profiles: [],
  });
  db.rpcHandlers.fn_a_banned_network_cannot_create_an_account = () => ({ data: {}, error: null });
});

describe('POST /api/create-subscription bounds the table count', () => {
  const register = (tables) => call(createSubscription, {
    method: 'POST',
    headers: { 'x-real-ip': '198.51.100.7' },
    body: {
      selectedTier: 'club',
      existingAccount: false,
      clubInfo: { name: 'Bound Test Room', address: '9 Test St', city: 'Reno', state: 'NV', tables, gamesOffered: ['nlhe'] },
      ownerInfo: { name: 'Owner', email: 'owner@bounds.example', phone: '5555550100', password: 'Pw-long-enough-1', phone_proof: signPhoneProof('5555550100') },
    },
  });
  it('restricted: 5,000 tables is refused before any account, room or table is made', async () => {
    const res = await register('5000');
    expect(res.statusCode).toBe(400);
    expect(harness.db.authAdmin.created).toHaveLength(0);
    expect(harness.db.tables.commander_tables).toHaveLength(0);
  });
  it('restricted: a 10,000-character club name is refused', async () => {
    const res = await call(createSubscription, {
      method: 'POST', headers: { 'x-real-ip': '198.51.100.8' },
      body: { selectedTier: 'club', clubInfo: { name: 'x'.repeat(10000), tables: '4' }, ownerInfo: { name: 'Owner', email: 'o2@bounds.example', password: 'Pw-long-enough-1' } },
    });
    expect(res.statusCode).toBe(400);
    expect(harness.db.authAdmin.created).toHaveLength(0);
  });
  it('allowed: 12 tables registers and provisions 12 tables', async () => {
    const res = await register('12');
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_tables).toHaveLength(12);
  });
});

describe('POST /api/cashier bounds what a ledger row holds', () => {
  const post = async (extra, key) => call(cashier, {
    method: 'POST',
    headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': key },
    body: { venue_id: 12, player_name: 'Pat', type: 'buy_in', amount: 100, payment_method: 'cash', ...extra },
  });
  it('restricted: a chip count of 1e12 is refused', async () => {
    const res = await post({ chip_count: 1e12 }, 'cmdh-chip-count-1');
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
  });
  it('restricted: 20,000 characters of notes is refused', async () => {
    const res = await post({ notes: 'n'.repeat(20000) }, 'cmdh-notes-0001');
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(0);
  });
  it('allowed: an ordinary buy-in is recorded', async () => {
    const res = await post({ chip_count: 100, notes: 'Seat 4' }, 'cmdh-ordinary-01');
    expect(res.statusCode).toBe(201);
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
    expect(harness.db.tables.commander_cash_transactions[0].chip_count).toBe(100);
  });
});

describe('/api/comps/rates bounds a rate', () => {
  const send = async (method, body) => call(compRates, { method, headers: await staffHeader(MANAGER), body });
  it('restricted: a negative multiplier is refused on create', async () => {
    const res = await send('POST', { name: 'Neg', comp_value: 2, vip_multiplier: -5 });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_comp_rates).toHaveLength(1);
  });
  it('restricted: a comp value of 1e9 is refused on update', async () => {
    const res = await send('PUT', { id: 'rate-1', comp_value: 1e9 });
    expect(res.statusCode).toBe(400);
    expect(harness.db.tables.commander_comp_rates[0].comp_value).toBe(1);
  });
  it('allowed: an ordinary rate is created', async () => {
    const res = await send('POST', { name: 'Weekend', comp_value: 2, weekend_multiplier: 1.5 });
    expect(res.statusCode).toBe(201);
  });
});
