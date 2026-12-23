/**
 * Wave 2 (2026-12-08): the cage decided whether a manager must sign from
 * numbers the request supplied. A cashier could send a huge drop tolerance, or
 * a huge marker sign-off threshold, and no manager PIN was asked for.
 * Real handler, real auth.js, in-memory database.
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

const { default: vault } = await import(process.env.W2C_VAULT || '../../pages/api/cashier/vault-markers.js');

const CASHIER = staffRow('cashier-1', 12, 'cashier', { pin: '1111' });
const MANAGER = staffRow('manager-1', 12, 'manager', { pin: '7392' });

function seed(thresholds) {
  harness.reset({
    commander_staff: [CASHIER, MANAGER],
    commander_venue_settings: [{ venue_id: 12, desk_customization: { tc_config: thresholds ? { dual_approval_thresholds: thresholds } : {} } }],
  });
  installPinLimiter(harness.db);
}
beforeEach(() => seed(null));

const post = async (body) => call(vault, { method: 'POST', headers: await staffHeader(CASHIER), body: { venue_id: 12, idempotency_key: randomUUID(), ...body } });
const stored = () => harness.db.tables.commander_venue_settings[0].desk_customization.tc_config;
const drops = () => stored().drop_reconciliations || [];
const markers = () => stored().player_markers || [];

describe('drop reconciliation', () => {
  it('restricted: a request cannot widen the tolerance to skip the manager sign-off', async () => {
    const res = await post({ action: 'reconcile_drop', expected_table_drop_usd: 5000, counted_drop_usd: 1000, tolerance_usd: 1000000 });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('MANAGER_PIN_REQUIRED');
    expect(drops()).toEqual([]);
  });

  it('restricted: the ceiling is the room\'s configured tolerance, not the platform default', async () => {
    seed({ variance_tolerance_usd: 10 });
    const res = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 980, tolerance_usd: 25 });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('MANAGER_PIN_REQUIRED');
  });

  it('legitimate: a count inside the room tolerance is recorded with no PIN, and a stricter request is honoured', async () => {
    const ok = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 990 });
    expect(ok.statusCode).toBeLessThan(300);
    expect(drops()).toHaveLength(1);
    const strict = await post({ action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 990, tolerance_usd: 5 });
    expect(strict.statusCode).toBe(403);
  });

  it('legitimate: a shortage is recorded once a manager signs it', async () => {
    const res = await post({ action: 'reconcile_drop', expected_table_drop_usd: 5000, counted_drop_usd: 1000, tolerance_usd: 1000000, manager_pin: MANAGER.pin });
    expect(res.statusCode).toBeLessThan(300);
    expect(drops()).toHaveLength(1);
  });
});

describe('marker issuance', () => {
  const marker = { action: 'issue_marker', player_name: 'Pat Player', member_limit_usd: 50000, requested_amount_usd: 20000 };

  it('restricted: a request cannot raise the sign-off threshold above the platform value', async () => {
    const res = await post({ ...marker, dual_signoff_threshold_usd: 1000000 });
    expect(res.statusCode).toBe(403);
    expect(markers()).toEqual([]);
  });

  it('legitimate: a small marker needs no PIN and a large one is issued with a manager PIN', async () => {
    const small = await post({ ...marker, requested_amount_usd: 500 });
    expect(small.statusCode).toBeLessThan(300);
    const large = await post({ ...marker, dual_signoff_threshold_usd: 1000000, manager_pin: MANAGER.pin });
    expect(large.statusCode).toBeLessThan(300);
    expect(markers()).toHaveLength(2);
  });
});
