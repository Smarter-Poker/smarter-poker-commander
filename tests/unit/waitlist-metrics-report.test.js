import { describe, expect, it, beforeEach, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import metrics from '../../pages/api/reports/waitlist-metrics';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));

const owner = staffRow('metrics-owner', 71, 'owner');
const query = { venue_id: 71, range: 'custom', start: '2026-12-10', end: '2026-12-10' };
const fixture = (id, created_at, seated_at) => ({ id, venue_id: 71, status: 'seated',
  game_type: 'NLH', stakes: '1/2', created_at, seated_at });

describe('waitlist metrics range and median', () => {
  beforeEach(() => {
    harness.reset({
      commander_staff: [owner],
      poker_venues: [{ id: 71, timezone: 'UTC' }],
      commander_waitlist: [
        fixture('first', '2026-12-10T00:00:00.000Z', '2026-12-10T00:02:00.000Z'),
        fixture('second', '2026-12-10T00:30:00.000Z', '2026-12-10T00:38:00.000Z'),
        fixture('next-day', '2026-12-11T00:00:00.000Z', '2026-12-11T00:09:00.000Z'),
        fixture('final-ms', '2026-12-10T23:59:59.999Z', null),
      ],
      commander_waitlist_history: [],
    });
  });

  it('excludes next midnight and averages the two middle wait durations', async () => {
    const result = await call(metrics, { headers: await staffHeader(owner), query });
    expect(result.statusCode).toBe(200);
    expect(result.body.data.summary.total_entries).toBe(3);
    expect(result.body.data.wait_times.median_minutes).toBe(5);
  });

  it('includes both source tables beyond a database response limit', async () => {
    for (let i = 0; i < 1002; i++) {
      const record = fixture(`record-${String(i).padStart(4, '0')}`, '2026-12-10T15:00:00Z', null);
      harness.db.tables.commander_waitlist.push(record);
      harness.db.tables.commander_waitlist_history.push({ ...record, was_seated: false });
    }
    harness.db.tables.commander_waitlist.sort((a, b) => a.id.localeCompare(b.id));
    const from = harness.db.client.from;
    harness.db.client.from = table => {
      const q = from(table);
      const limit = q.limit.bind(q);
      q.limit = requested => limit(Math.min(requested, 1000));
      return q;
    };
    const result = await call(metrics, { headers: await staffHeader(owner), query });
    expect(result.body.data.summary).toMatchObject({ total_entries: 2007, removed: 1002 });
    expect(result.body.data.hourly_demand[15]).toBe(1002);
  });

  it.each([{ start: '' }, { end: '2026-12-09' }, { end: 'invalid' }])('rejects invalid range %o', async invalid => {
    const result = await call(metrics, { headers: await staffHeader(owner), query: { ...query, ...invalid } });
    expect(result.statusCode).toBe(400);
  });
});
