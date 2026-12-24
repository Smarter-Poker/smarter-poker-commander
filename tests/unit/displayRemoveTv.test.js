/**
 * Regression suite: Remove TV flow on /commander/displays#display-devices
 * and DELETE /api/displays/[deviceId]/config.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { default: configHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: displaysHandler } = await import('../../pages/api/displays/index.js');

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('DELETE /api/displays/[deviceId]/config (Remove TV persistence & cleanup)', () => {
  const managerA = staffRow('mgr-rm-1', 77, 'manager');
  const managerOther = staffRow('mgr-rm-2', 88, 'manager');
  const dealerA = staffRow('dlr-rm-1', 77, 'dealer');

  beforeEach(() => {
    resetCmdg({
      commander_staff: [managerA, managerOther, dealerA],
      commander_table_displays: [
        {
          id: 'disp-primary',
          venue_id: 77,
          device_id: 'tv-clock-1',
          device_name: 'Clock TV 1',
          device_type: 'tv',
          display_mode: 'clock',
          is_online: false,
          config: { primary_audio: true, pairing_id: 'tv-clock-1' },
        },
        {
          id: 'disp-sibling',
          venue_id: 77,
          device_id: 'tv-waitlist-1',
          device_name: 'Waitlist TV 1',
          device_type: 'tv',
          display_mode: 'waitlist',
          is_online: true,
          config: { primary_audio_only: true },
        },
      ],
      commander_venue_settings: [
        {
          venue_id: 77,
          desk_customization: { tc_config: { device_credential_version: 1 } },
        },
      ],
    });
  });

  it('removes a paired TV, verifies row removal, clears sibling primary_audio_only, and returns 404 on repeat DELETE', async () => {
    const delRes = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-clock-1' },
      headers: await staffHeader(managerA),
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.success).toBe(true);
    expect(delRes.body.data).toEqual({ message: 'Display Removed', device_id: 'tv-clock-1' });

    // Row is gone from GET /api/displays
    const listRes = await call(displaysHandler, {
      method: 'GET',
      query: { venue_id: '77' },
      headers: await staffHeader(managerA),
    });
    expect(listRes.statusCode).toBe(200);
    const ids = listRes.body.data.displays.map((d) => d.device_id);
    expect(ids).toEqual(['tv-waitlist-1']);

    // Sibling TV is no longer permanently muted after Primary Audio TV removal
    const siblingRow = harness.db.tables.commander_table_displays.find((r) => r.device_id === 'tv-waitlist-1');
    expect(siblingRow.config.primary_audio_only).toBeUndefined();

    // Second DELETE for the same TV returns 404 honestly
    const repeatRes = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-clock-1' },
      headers: await staffHeader(managerA),
    });
    expect(repeatRes.statusCode).toBe(404);
  });

  it('enforces venue scoping (403) and DISPLAY_ROLES (403) on DELETE', async () => {
    const crossVenue = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-clock-1' },
      headers: await staffHeader(managerOther),
    });
    expect(crossVenue.statusCode).toBe(403);

    const dealerRefused = await call(configHandler, {
      method: 'DELETE',
      query: { deviceId: 'tv-clock-1' },
      headers: await staffHeader(dealerA),
    });
    expect(dealerRefused.statusCode).toBe(403);

    expect(harness.db.tables.commander_table_displays.some((r) => r.device_id === 'tv-clock-1')).toBe(true);
  });
});

describe('Displays Hub Remove TV UI discoverability & sync contract', () => {
  it('renders a clearly labeled high-contrast Remove TV SatinButton on cards, wall grid tiles, diagnostics drawer, and clock screens', () => {
    const hub = `${read('pages/commander/displays/index.js')}\n${read('src/components/commander/displays/TvDeviceCard.jsx')}`;
    expect(hub).toContain('data-testid={`remove-device-btn-${dev.device_id}`}');
    expect(hub).toContain("isTv ? 'Remove TV' : 'Remove Device'");
    expect(hub).toContain('data-testid={`clock-remove-tv-btn-${d.device_id}`}');
    expect(hub).toContain("broadcastChange('displays')");
    expect(hub).toContain("broadcastTvSignal(venueId, 'config', { device_id: deviceId, removed: true, unpaired: true })");
    expect(hub).not.toContain('className="p-2 rounded-lg text-[#EF4444] active:bg-[#EF4444]/25 disabled:opacity-50"');

    const wallGrid = read('src/components/commander/displays/TvWallGridOverview.jsx');
    expect(wallGrid).toContain('data-testid={`tv-wall-remove-btn-${dev.device_id}`}');
    expect(wallGrid).toContain('Remove TV');

    const diag = read('src/components/commander/displays/TvDiagnosticsDrawer.jsx');
    expect(diag).toContain('data-testid="tv-diag-remove-btn"');
    expect(diag).toContain('Remove TV');
  });
});
