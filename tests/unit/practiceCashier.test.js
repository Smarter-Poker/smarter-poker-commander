// @vitest-environment jsdom
/**
 * Practice Cashier (2026-12-18): the money of the imaginary room, and the wall
 * that keeps it apart from the real one. The trap this guards most closely: a
 * REAL sale waiting in the offline queue must never be sent into the practice
 * room, answered "recorded" there and dropped.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizeCashierDay } from '../../pages/api/cashier';
import { rawLedgerDrawer } from '../../src/lib/commander/cageReconciliationCheck';
import { classifyCashTxType } from '../../src/lib/commander/cageReport';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { PRACTICE_PIN, PRACTICE_REFUSAL, createPracticeRoom } from '../../src/lib/commander/practiceRoom';
import { installPracticeWall, practiceAllowsFetch } from '../../src/lib/commander/practiceWall';
import { enqueueIdbMutation, enqueueOfflineAction, flushOfflineQueue, listIdbMutations } from '../../src/lib/commander/offlineQueue';
import PracticeCashier from '../../src/components/commander/cashier/PracticeCashier';
import { resilientWrite } from '../../src/lib/commander/resilientWrite';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const push = { isReady: true, query: {}, replace: vi.fn() };
vi.mock('next/router', () => ({ useRouter: () => push }));
const seen = [];
function Cashier() {
  seen.push(Boolean(window.__cashierPractice));
  useEffect(() => () => { seen.push(`cleanup:${Boolean(window.__cashierPractice)}`); }, []);
  return null;
}

const STAFF = { id: 's1', user_id: 'u1', venue_id: 77, role: 'cashier' };
const override = { 'x-staff-override': '{"sig":"practice"}' };
let room;
const ask = (method, path, { query = {}, body = {}, headers = {}, key } = {}) => room.answer({
  method, path, query: method === 'GET' ? { venue_id: 'practice', ...query } : query, body: method === 'GET' ? {} : { venue_id: 'practice', ...body },
  headers: { ...override, ...headers, ...(key ? { 'x-idempotency-key': key } : {}) },
});
/** Every figure a screen can show for the drawer agrees with the rows, to the cent. */
const balanced = () => {
  const shown = ask('GET', 'cashier').body.summary;
  expect(shown.expected_cash_drawer).toBe(rawLedgerDrawer(room.ledger, room.openingBank, classifyCashTxType));
  const server = summarizeCashierDay(room.ledger);
  for (const key of Object.keys(server)) if (key in shown && key !== 'expected_cash_drawer') expect([key, shown[key]]).toEqual([key, server[key]]);
  return shown.expected_cash_drawer;
};
const penny = () => room.members.find((m) => m.first_name === 'Penny');
const buyIn = (amount, key, extra = {}) => ask('POST', 'cashier', { key, body: { type: 'buy_in', amount, player_name: 'Penny Practice', member_id: penny().id, payment_method: 'cash', ...extra } });

let network;
beforeEach(() => {
  room = createPracticeRoom();
  localStorage.clear(); sessionStorage.clear();
  localStorage.setItem('commander_staff', JSON.stringify(STAFF));
  network = vi.fn(async () => new Response('{"success":true,"data":{}}', { status: 200 }));
  window.fetch = network; globalThis.fetch = network;
  seen.length = 0;
  push.query = {};
});
afterEach(() => { delete window.__cashierPractice; });

