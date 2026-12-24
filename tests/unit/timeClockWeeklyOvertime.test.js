/**
 * Weekly overtime on the time clock (2026-12-23). The 40 hours were counted
 * only from shifts inside the chosen dates, so a pay period opening on a
 * Thursday forgot Sunday to Wednesday and reported no overtime.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const timeClock = (await import('../../pages/api/time-clock.js')).default;
const MANAGER = staffRow('m-1', 12, 'manager');
const DEALER = staffRow('d-1', 12, 'dealer');
// The week of Sunday 2026-12-06. Ten hours a day from 10 AM in New York.
const shift = (day, hours = 10, staff_id = 'd-1') => ({
  id: `${staff_id}-${day}`, venue_id: 12, staff_id, hours_worked: hours,
  clock_in: `2026-12-${day}T15:00:00Z`, clock_out: `2026-12-${day}T${15 + Math.min(hours, 8)}:00:00Z`,
});

beforeEach(() => harness.reset({
  commander_staff: [MANAGER, DEALER],
  poker_venues: [{ id: 12, timezone: 'America/New_York' }],
  commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
  commander_time_clock: ['06', '07', '08', '09', '10', '11'].map((d) => shift(d)),
}));
const read = async (start_date, end_date) => (await call(timeClock, {
  headers: await staffHeader(MANAGER), query: { venue_id: '12', start_date, end_date },
})).body.data;

describe('overtime over a range that opens mid-week', () => {
  it('counts the earlier days of the week and lists only the shifts asked for', async () => {
    const data = await read('2026-12-10', '2026-12-11');
    expect(data.entries.map((e) => e.id).sort()).toEqual(['d-1-10', 'd-1-11']);
    expect(data.by_staff).toHaveLength(1);
    expect(data.by_staff[0]).toMatchObject({ shifts: 2, total_hours: 20, regular_hours: 0, overtime_hours: 20 });
    expect(data.summary).toMatchObject({ total_entries: 2, overtime_hours: 20 });
  });

  it('charges the overtime to the shift that crossed 40 hours, not the whole week', async () => {
    harness.db.tables.commander_time_clock = ['06', '07', '08', '09'].map((d) => shift(d, 9)).concat(shift('10', 8), shift('11', 8));
    expect((await read('2026-12-10', '2026-12-10')).by_staff[0]).toMatchObject({ regular_hours: 4, overtime_hours: 4 });
    expect((await read('2026-12-11', '2026-12-11')).by_staff[0]).toMatchObject({ regular_hours: 0, overtime_hours: 8 });
  });

  it('gives the same total for the week as before, and none to someone who only worked earlier', async () => {
    harness.db.tables.commander_time_clock.push(shift('07', 8, 'm-1'));
    expect((await read('2026-12-06', '2026-12-12')).by_staff.find((s) => s.staff_id === 'd-1')).toMatchObject({ total_hours: 60, overtime_hours: 20 });
    expect((await read('2026-12-10', '2026-12-11')).by_staff.map((s) => s.staff_id)).toEqual(['d-1']);
  });
});
