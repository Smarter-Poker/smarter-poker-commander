/**
 * Route audit 2026-12-10 (CMD-C), the cage values kept in
 * commander_venue_settings.desk_customization.
 *
 * 1. /api/cashier/fills: the manager who co-signs a fill of 1,000 or more
 *    could be the person who requested it. The co-signer must now be someone
 *    else (by staff id; by name for tickets written before the id was kept).
 * 2. /api/cashier/fills, /api/cashier/vault-markers and
 *    /api/promotions/jackpot-ledger each read the whole value, changed their
 *    part and upserted it back, so two saves at once lost one of them (a fill
 *    ticket, a marker, a pool entry). The write now only applies to the value
 *    that was read; the request that lost the race gets 409 and writes nothing.
 * Real handlers, real auth.js, in-memory database.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { raceOnRead } from './helpers/cmdcHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  toCents: (n) => Math.round(Number(n) * 100),
  fromCents: (n) => Number(n) / 100,
  toVenueIdInt: (v) => Number(v),
  toUuidOrNull: (v) => v || null,
}));

const { default: fills } = await import('../../pages/api/cashier/fills.js');
const { default: vault } = await import('../../pages/api/cashier/vault-markers.js');
const { default: jackpot } = await import('../../pages/api/promotions/jackpot-ledger.js');

const CASHIER = staffRow('cashier-a', 12, 'cashier', { display_name: 'Casey Cashier', pin: '1111' });
const MANAGER_A = staffRow('mgr-a', 12, 'manager', { display_name: 'Morgan Manager', pin: '2222' });
const MANAGER_B = staffRow('mgr-b', 12, 'manager', { display_name: 'Blake Boss', pin: '3333' });

const ticket = (extra = {}) => ({
  id: 'fill-1', ticket_number: 'FILL-AAAA', venue_id: 12, ticket_type: 'table_fill', table_number: 4,
  amount: 5000, status: 'in_transit', requires_co_sign: true, co_sign_verified: false,
  requested_by: 'Morgan Manager', requested_by_id: 'mgr-a', created_at: '2026-12-10T18:00:00Z', history: [], ...extra,
});

function seed(tcConfig = {}) {
  const db = resetWithExtras({
    commander_staff: [CASHIER, MANAGER_A, MANAGER_B],
    commander_venue_settings: [{
      venue_id: 12, updated_at: '2026-12-10T18:00:00.000Z',
      desk_customization: { theme: 'cobalt', tc_config: { chip_fills: [ticket()], ...tcConfig } },
    }],
    commander_audit_logs: [],
    commander_activity_log: [],
  });
  db.uniqueKeys = { commander_venue_settings: ['venue_id'] };
  installPinLimiter(db);
  installDeskPatch(db);
  return db;
}

beforeEach(() => { seed(); });

const desk = () => harness.db.tables.commander_venue_settings[0].desk_customization;
const sign = async (sessionRow, pin) => call(fills, {
  method: 'POST', headers: await staffHeader(sessionRow),
  body: { venue_id: 12, action: 'advance', ticket_id: 'fill-1', next_status: 'verified_signed', co_sign_pin: pin },
});

describe('a chip fill of 1,000 or more is co-signed by someone other than its requester', () => {
  it('restricted: the manager who requested the ticket cannot co-sign it with their own PIN', async () => {
    const res = await sign(MANAGER_A, '2222');
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CO_SIGNER_IS_REQUESTER');
    expect(desk().tc_config.chip_fills[0].status).toBe('in_transit');
  });

  it('restricted: nor from another session (the PIN is still the requester\'s)', async () => {
    const res = await sign(CASHIER, '2222');
    expect(res.statusCode).toBe(403);
    expect(desk().tc_config.chip_fills[0].status).toBe('in_transit');
  });

  it('restricted: a ticket written before the requester id was kept is compared by name', async () => {
    seed({ chip_fills: [ticket({ requested_by_id: undefined })] });
    const res = await sign(CASHIER, '2222');
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CO_SIGNER_IS_REQUESTER');
  });

  it('allowed: a different manager co-signs', async () => {
    const res = await sign(CASHIER, '3333');
    expect(res.statusCode).toBe(200);
    const saved = desk().tc_config.chip_fills[0];
    expect(saved.status).toBe('verified_signed');
    expect(saved.co_sign_actor).toBe('Blake Boss');
  });

  it('allowed: a new ticket records who requested it', async () => {
    const res = await call(fills, {
      method: 'POST', headers: await staffHeader(CASHIER),
      body: { venue_id: 12, ticket_type: 'table_fill', table_number: 7, amount: 1500 },
    });
    expect(res.statusCode).toBe(200);
    expect(desk().tc_config.chip_fills[0].requested_by_id).toBe('cashier-a');
  });
});

// Another request saves between this request's read and its write.
function otherSaveLands(change) {
  return raceOnRead(harness.db, 'commander_venue_settings', (rows) => {
    const row = rows[0];
    const next = JSON.parse(JSON.stringify(row.desk_customization));
    change(next.tc_config);
    row.desk_customization = next;
    row.updated_at = '2026-12-10T18:00:05.000Z';
  });
}

describe('two cage saves at the same moment cannot erase one another', () => {
  it('restricted: a fill ticket saved over a stale copy is refused and the other save survives', async () => {
    otherSaveLands((tc) => { tc.chip_fills = [ticket({ id: 'fill-2', ticket_number: 'FILL-BBBB' }), ...tc.chip_fills]; });
    const res = await call(fills, {
      method: 'POST', headers: await staffHeader(CASHIER),
      body: { venue_id: 12, ticket_type: 'table_fill', table_number: 7, amount: 300 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DESK_CHANGED');
    const ids = desk().tc_config.chip_fills.map((t) => t.id);
    expect(ids).toEqual(['fill-2', 'fill-1']);
  });

  it('restricted: a marker issued over a stale copy is refused and the repayment saved in between survives', async () => {
    seed({ player_markers: [{ id: 'm-1', player_name: 'Pat Player', amount_usd: 500, repaid_usd: 0, remaining_usd: 500, status: 'active', repayments: [] }] });
    otherSaveLands((tc) => { tc.player_markers[0] = { ...tc.player_markers[0], repaid_usd: 500, remaining_usd: 0, status: 'paid' }; });
    const res = await call(vault, {
      method: 'POST', headers: await staffHeader(CASHIER),
      body: { venue_id: 12, idempotency_key: randomUUID(), action: 'issue_marker', player_name: 'Quinn Player', member_limit_usd: 1000, requested_amount_usd: 200 },
    });
    expect(res.statusCode).toBe(409);
    const markers = desk().tc_config.player_markers;
    expect(markers).toHaveLength(1);
    expect(markers[0].status).toBe('paid');
  });

  it('atomic RPC: a jackpot pool entry interleaved with another ledger entry preserves both under advisory lock', async () => {
    seed({ jackpot_pools: { primary_bbj: 1000, entries: [] } });
    harness.db.tables.commander_jackpot_ledger = [
      { id: 'jl-init', venue_id: 12, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 100000, balance_after_cents: 100000, created_by: 'Mgr', created_at: '2026-12-10T18:00:00.000Z' },
    ];
    // Another request commits a $600 payout to commander_jackpot_ledger right after we read settings
    raceOnRead(harness.db, 'commander_venue_settings', () => {
      harness.db.tables.commander_jackpot_ledger.push({
        id: 'jl-interleaved', venue_id: 12, pool_key: 'primary_bbj', entry_type: 'payout',
        amount_cents: 60000, balance_after_cents: 40000, created_by: 'Mgr B', created_at: '2026-12-10T18:00:05.000Z',
      });
    });
    const res = await call(jackpot, {
      method: 'POST', headers: await staffHeader(MANAGER_A),
      body: { venue_id: 12, pool: 'primary_bbj', entry_type: 'drop', amount: 50 },
    });
    expect(res.statusCode).toBe(200);
    // Atomic RPC computes from latest committed SQL balance ($400) + $50 = $450, never overwriting with stale $1050
    expect(res.body.data.pools.primary_bbj).toBe(450);
    expect(desk().tc_config.jackpot_pools.primary_bbj).toBe(450);
  });

  it('allowed: with no other save in between, each of the three is recorded', async () => {
    seed({ jackpot_pools: { primary_bbj: 1000, entries: [] }, player_markers: [] });
    harness.db.tables.commander_jackpot_ledger = [
      { id: 'jl-base', venue_id: 12, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 100000, balance_after_cents: 100000, created_by: 'Mgr', created_at: '2026-12-10T18:00:00.000Z' },
    ];
    const f = await call(fills, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: 12, ticket_type: 'table_fill', table_number: 7, amount: 300 } });
    expect(f.statusCode).toBe(200);
    const m = await call(vault, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: 12, idempotency_key: randomUUID(), action: 'issue_marker', player_name: 'Quinn Player', member_limit_usd: 1000, requested_amount_usd: 200 } });
    expect(m.statusCode).toBe(200);
    const j = await call(jackpot, { method: 'POST', headers: await staffHeader(MANAGER_A), body: { venue_id: 12, pool: 'primary_bbj', entry_type: 'drop', amount: 50 } });
    expect(j.statusCode).toBe(200);
    const tc = desk().tc_config;
    expect(tc.chip_fills).toHaveLength(2);
    expect(tc.player_markers).toHaveLength(1);
    expect(tc.jackpot_pools.primary_bbj).toBe(1050);
    // Everything else in the value is kept.
    expect(desk().theme).toBe('cobalt');
  });

  it('allowed: a room with no settings row yet gets one', async () => {
    harness.db.tables.commander_venue_settings = [];
    const res = await call(fills, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: 12, ticket_type: 'table_fill', table_number: 7, amount: 300 } });
    expect(res.statusCode).toBe(200);
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.chip_fills).toHaveLength(1);
  });
});