describe('the practice room keeps honest books', () => {
  it('moves the drawer by exactly the cash of every task, and puts it back on a void', () => {
    const start = balanced();
    expect(start).toBe(2000 + 50 + 100 + 200);
    const sold = buyIn(300, 'cashier_key_1');
    expect(sold.status).toBe(201);
    expect(balanced()).toBe(start + 300);
    ask('POST', 'cashier', { key: 'cashier_key_2', body: { type: 'cash_out', amount: 125.5, player_name: 'Walk-Up', payment_method: 'cash' } });
    expect(balanced()).toBe(start + 174.5);
    buyIn(80, 'cashier_key_3', { payment_method: 'card' });
    ask('POST', 'cashier', { key: 'cashier_key_4', body: { type: 'chip_fill', amount: 400, table_number: 7, player_name: 'Table #7' } });
    expect(balanced(), 'cards and chips move no cash').toBe(start + 174.5);

    const time = ask('POST', 'cashier/prepaid', { key: 'prepaid_op-00001', body: { type: 'time_purchase', amount: 50, payment_method: 'cash', prepaid_card: { member_id: penny().id, minutes: 300, operation_id: 'op-00001' } } });
    expect(time.body).toMatchObject({ prepaid_settled: true, prepaid_balance: 420 });
    const plan = ask('GET', 'membership-plans').body.data.plans.find((p) => p.tier === 'monthly');
    const quote = ask('GET', 'memberships/lifecycle', { query: { member_id: penny().id, plan_id: plan.id } }).body.data.quote;
    expect(quote).toMatchObject({ kind: 'renewal', final_price: 40 });
    const before = penny().membership_expires;
    const sale = ask('POST', 'cashier/membership', { key: 'membership_op-00002', body: { type: 'membership', member_id: penny().id, plan_id: plan.id, operation_id: 'op-00002', amount: 40, payment_method: 'cash' } });
    expect(sale.body.membership_expires_at).toBe(quote.expires_at);
    expect(balanced()).toBe(start + 264.5);

    expect(ask('PATCH', 'cashier', { body: { transaction_id: sale.body.data.id, void_reason: 'x' } }).status, 'a membership is refunded through its own route').toBe(409);
    expect(ask('PATCH', 'cashier/membership', { body: { transaction_id: sale.body.data.id, void_reason: 'Wrong Plan' } }).body.data.void_transaction_id).toBeTruthy();
    expect(penny().membership_expires).toBe(before);
    expect(ask('PATCH', 'cashier/prepaid', { body: { transaction_id: time.body.data.id, void_reason: 'Wrong Player', prepaid_void: true } }).body.prepaid_balance).toBe(120);
    expect(ask('PATCH', 'cashier', { body: { transaction_id: sold.body.data.id, void_reason: 'Wrong Amount' } }).status).toBe(200);
    expect(balanced()).toBe(start - 125.5);
    expect(ask('PATCH', 'cashier', { body: { transaction_id: sold.body.data.id, void_reason: 'Again' } }).status).toBe(400);
    expect([...room.done]).toEqual(['buy_in', 'cash_out', 'refund']);
    expect([...room.bonusDone]).toEqual(['add_time', 'membership']);
  });

  it('updates openingBank via PATCH set_opening_bank, rejects invalid banks, and records all four bonus compliance drills', () => {
    const initial = ask('GET', 'cashier');
    expect(initial.body).toMatchObject({ day_closed: false, room_open: true });
    expect(room.bonusDone.size).toBe(0);

    // Without manager PIN override -> 403
    expect(ask('PATCH', 'cashier', { body: { action: 'set_opening_bank', opening_bank: 3000 }, headers: { 'x-staff-override': '' } }))
      .toMatchObject({ status: 403, body: { code: 'MANAGER_APPROVAL_REQUIRED' } });
    // Invalid / negative / out-of-range / non-numeric banks -> 400 INVALID_OPENING_BANK
    for (const bad of [-1, -0.01, 10000001, 'abc', '', '   ', null, undefined, true, false, [500]]) {
      expect(ask('PATCH', 'cashier', { body: { action: 'set_opening_bank', opening_bank: bad } }), String(bad))
        .toMatchObject({ status: 400, body: { code: 'INVALID_OPENING_BANK' } });
    }
    // Mismatched business_date -> 409 BUSINESS_DATE_CHANGED
    expect(ask('PATCH', 'cashier', { body: { action: 'set_opening_bank', opening_bank: 3000, business_date: '1999-01-01' } }))
      .toMatchObject({ status: 409, body: { code: 'BUSINESS_DATE_CHANGED' } });
    expect(room.openingBank).toBe(2000);

    // Over-threshold chip_fill (> $500) with manager PIN records dual_custody
    const freshRoom = createPracticeRoom();
    const askFresh = (method, path, { query = {}, body = {}, headers = {}, key } = {}) => freshRoom.answer({
      method, path, query: method === 'GET' ? { venue_id: 'practice', ...query } : query, body: method === 'GET' ? {} : { venue_id: 'practice', ...body },
      headers: { ...override, ...headers, ...(key ? { 'x-idempotency-key': key } : {}) },
    });
    expect(askFresh('POST', 'cashier', { key: 'cashier_fill_over_500', body: { type: 'chip_fill', amount: 750, table_number: 1, player_name: 'Table #1' } }).status).toBe(201);
    expect([...freshRoom.bonusDone]).toEqual(['dual_custody']);

    // Valid opening bank update ($0 and $3,250.50) updates summary & expected_cash_drawer cleanly
    expect(ask('PATCH', 'cashier', { body: { action: 'set_opening_bank', opening_bank: 0 } }).body.data.opening_bank).toBe(0);
    expect(balanced()).toBe(350);
    const savedBank = ask('PATCH', 'cashier', { body: { action: 'set_opening_bank', opening_bank: 3250.5 } });
    expect(savedBank).toMatchObject({ status: 200, body: { success: true, data: { opening_bank: 3250.5 } } });
    expect(room.openingBank).toBe(3250.5);
    expect(balanced()).toBe(3600.5);
    expect(room.bonusDone.has('dual_custody')).toBe(true);

    // Remaining three bonus drills: add_time, membership, payout
    expect(ask('POST', 'cashier/prepaid', { key: 'prepaid_bonus-01', body: { type: 'time_purchase', amount: 50, payment_method: 'cash', prepaid_card: { member_id: penny().id, minutes: 300, operation_id: 'bonus-01' } } }).status).toBe(201);
    const plan = ask('GET', 'membership-plans').body.data.plans.find((p) => p.tier === 'daily');
    const quote = ask('GET', 'memberships/lifecycle', { query: { member_id: penny().id, plan_id: plan.id } }).body.data.quote;
    expect(ask('POST', 'cashier/membership', { key: 'membership_bonus-02', body: { type: 'membership', member_id: penny().id, plan_id: plan.id, operation_id: 'bonus-02', amount: quote.final_price, payment_method: 'cash' } }).status).toBe(201);
    const [, turbo] = room.tournaments;
    const winner = room.entries.find((e) => e.payout_amount);
    expect(ask('POST', `tournaments/${turbo.id}/entries/${winner.id}/pay`, { body: { amount: 150 } }).status).toBe(200);

    expect([...room.bonusDone].sort()).toEqual(['add_time', 'dual_custody', 'membership', 'payout']);
    expect([...room.done]).toEqual([]);
  });

  it('registers, refuses a duplicate, refunds a cancelled entry and pays a prize once', () => {
    const start = balanced();
    const [nightly, turbo] = room.tournaments;
    const entry = { member_id: penny().id, player_name: 'Penny Practice', payment_method: 'cash', idempotency_key: 'reg-key-1' };
    const first = ask('POST', `tournaments/${nightly.id}/register`, { body: entry });
    expect(first.status).toBe(201);
    expect(ask('POST', `tournaments/${nightly.id}/register`, { body: entry }).body.data).toMatchObject({ replayed: true, entry: { id: first.body.data.entry.id } });
    expect(ask('POST', `tournaments/${nightly.id}/register`, { body: { ...entry, idempotency_key: 'reg-key-2' } }).body.error.code).toBe('ALREADY_REGISTERED');
    expect(balanced()).toBe(start + 100);
    const gone = ask('DELETE', `tournaments/${nightly.id}/entries`, { body: { entry_id: first.body.data.entry.id, reason: 'Wrong Event' } });
    expect(gone.body.data.refund).toEqual({ voided_count: 1, refunded_amount: 100 });
    expect(balanced()).toBe(start);

    const winner = room.entries.find((e) => e.payout_amount);
    const pay = `tournaments/${turbo.id}/entries/${winner.id}/pay`;
    expect(ask('POST', pay, { body: { amount: 1500 } }).body.error.code).toBe('AMOUNT_EXCEEDS_OWED');
    expect(ask('POST', pay, { body: { amount: 150 } }).status).toBe(200);
    expect(ask('POST', pay, { body: { amount: 150 } }).body.error.code).toBe('ALREADY_PAID');
    expect(balanced()).toBe(start - 150);
    expect(ask('POST', pay, { body: { action: 'void', reason: 'Wrong Player' } }).status).toBe(200);
    expect(balanced()).toBe(start);
  });

  it('a drawer holds its opening cash, its own sales and its bank moves, and the count is blind', () => {
    const drawer = ask('POST', 'cashier/drawers', { key: 'drawer_key_1', body: { action: 'open', opening_cash: 500 } }).body.data.drawer_id;
    expect(ask('POST', 'cashier/drawers', { key: 'drawer_key_2', body: { action: 'open', opening_cash: 500 } }).body.error.code).toBe('DRAWER_ALREADY_OPEN');
    const sold = buyIn(200, 'cashier_key_5');
    buyIn(60, 'cashier_key_6');
    ask('PATCH', 'cashier', { body: { transaction_id: sold.body.data.id, void_reason: 'Wrong Player' } });
    ask('POST', 'cashier/drawers', { key: 'drawer_key_3', body: { action: 'move', drawer_id: drawer, direction: 'drop', amount: 100 } });
    expect(ask('GET', 'cashier/drawers').body.data.drawers[0]).toMatchObject({ expected_cash: null, moves: -100 });
    const close = (counted_cash, note) => ask('POST', 'cashier/drawers', { body: { action: 'close', drawer_id: drawer, counted_cash, note } });
    const wrong = close(455);
    expect(wrong.body.error.code).toBe('VARIANCE_NOTE_REQUIRED');
    expect(JSON.stringify(wrong.body), 'the size of the difference is not given away').not.toMatch(/460|-5/);
    expect(ask('POST', 'cashier/drawers', { body: { action: 'reopen', drawer_id: drawer } }).status).toBe(200);
    expect(close(460).body.data).toMatchObject({ expected_cash: 460, variance: 0 });
    expect(room.done.has('drawer')).toBe(true);
    balanced();
  });

  it('refuses what the real cage refuses', () => {
    const rows = room.ledger.length;
    for (const amount of [0, -5, 'abc', '', null, 2000000]) expect(buyIn(amount, 'cashier_key_7').status, String(amount)).toBe(400);
    expect(buyIn(50).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(ask('POST', 'members/scan', { body: { qr_code: 'pr-1006' } })).toMatchObject({ status: 403, body: { code: 'MEMBER_BANNED' } });
    expect(ask('POST', 'members/scan', { body: { qr_code: 'PRACTICE-PR-1005' } }).body.data.member.id_expired).toBe(true);
    expect(ask('POST', 'members/scan', { body: { qr_code: '9999' } }).status).toBe(404);
    expect(ask('POST', 'staff/verify-pin', { body: { pin_code: '0000' } }).body.data).toMatchObject({ valid: false, staff: null });
    expect(ask('POST', 'staff/verify-pin', { body: { pin_code: PRACTICE_PIN } }).body.data.valid).toBe(true);
    const fill = { type: 'chip_fill', amount: 900, table_number: 1, player_name: 'Table #1' };
    expect(ask('POST', 'cashier', { key: 'cashier_key_8', body: fill, headers: { 'x-staff-override': '' } }).body.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(room.ledger).toHaveLength(rows);
    buyIn(50, 'cashier_key_9');
    expect(buyIn(50, 'cashier_key_9')).toMatchObject({ status: 200, body: { replayed: true } });
    expect(buyIn(51, 'cashier_key_9').body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(room.ledger).toHaveLength(rows + 1);
    expect(ask('GET', 'cashier', { query: { attempt_key: 'cashier_key_9' } }).body.data.recorded).toBe(true);
    expect(ask('GET', 'cashier', { query: { attempt_key: 'cashier_key_x' } }).body.data.recorded).toBe(false);
  });

  it('refuses everything it does not simulate, and anything meant for a real room', () => {
    for (const [method, path] of [['POST', 'print-jobs'], ['PUT', 'settings'], ['POST', 'tournaments'], ['DELETE', 'cashier'], ['GET', '__proto__'], ['GET', 'constructor'], ['POST', 'leagues'], ['DELETE', 'cashier/fills'],
      ['GET', 'reports/title31'], ['POST', 'close-day'], ['GET', 'members/export'], ['POST', 'members/f1c71000-0000-4000-8000-000000000005/erase'], ['POST', 'leagues/x/season'], ['GET', 'cashier/session-totals']]) {
      expect(ask(method, path), `${method} ${path}`).toMatchObject({ status: 403, body: { success: false, error: { message: PRACTICE_REFUSAL } } });
    }
    const rows = room.ledger.length;
    const real = room.answer({ method: 'POST', path: 'cashier', body: { venue_id: 77, type: 'buy_in', amount: 100, player_name: 'A Real Player' }, headers: { 'x-idempotency-key': 'real_sale_key' } });
    expect(real.status).toBe(403);
    expect(room.ledger).toHaveLength(rows);
  });
});

describe('the wall', () => {
  it('commanderFetch is answered by the room, and every other request is refused with an answer, never an error', async () => {
    const down = installPracticeWall({ room });
    expect((await (await commanderFetch('/api/commander/cashier?venue_id=practice&date=today', {})).json()).data).toHaveLength(4);
    expect((await commanderFetch('https://elsewhere.example/api/commander/cashier', { method: 'POST' })).status).toBe(403);
    for (const [url, init] of [['/api/commander/cashier', { method: 'POST' }], ['/api/commander/members/search?q=a'], ['/api/cashier'], ['http://127.0.0.1:18100/print-raw', { method: 'POST' }], ['https://db.supabase.co/rest/v1/commander_members']]) {
      const res = await window.fetch(url, init);
      expect(res.status, url).toBe(403);
      expect((await res.json()).error.message).toBe(PRACTICE_REFUSAL);
    }
    expect(network).not.toHaveBeenCalled();
    down();
    await commanderFetch('/api/commander/cashier?venue_id=77', {});
    expect(network, 'after practice the real room is asked again').toHaveBeenCalledTimes(1);
  });

  it('lets only room settings, sign-in and sign-out through', () => {
    const base = 'https://commander.smarter.poker/commander/cashier/practice';
    const passes = (url, method = 'GET') => practiceAllowsFetch(url, { method }, base);
    expect([passes('/api/commander/settings'), passes('/_next/data/x/commander/login.json'), passes('https://x.supabase.co/auth/v1/token', 'POST'), passes('/api/commander/admin/pin-logout', 'POST')]).toEqual([true, true, true, true]);
    for (const [url, method] of [['/api/commander/settings', 'PUT'], ['/api/commander/tournaments'], ['/api/commander/tables'], ['/api/commander/leagues'], ['https://smarter.poker/api/commander/cashier'], ['https://x.supabase.co/rest/v1/rpc/pay', 'POST'], ['/commander/cashier', 'POST']]) {
      expect(passes(url, method), `${method || 'GET'} ${url}`).toBe(false);
    }
  });

  it('keeps other tabs, the browser printer and station preferences out of it, and restores them all', () => {
    const posted = [];
    class Channel { constructor(name) { this.name = name; } postMessage(message) { posted.push([this.name, message]); } }
    window.BroadcastChannel = Channel;
    const print = vi.fn(); window.print = print;
    const note = vi.fn();
    const down = installPracticeWall({ room, note });
    for (const name of ['commander-sync', 'commander_cashier_customer_display', 'smarter_poker_bus', 'commander_auth_sync']) new Channel(name).postMessage(1);
    expect(posted).toEqual([['commander_auth_sync', 1]]);
    window.print();
    expect(print).not.toHaveBeenCalled();
    expect(note).toHaveBeenCalledWith('Printing Is Off In Practice');
    localStorage.setItem('commander_cashier_scan_mode_v1', 'cash_out');
    localStorage.setItem('commander_staff_lang', 'es');
    expect([localStorage.getItem('commander_cashier_scan_mode_v1'), localStorage.getItem('commander_staff_lang')]).toEqual([null, 'es']);
    const kept = window.fetch;
    down();
    window.print(); new Channel('commander-sync').postMessage(2); localStorage.setItem('commander_cashier_scan_mode_v1', 'cash_out');
    expect(print).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(2);
    expect(localStorage.getItem('commander_cashier_scan_mode_v1')).toBe('cash_out');
    expect(window.fetch).toBe(network);
    kept('/api/commander/cashier', { method: 'POST' });
    expect(network, 'a copy of the guarded fetch passes through once the wall is down').toHaveBeenCalledTimes(1);
  });

  it('a REAL queued sale stays queued through practice, then goes to the real room', async () => {
    const sale = { url: '/api/commander/cashier', method: 'POST', body: { venue_id: 77, type: 'buy_in', amount: 500, player_name: 'A Real Player' }, idempotency_key: 'real_sale_key', action_type: 'cashier_tx' };
    await enqueueIdbMutation(sale);
    enqueueOfflineAction({ url: '/api/commander/floor-calls', body: { venue_id: 77 } });
    const down = installPracticeWall({ room });
    expect(await flushOfflineQueue(commanderFetch)).toEqual({ flushed: 0, failed: 0, remaining: 0 });
    expect(await listIdbMutations()).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('commander_offline_write_queue'))).toHaveLength(1);
    down();
    expect((await flushOfflineQueue(commanderFetch)).flushed).toBe(2);
    expect(network.mock.calls[0][0]).toBe('/api/commander/cashier');
    expect(await listIdbMutations()).toHaveLength(0);
  });

  it('a flush already running when practice opens stops before its next sale and drops nothing', async () => {
    for (const n of [1, 2, 3]) await enqueueIdbMutation({ id: `q${n}`, queuedAt: Date.now() + n, url: '/api/commander/cashier', body: { venue_id: 77, n }, action_type: 'cashier_tx' });
    enqueueOfflineAction({ url: '/api/commander/floor-calls', body: { venue_id: 77 } });
    let down;
    const sent = vi.fn(async () => {
      // The second answer is the wall's refusal, met half way through a retry.
      if (sent.mock.calls.length === 2) { down = installPracticeWall({ room }); return new Response('{}', { status: 403 }); }
      return new Response('{}', { status: 200 });
    });
    const result = await flushOfflineQueue(sent);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(result.flushed).toBe(1);
    expect((await listIdbMutations()).map((item) => item.id)).toEqual(['q2', 'q3']);
    expect(JSON.parse(localStorage.getItem('commander_offline_write_queue'))).toHaveLength(1);
    down();
  });

  it('a practice sale is never queued, with or without a connection', async () => {
    const down = installPracticeWall({ room });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const sold = await resilientWrite('/api/commander/cashier', { method: 'POST', headers: { 'X-Idempotency-Key': 'practice_offline' }, body: { venue_id: 'practice', type: 'buy_in', amount: 20, player_name: 'Walk-Up' } }, { actionType: 'cashier_tx' });
    expect(sold).toMatchObject({ ok: true, queuedOffline: false });
    expect(await enqueueIdbMutation({ url: '/api/commander/cashier', body: {} })).toBeNull();
    expect(enqueueOfflineAction({ url: '/api/commander/cashier' })).toBeNull();
    expect(await listIdbMutations()).toHaveLength(0);
    online.mockRestore();
    down();
  });

  it('nothing prints and no drawer opens', async () => {
    const printRaw = vi.fn(async () => ({ ok: true, printed: true }));
    window.clubCommanderLanPrinter = { discover: vi.fn(), probe: vi.fn(), printRaw, kickDrawer: printRaw, printSilent: printRaw };
    localStorage.setItem('commander_lan_printer_config', JSON.stringify({ host: '192.168.1.50', port: 9100 }));
    const printer = await import('../../src/lib/commander/escposPrinter');
    const { autoPrintReceipt, printHtml } = await import('../../src/lib/commander/receiptTemplates');
    const note = vi.fn();
    const down = installPracticeWall({ room, note });
    expect(await printer.kickLanCashDrawer()).toMatchObject({ kicked: false, error: 'Printing Is Off In Practice' });
    expect(await printer.connectThermalPrinter()).toMatchObject({ connected: false });
    expect(await printer.printReceiptsDirect([{ title: 'x' }])).toMatchObject({ printed: false });
    expect(await printer.printEscPosReceipt({ title: 'x' })).toMatchObject({ printed: false });
    await printer.recordServerPrintAudit({ title: 'x' });
    await autoPrintReceipt({ html: '<p>x</p>', thermalReceipts: [{ title: 'x' }] });
    printHtml('<p>x</p>');
    expect(printRaw).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
    expect(printer.getOfflinePrintAuditQueue()).toEqual([]);
    expect(note).toHaveBeenCalledWith('Printing Is Off In Practice');
    down();
    expect((await printer.kickLanCashDrawer()).kicked).toBe(true);
    delete window.clubCommanderLanPrinter;
  });
});

describe('the practice page', () => {
  const mount = async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => { root.render(createElement(PracticeCashier, { Cashier })); });
    return { host, root };
  };

  it('puts the wall up before the Cashier renders and takes it down after its last cleanup', async () => {
    const { host, root } = await mount();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([true]));
    expect(host.textContent).toMatch(/Practice Cashier.*Nothing Here Is Real.*Practice PIN 1234/);
    await act(async () => { root.unmount(); });
    expect(seen.at(-1)).toBe('cleanup:true');
    expect(window.__cashierPractice).toBeUndefined();
    expect(window.fetch).toBe(network);
  });

  it('stands before the router is ready: the layout asks for things as soon as the page loads', async () => {
    push.isReady = false;
    const { root } = await mount();
    expect(seen).toEqual([]);
    for (const url of ['/api/commander/usage', '/api/commander/floor-calls']) expect((await commanderFetch(url, {})).status).toBe(403);
    expect(network).not.toHaveBeenCalled();
    push.isReady = true;
    await act(async () => { root.unmount(); });
    expect(window.__cashierPractice).toBeUndefined();
  });

  it('Start Over is a new room behind the same wall, and Bonus Compliance Drills sit beside the 16 tasks', async () => {
    const { host, root } = await mount();
    const sell = () => commanderFetch('/api/commander/cashier', { method: 'POST', headers: { 'X-Idempotency-Key': 'cashier_again' }, body: JSON.stringify({ venue_id: 'practice', type: 'buy_in', amount: 10, player_name: 'Walk-Up' }) });
    const setBank = () => commanderFetch('/api/commander/cashier', { method: 'PATCH', headers: { 'x-staff-override': '{"sig":"practice"}' }, body: JSON.stringify({ venue_id: 'practice', action: 'set_opening_bank', opening_bank: 2500 }) });
    const count = async () => (await (await commanderFetch('/api/commander/cashier?venue_id=practice', {})).json()).total_count;
    await act(async () => { await sell(); await setBank(); });
    expect(await count()).toBe(5);
    expect(host.textContent).toContain('Tasks 1/16');
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Tasks 1/16')).click(); });
    const panel = host.querySelector('[data-testid="practice-tasks"]');
    expect(panel.querySelectorAll('li')).toHaveLength(16);
    expect(panel.textContent).toContain('Bonus Compliance Drills (1/4)');
    const bonusGroup = panel.querySelector('[role="group"][aria-label="Bonus Compliance Drills"]');
    expect(bonusGroup).toBeTruthy();
    expect(bonusGroup.querySelectorAll('[data-done]')).toHaveLength(1);
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Start Over')).click(); });
    expect(await count()).toBe(4);
    expect(host.textContent).toContain('Tasks 0/16');
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent.includes('Tasks 0/16')).click(); });
    expect(host.querySelector('[data-testid="practice-tasks"]').textContent).toContain('Bonus Compliance Drills (0/4)');
    await act(async () => { root.unmount(); });
  });

  it('a link for the real cashier is cleaned before anything opens', async () => {
    push.query = { member_id: 'x' };
    const { root } = await mount();
    expect(seen).toEqual([]);
    expect(push.replace).toHaveBeenCalledWith('/commander/cashier/practice');
    await act(async () => { root.unmount(); });
  });
});

