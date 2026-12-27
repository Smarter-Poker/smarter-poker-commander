// @vitest-environment jsdom
/**
 * What the Cashier is told about the floor (2026-12-24), and the parts that broke
 * once: each block names the failure it keeps from coming back.
 */
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auto = vi.fn();
const fetchMock = vi.fn();
vi.mock('../../src/lib/commander/receiptTemplates', async (real) => ({ ...await real(), autoPrintReceipt: (...a) => auto(...a) }));
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...a) => fetchMock(...a) }));

import { buyBackCloses, justBusted, tableCash } from '../../src/lib/commander/cashierFloor';
import { buyBackClosesText, isLastCall } from '../../src/lib/commander/cashierFloorText';
import { rebuySetupText } from '../../src/lib/commander/rebuySetupText';
import { addOnBoard } from '../../src/lib/commander/addOnBoard';
import { addonReceiptNotice, isOldPrintJob } from '../../src/lib/commander/roomPrinter';
import { roomPrinterOnline } from '../../src/lib/commander/roomPrinterStatus';
import { detectUnifiedAnomalies } from '../../src/lib/commander/anomalyAlerts';
import { unverifiedTournamentSeatRows } from '../../src/lib/commander/floorAttention';
import { printRebuyReceipt, REBUY_PRINT_TEXT } from '../../src/lib/commander/rebuyReceipt';
import { rememberRoomReceiptCopies, resolveConfiguredReceiptCopies } from '../../src/lib/commander/receiptCopyPolicy';
import { expectedDrawerCashFromSummary } from '../../src/lib/commander/expectedDrawerCash';
import { isTournamentCharge, voidTournamentCharge } from '../../src/lib/commander/cashier/cashierCompLedger';
import { tournamentUndoText } from '../../src/components/commander/cashier/cashierVoidAction';
import CashierClosingCheck, { closingCheckText } from '../../src/components/commander/cashier/CashierClosingCheck';
import { LiveTournamentBoard } from '../../src/components/commander/cashier/CashierLiveTournaments';
import AddOnBoard from '../../src/components/commander/td/AddOnBoard';

const NOW = Date.parse('2026-12-25T03:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const TURBO = { id: 't2', name: 'Turbo', status: 'running', play_level: 3, current_level: 2, buyin_amount: 50, buyin_fee: 10, starting_chips: 10000, current_entries: 20, players_remaining: 8,
  registration_open: false, rebuy_open: true, allows_rebuys: true, rebuy_amount: 40, rebuy_end_level: 6, max_rebuys: 2, unpaid_prizes: 0 };
const good = (data, status = 200) => new Response(JSON.stringify({ success: true, data }), { status });

beforeEach(() => { localStorage.clear(); fetchMock.mockReset(); auto.mockReset(); auto.mockResolvedValue({ printed: true, method: 'thermal' }); });
afterEach(cleanup);

describe('who just busted', () => {
  const out = (id, o = {}) => ({ id, tournament_id: 't2', player_name: id, status: 'eliminated', eliminated_at: ago(5), rebuy_count: 0, metadata: {}, ...o });
  it('lists players out in the last half hour who can still buy back, newest first', () => {
    const list = justBusted([TURBO], [
      out('early', { eliminated_at: ago(20) }), out('late', { eliminated_at: ago(1) }), out('gone', { eliminated_at: ago(45) }),
      out('paid', { payout_amount: 100 }), out('back', {}), { id: 'x', tournament_id: 't2', status: 'active', reentry_of: 'back' }, out('playing', { status: 'active' }),
    ], NOW);
    expect(list.t2.map((e) => e.id)).toEqual(['late', 'early']);
  });
  it('a press opens the rebuy on that player', () => {
    const onRebuy = vi.fn();
    const wally = { id: 'e7', player_name: 'Wally', status: 'eliminated', rebuy_count: 0, metadata: {} };
    render(h(LiveTournamentBoard, { venueId: 12, tournaments: [{ ...TURBO, just_busted: [wally] }], failed: false, onRebuy, onRegister: vi.fn(), onCashOut: vi.fn(), onRetry: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: 'Wally · Rebuy $50' }));
    expect(onRebuy.mock.calls[0]).toEqual([expect.objectContaining({ id: 't2' }), wally]);
  });
});

