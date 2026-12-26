import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LONGEST_SESSION_MINUTES,
  sessionDurationMinutes,
} from '../../pages/api/leaderboards/[id]/entries.js';
import { LONGEST_SESSION_MS } from '../../pages/api/analytics/daily.js';

describe('commander_analytics_daily and session duration overflow hardening', () => {
  it('widens commander_analytics_daily.avg_session_hours from numeric(4,2) to numeric(10,2)', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261226172418_widen_commander_analytics_daily_avg_session_hours.sql'
      ),
      'utf8'
    );
    expect(sql).toMatch(
      /ALTER\s+TABLE\s+public\.commander_analytics_daily\s+ALTER\s+COLUMN\s+avg_session_hours\s+TYPE\s+numeric\(\s*10\s*,\s*2\s*\)/i
    );
  });

  it('caps forgotten multi-day sessions to 24 hours in leaderboard sessionDurationMinutes', () => {
    expect(LONGEST_SESSION_MINUTES).toBe(LONGEST_SESSION_MS / 60000);
    // 311 hours (as seen on venue 3710 on 2026-12-12) must cap to 24 hours (1440 min).
    expect(sessionDurationMinutes({ total_time_minutes: 311 * 60 })).toBe(1440);
    expect(
      sessionDurationMinutes({
        started_at: '2026-12-12T10:00:00Z',
        ended_at: '2026-12-21T13:24:00Z',
      })
    ).toBe(1440);
    expect(
      sessionDurationMinutes({
        check_in_at: '2026-12-12T10:00:00Z',
        check_out_at: '2026-12-25T10:00:00Z',
      })
    ).toBe(1440);
    // Normal 4.5-hour session is preserved verbatim.
    expect(sessionDurationMinutes({ total_time_minutes: 270 })).toBe(270);
  });
});
