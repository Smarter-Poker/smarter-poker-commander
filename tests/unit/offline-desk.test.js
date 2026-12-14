// @vitest-environment jsdom
/**
 * Desk Keeps Working When The Internet Drops (2026-12-13).
 * The offline desk queue: persistence, ordered replay, idempotent replay
 * (exactly one charge), card actions blocked offline, cleared at sign-out,
 * and no ID data or PINs on the device.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const STAFF = { venue_id: 7, id: 'staff-1', user_id: 'user-1', role: 'cashier' };
const OP1 = '11111111-1111-4111-8111-111111111111';
const OP2 = '22222222-2222-4222-8222-222222222222';
const OP3 = '33333333-3333-4333-8333-333333333333';

let q;
let desk;
async function load() {
  vi.resetModules();
  q = await import('../../src/lib/commander/offlineQueue.js');
  desk = await import('../../src/lib/commander/offlineDesk.js');
}

const enrollBody = (over = {}) => ({
  venue_id: 7,
  first_name: 'Jordan',
  last_name: 'Rivers',
  date_of_birth: '1990-04-02',
  id_type: 'drivers_license',
  id_number: 'D1234-5678-9012',
  id_state: 'IL',
  id_expiry: '2030-01-01',
  email: 'jordan.rivers@example.com',
  phone: '312-555-0199',
  photo_url: 'data:image/jpeg;base64,AAAA',
  address: { street: '1 Main St', city: 'Oak Lawn', state: 'IL', zip: '60453' },
  notes: null,
  plan_id: '44444444-4444-4444-8444-444444444444',
  payment_method: 'cash',
  amount_collected: 50,
  staff_pin: '4821',
  operation_id: OP1,
  expired_id_override_pin: '9999',
  id_exception_pin: '8888',
  waiver_accepted: true,
  ...over,
});

/** A server that dedupes on the idempotency key, as the real routes do. */
function fakeServer({ dropFirstResponse = false } = {}) {
  const seen = new Map();
  const calls = [];
  let charges = 0;
  let dropped = false;
  const fetcher = vi.fn(async (url, init = {}) => {
    const headers = init.headers || {};
    const key = Object.entries(headers).find(([k]) => /idempotency-key$/i.test(k))?.[1];
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, key, body, headers });
    if (url.includes('/staff/verify-pin')) {
      const ok = body?.pin_code === '4821';
      return { ok, status: ok ? 200 : 401, json: async () => ({ success: ok, data: { valid: ok, staff: ok ? { id: 'staff-1', sig: 'signed' } : null } }) };
    }
    if (!seen.has(key)) {
      seen.set(key, true);
      if (/enroll|membership/.test(url)) charges += 1;
    }
    if (dropFirstResponse && !dropped) {
      dropped = true;
      throw new TypeError('Failed to fetch');
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  return { fetcher, calls, charges: () => charges, seen };
}

beforeEach(async () => {
  window.localStorage.clear();
  window.localStorage.setItem('commander_staff', JSON.stringify(STAFF));
  await load();
});

describe('offline desk queue', () => {
  it('persists queued desk actions across a page reload', async () => {
    expect((await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP1, name: 'Jordan R.' })).ok).toBe(true);
    await load(); // fresh modules, same device storage
    const items = await q.listIdbMutations();
    expect(items.map((i) => i.id)).toEqual([OP1]);
    expect(items[0].url).toBe('/api/commander/members/checkin');
    const rows = await q.currentClubOfflineActions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'Pending', label: 'Check In Jordan R.' });
  });

  it('replays in the order the desk queued them', async () => {
    const base = Date.now() - 60_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(base);
      await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP1, name: 'A' });
      vi.setSystemTime(base + 500);
      await q.enqueueIdbMutation({ id: OP2, url: '/api/commander/waitlist', action_type: 'waitlist_join', body: { client_entry_id: OP2 } });
      vi.setSystemTime(base + 1000);
      await desk.queueOfflineCheckin({ memberId: 'm-2', operationId: OP3, name: 'B' });
    } finally {
      vi.useRealTimers();
    }
    const server = fakeServer();
    const result = await q.flushOfflineQueue(server.fetcher);
    expect(result).toMatchObject({ flushed: 3, remaining: 0 });
    expect(server.calls.map((c) => c.key)).toEqual([OP1, OP2, OP3]);
    expect(server.calls[0].body).toEqual({ member_id: 'm-1', operation_id: OP1 });
    const rows = await q.currentClubOfflineActions();
    expect(rows.every((r) => r.outcome === 'Synced')).toBe(true);
  });

  it('an enrollment replayed after a dropped response is charged exactly once', async () => {
    expect((await desk.queueOfflineEnrollment(enrollBody())).ok).toBe(true);
    const server = fakeServer({ dropFirstResponse: true });
    const first = await q.flushOfflineQueue(server.fetcher);
    expect(first.remaining).toBe(1); // response lost: kept, not dropped
    const second = await q.flushOfflineQueue(server.fetcher);
    expect(second).toMatchObject({ flushed: 1, remaining: 0 });
    expect(server.calls).toHaveLength(2);
    expect(new Set(server.calls.map((c) => c.key))).toEqual(new Set([`membership_${OP1}`]));
    expect(server.calls.every((c) => c.body.operation_id === OP1)).toBe(true);
    expect(server.charges()).toBe(1);
    // The PIN reaches the server from memory; the ID fields never do.
    expect(server.calls[0].body.staff_pin).toBe('4821');
    expect(server.calls[0].body.id_number).toBeUndefined();
    expect(server.calls[0].body.notes).toContain(desk.RESCAN_ID_NOTE);
    expect(server.calls[0].body.email).toBe('jordan.rivers@example.com');
  });

  it('a cash renewal replays once with a server-checked PIN', async () => {
    const body = { venue_id: 7, player_name: 'Jordan Rivers', type: 'membership', member_id: 'm-1', plan_id: 'p-1', operation_id: OP2, amount: 50, payment_method: 'cash' };
    expect((await desk.queueOfflineRenewal(body, { pin: '4821' })).ok).toBe(true);
    const server = fakeServer({ dropFirstResponse: false });
    await q.flushOfflineQueue(server.fetcher);
    await q.flushOfflineQueue(server.fetcher);
    const sale = server.calls.filter((c) => c.url.includes('/cashier/membership'));
    expect(sale).toHaveLength(1);
    expect(sale[0].key).toBe(`membership_${OP2}`);
    expect(sale[0].headers['x-staff-override']).toContain('signed');
    expect(server.charges()).toBe(1);
  });

  it('blocks card payments offline and clubs that require ID images', async () => {
    const card = await desk.queueOfflineEnrollment(enrollBody({ payment_method: 'card' }));
    expect(card).toEqual({ ok: false, error: desk.OFFLINE_CARD_TEXT });
    const idRequired = await desk.queueOfflineEnrollment(enrollBody(), { requireIdImages: true });
    expect(idRequired).toEqual({ ok: false, error: desk.OFFLINE_ID_REQUIRED_TEXT });
    const renewCard = await desk.queueOfflineRenewal({ operation_id: OP2, payment_method: 'credit_card' }, { pin: '4821' });
    expect(renewCard.ok).toBe(false);
    expect(await q.listIdbMutations()).toEqual([]);
    // The cashier refuses voids, refunds, cash-outs and card buy-ins offline.
    const cashier = readFileSync(join(ROOT, 'pages/commander/cashier.js'), 'utf8');
    expect(cashier).toMatch(/if \(deviceOffline\(\) && !\(action === 'membership' && memberPayMethod === 'cash'\) && !\(action === 'buyin' && payMethod === 'cash'\)\)/);
    expect(cashier).toMatch(/const authorizeVoid = async \(event\) => \{\s+event\.preventDefault\(\);\s+if \(deviceOffline\(\)\)/);
    expect(cashier).toMatch(/allowOfflineQueue: payMethod === 'cash'/);
  });

  it('keeps no ID numbers, ID images, PINs or readable contact details on the device', async () => {
    await desk.queueOfflineEnrollment(enrollBody());
    await desk.queueOfflineRenewal({ venue_id: 7, player_name: 'J R', member_id: 'm', plan_id: 'p', operation_id: OP2, amount: 5, payment_method: 'cash', override_staff_session: { sig: 'x' } }, { override: { id: 's', sig: 'signed-override' } });
    const stored = JSON.stringify({ ...window.localStorage });
    for (const secret of ['D1234-5678-9012', '4821', '9999', '8888', 'data:image', 'jordan.rivers@example.com', '312-555-0199', '1990-04-02', 'signed-override', 'id_number', 'id_expiry']) {
      expect(stored).not.toContain(secret);
    }
    expect(desk.containsForbidden((await q.listIdbMutations()).map((i) => i.body))).toBe(false);
  });

  it('is cleared at sign-out, and PINs do not outlive the staff session', async () => {
    await desk.queueOfflineEnrollment(enrollBody());
    await q.flushOfflineQueue(async () => ({ ok: false, status: 409, json: async () => ({ error: 'Member Already Enrolled' }) }));
    await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP3, name: 'J R.' });
    const logout = await import('../../src/lib/commanderLogout.js');
    expect(logout.COMMANDER_IDB_DATABASES).toEqual(expect.arrayContaining(['commander_offline_v1', desk.KEY_DB_NAME]));
    expect(q.readQueueSecret(OP1)).toBeNull(); // settled items forget the PIN
    await desk.queueOfflineEnrollment(enrollBody({ operation_id: OP2 }));
    window.localStorage.removeItem('commander_staff');
    expect(q.readQueueSecret(OP2)).toBeNull();
    logout.purgeSensitiveOperatorStorageSync();
    await logout.purgeOfflineIndexedDB();
    window.localStorage.setItem('commander_staff', JSON.stringify(STAFF));
    expect(await q.listIdbMutations()).toEqual([]);
    expect(await q.currentClubOfflineActions()).toEqual([]);
    expect(Object.keys({ ...window.localStorage }).filter((k) => k.startsWith('commander_offline'))).toEqual([]);
  });
});

