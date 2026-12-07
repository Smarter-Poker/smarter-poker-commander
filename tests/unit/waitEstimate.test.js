import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { minutesPerPosition, estimateWaitMinutes, DEFAULT_MINUTES_PER_POSITION } from '../../src/lib/commander/waitEstimate';

const at = (min) => new Date(Date.parse('2026-12-06T20:00:00Z') + min * 60000).toISOString();

describe('wait estimate from the room own history', () => {
  it('uses the typical gap between seatings', () => {
    // seatings 8 minutes apart
    expect(minutesPerPosition([0, 8, 16, 24, 32, 40, 48].map(at))).toBe(8);
  });

  it('ignores overnight gaps and one-off outliers', () => {
    const night1 = [0, 6, 12, 18].map(at);
    const night2 = [1440, 1446, 1452, 1458].map(at); // next day
    expect(minutesPerPosition([...night1, ...night2])).toBe(6);
  });

  it('says nothing with too little history, and the old default then stands', () => {
    expect(minutesPerPosition([0, 10].map(at))).toBeNull();
    expect(minutesPerPosition(null)).toBeNull();
    expect(estimateWaitMinutes(3, null)).toBe(3 * DEFAULT_MINUTES_PER_POSITION);
  });

  it('rounds to five minutes and never promises under five', () => {
    expect(estimateWaitMinutes(3, 8)).toBe(25);
    expect(estimateWaitMinutes(1, 2)).toBe(5);
    expect(estimateWaitMinutes(0, 8)).toBe(0);
  });

  it('keeps the pace inside a sane range', () => {
    expect(minutesPerPosition([0, 1, 2, 3, 4, 5, 6].map((m) => at(m * 0.5)))).toBe(2);
    expect(minutesPerPosition([0, 170, 340, 510, 680, 850].map(at))).toBe(60);
  });

  it('every place that quotes a wait uses it', () => {
    for (const f of ['pages/api/waitlist/index.js', 'pages/api/waitlist/public-join.js', 'pages/api/waitlist/venue/[venueId].js']) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src).toContain('estimateWaitMinutes(');
      expect(src).not.toMatch(/AVERAGE_WAIT_PER_POSITION|wl\.count \* 15/);
    }
  });
});
