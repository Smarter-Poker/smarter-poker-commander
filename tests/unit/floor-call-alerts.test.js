/**
 * Urgent floor call phone alerts: who is alerted, when, exactly once, and who
 * may start a sweep. web-push and the database are fakes; nothing is sent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mintRelayTicket } from '../../src/lib/relay/relayTicket.js';

const sendMock = vi.fn();
const pruneMock = vi.fn(async () => {});
vi.mock('../../src/lib/commander/webPushSender', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, sendWebPushNotification: (...a) => sendMock(...a), pruneExpiredVenueSettingsSubs: (...a) => pruneMock(...a) };
});
let fakeDb = null;
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeDb }));
const guardStaffMock = vi.fn();
const guardManagerMock = vi.fn();
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: (...a) => guardStaffMock(...a),
  guardManager: (...a) => guardManagerMock(...a),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));

const {
  runFloorCallAlerts, buildAlertPayload, floorCallUrl, RELAY_PURPOSE_FLOOR_CALL_ALERTS, ALERTS_SETTING,
} = await import('../../src/lib/commander/floorCallAlerts.js');
const { dueStages, nextDueMs, nextStage } = await import('../../src/lib/commander/floorCallAlertTiming.js');
const route = (await import('../../pages/api/internal/floor-call-alerts.js')).default;
const switchRoute = (await import('../../pages/api/floor-call-alerts.js')).default;

const ENV = { NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const NOW = Date.parse('2026-12-11T22:00:00Z');
const ago = (s) => new Date(NOW - s * 1000).toISOString();

/* ---- a tiny in-memory PostgREST: filters, a conditional update evaluated in one step ---- */
function makeDb(tables) {
  const calls = [];
  const match = (row, f) => f.every(([op, col, v]) => {
    const x = row[col];
    if (op === 'eq') return String(x) === String(v);
    if (op === 'lt') return (x ?? 0) < v;
    if (op === 'lte') return Date.parse(x) <= Date.parse(v);
    if (op === 'gte') return Date.parse(x) >= Date.parse(v);
    if (op === 'in') return v.map(String).includes(String(x));
    if (op === 'is') return x === v || (v === null && x == null);
    return true;
  });
  function from(table) {
    const f = [];
    let mode = 'select';
    let patch = null;
    let single = false;
    let row = null;
    const q = {
      select() { return q; },
      update(p) { mode = 'update'; patch = p; return q; },
      insert(r) { mode = 'insert'; row = r; return q; },
      eq(c, v) { f.push(['eq', c, v]); return q; },
      lt(c, v) { f.push(['lt', c, v]); return q; },
      lte(c, v) { f.push(['lte', c, v]); return q; },
      gte(c, v) { f.push(['gte', c, v]); return q; },
      in(c, v) { f.push(['in', c, v]); return q; },
      is(c, v) { f.push(['is', c, v]); return q; },
      order() { return q; },
      limit() { return q; },
      maybeSingle() { single = true; return q; },
      then(res, rej) {
        try {
          const rows = tables[table] || (tables[table] = []);
          calls.push({ table, mode, f, patch });
          if (mode === 'insert') { rows.push(row); return Promise.resolve({ data: null, error: null }).then(res, rej); }
          const hit = rows.filter((r) => match(r, f));
          if (mode === 'update') for (const r of hit) Object.assign(r, patch);
          const data = single ? (hit[0] ? { ...hit[0] } : null) : hit.map((r) => ({ ...r }));
          return Promise.resolve({ data, error: null }).then(res, rej);
        } catch (e) { return Promise.reject(e).then(res, rej); }
      },
    };
    return q;
  }
  return { from, calls, tables, rpc: async () => ({ data: { ok: true }, error: null }) };
}

