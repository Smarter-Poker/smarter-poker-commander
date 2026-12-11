import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness } from './helpers/w2cHarness';
import leads from '../../pages/api/admin/leads';
import pilots from '../../pages/api/admin/pilots';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/commander/adminAuth', () => ({
  resolveAdminScope: async () => ({ ok: true, isSuperAdmin: true }),
  isPlatformSuperAdmin: () => true,
}));

describe('platform admin aggregate reads', () => {
  beforeEach(() => {
    harness.reset({
      commander_onboarding_leads: [{ id: 'lead', status: 'signed' }],
      commander_leads: [],
      commander_pilot_venues: [{ id: 'pilot', venue_id: 1 }],
      commander_games: [],
      commander_tables: [{ venue_id: 1 }],
    });
  });

  it('keeps reachable leads but withholds aggregate totals when either source fails', async () => {
    harness.db.failTables.commander_leads = true;
    const partial = await call(leads);
    expect(partial.body.data).toMatchObject({ partial: true, stats: null, total: null, leads: [{ id: 'lead' }] });
    harness.db.failTables.commander_onboarding_leads = true;
    const failed = await call(leads);
    expect(failed.statusCode).toBe(500);
    expect(failed.body.success).toBe(false);
  });

  it('returns complete global counts even when the selected status has no records', async () => {
    const result = await call(leads, { query: { status: 'new' } });
    expect(result.body.data).toEqual({ partial: false, stats: { signed: 1 }, total: 1, leads: [] });
  });

  it('distinguishes unmeasured telemetry from a confirmed zero for each pilot', async () => {
    let result = await call(pilots);
    expect(result.body.pilots[0]).toMatchObject({ live_active_games: 0, live_tables_count: 1 });
    harness.db.failTables.commander_games = true;
    result = await call(pilots);
    expect(result.body.pilots[0]).toMatchObject({ live_active_games: null, live_tables_count: 1 });
    harness.db.failTables.commander_tables = true;
    result = await call(pilots);
    expect(result.body.pilots[0]).toMatchObject({ live_active_games: null, live_tables_count: null });
  });
});