describe('how long rebuys stay open', () => {
  it('counts down, calls last call, and names the level when the clock is stopped', () => {
    const at = (min) => ({ level: 6, closes_at: new Date(NOW + min * 60000).toISOString() });
    expect(buyBackClosesText(at(42), NOW)).toBe('Rebuys Close In 42 Min');
    expect(buyBackClosesText(at(8), NOW)).toBe('Last Call: Rebuys Close In 8 Min');
    expect([isLastCall(at(8), NOW), isLastCall(at(42), NOW), isLastCall({ level: 6, closes_at: null }, NOW)]).toEqual([true, false, false]);
    expect(buyBackClosesText({ level: 6, closes_at: null }, NOW)).toBe('Rebuys Close After Level 6');
    expect(buyBackClosesText(null, NOW)).toBe('');
  });
  it('says nothing when nothing is open or rebuys never close', () => {
    expect(buyBackCloses({ ...TURBO, rebuy_end_level: null }, NOW)).toBeNull();
    expect(buyBackCloses({ ...TURBO, status: 'completed' }, NOW)).toBeNull();
  });
});

describe('add-on cash at the tables', () => {
  const row = (id, o = {}) => ({ id, amount: 50, payment_method: 'cash', voided_at: null, notes: `[MEMBER:m] Tournament Add-on: P (ID: ${id}0000000-0000-4000-8000-000000000000)`, ...o });
  const entry = (id, table) => ({ id: `${id}0000000-0000-4000-8000-000000000000`, metadata: { addon_table: table } });
  it('totals what no cashier has yet, by table; chips, voids and rebuys are not in it', () => {
    const cash = tableCash([row('1'), row('2'), row('3'), row('4', { payment_method: 'chips' }), row('5', { voided_at: 'x' }), row('6', { notes: 'Tournament Rebuy: P (ID: x)' }), row('7')],
      [{ transaction_id: '7' }], [entry('1', 4), entry('2', 4), entry('3', 2)]);
    expect(cash).toEqual({ total: 150, ids: ['1', '2', '3'], tables: [{ table: 2, amount: 50 }, { table: 4, amount: 100 }] });
  });
  it('is not expected in the drawer until it is received', () => {
    expect(expectedDrawerCashFromSummary({ opening_bank: 100, net_cash_flow: 500, cash_at_tables: 150 })).toBe(450);
  });
  it('Received sends exactly the add-ons shown, once', async () => {
    fetchMock.mockImplementation(async () => good({ received: 2, total: 100 }));
    const onRetry = vi.fn();
    render(h(LiveTournamentBoard, { venueId: 12, tournaments: [], failed: false, floor: { tableCash: { total: 100, ids: ['a', 'b'], tables: [{ table: 4, amount: 100 }] }, roomPrinter: null }, onRetry }));
    expect(screen.getByTestId('cashier-table-cash').textContent).toContain('Table 4 $100');
    const key = screen.getByRole('button', { name: 'Received $100' });
    fireEvent.click(key); fireEvent.click(key);
    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    const sent = fetchMock.mock.calls.filter(([url]) => String(url).includes('table-cash'));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0][1].body)).toEqual({ venue_id: 12, transaction_ids: ['a', 'b'] });
  });
});

describe('the room printer', () => {
  const db = (rows, error = null) => { const q = { select: () => q, eq: () => q, gte: () => q, limit: async () => ({ data: rows, error }) }; return { from: () => q }; };
  it('is on only when something prints Table Break by itself, and unknown is not off', async () => {
    expect(await roomPrinterOnline(db([{ auto_print: true, job_types: ['table_break'] }]), 1)).toBe(true);
    expect(await roomPrinterOnline(db([{ auto_print: true, job_types: ['buyin'] }, { auto_print: false, job_types: [] }]), 1)).toBe(false);
    expect(await roomPrinterOnline(db([]), 1)).toBe(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await roomPrinterOnline(db(null, { message: 'down' }), 1)).toBeNull();
  });
  it('a dealer is never told Sent when nothing is there to print it', () => {
    expect(addonReceiptNotice({ receipt_queued: true, room_printer_online: true })).toMatchObject({ ok: true });
    expect(addonReceiptNotice({ receipt_queued: true, room_printer_online: null })).toMatchObject({ ok: true });
    expect(addonReceiptNotice({ receipt_queued: true, room_printer_online: false })).toMatchObject({ ok: false, text: expect.stringContaining('Not On') });
    expect(addonReceiptNotice({ receipt_queued: false })).toMatchObject({ ok: false });
  });
  it('the Cashier is warned about slips that are waiting', () => {
    render(h(LiveTournamentBoard, { tournaments: [], failed: false, floor: { roomPrinter: { online: false, waiting: 3 } } }));
    expect(screen.getByTestId('cashier-room-printer').textContent).toContain('Receipts Waiting For The Room Printer: 3. It Is Not On');
  });
  it('a slip from yesterday never prints by itself', () => {
    expect([isOldPrintJob({ created_at: ago(7 * 60) }, NOW), isOldPrintJob({ created_at: ago(60) }, NOW)]).toEqual([true, false]);
  });
});