const FLOOR_ON = '11111111-1111-4111-8111-111111111101';
const FLOOR_OFF = '11111111-1111-4111-8111-111111111102';
const MGR_ID = '11111111-1111-4111-8111-111111111103';
const OWNER_NOROW = '11111111-1111-4111-8111-111111111104';
const DEAD_OWNER = '11111111-1111-4111-8111-111111111105';
const DEALER_ON = '11111111-1111-4111-8111-111111111106';
const CANCELLED_OWNER = '11111111-1111-4111-8111-111111111107';
const sub = (staff_id, extra = {}) => ({ scope: 'floor_staff', staff_id, actor_role: 'floor', endpoint: `https://fcm.googleapis.com/fcm/send/${staff_id}`, endpoint_hash: `h-${staff_id}`, keys: { p256dh: 'k', auth: 'a' }, ...extra });

function room({ callAgeS = 70, stage = 0, status = 'pending', priority = 'urgent', roomOpen = true, setting } = {}) {
  const tc = {
    push_subscriptions: [
      sub(FLOOR_ON),
      sub(FLOOR_OFF),
      sub(MGR_ID, { actor_role: 'manager' }),
      sub(OWNER_NOROW, { actor_role: 'owner' }),
      sub(DEAD_OWNER, { actor_role: 'owner' }),
      sub(CANCELLED_OWNER, { actor_role: 'owner' }),
      sub(DEALER_ON, { actor_role: 'dealer' }),
      sub('not-a-uuid', { actor_role: 'floor' }),
      { scope: 'waitlist', endpoint: 'https://fcm.googleapis.com/x', waitlist_entry_id: 'w' },
      { scope: 'floor_staff', endpoint: 'https://fcm.googleapis.com/legacy' },
    ],
  };
  if (setting !== undefined) tc[ALERTS_SETTING] = setting;
  return makeDb({
    commander_floor_calls: [{ id: 'c1', venue_id: 9, table_number: 7, reason: 'chip_runner', priority, status, created_at: ago(callAgeS), urgent_alert_stage: stage }],
    commander_venue_settings: [{ venue_id: 9, room_open: roomOpen, desk_customization: { tc_config: tc } }],
    commander_staff: [
      { id: FLOOR_ON, venue_id: 9, role: 'floor', is_active: true },
      { id: FLOOR_OFF, venue_id: 9, role: 'floor', is_active: true },
      { id: MGR_ID, venue_id: 9, role: 'manager', is_active: true },
      { id: DEAD_OWNER, venue_id: 9, role: 'owner', is_active: false },
      { id: DEALER_ON, venue_id: 9, role: 'dealer', is_active: true },
    ],
    commander_subscriptions: [
      { venue_id: 9, owner_id: OWNER_NOROW, status: 'active' },
      { venue_id: 9, owner_id: CANCELLED_OWNER, status: 'canceled' },
    ],
    commander_time_clock: [
      { staff_id: FLOOR_ON, venue_id: 9, clock_out: null },
      { staff_id: DEALER_ON, venue_id: 9, clock_out: null },
      { staff_id: FLOOR_OFF, venue_id: 9, clock_out: ago(600) },
    ],
    cron_execution_log: [],
  });
}
const sentTo = () => sendMock.mock.calls.map((c) => c[0].endpoint.split('/').pop());

beforeEach(() => {
  sendMock.mockReset();
  sendMock.mockImplementation(async () => ({ ok: true, sent: 1 }));
  pruneMock.mockClear();
  guardStaffMock.mockReset();
});

describe('timing', () => {
  const call = (s, stage = 0, extra = {}) => ({ id: 'x', priority: 'urgent', status: 'pending', created_at: ago(s), urgent_alert_stage: stage, ...extra });
  it('is due at 60 s for stage 1 and 180 s for stage 2, never before', () => {
    expect(dueStages(call(59), NOW)).toEqual([]);
    expect(dueStages(call(60), NOW)).toEqual([1]);
    expect(dueStages(call(179, 1), NOW)).toEqual([]);
    expect(dueStages(call(180, 1), NOW)).toEqual([2]);
    expect(dueStages(call(200, 0), NOW)).toEqual([1, 2]);
    expect(dueStages(call(200, 2), NOW)).toEqual([]);
  });
  it('ignores claimed, resolved, non-urgent and stale calls', () => {
    for (const extra of [{ status: 'acknowledged' }, { status: 'en_route' }, { status: 'resolved' }, { status: 'cancelled' }, { priority: 'high' }]) {
      expect(dueStages(call(200, 0, extra), NOW)).toEqual([]);
    }
    expect(dueStages(call(31 * 60), NOW)).toEqual([]);
  });
  it('says when the next stage falls due', () => {
    expect(nextStage(call(20), NOW)).toEqual({ stage: 1, at: NOW + 40000 });
    expect(nextDueMs([call(20), call(100, 1)], NOW)).toBe(40000);
    expect(nextDueMs([call(100, 2)], NOW)).toBe(null);
  });
});

