import { describe, expect, it } from 'vitest';
import {
  floorAttentionRows, floorFeeds, formatLastSeen, priorityLabel, readFloorFeed, reasonLabel, titleCaseEnum, TABLET_STALE_MS,
} from '../../src/lib/commander/floorAttention';

const now = Date.parse('2026-12-10T15:00:00Z');
const tablets = floorFeeds.find(feed => feed.key === 'tablets');
const [calls, dealers, moves] = floorFeeds;
const device = (number, lastHeartbeat) => ({ device_id: `paired-v1-table-${number}-v3-abcdef12-1765370000000`, last_heartbeat: lastHeartbeat });
const ago = ms => new Date(now - ms).toISOString();
const table = (id, number, status = 'in_use') => ({ id, table_number: number, status });

describe('paired tablet attention feed', () => {
  it('is the fourth feed (before Clocks Running) with a named stale threshold', () => {
    expect(floorFeeds.map(feed => feed.key)).toEqual(['calls', 'dealers', 'moves', 'tablets', 'clocks']);
    expect(TABLET_STALE_MS).toBe(5 * 60 * 1000);
  });
  it('flags a paired tablet on an open table whose heartbeat is stale, linking to the table', () => {
    const rows = floorAttentionRows(tablets, { devices: [device(5, ago(12 * 60000))], tables: [table('t/5', 5)] }, false, now);
    expect(rows).toEqual([expect.objectContaining({
      href: '/commander/table-tablets?tableId=t%2F5&panel=tablets', label: 'Table 5 Tablet Not Checking In', detail: 'Last Seen 12 Min Ago',
    })]);
  });
  it('flags a paired tablet that never connected', () => {
    const rows = floorAttentionRows(tablets, { devices: [device(7, null)], tables: [table('t7', 7)] }, false, now);
    expect(rows.map(row => row.detail)).toEqual(['Never Connected']);
  });
  it('ignores fresh tablets, idle tables and unpaired tables', () => {
    const data = {
      devices: [device(1, ago(60000)), device(2, ago(60 * 60000)), device(3, ago(TABLET_STALE_MS - 1000)), device(3, ago(60 * 60000))],
      tables: [table('a', 1), table('b', 2, 'available'), table('c', 3), table('d', 4)],
    };
    expect(floorAttentionRows(tablets, data, false, now)).toEqual([]);
  });
  it('reports a failed or incomplete tablet read as unavailable, not as zero', async () => {
    const failing = async () => { throw new Error('Feed Unavailable'); };
    await expect(readFloorFeed(tablets, failing, 'v1', false, now)).resolves.toEqual({ unavailable: 'Table Tablets' });
    const tablesFail = async endpoint => { if (endpoint === 'tables') throw new Error('Feed Unavailable'); return []; };
    await expect(readFloorFeed(tablets, tablesFail, 'v1', false, now)).resolves.toEqual({ unavailable: 'Table Tablets' });
    const incomplete = async endpoint => (endpoint === 'tables' ? {} : []);
    await expect(readFloorFeed(tablets, incomplete, 'v1', false, now)).resolves.toEqual({ unavailable: 'Table Tablets' });
  });
  it('reads the same registry and table endpoints the Table Tablets page reads', async () => {
    const seen = [];
    const load = async (endpoint, params) => {
      seen.push(endpoint + '?' + params);
      return endpoint === 'tables' ? { tables: [table('t9', 9)] } : [device(9, ago(30 * 60000))];
    };
    const result = await readFloorFeed(tablets, load, 'v1', false, now);
    expect(seen.sort()).toEqual(['displays/status?venue_id=v1&kind=paired_tablets', 'tables?venue_id=v1']);
    expect(result.rows).toHaveLength(1);
  });
});

describe('floor attention labels are Title Case', () => {
  it('maps raw priority and reason enums with a Title Case fallback', () => {
    expect(priorityLabel('urgent')).toBe('Urgent');
    expect(priorityLabel(undefined)).toBe('Normal');
    expect(reasonLabel('chip_fill')).toBe('Chip Fill');
    expect(reasonLabel('urgent_seat_change')).toBe('Urgent Seat Change');
    expect(reasonLabel(null)).toBe('Floor Call');
    expect(titleCaseEnum('NEW-DECK please')).toBe('New Deck Please');
  });
  it('builds every row label in Title Case', () => {
    const call = { id: 'x', priority: 'urgent', status: 'pending', reason: 'seat_change', table_number: 5, created_at: ago(0) };
    expect(floorAttentionRows(calls, [call], false, now)[0].label).toBe('Table 5 · Urgent Seat Change');
    expect(floorAttentionRows(dealers, { string_slots: [{ table_id: 'c', table_number: 3 }] }, false, now)[0].label).toBe('Table 3 Needs A Dealer');
    expect(floorAttentionRows(moves, { move_alerts: [{ must_move_game_id: 'g', from_table: 1, to_table: 2 }] }, false, now)[0].detail).toBe('Seat Available For Next Player');
  });
});

describe('tablet last seen', () => {
  it('shows Never Connected for a null or invalid heartbeat and a relative time otherwise', () => {
    expect(formatLastSeen(null, now)).toBe('Never Connected');
    expect(formatLastSeen('not a date', now)).toBe('Never Connected');
    expect(formatLastSeen(ago(3 * 60000), now)).toMatch(/^Last Seen 3 Min Ago \(/);
    expect(formatLastSeen(ago(30000), now)).toMatch(/^Last Seen Just Now/);
    expect(formatLastSeen(ago(26 * 3600000), now)).toMatch(/^Last Seen 1 Day Ago/);
    expect(formatLastSeen(ago(0), now)).not.toMatch(/1970|Invalid/);
  });
});
