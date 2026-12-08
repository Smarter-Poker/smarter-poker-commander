/**
 * COPY A DAY LAW (2026-12-08)
 *
 * Table Captain's "Copy Days" copies a whole day's tournament schedule. Commander
 * could only copy one event at a time. These tests pin the day copy: same
 * wall-clock time across a daylight-saving change, events after midnight stay
 * after midnight, only directors may copy, and a repeat never duplicates.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shiftStartToDay, buildCloneRows } from '../../src/lib/commander/tournamentClone';
import { copyDayTargets } from '../../src/components/commander/tournaments/CopyDayModal';

const ROOT = join(__dirname, '..', '..');
const TZ = 'America/Chicago';

describe('shiftStartToDay', () => {
  it('keeps the venue wall-clock time across a DST change', () => {
    // 7:00 PM CDT on Sat 2026-10-31 copied to Sat 2026-11-07 (CST) is still 7:00 PM local.
    const out = shiftStartToDay('2026-11-01T00:00:00Z', '2026-10-31', '2026-11-07', TZ);
    expect(out.toISOString()).toBe('2026-11-08T01:00:00.000Z');
  });

  it('keeps an after-midnight start after midnight on the target day', () => {
    // Business day 2026-12-05 includes a 1:00 AM start on 12-06 (rollover 4 AM).
    const out = shiftStartToDay('2026-12-06T07:00:00Z', '2026-12-05', '2026-12-12', TZ);
    expect(out.toISOString()).toBe('2026-12-13T07:00:00.000Z');
  });

  it('refuses bad day keys', () => {
    expect(shiftStartToDay('2026-12-06T07:00:00Z', 'nope', '2026-12-12', TZ)).toBeNull();
  });
});

describe('copyDayTargets', () => {
  it('builds once, daily and weekly target lists, capped at 14', () => {
    expect(copyDayTargets('2026-12-10', 'once', 9)).toEqual(['2026-12-10']);
    expect(copyDayTargets('2026-12-10', 'daily', 3)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12']);
    expect(copyDayTargets('2026-12-10', 'weekly', 2)).toEqual(['2026-12-10', '2026-12-17']);
    expect(copyDayTargets('2026-12-10', 'weekly', 40)).toHaveLength(14);
    expect(copyDayTargets('', 'daily', 3)).toEqual([]);
  });
});

describe('buildCloneRows', () => {
  it('copies configuration, keeps registration offsets and drops clock state', () => {
    const source = {
      name: 'Daily Deepstack', venue_id: 7, buyin_amount: 100, paying_places: 9, status: 'running', current_level: 6,
      scheduled_start: '2026-12-05T18:00:00Z', registration_opens: '2026-12-05T17:00:00Z',
      settings: { theme: 'blue', clock_state: { running: true } },
    };
    const [row] = buildCloneRows(source, [new Date('2026-12-12T18:00:00Z')], { staff: { id: 's1', role: 'floor' } });
    expect(row).toMatchObject({
      name: 'Daily Deepstack', venue_id: 7, buyin_amount: 100, paying_places: 9,
      status: 'scheduled', current_level: 0, created_by: 's1',
      registration_opens: '2026-12-12T17:00:00.000Z', settings: { theme: 'blue' },
    });
  });
});

const db = { tournaments: [], inserted: [], audits: [] };

function query(table) {
  const filters = [];
  let pendingInsert = null;
  const run = () => {
    if (pendingInsert) {
      const rows = pendingInsert.map((r, i) => ({ id: `new-${db.inserted.length + i}`, ...r }));
      db.inserted.push(...rows);
      return { data: rows, error: null };
    }
    let rows = table === 'commander_tournaments' ? db.tournaments : [];
    for (const f of filters) rows = rows.filter(f);
    return { data: rows, error: null };
  };
  const chain = {
    select: () => chain,
    eq: (c, v) => { filters.push((r) => String(r[c]) === String(v)); return chain; },
    neq: (c, v) => { filters.push((r) => r[c] !== v); return chain; },
    gte: (c, v) => { filters.push((r) => r[c] >= v); return chain; },
    lt: (c, v) => { filters.push((r) => r[c] < v); return chain; },
    in: (c, v) => { filters.push((r) => v.includes(r[c])); return chain; },
    order: () => chain,
    insert: (rows) => { pendingInsert = rows; return chain; },
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (t) => query(t) }) }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: vi.fn(async () => db.staff) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async (a, o) => { db.audits.push(o.metadata); }) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 })),
}));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null, headersSent: false };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.headersSent = true; return res; };
  return res;
}

let handler;
beforeEach(async () => {
  vi.resetModules();
  db.staff = { id: 's1', venue_id: 7, role: 'floor' };
  db.inserted = [];
  db.audits = [];
  db.tournaments = [
    { id: 'a', venue_id: 7, name: 'Noon Turbo', status: 'completed', scheduled_start: '2026-12-05T18:00:00Z', settings: {} },
    { id: 'b', venue_id: 7, name: 'Late Night', status: 'scheduled', scheduled_start: '2026-12-06T07:00:00Z', settings: {} },
    { id: 'c', venue_id: 7, name: 'Cancelled One', status: 'cancelled', scheduled_start: '2026-12-05T20:00:00Z', settings: {} },
    { id: 'd', venue_id: 8, name: 'Other Room', status: 'scheduled', scheduled_start: '2026-12-05T19:00:00Z', settings: {} },
  ];
  handler = (await import('../../pages/api/tournaments/copy-day.js')).default;
});

describe('POST /api/commander/tournaments/copy-day', () => {
  it('copies every non-cancelled event of the venue day, then skips them on a repeat', async () => {
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { source_date: '2026-12-05', target_dates: ['2026-12-12'] } }, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.data.created).toBe(2);
    expect(db.inserted.map((r) => [r.name, r.scheduled_start, r.status, r.venue_id])).toEqual([
      ['Noon Turbo', '2026-12-12T18:00:00.000Z', 'scheduled', 7],
      ['Late Night', '2026-12-13T07:00:00.000Z', 'scheduled', 7],
    ]);

    db.tournaments.push(...db.inserted);
    const again = mockRes();
    await handler({ method: 'POST', headers: {}, body: { source_date: '2026-12-05', target_dates: ['2026-12-12'] } }, again);
    expect(again.statusCode).toBe(200);
    expect(again.body.data).toMatchObject({ created: 0, skipped: 2 });
    expect(db.inserted).toHaveLength(2);
  });

  it('refuses dealer and cashier sessions', async () => {
    db.staff = { id: 's2', venue_id: 7, role: 'dealer' };
    const res = mockRes();
    await handler({ method: 'POST', headers: {}, body: { source_date: '2026-12-05', target_dates: ['2026-12-12'] } }, res);
    expect(res.statusCode).toBe(403);
    expect(db.inserted).toHaveLength(0);
  });

  it('rejects copying a day onto itself and empty days', async () => {
    const self = mockRes();
    await handler({ method: 'POST', headers: {}, body: { source_date: '2026-12-05', target_dates: ['2026-12-05'] } }, self);
    expect(self.statusCode).toBe(400);
    const empty = mockRes();
    await handler({ method: 'POST', headers: {}, body: { source_date: '2026-12-01', target_dates: ['2026-12-08'] } }, empty);
    expect(empty.statusCode).toBe(404);
  });
});

describe('single-event copy is a director action too', () => {
  it('clone.js denies non-directors before creating anything', () => {
    const src = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/clone.js'), 'utf8');
    const guard = src.indexOf('denyNonDirector(res, staff)');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(src.indexOf(".insert(rows)"));
  });
});
