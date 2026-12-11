import { describe, expect, it } from 'vitest';
import { readDisplayHighHand } from '../../src/lib/commander/displayHighHand';
import { buildDisplayFloorStatus } from '../../src/lib/commander/displayFloorStatus';
import { leaderboardDateError } from '../../src/lib/commander/leaderboardDateRange';
import { notificationSendResult } from '../../src/lib/commander/notificationSendResult';
import { buildScreenUrl, nextRotationScreen } from '../../src/hooks/useDisplayHeartbeat';

describe('promotions and display data contracts', () => {
  it('keeps historical hands out of the live leader slot when the interval is empty or awarded', () => {
    const old = { id: 'old', verified_at: '2026-12-09', created_at: '2026-12-09' };
    const leader = { id: 'live', verified_at: '2026-12-11', created_at: '2026-12-11' };
    const data = { high_hands: [old, leader], current_high: leader, interval_start: '2026-12-11' };
    expect(readDisplayHighHand({ success: true, data }).current).toEqual(leader);
    expect(readDisplayHighHand({ success: true, data: { ...data, current_high: null } }).current).toBeNull();
    expect(readDisplayHighHand({ success: true, data: { ...data, period_awarded: true } }).current).toBeNull();
    expect(readDisplayHighHand({ success: true, data }).recent).toEqual([]);
    expect(readDisplayHighHand({ success: false, data })).toBeNull();
  });

  it('shows actual table breaks and active rotations, excluding reservations and ended rotations', () => {
    expect(buildDisplayFloorStatus(
      [{ id: 'a', status: 'reserved', table_number: 2 }, { id: 'b', status: 'breaking', table_number: 5 }, { id: 'c', status: 'in_use', table_number: 4 }],
      [{ table_id: 'c', status: 'breaking' }],
      [{ table_id: 'b' }, { table_id: 'c', ended_at: '2026-12-11' }, { table_id: 'b', table_number: 6 }]
    )).toEqual({ table_breaks: [4, 5], dealer_rotation_tables: [5] });
  });

  it('routes a standalone High Hand screen without losing the playlist position', () => {
    const path = buildScreenUrl('high_hand', 'rail/a', 12);
    const url = new URL(path, 'https://local.test');
    expect(url.pathname).toBe('/commander/displays/promotions');
    expect(url.searchParams.get('device_id')).toBe('rail/a');
    expect(url.searchParams.get('screen')).toBe('high_hand');
    expect(nextRotationScreen('waitlist,high_hand,promotions', 'high_hand')).toBe('promotions');
    expect(nextRotationScreen('waitlist', 'promotions')).toBe('waitlist');
    expect(nextRotationScreen('waitlist', 'waitlist')).toBeNull();
  });

  it('rejects reversed ranges and impossible calendar dates', () => {
    expect(leaderboardDateError('2026-03-01', '2026-02-28')).toMatch(/On Or After/);
    expect(leaderboardDateError('2026-02-30', '2026-03-01')).toMatch(/Valid/);
    expect(leaderboardDateError('2028-02-29', '2028-02-29')).toBe('');
  });

  it('reports channel and TV outcomes separately without implying delivery', () => {
    expect(notificationSendResult({ data: { sent_count: 2, failed_count: 1 } }, false)).toEqual({
      type: 'error',
      text: '2 Sent · 1 Failed. TV Post Unconfirmed. Check TV Announcements Before Retrying.',
    });
    expect(notificationSendResult({ data: { sent_count: 0, failed_count: 1 } }).type).toBe('error');
    expect(notificationSendResult({ data: { sent_count: 4, failed_count: 0 } }, true).text).toBe('4 Sent. Posted To TV.');
  });
});
