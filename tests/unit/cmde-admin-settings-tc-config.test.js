/**
 * Route audit 2026-12-10 (CMD-E), PATCH /api/admin/venues/[id]/settings: the
 * route merged the request's desk_customization.tc_config and .tax_payer over
 * the stored ones, and saved a non-object desk_customization as sent.
 * tc_config holds the vault state, chip fills, player markers, the kiosk exit
 * PIN and the dual custody thresholds, each written elsewhere with its own
 * checks, so one manager request could rewrite or erase all of it. The route
 * now keeps the stored tc_config and tax_payer, as PUT /api/settings does.
 * Real handler, real auth.js, in-memory database.
 * Pre-fix run: CMDE_PRE=<copy of the tree before this lane>
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null), AuditActions: {} }));
import { resetCmde, routePath, bearer } from './helpers/cmdeHarness';

const { default: adminSettings } = await import(routePath('pages/api/admin/venues/[id]/settings.js'));

const MANAGER = staffRow('mgr-a', 12, 'manager');
const OTHER_ROOM = staffRow('mgr-b', 99, 'manager');
const STORED_TC = { vault: { balance: 52000 }, chip_fills: [{ id: 'f-1', amount: 3000 }], kiosk_exit_pin: '4821', dual_custody_threshold: 1000 };
const STORED_TAX = { ein: '12-3456789', name: 'Test Room LLC' };
let db;

beforeEach(() => {
  db = resetCmde({
    commander_staff: [MANAGER, OTHER_ROOM],
    commander_venue_settings: [{ venue_id: 12, max_waitlist_size: 50, desk_customization: { accent: '#112233', tc_config: { ...STORED_TC }, tax_payer: { ...STORED_TAX } } }],
  });
});

const patch = async (row, body, id = '12') => call(adminSettings, { method: 'PATCH', query: { id }, body, headers: await staffHeader(row) });
const stored = () => db.tables.commander_venue_settings.find((r) => String(r.venue_id) === '12');

describe('PATCH /api/admin/venues/[id]/settings', () => {
  it('restricted: tc_config sent in desk_customization does not replace the vault, the kiosk PIN or the dual custody threshold', async () => {
    const res = await patch(MANAGER, { desk_customization: { tc_config: { vault: { balance: 0 }, chip_fills: [], kiosk_exit_pin: '0000', dual_custody_threshold: 99999999, new_key: 'x' } } });
    expect(res.statusCode).toBe(200);
    expect(stored().desk_customization.tc_config).toEqual(STORED_TC);
  });

  it('restricted: tax_payer sent in desk_customization does not replace the stored payer', async () => {
    const res = await patch(MANAGER, { desk_customization: { tax_payer: { ein: '00-0000000' } } });
    expect(res.statusCode).toBe(200);
    expect(stored().desk_customization.tax_payer).toEqual(STORED_TAX);
  });

  for (const [label, value] of [['a string', 'wiped'], ['an array', []], ['null', null]]) {
    it(`restricted: desk_customization sent as ${label} is refused and nothing stored is lost`, async () => {
      const res = await patch(MANAGER, { desk_customization: value });
      expect(res.statusCode).toBe(400);
      expect(stored().desk_customization.tc_config).toEqual(STORED_TC);
      expect(stored().desk_customization.tax_payer).toEqual(STORED_TAX);
    });
  }

  it('allowed: the fields the Admin screen sends still save', async () => {
    const res = await patch(MANAGER, { auto_comp_rate: 2, sms_notifications_enabled: false, max_waitlist_size: 80, call_timeout_minutes: 7, default_wait_time_per_player: 12, show_player_names_on_display: false, auto_refresh_interval: 45 });
    expect(res.statusCode).toBe(200);
    expect(stored().max_waitlist_size).toBe(80);
    expect(stored().sms_notifications_enabled).toBe(false);
    expect(stored().desk_customization.tc_config).toEqual(STORED_TC);
  });

  it('allowed: a desk setting outside tc_config and tax_payer still saves beside the stored ones', async () => {
    const res = await patch(MANAGER, { desk_customization: { layout: 'compact' } });
    expect(res.statusCode).toBe(200);
    expect(stored().desk_customization.layout).toBe('compact');
    expect(stored().desk_customization.accent).toBe('#112233');
    expect(stored().desk_customization.tc_config).toEqual(STORED_TC);
  });

  it('unchanged: the kiosk exit PIN is never in the response', async () => {
    const res = await patch(MANAGER, { max_waitlist_size: 60 });
    expect(JSON.stringify(res.body)).not.toContain('4821');
  });

  it('unchanged: a manager of another room is refused', async () => {
    const res = await patch(OTHER_ROOM, { max_waitlist_size: 5 });
    expect(res.statusCode).toBe(403);
    expect(stored().max_waitlist_size).toBe(50);
  });
});
