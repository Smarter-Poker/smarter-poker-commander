import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchVenueRolloverHour,
  fetchVenueBusinessContext,
  clearVenueTimeZoneCache,
  clearVenueRolloverCache,
} from '../../src/lib/commander/venueTimeZone';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function mockClient({ tz = 'America/Chicago', rollover = undefined } = {}) {
  return {
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          if (table === 'poker_venues') {
            return { data: { timezone: tz, state: 'TX' }, error: null };
          }
          if (table === 'commander_venue_settings') {
            return {
              data: rollover === undefined
                ? { desk_customization: {} }
                : { desk_customization: { tc_config: { business_day_rollover_hour: rollover } } },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
    },
  };
}

describe('business_day_rollover_hour and VIP win-back closeout', () => {
  beforeEach(() => {
    clearVenueTimeZoneCache();
  });

  it('reads tc_config.business_day_rollover_hour and falls back to 0 when unset', async () => {
    expect(await fetchVenueRolloverHour(mockClient({ rollover: undefined }), 9901)).toBe(0);
    expect(await fetchVenueRolloverHour(mockClient({ rollover: 4 }), 9902)).toBe(4);
    clearVenueRolloverCache(9902);
    expect(await fetchVenueRolloverHour(mockClient({ rollover: 6 }), 9902)).toBe(6);
    const ctx = await fetchVenueBusinessContext(mockClient({ tz: 'America/Los_Angeles', rollover: 5 }), 9903);
    expect(ctx).toEqual({ timeZone: 'America/Los_Angeles', rolloverHour: 5 });
  });

  it('wires fetchVenueBusinessContext into close-day, open-day, reports, and analytics', () => {
    for (const rel of [
      'pages/api/close-day.js',
      'pages/api/open-day.js',
      'pages/api/reports/daily.js',
      'pages/api/reports/summary.js',
      'pages/api/reports/revenue.js',
      'pages/api/analytics/daily.js',
      'pages/api/analytics/room-economics.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} should use fetchVenueBusinessContext`).toContain('fetchVenueBusinessContext');
      expect(src, `${rel} should pass rolloverHour`).toContain('rolloverHour');
    }
    expect(read('pages/api/settings.js')).toContain('clearVenueRolloverCache');
  });

  it('VIP win-back campaign credits comps idempotently and queues in-app notifications', () => {
    const src = read('pages/api/analytics/room-economics.js');
    expect(src).toContain("from('commander_comp_transactions')");
    expect(src).toContain("transaction_type: 'bonus'");
    expect(src).toContain("source_type: 'win_back_campaign'");
    expect(src).toContain("from('commander_notifications')");
    expect(src).toContain("notification_type: 'promotion'");
    expect(src).toContain("channel: 'in_app'");
    expect(src).toContain('skipped_duplicate');
  });
});
