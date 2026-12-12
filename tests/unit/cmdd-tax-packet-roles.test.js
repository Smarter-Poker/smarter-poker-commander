/**
 * Route audit 2026-12-10 (CMD-D), GET /api/reports/tax-packet: the W-2G and
 * annual win/loss packet (each reportable winner by name with gross, net and
 * withholding amounts) answered any staff session of the room, so a dealer,
 * brush or security session could read it by asking the route. It now answers
 * the roles the W-2G route beside it (/api/tax/w2g) requires: owner, manager,
 * admin, dual rate, floor and cashier. Both screens that read it (Reports,
 * Tax Compliance; TD Payouts) run on those roles.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDD_TAX=<path to the copy of the route before this change>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetWithExtras } from './helpers/cmdbHarness';

const { default: taxPacket } = await import(process.env.CMDD_TAX || '../../pages/api/reports/tax-packet.js');

const DEALER = staffRow('dealer-a', 12, 'dealer');
const BRUSH = staffRow('brush-a', 12, 'brush');
const SECURITY = staffRow('sec-a', 12, 'security');
const CASHIER = staffRow('cashier-a', 12, 'cashier');
const FLOOR = staffRow('floor-a', 12, 'floor');
const DUAL = staffRow('dual-a', 12, 'dualrate');
const MANAGER = staffRow('mgr-a', 12, 'manager');
const GM = staffRow('gm-a', 12, 'gm');
const OWNER = staffRow('own-a', 12, 'owner');
const OTHER_ROOM = staffRow('mgr-b', 99, 'manager');

beforeEach(() => {
  resetWithExtras({
    commander_staff: [DEALER, BRUSH, SECURITY, CASHIER, FLOOR, DUAL, MANAGER, GM, OWNER, OTHER_ROOM],
    poker_venues: [{ id: 12, name: 'Test Room', address: '1 Main St', city: 'Chicago', state: 'IL', zip: '60601', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tournaments: [{ id: 't-1', venue_id: 12, name: 'Main Event', buyin_amount: 500, buyin_fee: 50, status: 'completed', scheduled_start: '2026-06-01T18:00:00Z' }],
    commander_tax_events: [{ id: 'tx-1', venue_id: 12, player_id: 'p-1', tournament_id: 't-1', entry_id: 'e-1', event_type: 'tournament_win', event_date: '2026-06-02', gross_amount: 25000, buy_in: 550, net_amount: 24450, withholding_required: false, withholding_amount: 0, w2g_generated: false, player_name: 'Winner Wendy Private', created_at: '2026-06-02T05:00:00Z' }],
    commander_tournament_entries: [{ id: 'e-1', tournament_id: 't-1', player_id: 'p-1', player_name: 'Winner Wendy Private', status: 'finished', payout_amount: 25000, total_invested: 550, finish_position: 1 }],
    profiles: [{ id: 'p-1', display_name: 'Winner Wendy Private', full_name: 'Winner Wendy Private' }],
  });
});

const read = async (row, query = {}) => call(taxPacket, { method: 'GET', query: { year: '2026', ...query }, headers: await staffHeader(row) });

describe('GET /api/reports/tax-packet', () => {
  // Unified Export RBAC (R5): tax_packet uses COMPLIANCE_EXPORT_ROLES (owner/manager/gm/admin).
  for (const [label, row] of [
    ['dealer', DEALER],
    ['brush', BRUSH],
    ['security', SECURITY],
    ['cashier', CASHIER],
    ['floor', FLOOR],
    ['dual rate', DUAL],
  ]) {
    it(`restricted: a ${label} session is refused and is sent no tax record`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('EXPORT_FORBIDDEN');
      expect(JSON.stringify(res.body)).not.toContain('Winner Wendy');
    });
  }

  it('restricted: the per-tournament CSV the TD Payouts screen downloads is refused for a dealer too', async () => {
    const res = await read(DEALER, { tournamentId: 't-1', format: 'csv' });
    expect(res.statusCode).toBe(403);
  });

  for (const [label, row] of [['manager', MANAGER], ['gm', GM], ['owner', OWNER]]) {
    it(`allowed: a ${label} session reads the tax packet`, async () => {
      const res = await read(row);
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    });
  }

  it('unchanged: another room is refused', async () => {
    const res = await read(OTHER_ROOM, { venue_id: '12' });
    expect(res.statusCode).toBe(403);
  });
});
