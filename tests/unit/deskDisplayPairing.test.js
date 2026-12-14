/**
 * Counter Screen pairing and revocation (2026-12-13). Runs the real staff and
 * iPad handlers and the real auth.js against an in-memory settings table that
 * honours fn_commander_desk_patch's compare-on-updated_at contract.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'desk-display-test-staff-session-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'desk-display-test-service-key';

const db = { settings: new Map(), venues: new Map(), tick: 0 };
const STAFF = [];

function settingsQuery() {
  const filters = [];
  let notNullPath = null;
  const api = {
    select() { return api; },
    eq(col, val) { filters.push([col, val]); return api; },
    not(pathExpr, op, val) { if (op === 'is' && val === null) notNullPath = pathExpr; return api; },
    limit() { return Promise.resolve({ data: rows(), error: null }); },
    maybeSingle() { const r = rows(); return Promise.resolve({ data: r[0] || null, error: null }); },
    insert(row) {
      if (db.settings.has(String(row.venue_id))) return Promise.resolve({ error: { code: '23505' } });
      db.settings.set(String(row.venue_id), { venue_id: row.venue_id, desk_customization: row.desk_customization || {}, updated_at: `t${db.tick += 1}` });
      return Promise.resolve({ error: null });
    },
  };
  function rows() {
    let out = [...db.settings.values()];
    for (const [col, val] of filters) out = out.filter((r) => String(r[col]) === String(val));
    if (notNullPath) {
      const keys = notNullPath.split('->');
      out = out.filter((r) => {
        let cur = r[keys[0]];
        for (const k of keys.slice(1)) cur = cur && typeof cur === 'object' ? cur[k] : undefined;
        return cur !== undefined && cur !== null;
      });
    }
    return out.map((r) => structuredClone(r));
  }
  return api;
}

const fakeClient = {
  from(table) {
    if (table === 'commander_venue_settings') return settingsQuery();
    if (table === 'commander_staff') {
      const f = {};
      const q = {
        select() { return q; },
        eq(c, v) { f[c] = v; return q; },
        maybeSingle() {
          const row = STAFF.find((st) => st.id === f.id);
          return Promise.resolve({ data: row ? { ...row, is_active: true, permissions: null, pin_updated_at: null } : null, error: null });
        },
      };
      return q;
    }
    if (table === 'poker_venues') {
      let id = null;
      const q = {
        select() { return q; },
        eq(_c, v) { id = v; return q; },
        maybeSingle() { return Promise.resolve({ data: db.venues.get(String(id)) || null, error: null }); },
      };
      return q;
    }
    throw new Error(`unexpected table ${table}`);
  },
  rpc(fn, p) {
    if (fn !== 'fn_commander_desk_patch') throw new Error(`unexpected rpc ${fn}`);
    const row = db.settings.get(String(p.p_venue_id));
    if (!row) return Promise.resolve({ data: { ok: false, reason: 'no_row' }, error: null });
    if (p.p_expected_updated_at && p.p_expected_updated_at !== row.updated_at) {
      return Promise.resolve({ data: { ok: false, reason: 'desk_changed' }, error: null });
    }
    const [k1, k2] = p.p_path;
    const desk = { ...(row.desk_customization || {}) };
    if (k2) desk[k1] = { ...(desk[k1] || {}), [k2]: p.p_value };
    else if (p.p_value === null) delete desk[k1];
    else desk[k1] = p.p_value;
    row.desk_customization = structuredClone(desk);
    row.updated_at = `t${db.tick += 1}`;
    return Promise.resolve({ data: { ok: true, updated_at: row.updated_at }, error: null });
  },
  auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) },
};

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => fakeClient }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));

const { signStaffSession } = await import('../../src/lib/commander/auth');
const P = await import('../../src/lib/commander/deskDisplayPairing');
const { default: pairApi } = await import('../../pages/api/desk-display/pair.js');
const { default: deviceApi } = await import('../../pages/api/desk-display/device.js');

const ROOM_A = 12;
const ROOM_B = 34;
const CASHIER_A = { id: '00000000-0000-4000-8000-00000000000a', venue_id: ROOM_A, role: 'cashier' };
const CASHIER_B = { id: '00000000-0000-4000-8000-00000000000b', venue_id: ROOM_B, role: 'cashier' };
const DEALER_A = { id: '00000000-0000-4000-8000-00000000000d', venue_id: ROOM_A, role: 'dealer' };
STAFF.push(CASHIER_A, CASHIER_B, DEALER_A);

function makeRes() {
  const res = {
    statusCode: 200, body: null, headers: {}, headersSent: false,
    setHeader(k, v) { res.headers[k.toLowerCase()] = v; return res; },
    status(c) { res.statusCode = c; return res; },
    json(b) { res.body = b; res.headersSent = true; return res; },
  };
  return res;
}
function staffReq(staff, { method = 'POST', body = {}, query = {} } = {}) {
  return { method, body, query, url: '/api/commander/desk-display/pair', headers: { 'x-staff-session': JSON.stringify(signStaffSession(staff)) } };
}
function deviceReq(body, token) {
  return { method: 'POST', body, query: {}, url: '/api/commander/desk-display/device', headers: token ? { 'x-desk-display-token': token } : {} };
}
async function call(handler, req) {
  const res = makeRes();
  await handler(req, res);
  return res;
}

beforeEach(() => {
  db.settings.clear();
  db.venues.clear();
  db.venues.set(String(ROOM_A), { name: 'Club JAQK' });
  db.venues.set(String(ROOM_B), { name: 'Other Room' });
  db.settings.set(String(ROOM_A), { venue_id: ROOM_A, desk_customization: { unrelated_key: { keep: true } }, updated_at: 't0' });
});

describe('pairing state machine', () => {
  const NOW = 1_800_000_000_000;
  it('a code is single-use, expires, and one desk holds one iPad', () => {
    const issued = P.createPendingCode({}, { deskId: 'desk-aaaa', deskLabel: 'Front', now: NOW });
    expect(issued.code).toMatch(P.DESK_PAIR_CODE_RE);
    const first = P.claimPendingCode(issued.state, issued.code, { now: NOW + 1000 });
    expect(first.device.desk_id).toBe('desk-aaaa');
    expect(P.claimPendingCode(first.state, issued.code, { now: NOW + 2000 }).error).toBe('CODE_NOT_FOUND');

    const late = P.createPendingCode(first.state, { deskId: 'desk-aaaa', now: NOW });
    expect(P.claimPendingCode(late.state, late.code, { now: NOW + P.DESK_PAIR_CODE_TTL_MS + 1 }).error).toBe('CODE_NOT_FOUND');

    const again = P.createPendingCode(first.state, { deskId: 'desk-aaaa', now: NOW + 5000 });
    const second = P.claimPendingCode(again.state, again.code, { now: NOW + 6000 });
    expect(Object.keys(second.state.devices)).toEqual([second.pairing_id]);
    expect(second.pairing_id).not.toBe(first.pairing_id);
  });

  it('never issues an all-digit code (the claim lookup would read it as an array index)', () => {
    for (let i = 0; i < 2000; i += 1) expect(P.generatePairCode()).toMatch(/[A-Z]/);
    expect(P.createPendingCode({}, { deskId: 'desk-aaaa', code: '234567', now: NOW }).error).toBe('INVALID_CODE');
  });

  it('unpair removes the iPad and any waiting code for that desk only', () => {
    const a = P.createPendingCode({}, { deskId: 'desk-aaaa', now: NOW });
    const paired = P.claimPendingCode(a.state, a.code, { now: NOW });
    const b = P.createPendingCode(paired.state, { deskId: 'desk-bbbb', now: NOW });
    const out = P.unpairDesk(b.state, 'desk-aaaa', NOW);
    expect(out.removed).toBe(1);
    expect(Object.values(out.state.devices)).toHaveLength(0);
    expect(Object.values(out.state.pending).map((p) => p.desk_id)).toEqual(['desk-bbbb']);
  });

  it('tokens verify, reject tampering, and stop working once the pairing is gone', () => {
    const a = P.createPendingCode({}, { deskId: 'desk-aaaa', now: NOW });
    const paired = P.claimPendingCode(a.state, a.code, { now: NOW });
    const token = P.signDeskDisplayToken({ venueId: ROOM_A, deskId: 'desk-aaaa', pairingId: paired.pairing_id, pairedAt: NOW, now: NOW });
    const v = P.verifyDeskDisplayToken(token, NOW + 1000);
    expect(v.ok).toBe(true);
    expect(P.isTokenPairingActive(paired.state, v.payload, NOW)).toBe(true);
    const [prefix, body, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), vn: String(ROOM_B) })).toString('base64url');
    expect(P.verifyDeskDisplayToken(`${prefix}.${forged}.${sig}`).ok).toBe(false);
    expect(P.verifyDeskDisplayToken(token, NOW + P.DESK_DISPLAY_TOKEN_TTL_MS + 1).ok).toBe(false);
    expect(P.isTokenPairingActive(P.unpairDesk(paired.state, 'desk-aaaa', NOW).state, v.payload, NOW)).toBe(false);
  });

  it('the channel key is per pairing, per room, and cannot be computed from the code', () => {
    const k1 = P.deskChannelKey(ROOM_A, 'a'.repeat(32));
    expect(k1).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(P.deskChannelKey(ROOM_B, 'a'.repeat(32))).not.toBe(k1);
    expect(P.deskChannelKey(ROOM_A, 'b'.repeat(32))).not.toBe(k1);
    expect(() => P.deskChannelKey(ROOM_A, 'ABC234')).toThrow();
  });
});

describe('pairing and revocation through the real handlers', () => {
  it('staff code -> iPad claim -> status -> staff unpair -> iPad refused', async () => {
    const created = await call(pairApi, staffReq(CASHIER_A, { body: { action: 'create_code', desk_id: 'desk-front1', desk_label: 'Front Desk' } }));
    expect(created.statusCode).toBe(200);
    const { code } = created.body.data;
    expect(code).toMatch(P.DESK_PAIR_CODE_RE);
    expect(db.settings.get(String(ROOM_A)).desk_customization.unrelated_key).toEqual({ keep: true });

    const bad = await call(deviceApi, deviceReq({ action: 'claim', code: 'ZZZZZZ' }));
    expect(bad.statusCode).toBe(404);

    const claimed = await call(deviceApi, deviceReq({ action: 'claim', code: code.toLowerCase() }));
    expect(claimed.statusCode).toBe(200);
    const { token, channel_key: channelKey, venue_name: venueName, venue_id: venueId } = claimed.body.data;
    expect(venueName).toBe('Club JAQK');
    expect(venueId).toBe(ROOM_A);
    expect(JSON.stringify(claimed.body)).not.toMatch(/member|staff_id|cashier/i);
    expect(claimed.headers['cache-control']).toContain('no-store');

    const reused = await call(deviceApi, deviceReq({ action: 'claim', code }));
    expect(reused.statusCode).toBe(404);

    const deskView = await call(pairApi, staffReq(CASHIER_A, { method: 'GET', query: { desk_id: 'desk-front1' } }));
    expect(deskView.body.data).toMatchObject({ paired: true, channel_key: channelKey, pending: null });

    const ok = await call(deviceApi, deviceReq({ action: 'status' }, token));
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.channel_key).toBe(channelKey);

    const otherRoom = await call(pairApi, staffReq(CASHIER_B, { method: 'GET', query: { desk_id: 'desk-front1' } }));
    expect(otherRoom.body.data.paired).toBe(false);
    expect(otherRoom.body.data.channel_key).toBeNull();

    const unpaired = await call(pairApi, staffReq(CASHIER_A, { body: { action: 'unpair', desk_id: 'desk-front1' } }));
    expect(unpaired.statusCode).toBe(200);
    expect(unpaired.body.data.removed).toBe(1);

    const refused = await call(deviceApi, deviceReq({ action: 'status' }, token));
    expect(refused.statusCode).toBe(401);
    expect(refused.body.error.code).toBe('DESK_DISPLAY_UNPAIRED');
  });

  it('pairing a second iPad to the same desk revokes the first', async () => {
    const c1 = (await call(pairApi, staffReq(CASHIER_A, { body: { action: 'create_code', desk_id: 'desk-front1' } }))).body.data.code;
    const t1 = (await call(deviceApi, deviceReq({ action: 'claim', code: c1 }))).body.data.token;
    const c2 = (await call(pairApi, staffReq(CASHIER_A, { body: { action: 'create_code', desk_id: 'desk-front1' } }))).body.data.code;
    const second = (await call(deviceApi, deviceReq({ action: 'claim', code: c2 }))).body.data;
    expect((await call(deviceApi, deviceReq({ action: 'status' }, t1))).statusCode).toBe(401);
    expect((await call(deviceApi, deviceReq({ action: 'status' }, second.token))).statusCode).toBe(200);
  });

  it('roles that cannot enroll members cannot pair, and a missing or forged token is refused', async () => {
    const dealer = await call(pairApi, staffReq(DEALER_A, { body: { action: 'create_code', desk_id: 'desk-front1' } }));
    expect(dealer.statusCode).toBe(403);
    const anon = await call(pairApi, { method: 'GET', body: {}, query: { desk_id: 'desk-front1' }, headers: {} });
    expect(anon.statusCode).toBe(401);
    expect((await call(deviceApi, deviceReq({ action: 'status' }))).statusCode).toBe(401);
    expect((await call(deviceApi, deviceReq({ action: 'status' }, 'dd1.e30.AAAA'))).statusCode).toBe(401);
  });

  it('a room with no settings row can still pair', async () => {
    const created = await call(pairApi, staffReq(CASHIER_B, { body: { action: 'create_code', desk_id: 'desk-b1' } }));
    expect(created.statusCode).toBe(200);
    const claimed = await call(deviceApi, deviceReq({ action: 'claim', code: created.body.data.code }));
    expect(claimed.statusCode).toBe(200);
    expect(claimed.body.data.venue_id).toBe(ROOM_B);
  });
});