describe('receipts', () => {
  const fields = { playerName: 'Ada', receipt_kind: 'tournament_rebuy' };
  it('a second copy is marked REPRINT and counted; the first never is', async () => {
    await printRebuyReceipt(fields, { fetchImpl: vi.fn(), dedupeKey: 'k' });
    expect(auto.mock.calls[0][0].html).not.toContain('REPRINT');
    expect(auto.mock.calls[0][0].isReprint).toBe(false);
    await printRebuyReceipt(fields, { fetchImpl: vi.fn(), dedupeKey: 'k', isReprint: true });
    expect(auto.mock.calls[1][0].html).toContain('REPRINT');
    expect(auto.mock.calls[1][0]).toMatchObject({ isReprint: true, dedupeKey: 'k' });
  });
  it('sent to a room printer that is not on says so', async () => {
    auto.mockResolvedValue({ printed: false });
    const { where } = await printRebuyReceipt(fields, { fetchImpl: async () => good({ room_printer_online: false }, 201) });
    expect(where).toBe('waiting');
    expect(REBUY_PRINT_TEXT[where]).toContain('Not On');
  });
  it('the room\'s number of copies wins over this computer\'s own, and nonsense is ignored', () => {
    localStorage.setItem('commander_pos_print_settings', JSON.stringify({ receiptCopyCount: { tournament: 2, cashier: 2 } }));
    rememberRoomReceiptCopies(3);
    expect(resolveConfiguredReceiptCopies('tournament')).toHaveLength(3);
    for (const bad of [1, 9, '3', null, undefined]) rememberRoomReceiptCopies(bad);
    expect(resolveConfiguredReceiptCopies('cashier')).toHaveLength(3);
  });
});

describe('manager alerts', () => {
  const reprint = (n, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, action: 'receipt_reprint', actor_name: 'Dee', created_at: ago(i * 30), ...o }));
  const found = (rows) => detectUnifiedAnomalies({ audits: rows, auditLogs: rows, nowMs: NOW, now: NOW }).anomalies.filter((a) => a.alert_key === 'receipt_reprints');
  it('five reprints by one person in a day is reported, four is not', () => {
    expect(found(reprint(4))).toEqual([]);
    expect(found(reprint(5))).toEqual([expect.objectContaining({ severity: 'warning', detail: 'Dee Reprinted 5 Receipts Within 24 Hours.' })]);
  });
});

describe('a player who never sits down', () => {
  const since = (metadata) => unverifiedTournamentSeatRows({
    tournaments: [{ id: 't2', name: 'Turbo', status: 'running', actual_start: ago(180) }],
    entries: [{ id: 'e1', tournament_id: 't2', status: 'seated', player_name: 'Ada', table_number: 4, seat_number: 2, registered_at: ago(170), metadata }],
  }, NOW, {});
  it('is timed from the seat they were given last, not from the first buy-in', () => {
    const rows = since({});
    expect(JSON.stringify(rows)).toContain('Ada');
    for (const key of ['last_rebuy_at', 'seated_from_alternates_at', 'moved_at']) expect(since({ [key]: ago(1) }), key).toEqual([]);
  });
});

describe('voiding a rebuy or an add-on', () => {
  const row = { id: 'tx', venue_id: 1, type: 'buy_in', tournament_id: 't2', notes: '[MEMBER:m] Tournament Rebuy: Ada (ID: e1)' };
  it('knows one, and never mistakes a registration for one', () => {
    expect(isTournamentCharge(row)).toBe(true);
    expect(isTournamentCharge({ ...row, notes: 'Tournament Add-on: Ada (ID: e1)' })).toBe(true);
    expect(isTournamentCharge({ ...row, notes: 'Tournament: Turbo (ID: e1)' })).toBe(false);
  });
  it('goes through the one function that gives the seat back, and passes its refusal on', async () => {
    const rpc = vi.fn(async () => ({ data: { transaction: { id: 'tx' }, entry: { player_name: 'Ada', status: 'eliminated' }, kind: 'rebuy', undone: true }, error: null }));
    const done = await voidTournamentCharge({ rpc }, { row, actor: { id: 's' }, reason: 'Wrong Player' });
    expect(rpc).toHaveBeenCalledWith('commander_void_tournament_charge', { p_venue: 1, p_tx: 'tx', p_actor: 's', p_reason: 'Wrong Player' });
    expect(tournamentUndoText(done.extras.tournament_charge)).toBe('Ada Is Out Of The Tournament Again. Pick Up The Stack');
    const refused = await voidTournamentCharge({ rpc: async () => ({ data: null, error: { code: 'P0001', message: 'Void The Add-On First. It Was Taken After This Rebuy' } }) }, { row, actor: { id: 's' }, reason: 'x' });
    expect(refused).toMatchObject({ ok: false, status: 409 });
    expect(JSON.stringify(refused.body)).toContain('Void The Add-On First');
  });
  it('tells the cashier what happened to the player', () => {
    const say = (o) => tournamentUndoText({ player_name: 'Ada', kind: 'rebuy', undone: true, status: 'active', table_number: 4, seat_number: 2, ...o });
    expect(say({})).toBe('Ada Is At Table 4, Seat 2 With The Stack From Before');
    expect(say({ undone: false })).toContain('Only The Money Was Returned');
    expect(say({ kind: 'addon' })).toContain('Must Come Off The Table');
    expect(tournamentUndoText(null)).toBe('');
  });
});

