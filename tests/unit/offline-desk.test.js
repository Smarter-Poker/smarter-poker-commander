// @vitest-environment jsdom
/**
 * Desk Keeps Working When The Internet Drops.
 * Waitlist adds, arrivals and member check-ins wait on the device and replay in
 * order, once, for the person and room that made them. The cage waits for
 * nothing: with no internet every cage write is refused with one plain message.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));

const read = (path) => readFileSync(join(__dirname, '..', '..', path), 'utf8');
const STAFF = { venue_id: 7, id: 'staff-1', user_id: 'user-1', role: 'cashier' };
const JORDAN = { id: 'm-1', first_name: 'Jordan', last_name: 'Rivers' };
const OP1 = '11111111-1111-4111-8111-111111111111';
const OP2 = '22222222-2222-4222-8222-222222222222';
const OP3 = '33333333-3333-4333-8333-333333333333';
const answer = (status, json = { success: status < 300 }) => ({ ok: status < 300, status, json: async () => json });
const signIn = (over = {}) => window.localStorage.setItem('commander_staff', JSON.stringify({ ...STAFF, ...over }));

let q;
let checkin;
let cage;
let network;
let onLine;
async function load() {
  vi.resetModules();
  q = await import('../../src/lib/commander/offlineQueue.js');
  ({ queueOfflineCheckin: checkin } = await import('../../src/lib/commander/offlineEnqueue.js'));
  cage = await import('../../src/lib/commander/cageFetch.js');
  ({ commanderFetch: network } = await import('../../src/lib/commander/commanderFetch'));
  network.mockReset();
}

beforeEach(async () => {
  window.localStorage.clear();
  signIn();
  onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  await load();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the queue', () => {
  it('keeps a check-in across a reload and replays oldest first with each ID', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const base = Date.now() - 60_000;
    vi.setSystemTime(base);
    await checkin(JORDAN, OP1);
    vi.setSystemTime(base + 500);
    await q.enqueueIdbMutation({ id: OP2, idempotency_key: OP2, action_type: 'waitlist_join', body: { client_entry_id: OP2 } });
    vi.setSystemTime(base + 1000);
    await q.enqueueIdbMutation({ id: OP3, idempotency_key: OP3, method: 'PATCH', url: '/api/commander/waitlist/w-1', action_type: 'waitlist_checkin', body: { checked_in_at: 'then' } });
    await load();
    expect((await q.currentClubOfflineActions()).map((r) => r.label)).toContain('Check In Jordan R.');
    const send = vi.fn(async () => answer(200));
    expect(await q.flushOfflineQueue(send)).toMatchObject({ flushed: 3, remaining: 0 });
    expect(send.mock.calls.map(([url, init]) => [init.method, url, init.headers['X-Idempotency-Key']])).toEqual([
      ['POST', '/api/commander/members/checkin', OP1],
      ['POST', '/api/commander/waitlist', OP2],
      ['PATCH', '/api/commander/waitlist/w-1', OP3],
    ]);
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ member_id: 'm-1', operation_id: OP1 });
  });

  it('a scan and a press for the same member are one check-in', async () => {
    expect(await checkin(JORDAN)).toEqual({ ok: true });
    expect(await checkin(JORDAN, OP1)).toEqual({ ok: true, alreadyQueued: true });
    expect(await q.listIdbMutations()).toHaveLength(1);
  });

  it('refuses a restricted member and a device with nobody signed in', async () => {
    for (const bad of [{ is_banned: true }, { self_excluded: true }, { membership_status: 'Suspended' }]) {
      expect((await checkin({ ...JORDAN, ...bad })).ok).toBe(false);
    }
    window.localStorage.removeItem('commander_staff');
    expect((await checkin(JORDAN)).ok).toBe(false);
    signIn();
    expect(await q.listIdbMutations()).toEqual([]);
  });

  it('replays only for the person and room that queued it, asked again before every send', async () => {
    await checkin(JORDAN, OP1);
    await checkin({ ...JORDAN, id: 'm-2' }, OP2);
    const send = vi.fn(async () => { signIn({ id: 'staff-2', user_id: 'user-2' }); return answer(200); });
    signIn({ venue_id: 8 });
    await q.flushOfflineQueue(send);
    signIn({ id: 'staff-2', user_id: 'user-2' });
    await q.flushOfflineQueue(send);
    expect(send).not.toHaveBeenCalled();
    signIn();
    // Another person signs in while the first item is being sent.
    expect(await q.flushOfflineQueue(send)).toMatchObject({ flushed: 1, remaining: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stops when the connection drops again, so the order holds', async () => {
    await checkin(JORDAN, OP1);
    await checkin({ ...JORDAN, id: 'm-2' }, OP2);
    const send = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    expect(await q.flushOfflineQueue(send)).toMatchObject({ flushed: 0, remaining: 2 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('two tabs never replay together', async () => {
    const held = [];
    const request = vi.fn(async (name, run) => { held.push(name); return run(); });
    vi.stubGlobal('navigator', { onLine: true, locks: { request } });
    try {
      await checkin(JORDAN, OP1);
      await q.flushOfflineQueue(async () => answer(200));
    } finally { vi.unstubAllGlobals(); }
    expect(held).toEqual(['commander-offline-replay']);
  });

  it('never stores the session, and never queues a write approved by a PIN', async () => {
    const base = { url: '/api/commander/waitlist', action_type: 'waitlist_join' };
    await q.enqueueIdbMutation({ ...base, headers: { Authorization: 'token-1', 'x-staff-session': 'sig-1' }, body: { a: 1 } });
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/token-1|sig-1/);
    expect(await q.enqueueIdbMutation({ ...base, headers: { 'x-staff-override': '{"sig":"s"}' } })).toBeNull();
    expect(await q.enqueueIdbMutation({ ...base, body: { override_staff_session: { sig: 's' } } })).toBeNull();
    expect(await q.enqueueIdbMutation({ ...base, body: { staff_pin: '4821' } })).toBeNull();
  });

  it('a full queue refuses the new entry and says so; the oldest is still there', async () => {
    for (let i = 0; i < q.MAX_QUEUE_ITEMS; i += 1) await q.enqueueIdbMutation({ id: `n${i}`, action_type: 'waitlist_join', body: { i } });
    onLine.mockReturnValue(false);
    const { resilientWrite } = await import('../../src/lib/commander/resilientWrite.js');
    const over = await resilientWrite('/api/commander/waitlist', { method: 'POST', body: {} }, { actionType: 'waitlist_join' });
    expect(over).toMatchObject({ ok: false, queuedOffline: false, data: { success: false } });
    expect((await q.listIdbMutations())[0].id).toBe('n0');
  });
});

describe('nothing is dropped without staff seeing it', () => {
  it('a refused entry stays listed with its reason until dismissed', async () => {
    await checkin(JORDAN, OP1);
    await q.flushOfflineQueue(async () => answer(403, { success: false, error: 'Member Is Self-Excluded - Cannot Check In' }));
    expect(await q.listIdbMutations()).toEqual([]);
    const [row] = await q.currentClubOfflineActions();
    expect(row).toMatchObject({ attention: true, label: 'Check In Jordan R.', reason: 'Member Is Self-Excluded - Cannot Check In' });
    q.dismissOfflineReceipt(row.id);
    expect(await q.currentClubOfflineActions()).toEqual([]);
  });

  it('an entry older than a day is listed, not sent and not forgotten', async () => {
    await q.enqueueIdbMutation({ id: 'old', action_type: 'waitlist_join', label: 'Add Casey', queuedAt: Date.now() - q.QUEUE_TTL_MS - 1000 });
    const send = vi.fn(async () => answer(200));
    await q.flushOfflineQueue(send);
    expect(send).not.toHaveBeenCalled();
    expect(await q.currentClubOfflineActions()).toEqual([expect.objectContaining({ outcome: 'Expired', attention: true, label: 'Add Casey' })]);
  });

  it('an expired sign-in keeps everything and asks for a new one', async () => {
    await checkin(JORDAN, OP1);
    await checkin({ ...JORDAN, id: 'm-2' }, OP2);
    const send = vi.fn(async () => answer(401));
    expect(await q.flushOfflineQueue(send)).toMatchObject({ signInRequired: true, held: 2, remaining: 2 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await q.currentClubOfflineActions()).every((r) => r.hold === 'needs_sign_in')).toBe(true);
  });

  it('a first send still being recorded is asked again later, not listed as refused', async () => {
    await checkin(JORDAN, OP1);
    await q.flushOfflineQueue(async () => answer(409, { success: false, error: { code: 'REQUEST_IN_PROGRESS', message: 'Wait' } }));
    expect(await q.listIdbMutations()).toHaveLength(1);
  });
});

describe('the cage needs the internet', () => {
  it('refuses a write offline before it leaves the device, and lets reads through', async () => {
    onLine.mockReturnValue(false);
    network.mockResolvedValue(answer(200));
    const sale = await cage.cageFetch('/api/commander/cashier', { method: 'POST', body: '{}' });
    expect(sale.status).toBe(424);
    expect((await sale.json()).error.message).toBe(cage.OFFLINE_CAGE_TEXT);
    const enroll = await cage.cageFetch('/api/commander/members/enroll', { method: 'POST' });
    expect((await enroll.json()).error.message).toBe(cage.OFFLINE_ENROLL_TEXT);
    expect(network).not.toHaveBeenCalled();
    await cage.cageFetch('/api/commander/cashier/drawers?venue_id=7');
    onLine.mockReturnValue(true);
    await cage.cageFetch('/api/commander/cashier', { method: 'POST' });
    expect(network).toHaveBeenCalledTimes(2);
  });

  const buyIn = async (setMessage) => {
    const { recordBuyIn } = await import('../../src/components/commander/cashier/cashierChipActions.js');
    const { createMoneyAttempts } = await import('../../src/lib/commander/moneyAttempt.js');
    const attempts = createMoneyAttempts(() => 'cashier_key');
    const onNetworkRetryAvailable = vi.fn();
    await recordBuyIn({ sig: 's' }, {
      venueId: 7, setMessage, setActionLoading: () => {}, selectedPlayer: { id: 'm-1', player_name: 'Jordan Rivers' }, setShowBuyIn: () => {},
      buyInAmount: '100', payMethod: 'cash', moneyAttemptsRef: { current: attempts }, trackAttempt: vi.fn(), onNetworkRetryAvailable,
    });
    return { attempts, onNetworkRetryAvailable };
  };

  it('an offline buy-in is refused plainly and never queued', async () => {
    onLine.mockReturnValue(false);
    const say = vi.fn();
    const { attempts, onNetworkRetryAvailable } = await buyIn(say);
    expect(say).toHaveBeenLastCalledWith({ type: 'error', text: cage.OFFLINE_CAGE_TEXT });
    expect(attempts.isOpen('cashier_key')).toBe(false);
    expect(onNetworkRetryAvailable).not.toHaveBeenCalled();
    expect(await q.listIdbMutations()).toEqual([]);
  });

  it('a buy-in whose answer is lost has one owner: Retry Same Attempt, not the queue as well', async () => {
    for (const lost of [() => Promise.reject(new TypeError('Failed to fetch')), async () => answer(503)]) {
      network.mockImplementation(lost);
      const { attempts, onNetworkRetryAvailable } = await buyIn(vi.fn());
      expect(attempts.isOpen('cashier_key')).toBe(true);
      expect(onNetworkRetryAvailable).toHaveBeenCalledWith(expect.objectContaining({ key: 'cashier_key' }));
      expect(await q.listIdbMutations()).toEqual([]);
    }
  });

  it('every cage window that writes goes through cageFetch', () => {
    const dir = 'src/components/commander/cashier/';
    for (const file of ['cashierChipActions.js', 'cashierMemberSales.js', 'cashierVoidAction.js', 'CashierCancelRegistrationModal.jsx', 'CashierDrawersModal.jsx',
      'CashierSeatAndTournamentModal.jsx', 'ChipFillRunnerDrawer.jsx', 'ChipPreorderQueuePanel.jsx', 'CashierPreorderPickupBanner.jsx', 'CageDownSlipEntry.jsx',
      'CageComplianceDrawer.jsx', 'CageVaultMarkersDrawer.jsx', 'useSatelliteVoucher.js']) {
      expect(read(dir + file), file).toMatch(/import \{ cageFetch as commanderFetch[^}]*\} from '..\/..\/..\/lib\/commander\/cageFetch'/);
      expect(read(dir + file), file).not.toMatch(/import \{ commanderFetch \}/);
    }
    expect(read('src/components/commander/members/AddMemberModal.jsx')).toContain("cageFetch('/api/commander/members/enroll'");
    // A stored registration key is not touched by a refusal made on this device.
    const seat = read(dir + 'CashierSeatAndTournamentModal.jsx');
    const register = seat.slice(seat.indexOf('const handleQuickRegisterTournament'));
    expect(register.indexOf('cageOffline()')).toBeLessThan(register.indexOf('resolveRegistrationKey('));
  });
});

describe('comps and high hands saved for a manual retry', () => {
  it('are not sent under another person', async () => {
    const pending = await import('../../src/lib/commander/offlineActionQueue.js');
    const item = pending.enqueuePendingAction(7, { url: '/api/commander/comps', body: { amount: 5 }, label: 'Comp' });
    const send = vi.fn(async () => answer(200));
    signIn({ id: 'staff-2', user_id: 'user-2' });
    expect(await pending.retryPendingAction(7, item.id, send)).toMatchObject({ ok: false, status: 403 });
    expect(send).not.toHaveBeenCalled();
    expect(pending.listPendingActions(7)).toHaveLength(1);
    signIn();
    expect((await pending.retryPendingAction(7, item.id, send)).ok).toBe(true);
  });
});

describe('the banner', () => {
  it('counts what waits, offers Sync Now when online, and lists what needs attention', async () => {
    const React = (await import('react')).default;
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { default: Banner } = await import('../../src/components/commander/shared/OfflineDeskBanner.jsx');
    const html = (props) => renderToStaticMarkup(React.createElement(Banner, props));
    const waiting = [{ id: 'a', outcome: 'Pending' }, { id: 'b', outcome: 'Pending' }];
    expect(html({ isOnline: false, rows: waiting })).toMatch(/Offline: Changes Will Sync When Reconnected.*2 Queued.*Stay Signed In/);
    expect(html({ isOnline: true, rows: waiting })).toContain('Sync Now');
    expect(html({ isOnline: true, rows: [] })).not.toContain('offline-desk-banner');
    const refused = html({ isOnline: true, rows: [{ id: 'c', outcome: 'Rejected (403)', attention: true, label: 'Check In Jordan R.', reason: 'Member Is Banned' }] });
    expect(refused).toMatch(/Needs Attention.*Check In Jordan R\..*Member Is Banned.*Dismiss/);
  });

  it('keeps trying while the room has Wi-Fi but no internet', () => {
    expect(read('src/components/commander/shared/CommanderPowerHost.jsx')).toMatch(/setInterval\(\(\) => \{\s+if \(navigator\.onLine !== false && rows\.some\(row => row\.outcome === 'Pending' && !row\.hold\)\) attemptFlush\(\);/);
  });
});