describe('payload', () => {
  it('names the table and minutes and opens the call on tap', () => {
    const p = buildAlertPayload({ id: 'c1', venue_id: 9, table_number: 7, reason: 'chip_runner' }, 1);
    expect(p.title).toBe('Table 7 Urgent Call Unclaimed 1 Min');
    expect(p.body).toBe('Chip Runner At Table 7. Tap To Open Floor Calls.');
    expect(p.data.url).toBe('/commander/floor-calls?callId=c1');
    expect(p.tag).toBe('floor-call-c1');
    expect(buildAlertPayload({ id: 'c1', table_number: 7, reason: 'floor' }, 2).title).toBe('Table 7 Urgent Call Unclaimed 3 Min');
    expect(floorCallUrl('a b')).toBe('/commander/floor-calls?callId=a%20b');
    for (const s of [p.title, p.body]) expect(s).not.toMatch(/—/);
  });
});

describe('sweep', () => {
  it('at 60 s alerts only floor staff on shift, records stage 1 and passes the payload', async () => {
    const db = room({ callAgeS: 70 });
    const out = await runFloorCallAlerts(db, { now: NOW, env: ENV });
    expect(sentTo()).toEqual([FLOOR_ON]);
    expect(sendMock.mock.calls[0][1].data.url).toBe('/commander/floor-calls?callId=c1');
    expect(sendMock.mock.calls[0][2]).toMatchObject({ ttl: 300, urgency: 'high' });
    expect(db.tables.commander_floor_calls[0].urgent_alert_stage).toBe(1);
    expect(out).toMatchObject({ sent: 1, next_due_ms: 110000 });
  });

  it('at 3 min escalates once to active managers and owners, never deactivated or cancelled owners', async () => {
    const db = room({ callAgeS: 185, stage: 1 });
    await runFloorCallAlerts(db, { now: NOW, env: ENV });
    expect(sentTo().sort()).toEqual([MGR_ID, OWNER_NOROW].sort());
    expect(sendMock.mock.calls[0][1].title).toBe('Table 7 Urgent Call Unclaimed 3 Min');
    expect(db.tables.commander_floor_calls[0].urgent_alert_stage).toBe(2);
  });

  it('never repeats a stage: a second run sends nothing', async () => {
    const db = room({ callAgeS: 70 });
    await runFloorCallAlerts(db, { now: NOW, env: ENV });
    await runFloorCallAlerts(db, { now: NOW + 5000, env: ENV });
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('two runs at the same moment send each stage once', async () => {
    const db = room({ callAgeS: 200 });
    await Promise.all([runFloorCallAlerts(db, { now: NOW, env: ENV }), runFloorCallAlerts(db, { now: NOW, env: ENV })]);
    const stages = sendMock.mock.calls.map((c) => c[1].data.stage);
    expect(stages.filter((s) => s === 1)).toHaveLength(1);
    expect(stages.filter((s) => s === 2)).toHaveLength(2); // mgr + owner, once each
    expect(sentTo().sort()).toEqual([FLOOR_ON, MGR_ID, OWNER_NOROW].sort());
  });

  it('claims with a conditional update that re-checks pending, urgent and the stage', async () => {
    const db = room({ callAgeS: 70 });
    await runFloorCallAlerts(db, { now: NOW, env: ENV });
    const upd = db.calls.find((c) => c.mode === 'update');
    expect(upd.patch).toEqual({ urgent_alert_stage: 1 });
    expect(upd.f).toEqual(expect.arrayContaining([['eq', 'status', 'pending'], ['eq', 'priority', 'urgent'], ['lt', 'urgent_alert_stage', 1]]));
  });

  it('a call claimed between selection and claim is not alerted', async () => {
    const db = room({ callAgeS: 70 });
    const realFrom = db.from;
    let claimedYet = false;
    db.from = (t) => {
      const q = realFrom(t);
      if (t === 'commander_floor_calls') {
        const upd = q.update;
        q.update = (p) => { if (!claimedYet) { claimedYet = true; db.tables.commander_floor_calls[0].status = 'acknowledged'; } return upd(p); };
      }
      return q;
    };
    const out = await runFloorCallAlerts(db, { now: NOW, env: ENV });
    expect(sendMock).not.toHaveBeenCalled();
    expect(out.alerts[0].skipped).toBe('already_alerted_or_claimed');
  });

  it('skips claimed, resolved and too-young calls', async () => {
    for (const opts of [{ status: 'acknowledged' }, { status: 'resolved' }, { callAgeS: 30 }]) {
      const db = room(opts);
      await runFloorCallAlerts(db, { now: NOW, env: ENV });
      expect(db.tables.commander_floor_calls[0].urgent_alert_stage).toBe(0);
    }
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('is quiet when the room is closed or switched off, and on by default', async () => {
    const closed = room({ roomOpen: false });
    expect((await runFloorCallAlerts(closed, { now: NOW, env: ENV })).skipped_rooms).toEqual({ 9: 'room_closed' });
    const off = room({ setting: false });
    expect((await runFloorCallAlerts(off, { now: NOW, env: ENV })).skipped_rooms).toEqual({ 9: 'switched_off' });
    expect(sendMock).not.toHaveBeenCalled();
    expect(closed.tables.commander_floor_calls[0].urgent_alert_stage).toBe(0);
    await runFloorCallAlerts(room({ setting: true }), { now: NOW, env: ENV });
    await runFloorCallAlerts(room({ roomOpen: null }), { now: NOW, env: ENV });
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('claims nothing when VAPID keys are missing, and a dry run claims nothing', async () => {
    const db = room({ callAgeS: 70 });
    expect((await runFloorCallAlerts(db, { now: NOW, env: {} })).skipped).toBe('vapid_unconfigured');
    const dry = await runFloorCallAlerts(db, { now: NOW, env: ENV, dry: true });
    expect(dry.alerts[0]).toMatchObject({ stage: 1, recipients: 1, skipped: 'dry_run' });
    expect(db.tables.commander_floor_calls[0].urgent_alert_stage).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('prunes a phone the push service says is gone', async () => {
    sendMock.mockImplementation(async () => ({ ok: false, expired: true, status: 410 }));
    await runFloorCallAlerts(room({ callAgeS: 70 }), { now: NOW, env: ENV });
    expect(pruneMock).toHaveBeenCalledWith(expect.anything(), 9, new Set([`h-${FLOOR_ON}`]));
  });
});

function reqRes({ headers = {}, body = {} } = {}) {
  const res = { statusCode: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  return [{ method: 'POST', headers, body }, res];
}

describe('route auth', () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    process.env.SUPABASE_JWT_SECRET = 'jwt-secret';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'pub';
    process.env.VAPID_PRIVATE_KEY = 'priv';
  });

  it('refuses without a ticket, with a wrong secret, purpose or body, and records ticketed refusals', async () => {
    fakeDb = room();
    for (const headers of [
      {},
      { authorization: 'Bearer anything' },
      { 'x-relay-ticket': mintRelayTicket('wrong', RELAY_PURPOSE_FLOOR_CALL_ALERTS, '') },
      { 'x-relay-ticket': mintRelayTicket('jwt-secret', 'commander-weekly-owner-report', '') },
      { 'x-relay-ticket': mintRelayTicket('jwt-secret', RELAY_PURPOSE_FLOOR_CALL_ALERTS, '{"dry":true}') },
    ]) {
      const [req, res] = reqRes({ headers });
      await route(req, res);
      expect(res.statusCode).toBe(401);
    }
    expect(sendMock).not.toHaveBeenCalled();
    expect(fakeDb.tables.cron_execution_log).toHaveLength(3);
    expect(fakeDb.tables.commander_floor_calls[0].urgent_alert_stage).toBe(0);
  });

  it('runs every room with a valid ticket and records the run', async () => {
    fakeDb = room({ callAgeS: 70 });
    const [req, res] = reqRes({ headers: { 'x-relay-ticket': mintRelayTicket('jwt-secret', RELAY_PURPOSE_FLOOR_CALL_ALERTS, '') } });
    await route(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sent: 1 });
    expect(fakeDb.tables.cron_execution_log[0]).toMatchObject({ job_name: '/commander/internal/floor-call-alerts', status: 'success' });
  });

  it('lets a staff session sweep its own room only, and refuses a bad session', async () => {
    fakeDb = room({ callAgeS: 70 });
    fakeDb.tables.commander_floor_calls.push({ id: 'other', venue_id: 4, table_number: 2, reason: 'floor', priority: 'urgent', status: 'pending', created_at: ago(70), urgent_alert_stage: 0 });
    guardStaffMock.mockImplementation(async () => ({ id: 'floor-on', venue_id: 9, role: 'floor' }));
    const [req, res] = reqRes({ headers: { 'x-staff-session': 'signed' } });
    await route(req, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, sent: 1, next_due_ms: 110000 });
    expect(fakeDb.tables.commander_floor_calls.find((c) => c.id === 'other').urgent_alert_stage).toBe(0);

    guardStaffMock.mockImplementation(async (_q, r) => { r.status(401).json({ success: false }); return null; });
    const [req2, res2] = reqRes({ headers: { 'x-staff-session': 'forged' } });
    await route(req2, res2);
    expect(res2.statusCode).toBe(401);
  });

  it('refuses other methods', async () => {
    const [req, res] = reqRes();
    req.method = 'GET';
    await route(req, res);
    expect(res.statusCode).toBe(405);
  });
});

describe('floor staff registration names the staff member', () => {
  it('push-subscribe stores staff_id on a floor_staff record', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../pages/api/notifications/push-subscribe.js', import.meta.url), 'utf8');
    expect(src).toMatch(/staff_id: staffId/);
    expect(src).toMatch(/verified\.staff\.id/);
  });
});

describe('room switch', () => {
  it('only a manager may turn it off, and it writes only its own key', async () => {
    fakeDb = room();
    const rpc = vi.fn(async () => ({ data: { ok: true }, error: null }));
    fakeDb.rpc = rpc;
    guardManagerMock.mockImplementation(async (_q, r) => { r.status(403).json({ success: false }); return null; });
    const [req, res] = reqRes({ body: { enabled: false } });
    req.method = 'PUT';
    await switchRoute(req, res);
    expect(res.statusCode).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    guardManagerMock.mockImplementation(async () => ({ id: 'mgr', venue_id: 9, role: 'manager' }));
    const [req2, res2] = reqRes({ body: { enabled: false } });
    req2.method = 'PUT';
    await switchRoute(req2, res2);
    expect(res2.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith('fn_commander_desk_patch', expect.objectContaining({ p_venue_id: 9, p_path: ['tc_config', ALERTS_SETTING], p_value: false }));

    const [req3, res3] = reqRes({ body: { enabled: 'no' } });
    req3.method = 'PUT';
    await switchRoute(req3, res3);
    expect(res3.statusCode).toBe(400);
  });

  it('reads as on by default', async () => {
    fakeDb = room();
    guardStaffMock.mockImplementation(async () => ({ id: 'floor-on', venue_id: 9, role: 'floor' }));
    const [req, res] = reqRes();
    req.method = 'GET';
    await switchRoute(req, res);
    expect(res.body).toEqual({ success: true, data: { enabled: true } });
  });
});
