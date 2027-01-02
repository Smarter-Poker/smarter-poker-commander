import { describe, expect, it } from 'vitest';
import { tvClockUrl, clockEnded, clockOnBreak, formatCountdown } from '../../src/lib/commander/tvClockHandoff';
import { clockScreenStatus } from '../../src/lib/commander/clockScreenStatus';
import { buildClockFacts } from '../../src/lib/commander/clockLayout';
import { getSyncedServerNowMs, resetServerClockOffset, updateServerClockOffset } from '../../src/lib/commander/tvClockSync';

describe('TV tournament transitions', () => {
  it('preserves wall preferences and strips secrets and the old event across both hops', () => {
    const wall = { venueId: 7, deviceId: 'tv-1' };
    const prefs = { muted: '1', voice: 'off', lang: 'es', orientation: 'portrait', fallback: 'waitlist' };
    const event = new URL(tvClockUrl({ ...wall, tournamentId: 'event-1', query: {
      ...prefs, token: 'private', venue_id: '8', device_id: 'tv-2', next: '/unsafe',
    } }), 'https://localhost');
    expect(event.pathname).toBe('/commander/tournaments/event-1/clock-display');
    expect(Object.fromEntries(event.searchParams)).toEqual({ ...prefs, device_id: 'tv-1', venue_id: '7', auto_follow: '1' });
    const back = new URL(tvClockUrl({ ...wall, query: Object.fromEntries(event.searchParams) }), event);
    expect(back.pathname).toBe('/commander/displays/live-clock');
    expect(Object.fromEntries(back.searchParams)).toEqual({ ...prefs, device_id: 'tv-1', venue_id: '7' });
  });

  it('distinguishes auto-follow reports from pinned events across receiver versions', () => {
    const stamp = '2026-12-16T21:30:00Z';
    const tv = { is_online: true, last_heartbeat: stamp, reported_at: stamp, reported_tournament_id: 'A' };
    for (const reported_screen of ['clock', 'live_clock']) {
      expect(clockScreenStatus({ ...tv, display_mode: 'live_clock', reported_screen }, Date.parse(stamp))).toBe('Auto-Following Live Event');
    }
    expect(clockScreenStatus({ ...tv, display_mode: 'clock', reported_screen: 'live_clock', clock_tournament_id: 'B' }, Date.parse(stamp))).toBe('TV Is Showing Another Screen');
  });

  it('keeps the last fractional second and corrects a slow TV clock', () => {
    const start = '2026-12-16T22:00:00.000Z';
    const target = Date.parse(start);
    resetServerClockOffset();
    try {
      updateServerClockOffset(target - 5200, target - 100, target - 5000);
      expect(formatCountdown(start, getSyncedServerNowMs(target - 5050))).toBe('0:01');
      expect(buildClockFacts({ tournament: { scheduled_start: start }, started: false, nowMs: target - 50 }).startsInSeconds).toBe(1);
      expect(formatCountdown(start, getSyncedServerNowMs(target - 5000))).toBe('0:00');
      expect(formatCountdown(start, target + 1)).toBe('0:00');
      // The owner's own example: 9:13 to noon is 167 minutes, counted in minutes and seconds.
      expect(formatCountdown(start, target - (166 * 60 + 82) * 1000)).toBe('167:22');
      expect(formatCountdown('unknown', target)).toBe('--:--');
    } finally { resetServerClockOffset(); }
  });

  it('recognizes manual, scheduled and public-feed breaks even at the final table', () => {
    for (const [data, row] of [
      [{ alerts: { on_break: true } }, null],
      [{ tournament: { status: 'break' } }, null],
      [{ clock: { current_blinds: { is_break: true } } }, null],
      [{ alerts: { on_break: false } }, { is_break: true }],
    ]) {
      const onBreak = clockOnBreak(data, row);
      expect(onBreak).toBe(true);
      expect(buildClockFacts({ started: true, alerts: { on_break: onBreak, final_table: true } }))
        .toMatchObject({ onBreak: true, atFinalTable: true });
    }
    expect(clockOnBreak({ tournament: { status: 'running' } }, {})).toBe(false);
    for (const status of ['final_table', 'paused', 'registration', 'running']) expect(clockEnded(status)).toBe(false);
    for (const status of ['completed', 'cancelled']) expect(clockEnded(status)).toBe(true);
  });
});
