// 2027-01-02: the Club JAQK sample floor inserted three made-up TVs and stamped
// every display in the room online. Stamps aged out between runs, so the
// dashboard reported "3 Room TVs Are Offline" while both real TVs were online.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness } from './helpers/w2cHarness';
import { runClubJaqk24x7FloorHeartbeat } from '../../src/lib/commander/clubJaqkDemo24x7';
import { advanceFinishedClockTvs } from '../../src/lib/commander/clubJaqkDemoSecondaryModules';
import { summarizeTvFleetHealth } from '../../src/components/commander/dashboard/TvOfflineAlert';
import { buildUnifiedDeviceInventory } from '../../pages/api/system/device-inventory';
import { summarizeOpsTelemetry } from '../../pages/api/admin/telemetry';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetchJSON: vi.fn() }));

const VENUE = 1996;
const SEEN = '2027-01-02T09:00:00.000Z';
const tv = (over) => ({
  venue_id: VENUE, device_type: 'tv', is_online: true, last_heartbeat: SEEN, reported_at: SEEN,
  updated_at: SEEN, assignment_locked: false, clock_tournament_id: null, config: {}, ...over,
});
const displays = () => harness.db.tables.commander_table_displays;

beforeEach(() => {
  harness.reset({
    poker_venues: [{ id: VENUE, name: 'Club JAQK', commander_enabled: true, is_active: true }],
    commander_tournaments: [],
    commander_table_displays: [],
  });
});

describe('the sample floor leaves real TVs alone', () => {
  it.each([0, 2, 5])('adds no TVs and fakes no heartbeat with %i paired', async (count) => {
    harness.db.tables.commander_table_displays = Array.from({ length: count }, (_, i) =>
      tv({ id: `d${i}`, device_id: `tv-real-${i}`, display_mode: 'waitlist' }));
    const before = structuredClone(displays());
    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });
    await runClubJaqk24x7FloorHeartbeat(harness.client(), { now: new Date() });
    expect(displays()).toEqual(before);
    const hw = harness.db.tables.commander_hardware_telemetry || [];
    expect(hw.length).toBeGreaterThan(0);
    expect(hw.some((d) => d.device_type === 'tv_display')).toBe(false);
  });

  it('moves only an unlocked clock TV whose event is over, and writes only the event', async () => {
    harness.db.tables.commander_tournaments = [
      { id: 'over', venue_id: VENUE, status: 'completed' },
      { id: 'other', venue_id: VENUE, status: 'running' },
      { id: 'live', venue_id: VENUE, status: 'running' },
    ];
    harness.db.tables.commander_table_displays = [
      tv({ id: 'a', device_id: 'a', display_mode: 'clock', clock_tournament_id: 'over' }),
      tv({ id: 'b', device_id: 'b', display_mode: 'clock', clock_tournament_id: 'other' }),
      tv({ id: 'c', device_id: 'c', display_mode: 'clock', clock_tournament_id: 'over', assignment_locked: true }),
      tv({ id: 'd', device_id: 'd', display_mode: 'waitlist', clock_tournament_id: 'over' }),
      tv({ id: 'e', device_id: 'e', display_mode: 'clock' }),
    ];
    const before = structuredClone(displays());
    await advanceFinishedClockTvs(harness.client(), 'live');
    before[0].clock_tournament_id = 'live';
    expect(displays()).toEqual(before);
  });
});

describe('every TV count agrees on what online means', () => {
  it('counts a TV that stopped reporting as offline even if its flag still says online', () => {
    const now = Date.now();
    const fresh = tv({ id: 1, device_id: 'x', last_heartbeat: new Date(now - 30_000).toISOString() });
    const stale = tv({ id: 2, device_id: 'y', last_heartbeat: new Date(now - 3 * 60_000).toISOString() });
    expect(buildUnifiedDeviceInventory([], [fresh, stale], now).devices.map((d) => d.online)).toEqual([true, false]);
    expect(summarizeOpsTelemetry({ devices: [fresh, stale] })).toMatchObject({ online_devices: 1, offline_devices: 1 });
    expect(summarizeTvFleetHealth([fresh, { ...fresh, device_id: 'z' }], '')).toMatchObject({ total: 2, offline: 0 });
  });
});