describe('law: practice is asked first', () => {
  const read = (path) => readFileSync(path, 'utf8').replace(/\/\/.*$/gm, '');

  it('commanderFetch consults the practice switch before any network, TV or second-factor path', () => {
    const body = read('src/lib/commander/commanderFetch.js').split('export async function commanderFetch(')[1].split('\nexport ')[0];
    const ask = body.indexOf('if (w && window.__cashierPractice) return window.__cashierPractice(url, opts);');
    expect(ask).toBeGreaterThan(-1);
    for (const later of ['sharedCommanderFetch', 'loadLazy', 'await ']) expect(body.indexOf(later), later).toBeGreaterThan(ask);
  });

  it('every cashier file reaches the server through commanderFetch, so the switch covers all of them', () => {
    const dir = 'src/components/commander/cashier/';
    const files = ['pages/commander/cashier.js', ...readdirSync(dir).filter((name) => /\.jsx?$/.test(name)).map((name) => dir + name)];
    for (const file of files) {
      const source = read(file);
      expect(source, file).not.toMatch(/(?<![\w.])fetch\(|window\.fetch|sendBeacon|XMLHttpRequest/);
      expect(source, file).not.toMatch(/commander-shared\/lib\/commander\/commanderFetch/);
    }
  });

  it('the cashier under practice carries the practice venue, not the station venue', () => {
    expect(read('pages/commander/cashier.js')).toContain("const s = practiceOn() ? { venue_id: 'practice', venue_name: 'Practice Room' } : getStaffData();");
  });
});
