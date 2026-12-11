/**
 * Preset report windows start on the venue's business day (2026-12-11).
 * The shared helper changed upstream (commander-shared #131); these pin the
 * vendored copy and the three routes that used to drop the rollover hour.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { reportRangeStartISO } from '../../src/lib/commander/businessDate';
import { getDateRange as waitlistRange } from '../../pages/api/reports/waitlist-metrics';
import { getDateRange as utilizationRange } from '../../pages/api/reports/table-utilization';
import { getDateRange as summaryRange } from '../../pages/api/reports/summary';

const now = new Date('2026-12-11T21:00:00Z'); // 3 PM Friday in Chicago

describe('preset windows', () => {
  it('7, 30 and 90 days begin at a business-day start, not at this hour days ago', () => {
    expect(reportRangeStartISO('week', 'America/Chicago', now)).toBe('2026-12-05T06:00:00.000Z');
    expect(reportRangeStartISO('month', 'America/Chicago', now)).toBe('2026-11-12T06:00:00.000Z');
    expect(reportRangeStartISO('quarter', 'America/Chicago', now)).toBe('2026-09-13T05:00:00.000Z');
  });

  it('waitlist metrics and table utilization honour a 4 AM rollover for presets and custom days', () => {
    for (const fn of [waitlistRange, utilizationRange]) {
      expect(fn('week', '', '', 'America/Chicago', 4, now).start).toBe('2026-12-05T10:00:00.000Z');
      expect(fn('custom', '2026-12-01', '2026-12-02', 'America/Chicago', 4, now))
        .toEqual({ start: '2026-12-01T10:00:00.000Z', end: '2026-12-03T10:00:00.000Z' });
    }
  });

  it('the summary route window is the same 7 business days', () => {
    expect(summaryRange('week', 'America/Chicago', '', '', '', 0, now).start).toBe('2026-12-05T06:00:00.000Z');
  });

  it('the routes read the rollover hour with the zone', () => {
    for (const f of ['waitlist-metrics', 'table-utilization', 'anomaly-radar']) {
      expect(fs.readFileSync(`pages/api/reports/${f}.js`, 'utf8')).toContain('fetchVenueBusinessContext');
    }
  });
});
