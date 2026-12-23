/**
 * The dashboard sat 0.01 kB under its first-load limit on 2026-12-23, so any
 * lazy chunk added anywhere in the app failed CI. The Hard Stop countdown
 * (charity rooms only) moved to the live panel's chunk; it must stay there.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeHardStopCountdown } from '../../src/lib/commander/hardStopCountdown';

const page = readFileSync('pages/commander/dashboard.js', 'utf8');

describe('dashboard Hard Stop countdown', () => {
  it('loads with the live panel, never with the page', () => {
    expect(page).not.toMatch(/^import .*(businessDate|hardStopCountdown)/m);
    expect(page).toContain("computeHardStopCountdown } = await import('../../src/components/commander/dashboard/DashboardLive')");
  });

  it('drops an answer for a room the staff member has left', () => {
    const after = page.slice(page.indexOf('computeHardStopCountdown } = await'));
    expect(after.slice(0, 260)).toContain('request !== settingsRequest.current');
  });

  it('counts down in the room time zone, across midnight', () => {
    const now = new Date('2026-12-23T04:30:00Z'); // 10:30 PM in Chicago
    expect(computeHardStopCountdown('23:00', 'America/Chicago', now)).toEqual({ enabled: true, time: '23:00', minutesLeft: 30, timeFormatted: '11:00 PM' });
    expect(computeHardStopCountdown('02:00', 'America/Chicago', now).minutesLeft).toBe(210);
    expect(computeHardStopCountdown('', 'America/Chicago', now)).toBeNull();
    expect(computeHardStopCountdown('soon', 'America/Chicago', now)).toBeNull();
  });
});
