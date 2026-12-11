import { describe, expect, it, vi } from 'vitest';
import {
  FLOOR_ALERT_SWITCHES, createEntityThrottle, floorAlertSwitches, floorAttentionItems, floorAttentionRows, floorFeeds, maxSessionHours,
} from '../../src/lib/commander/floorAttention';
import { effectiveVenueSettings } from '../../src/lib/commander/venueSettings';
import { focusMarkedControl, focusTargetName } from '../../src/lib/commander/useFocusParam';

const byKey = key => floorFeeds.find(feed => feed.key === key);
const now = Date.parse('2026-12-11T20:00:00Z');
const at = hours => new Date(now - hours * 3600000).toISOString();

describe('per-room Needs Attention switches', () => {
  it('are ON unless the room saved them off', () => {
    expect(floorAlertSwitches(null)).toEqual({ floor_alert_push_due: true, floor_alert_tablets: true, floor_alert_clocks: true });
    expect(floorAlertSwitches({ floor_alert_tablets: false })).toEqual({ floor_alert_push_due: true, floor_alert_tablets: false, floor_alert_clocks: true });
    expect(FLOOR_ALERT_SWITCHES.map(item => item.label)).toEqual(['Push Due', 'Table Tablets', 'Clocks Running']);
  });
  it('are read from the room settings row', () => {
    expect(effectiveVenueSettings(null)).toMatchObject({ floor_alert_push_due: true, floor_alert_tablets: true, floor_alert_clocks: true });
    const row = { desk_customization: { tc_config: { floor_alert_push_due: false, floor_alert_clocks: false } } };
    expect(effectiveVenueSettings(row)).toMatchObject({ floor_alert_push_due: false, floor_alert_tablets: true, floor_alert_clocks: false });
  });
  it('Push Due off keeps uncovered tables', () => {
    const slots = { string_slots: [
      { table_id: 't4', table_number: 4, dealer_id: null },
      { table_id: 't5', table_number: 5, dealer_id: 'd5', dealer_name: 'Ed', started_at: new Date(now - 45 * 60000).toISOString() },
    ] };
    expect(floorAttentionRows(byKey('dealers'), slots, false, now, { floor_alert_push_due: false }).map(row => row.label)).toEqual(['Table 4 Needs A Dealer']);
  });
});

describe('Clocks Running rows', () => {
  const clocks = byKey('clocks');
  const tables = [{ id: 'tab/7', table_number: 7 }];
  it('flags only live sessions past the limit and links to that seat end control', () => {
    const rows = floorAttentionRows(clocks, { max_session_hours: 24, tables, sessions: [
      { id: 's1', table_number: 7, seat_number: 2, player_name: 'Ana', status: 'meal_break', started_at: at(25.5) },
      { id: 's2', table_number: 7, seat_number: 3, player_name: 'Bo', status: 'active', started_at: at(23.9) },
      { id: 's3', table_number: 7, seat_number: 4, player_name: 'Cy', status: 'completed', started_at: at(50) },
      { id: 's4', table_number: 7, seat_number: 5, player_name: 'Di', status: 'active', started_at: null },
    ] }, false, now);
    expect(rows).toEqual([{
      href: '/commander/tables?tableId=tab%2F7&seat=2&sessionId=s1&focus=end-session',
      label: 'Table 7 Clock Running 25 Hr', detail: 'Ana · Seat 2 · Meal Break', rank: 2, since: Date.parse(at(25.5)),
    }]);
  });
  it('falls back to 24 hours for a missing or out-of-range limit', () => {
    expect(maxSessionHours(undefined)).toBe(24);
    expect(maxSessionHours(0)).toBe(24);
    expect(maxSessionHours(73)).toBe(24);
    expect(maxSessionHours(6)).toBe(6);
  });
  it('is unavailable, not empty, on an incomplete answer', () => {
    expect(() => floorAttentionRows(clocks, { sessions: [] }, false, now)).toThrow();
  });
});

describe('the launcher reads the combined answer', () => {
  const expected = floorFeeds.slice(0, 2);
  it('keeps the feed order, marks unavailable feeds by name and drops feeds the server left out', () => {
    const items = floorAttentionItems(expected, { clocks: { rows: [{ label: 'x' }] }, calls: { unavailable: true }, dealers: { rows: [] } });
    expect(items).toEqual([{ unavailable: 'Floor Calls' }, { rows: [] }, { rows: [{ label: 'x' }] }]);
  });
  it('shows every expected feed unavailable when the request failed', () => {
    expect(floorAttentionItems(expected, undefined)).toEqual([{ unavailable: 'Floor Calls' }, { unavailable: 'Dealer Coverage' }]);
  });
});

describe('device registry changes are throttled to one refetch per 15 seconds', () => {
  it('passes other entities through and coalesces a burst of displays events', () => {
    let clock = 0;
    const timers = [];
    const refresh = vi.fn();
    const throttle = createEntityThrottle(refresh, 'displays', 15000, {
      now: () => clock, setTimer: (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length; }, clearTimer: () => {},
    });
    throttle.onChange('displays');
    expect(refresh).toHaveBeenCalledTimes(1);
    clock = 2000;
    throttle.onChange('displays');
    throttle.onChange('displays');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(timers).toHaveLength(1);
    expect(timers[0].at).toBe(15000);
    throttle.onChange('tables');
    expect(refresh).toHaveBeenCalledTimes(2);
    clock = 15000;
    timers[0].fn();
    expect(refresh).toHaveBeenCalledTimes(3);
    clock = 31000;
    throttle.onChange('displays');
    expect(refresh).toHaveBeenCalledTimes(4);
  });
});

describe('landing on the clearing action', () => {
  const node = (disabled = false) => ({ disabled, scrollIntoView: vi.fn(), focus: vi.fn() });
  it('accepts only a plain focus name', () => {
    expect(focusTargetName('move-0b7c')).toBe('move-0b7c');
    expect(focusTargetName(['push'])).toBe('push');
    expect(focusTargetName('"]x')).toBe(null);
    expect(focusTargetName(undefined)).toBe(null);
  });
  it('focuses the first usable marked control, or scrolls to a blocked one', () => {
    const blocked = node(true);
    const open = node();
    const doc = { querySelectorAll: sel => (sel === '[data-focus="assign-dealer"]' ? [blocked, open] : []) };
    expect(focusMarkedControl(doc, 'assign-dealer')).toBe(true);
    expect(open.focus).toHaveBeenCalled();
    expect(blocked.focus).not.toHaveBeenCalled();
    expect(focusMarkedControl(doc, 'push')).toBe(false);
  });
});
