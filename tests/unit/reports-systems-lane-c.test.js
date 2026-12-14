/**
 * Reports & Systems, 2026-12-11: Analytics, Activity Feed, Churn Prediction
 * and Responsible Gaming. Each case is a defect read from production data for
 * a member-card room (every visit on commander_members / commander_table_sessions,
 * no app sessions).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => ({ id: 's', venue_id: 42, role: 'owner' }),
  guardManager: async () => ({ id: 's', venue_id: 42, role: 'owner' }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ LIMITS: { read: {}, write: {}, ai: {} }, applyRateLimit: () => true }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: () => {} }));

import { computePlayerChurnRisk, CHURN_HISTORY_DAYS } from '../../pages/api/ai/churn-prediction';
import { loadRoomEvents } from '../../pages/api/activity';

const read = (p) => readFileSync(p, 'utf8');
const DAY = 86400000;
const now = new Date('2026-12-11T15:00:00Z');
const daysAgo = (n) => new Date(now.getTime() - n * DAY).toISOString();

describe('churn prediction sees the players who stopped coming', () => {
  it('reads a year of history, not 90 days', () => {
    expect(CHURN_HISTORY_DAYS).toBeGreaterThanOrEqual(365);
    const src = read('pages/api/ai/churn-prediction.js');
    expect(src).toContain(".gte('started_at', historyStart)");
    expect(src).toContain(".gte('check_in_at', historyStart)");
    expect(src).not.toContain(".gte('started_at', ninetyDaysAgo)");
  });

  it('scores a regular whose last visit was nine months ago as high risk', () => {
    const sessions = [300, 296, 293, 290, 287, 285].map(n => ({ check_in_at: daysAgo(n), total_time_minutes: 240 }));
    const scored = computePlayerChurnRisk(sessions, now);
    expect(scored).not.toBeNull();
    expect(scored.risk).toBe('high');
    expect(scored.days_since_visit).toBe(285);
    expect(scored.factors).toContain('No Visits In 30 Days');
    expect(scored.total_sessions).toBe(6);
    expect(scored.total_sessions_90d).toBe(0);
  });

  it('does not call a steady weekly regular declining because of older history', () => {
    const sessions = [];
    for (let n = 1; n <= 360; n += 7) sessions.push({ check_in_at: daysAgo(n), total_time_minutes: 200 });
    const scored = computePlayerChurnRisk(sessions, now);
    expect(scored.risk).toBe('low');
    expect(scored.factors).not.toContain('Visits Dropped Over 50%');
    expect(scored.factors).not.toContain('Visit Frequency Declining');
  });
});

function fakeSupabase(tables, failing = []) {
  return {
    from(table) {
      const q = {
        select() { return q; }, eq() { return q; }, not() { return q; }, in() { return q; },
        order() { return q; }, limit() { return q; },
        then(resolve, reject) {
          const result = failing.includes(table)
            ? { data: null, error: { message: 'Read Failed' } }
            : { data: tables[table] || [], error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return q;
    },
  };
}

describe('the activity feed carries real room events', () => {
  const tables = {
    commander_games: [
      { id: 'g1', table_id: 't3', game_type: 'plo', stakes: '1/2', status: 'running', started_at: daysAgo(1), closed_at: null },
      { id: 'g2', table_id: 't9', game_type: 'nlh', stakes: '2/5', status: 'closed', started_at: daysAgo(3), closed_at: daysAgo(2.9) },
    ],
    commander_tables: [{ id: 't3', table_number: 3 }, { id: 't9', table_number: 9 }],
    commander_members: [{ id: 'm1', first_name: 'Derek', last_name: 'Fields', membership_tier: 'yearly', last_visit: daysAgo(2) }],
    commander_time_clock: [{ id: 'c1', staff_id: 's1', clock_in: daysAgo(0.5), clock_out: daysAgo(0.2) }],
    commander_staff: [{ id: 's1', display_name: 'Maria Santos' }],
  };

  it('returns table opens and closes, check-ins and clock punches, newest first', async () => {
    const { events, partial } = await loadRoomEvents(fakeSupabase(tables), 42);
    expect(partial).toBe(false);
    expect(events.map(e => e.event_type)).toEqual(['clock_out', 'clock_in', 'table_opened', 'check_in', 'table_closed', 'table_opened']);
    expect(events.find(e => e.id === 'game-open-g1')).toMatchObject({ message: 'Table 3 Opened', detail: 'PLO 1/2', table_number: 3 });
    expect(events.find(e => e.event_type === 'clock_in').message).toBe('Maria Santos Clocked In');
  });

  it('names a failed source as partial and keeps the rest', async () => {
    const { events, partial } = await loadRoomEvents(fakeSupabase(tables, ['commander_time_clock']), 42);
    expect(partial).toBe(true);
    expect(events.some(e => e.event_type === 'table_opened')).toBe(true);
    expect(events.some(e => e.event_type === 'clock_in')).toBe(false);
  });

  it('the page asks for them and no longer prints the most frequent visitors as check-ins', () => {
    const page = read('pages/commander/activity.js');
    expect(page).toContain('include_room=1');
    expect(page).not.toContain('sort=visits');
    expect(page).toContain("['staff_action', 'clock_in', 'clock_out']");
    expect(page).toContain('Some Sources Did Not Load');
  });
});

describe('analytics counts the member roster and says what it could not read', () => {
  it('top players and the roster total include club members', () => {
    const src = read('pages/api/analytics/players.js');
    expect(src).toContain(".from('commander_members')");
    expect(src).toContain('memberAsPlayer');
  });

  it('a failed compliance read is Unavailable, never Clear', () => {
    expect(read('pages/api/analytics/multi-venue-rollup.js')).toMatch(/unavailable,\s*\n\s*truncated,/);
    const panel = read('src/components/commander/analytics/MultiVenueRollupPanel.jsx');
    expect(panel).toContain("flagsMissing ? 'Unavailable' : 'Clear'");
  });

  it('metric boxes carry no glyph above the value', () => {
    const page = read('pages/commander/analytics.js');
    expect(page).toContain("import('../../src/components/commander/analytics/AnalyticsVisuals')");
    expect(page).toContain('<AnalyticsReport');
    const visuals = read('src/components/commander/analytics/AnalyticsVisuals.jsx');
    const start = visuals.indexOf('export function StatCard(');
    const end = visuals.indexOf('export function SimpleBarChart(');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const card = visuals.slice(start, end);
    expect(card).not.toMatch(/header=/);
    expect(card).not.toMatch(/<(TrendingUp|TrendingDown|ArrowUpRight|Icon)\b/);
    expect(read('src/components/commander/analytics/RoomIntelligencePanel.jsx')).not.toContain('To Launch');
  });

  it('the rollup button fills the period, not only today', () => {
    const page = read('pages/commander/analytics.js');
    expect(page).toContain('missingRollupDays(periodRange, currentPeriodDays)');
    expect(page).toContain('handleRunDailyRollup={handleRunDailyRollup}');
    expect(read('src/components/commander/analytics/AnalyticsVisuals.jsx')).toContain('Roll Up Missing Days');
  });
});

describe('responsible gaming limits reach member-card players and never save over an unread record', () => {
  it('the check counts cashier buy-ins and table time for a room member and throws on a failed read', () => {
    const src = read('pages/api/responsible-gaming/check/[playerId].js');
    expect(src).toContain(".from('commander_table_sessions')");
    expect(src).toContain("readAllPages(");
    expect(src).toContain('if (cardSeatsErr) throw cardSeatsErr;');
    expect(src).toContain('dailyMinutes = Math.max(dailyMinutes, cardMinutes);');
  });

  it('the limits form cannot be saved while its current values failed to load', () => {
    const page = read('pages/commander/responsible-gaming.js');
    expect(page).toContain('if (!selectedMember || !venueId || limitsLoading || limitsLoadError) return;');
    expect(page).toContain('if (request !== limitsRequest.current) return;');
  });
});