describe('the money check before winners are paid', () => {
  const variance = (n) => ({ cash_in: { expected: 500, actual: 500 + n, variance: n } });
  it('names the difference, and is silent when the money matches', () => {
    expect(closingCheckText(variance(-40))).toBe('Money Taken Is $40.00 Less Than The Entries, Rebuys And Add-Ons Say');
    expect(closingCheckText(variance(20))).toContain('$20.00 More');
    expect([closingCheckText(variance(0)), closingCheckText(null)]).toEqual(['', '']);
  });
  it('is shown in the cash-out window, and a failed read is said', async () => {
    fetchMock.mockImplementation(async () => good({ variance: variance(-40) }));
    const { rerender } = render(h(CashierClosingCheck, { tournamentId: 't2' }));
    expect((await screen.findByTestId('cashier-closing-check')).textContent).toContain('$40.00 Less');
    fetchMock.mockImplementation(async () => { throw new Error('offline'); });
    rerender(h(CashierClosingCheck, { tournamentId: 't3' }));
    await waitFor(() => expect(screen.getByTestId('cashier-closing-check').textContent).toContain('Could Not Be Read'));
  });
});

describe('setting an event up', () => {
  const setup = { buyin_amount: 100, buyin_fee: 20, starting_chips: 15000, allows_rebuys: true, rebuy_amount: 80, rebuy_chips: 20000, rebuy_end_level: 6, max_rebuys: 2, late_registration_levels: 8 };
  it('says what a busted player will pay', () => {
    expect(rebuySetupText(setup)).toBe('Rebuy $100 For 20,000 Chips Through Level 6, 2 Per Player. Once Rebuys Are Used Or Closed, A New Entry Costs $120 Through Level 8.');
    expect(rebuySetupText({ ...setup, allows_rebuys: false })).toBe('Rebuys Are Off. A Busted Player Comes Back As A New $120 Entry Through Level 8.');
    expect(rebuySetupText({ ...setup, rebuy_end_level: null })).toContain('Rebuy $100');
    expect(rebuySetupText({ ...setup, rebuy_end_level: 0 })).toContain('Nobody Can Take One');
  });
});

describe('the add-on break', () => {
  const entries = [
    { id: 'a', status: 'active', player_name: 'Ada', table_number: 1, seat_number: 5, addon_taken: true }, { id: 'b', status: 'active', player_name: 'Bo', table_number: 1, seat_number: 2 },
    { id: 'c', status: 'eliminated', player_name: 'Cy', table_number: null, addon_taken: true }, { id: 'd', status: 'seated', player_name: 'Di', table_number: 2, seat_number: 1 },
  ];
  it('shows who has not taken it, table by table, and the money taken', () => {
    expect(addOnBoard(entries, 25)).toMatchObject({ taken: 1, players: 3, sold: 2, total: 50, tables: [{ table: 1, taken: 1, players: 2, waiting: [{ name: 'Bo', seat: 2 }] }, { table: 2, waiting: [{ name: 'Di' }] }] });
    const { container, rerender } = render(h(AddOnBoard, { tournament: { ...TURBO, allows_addon: true, addon_amount: 25 }, entries }));
    expect(container.textContent).toContain('1 Of 3 Players · $50 Sold');
    fireEvent.click(screen.getByRole('button', { name: 'Show Tables' }));
    expect(container.textContent).toContain('Not Taken: Bo (Seat 2)');
    rerender(h(AddOnBoard, { tournament: { ...TURBO, allows_addon: false }, entries }));
    expect(container.innerHTML).toBe('');
  });
});
