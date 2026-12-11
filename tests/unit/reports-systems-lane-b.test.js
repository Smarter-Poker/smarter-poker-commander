/**
 * Reports & Systems, lane B (2026-12-11): Staff Activity, Player Activity,
 * Table Utilization, Waitlist Metrics and Tax Compliance.
 *
 * Each case pins a defect that was on screen:
 *  - a scorecard printed 100% punctuality / cage accuracy for work that never happened;
 *  - choosing "Pending" made the annual tax summary forget every generated form;
 *  - Table & Game Activity ignored the selected period;
 *  - a metric card carried a decorative icon above its value.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import {
  attachScheduledLateness,
  computeStaffSlaScorecards,
  computeStaffSlaSummary,
} from '../../pages/api/reports/staff-sla.js';
import taxW2g from '../../pages/api/tax/w2g';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('staff scorecards never print a score for work that did not happen', () => {
  it('reads null punctuality and cage accuracy for a staff member with no rated shift and no cage activity', () => {
    const cards = computeStaffSlaScorecards({
      staff: [{ id: 'idle', display_name: 'Idle Dealer', role: 'dealer' }],
    });
    expect(cards[0].shifts_worked).toBe(0);
    expect(cards[0].punctuality_pct).toBeNull();
    expect(cards[0].cage_accuracy_pct).toBeNull();
    const summary = computeStaffSlaSummary(cards);
    expect(summary.avg_punctuality_pct).toBeNull();
    expect(summary.avg_cage_accuracy_pct).toBeNull();
  });

  it('counts a clock-in with no schedule as worked but unrated', () => {
    const cards = computeStaffSlaScorecards({
      staff: [{ id: 's1', display_name: 'Floor One', role: 'floor' }],
      timeEntries: [{ staff_id: 's1', clock_in: '2026-12-10T22:00:00Z' }],
    });
    expect(cards[0].shifts_worked).toBe(1);
    expect(cards[0].rated_shifts).toBe(0);
    expect(cards[0].punctuality_pct).toBeNull();
  });

  it('rates a clock-in against the posted schedule in venue time', () => {
    const rated = attachScheduledLateness(
      [
        { staff_id: 's1', clock_in: '2026-12-10T22:03:00Z' }, // 4:03 PM Chicago, 3 min after 4:00 PM
        { staff_id: 's1', clock_in: '2026-12-11T22:20:00Z' }, // 20 min late
        { staff_id: 's2', clock_in: '2026-12-10T22:00:00Z' }, // no schedule
      ],
      [
        { staff_id: 's1', shift_date: '2026-12-10', start_time: '16:00:00' },
        { staff_id: 's1', shift_date: '2026-12-11', start_time: '16:00:00' },
      ],
      'America/Chicago'
    );
    expect(rated[0].late_minutes).toBe(3);
    expect(rated[1].late_minutes).toBe(20);
    expect(rated[2].late_minutes).toBeUndefined();

    const cards = computeStaffSlaScorecards({
      staff: [
        { id: 's1', display_name: 'Floor One', role: 'floor' },
        { id: 's2', display_name: 'Floor Two', role: 'floor' },
      ],
      timeEntries: rated,
    });
    const byId = Object.fromEntries(cards.map((c) => [c.staff_id, c]));
    expect(byId.s1.punctuality_pct).toBe(50);
    expect(byId.s2.punctuality_pct).toBeNull();
    expect(computeStaffSlaSummary(cards).avg_punctuality_pct).toBe(50);
  });

  it('the API names a failed source and no longer reads a table that does not exist', () => {
    const src = read('pages/api/reports/staff-sla.js');
    expect(src).not.toContain(".from('commander_cashier_transactions')");
    expect(src).toContain('unavailable_sources: unavailable');
    expect(src).not.toMatch(/:\s*100[,;]\s*$/m);
  });

  it('the page prints No Data instead of defaulting a missing score to 100', () => {
    const src = read('pages/commander/reports/staff-activity.js');
    expect(src).not.toContain('asNumber(row.punctuality_pct, 100)');
    expect(src).not.toContain('avg_cage_accuracy_pct, 100)');
    expect(src).toContain("return 'No Data'");
  });
});

describe('tax year totals do not depend on the list filter', () => {
  const owner = staffRow('tax-owner', 71, 'owner');
  const event = (id, generated, net) => ({
    id, venue_id: 71, player_id: null, event_type: 'high_hand', event_date: '2026-06-01',
    gross_amount: net, buy_in: 0, net_amount: net, withholding_required: false, withholding_amount: 0,
    w2g_generated: generated, player_acknowledged: false, notes: `[Player: Winner ${id}]`, created_at: '2026-06-01T00:00:00Z',
  });

  beforeEach(() => {
    harness.reset({
      commander_staff: [owner],
      poker_venues: [{ id: 71, name: 'Test Room', timezone: 'UTC' }],
      commander_venue_settings: [{ venue_id: 71, desk_customization: {} }],
      commander_tax_events: [event('a', true, 6000), event('b', false, 7000), event('c', false, 8000)],
      profiles: [],
    });
  });

  it('returns only pending rows but a full-year summary and per-player table', async () => {
    const result = await call(taxW2g, {
      method: 'GET',
      headers: await staffHeader(owner),
      query: { venue_id: 71, year: '2026', w2g_generated: 'false' },
    });
    expect(result.statusCode).toBe(200);
    const { events, summary, ytd_by_player: ytd } = result.body.data;
    expect(events.map((e) => e.id).sort()).toEqual(['b', 'c']);
    expect(summary.total_events).toBe(3);
    expect(summary.w2g_generated_count).toBe(1);
    expect(summary.w2g_pending_count).toBe(2);
    expect(summary.total_net).toBe(21000);
    expect(ytd).toHaveLength(3);
  });

  it('a caller limit shortens the list without shrinking the summary', async () => {
    const result = await call(taxW2g, {
      method: 'GET',
      headers: await staffHeader(owner),
      query: { venue_id: 71, year: '2026', limit: '1' },
    });
    expect(result.body.data.events).toHaveLength(1);
    expect(result.body.data.summary.total_events).toBe(3);
  });

  it('refuses a malformed EIN when payer details are saved on their own', async () => {
    const result = await call(taxW2g, {
      method: 'POST',
      headers: await staffHeader(owner),
      body: { action: 'save_payer', venue_id: 71, payer_name: 'Test Room LLC', payer_ein: '12345', payer_address: '1 Main St' },
    });
    expect(result.statusCode).toBe(400);
    expect(result.body.error.message).toBe('Enter The EIN As 12-3456789');
  });

  it('the page loads the year once, filters on screen, and exports the full year in the 1096 file', () => {
    const src = read('pages/commander/reports/tax-compliance.js');
    expect(src).not.toContain("params.set('w2g_generated'");
    const exportBlock = src.slice(src.indexOf('const handleExport1096Csv'), src.indexOf('const handleDownloadTaxPacket'));
    expect(exportBlock).toContain('rows: events.map(');
    expect(exportBlock).toContain('rows: ytdPlayers.map(');
    expect(exportBlock).not.toContain('filteredEvents');
    expect(src).not.toContain('chainValid: true,');
    expect(src).toContain("action: 'save_payer'");
  });
});

describe('period and presentation contracts on the lane B report pages', () => {
  it('Table & Game Activity counts only sessions inside the selected range', () => {
    const src = read('pages/commander/reports/player-activity.js');
    expect(src).toContain('recentSessions.forEach((s) => {');
    expect(src).not.toMatch(/gamePrefs = \{\};\s*sessions\.forEach/);
    expect(src).toContain("'No Sessions'");
  });

  it('table utilization reads sessions that overlap the window and rejects a reversed custom range', () => {
    const src = read('pages/api/reports/table-utilization.js');
    expect(src).toContain('ended_at.is.null,ended_at.gte.');
    expect(src).toContain('customStart > customEnd');
  });

  it('waitlist metrics reports how many entries each wait figure was measured from', () => {
    const src = read('pages/api/reports/waitlist-metrics.js');
    expect(src).toContain('wait_samples: sortedWaits.length');
    expect(src).toContain('call_to_seat_samples: responseTimes.length');
  });

  it('no metric card on these pages carries an icon above its value', () => {
    for (const page of ['staff-activity', 'player-activity', 'table-utilization', 'waitlist-metrics', 'tax-compliance', 'analytics-daily']) {
      const src = read(`pages/commander/reports/${page}.js`);
      expect(src, page).not.toMatch(/header=\{<[A-Za-z.]+ className="w-/);
    }
  });
});
