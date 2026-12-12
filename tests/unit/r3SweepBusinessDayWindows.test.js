/**
 * r3 sweep (2026-12-11): four places still cut the venue's day at calendar
 * midnight after business-day report windows landed. Each now uses the
 * rollover hour. Venue: America/Chicago with a 4 AM rollover.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { detectOperationalAnomalies } from '../../pages/api/reports/anomaly-radar.js';
import { buildSessionHeatmaps } from '../../pages/api/reports/table-utilization.js';
import { exportDateBounds } from '../../pages/api/exports/index.js';

describe('anomaly radar comp spikes', () => {
  // $300 at 10 PM Tuesday and $300 at 1 AM Wednesday, Chicago: one business
  // night of $600 (over the $500 shift cap) with a 4 AM rollover.
  const comps = [
    { id: 'c1', type: 'comp', amount: 300, created_at: '2026-12-02T04:00:00.000Z' },
    { id: 'c2', type: 'comp', amount: 300, created_at: '2026-12-02T07:00:00.000Z' },
  ];
  const spike = (r) => r.anomalies.find((a) => a.category === 'unusual_comp_spike');

  it('totals one business night across midnight', () => {
    const r = detectOperationalAnomalies({ cashTransactions: comps, timeZone: 'America/Chicago', rolloverHour: 4 });
    expect(spike(r)).toBeTruthy();
    expect(spike(r).id).toBe('unusual_comp_spike:2026-12-01');
  });

  it('the route passes the rollover hour to the detector', () => {
    const src = fs.readFileSync('pages/api/reports/anomaly-radar.js', 'utf8');
    expect(src).toMatch(/timeZone,\s*rolloverHour,\s*thresholds,\s*\}\);/);
  });
});

describe('table utilization weekly heatmap', () => {
  it('puts a 1 AM Saturday start on Friday night', () => {
    // 2026-12-12 is a Saturday; 07:00Z is 1 AM Central.
    const { weeklyHeatmap, hourlyHeatmap } = buildSessionHeatmaps([{ started_at: '2026-12-12T07:00:00.000Z' }], 'America/Chicago', 4);
    expect(hourlyHeatmap[1]).toBe(1);
    expect(weeklyHeatmap[5][1]).toBe(1); // Friday
    expect(weeklyHeatmap[6][1]).toBe(0); // not Saturday
  });
});

describe('export From / To', () => {
  it('covers the business days, 4 AM to 4 AM', () => {
    expect(exportDateBounds('2026-12-01', '2026-12-02', 'America/Chicago', 4)).toEqual({
      fromTs: '2026-12-01T10:00:00.000Z',
      toTs: '2026-12-03T09:59:59.999Z',
    });
  });

  it('the export job and the high hand day filter read the rollover hour', () => {
    expect(fs.readFileSync('pages/api/exports/index.js', 'utf8')).toContain('exportDateBounds(job.date_from, job.date_to, tz, rolloverHour)');
    expect(fs.readFileSync('pages/api/high-hands/index.js', 'utf8')).toContain('businessDayRange(String(date), timeZone, rolloverHour)');
  });
});

describe('weekly owner email weeks', () => {
  it('run on business days, rollover hour included', async () => {
    const { weeklyReportWindows } = await import('../../pages/api/internal/weekly-owner-report.js');
    // Each business day of the week starts at 4 AM Central (10:00Z) with a
    // 4 AM rollover, and at midnight (06:00Z) without one.
    const w = weeklyReportWindows({ timezone: 'America/Chicago' }, { business_day_rollover_hour: 4 }, new Date('2026-12-14T08:00:00.000Z'));
    expect(w.rolloverHour).toBe(4);
    expect(w.current.start.endsWith('T10:00:00.000Z')).toBe(true);
    expect(w.current.end.endsWith('T10:00:00.000Z')).toBe(true);
    const midnight = weeklyReportWindows({ timezone: 'America/Chicago' }, {}, new Date('2026-12-14T08:00:00.000Z'));
    expect(midnight.current.start.endsWith('T06:00:00.000Z')).toBe(true);
  });
});
