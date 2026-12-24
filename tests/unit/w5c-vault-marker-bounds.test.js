/**
 * Security wave 5 (2026-12-09), POST /api/cashier/vault-markers: a marker
 * request had no upper bound on its amount or on the credit limit it carried,
 * drop counts accepted any size, and the room's marker ledger was cut to its
 * newest 500 entries, so issuing the 501st marker silently erased the oldest
 * one whether it was paid or not.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: W5C_VAULT=<path to the origin/main copy> npx vitest run <this file>
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), logAudit: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: vault } = await import(process.env.W5C_VAULT || '../../pages/api/cashier/vault-markers.js');

const CASHIER = staffRow('cashier-1', 12, 'cashier', { pin: '1111' });
const MANAGER = staffRow('manager-1', 12, 'manager', { pin: '7392' });

const marker = (i, open) => ({
  id: `m-${i}`, marker_number: `MRK-${i}`, venue_id: 12, player_name: `Player ${i}`,
  amount_usd: 100, repaid_usd: open ? 0 : 100, remaining_usd: open ? 100 : 0,
  status: open ? 'active' : 'paid', issued_at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), repayments: [],
});

function seed(existingMarkers = []) {
  harness.reset({
    commander_staff: [CASHIER, MANAGER],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: { player_markers: existingMarkers } } }],
  });
  installPinLimiter(harness.db);
}
beforeEach(() => seed());

const post = async (body) => call(vault, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: 12, idempotency_key: randomUUID(), ...body } });
const markers = () => harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.player_markers || [];
const drops = () => harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.drop_reconciliations || [];

describe('issue_marker bounds', () => {
  it('restricted: a marker above the per-marker maximum is refused, even with a manager PIN', async () => {
    const res = await post({ action: 'issue_marker', player_name: 'Big Spender', member_limit_usd: 40000000, requested_amount_usd: 25000000, manager_pin: '7392' });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('MARKER_AMOUNT_TOO_LARGE');
    expect(markers()).toHaveLength(0);
  });

  it('restricted: a credit limit beyond the room maximum, or not a number, is refused', async () => {
    const huge = await post({ action: 'issue_marker', player_name: 'Big Spender', member_limit_usd: 1e15, requested_amount_usd: 100 });
    expect(huge.statusCode).toBe(400);
    expect(huge.body.code).toBe('AMOUNT_OUT_OF_RANGE');
    const junk = await post({ action: 'issue_marker', player_name: 'Big Spender', member_limit_usd: 'lots', requested_amount_usd: 100 });
    expect(junk.statusCode).toBe(400);
    expect(markers()).toHaveLength(0);
  });

  it('restricted: at the open-marker limit a new marker is refused and no open marker is erased', async () => {
    const full = Array.from({ length: 500 }, (_, i) => marker(i, true));
    seed(full);
    const res = await post({ action: 'issue_marker', player_name: 'One More', member_limit_usd: 1000, requested_amount_usd: 100 });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('OPEN_MARKER_LIMIT');
    expect(markers()).toHaveLength(500);
    expect(markers().some((m) => m.id === 'm-0')).toBe(true);
  });

  it('legitimate: with a full ledger of mostly settled markers, the oldest SETTLED one makes room and every open one stays', async () => {
    // index 0 (oldest) is open, 1..499 settled; the list is stored newest first.
    const ledger = Array.from({ length: 500 }, (_, i) => marker(i, i === 0)).reverse();
    seed(ledger);
    const res = await post({ action: 'issue_marker', player_name: 'New Marker', member_limit_usd: 1000, requested_amount_usd: 100 });
    expect(res.statusCode).toBeLessThan(300);
    expect(markers()).toHaveLength(500);
    expect(markers().some((m) => m.id === 'm-0')).toBe(true);
    expect(markers().some((m) => m.id === 'm-1')).toBe(false);
    expect(markers()[0].player_name).toBe('New Marker');
  });

  it('legitimate: an ordinary marker within the limit is issued', async () => {
    const res = await post({ action: 'issue_marker', player_name: 'Regular', member_limit_usd: 5000, requested_amount_usd: 500 });
    expect(res.statusCode).toBeLessThan(300);
    expect(markers()).toHaveLength(1);
  });
});

describe('reconcile_drop bounds', () => {
  it('restricted: a drop count beyond the room maximum, or a non-numeric fill, is refused', async () => {
    const huge = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1e12, counted_drop_usd: 1e12 });
    expect(huge.statusCode).toBe(400);
    const junk = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 1000, fills_usd: 'abc' });
    expect(junk.statusCode).toBe(400);
    expect(drops()).toHaveLength(0);
  });

  it('legitimate: an ordinary count inside tolerance is recorded', async () => {
    const res = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 995, fills_usd: 200, credits_usd: 100 });
    expect(res.statusCode).toBeLessThan(300);
    expect(drops()).toHaveLength(1);
  });
});