describe('needs attention, never silently dropped', () => {
  it('shows a refused replay with what happened until staff dismiss it', async () => {
    await desk.queueOfflineEnrollment(enrollBody());
    await q.flushOfflineQueue(async () => ({ ok: false, status: 409, json: async () => ({ success: false, error: 'This Member Was Enrolled On Another Device' }) }));
    const [row] = await q.currentClubOfflineActions();
    expect(row).toMatchObject({ attention: true, reason: 'This Member Was Enrolled On Another Device', label: 'Enroll Jordan R.' });
    q.dismissOfflineReceipt(row.id);
    expect(await q.currentClubOfflineActions()).toEqual([]);
  });

  it('an expired session keeps the queue and asks staff to sign in', async () => {
    await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP1, name: 'A' });
    await desk.queueOfflineCheckin({ memberId: 'm-2', operationId: OP2, name: 'B' });
    const send = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }));
    const result = await q.flushOfflineQueue(send);
    expect(result).toMatchObject({ signInRequired: true, remaining: 2, held: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    const rows = await q.currentClubOfflineActions();
    expect(rows.every((r) => r.hold === 'needs_sign_in' && r.outcome === 'Pending')).toBe(true);
  });

  it('after a reload an enrollment waits for the PIN, then syncs', async () => {
    await desk.queueOfflineEnrollment(enrollBody());
    q.clearQueueSecrets(); // what a reload does to memory
    const server = fakeServer();
    const held = await q.flushOfflineQueue(server.fetcher);
    expect(held).toMatchObject({ held: 1, remaining: 1 });
    expect(server.calls).toHaveLength(0);
    const [row] = await q.currentClubOfflineActions();
    expect(row).toMatchObject({ hold: 'needs_pin', attention: true });
    expect(desk.provideDeskPin(OP1, '4821')).toBe(true);
    expect(await q.flushOfflineQueue(server.fetcher)).toMatchObject({ flushed: 1, remaining: 0 });
    expect(server.charges()).toBe(1);
  });

  it('replays only for the venue and staff session that queued them', async () => {
    await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP1, name: 'A' });
    window.localStorage.setItem('commander_staff', JSON.stringify({ ...STAFF, venue_id: 8 }));
    const send = vi.fn();
    expect((await q.flushOfflineQueue(send)).remaining).toBe(1);
    expect(send).not.toHaveBeenCalled();
    window.localStorage.removeItem('commander_staff');
    expect((await desk.queueOfflineCheckin({ memberId: 'm-1', operationId: OP2 })).ok).toBe(false);
  });
});
