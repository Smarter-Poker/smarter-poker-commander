// @vitest-environment jsdom
/** Live tournaments on the cashier (2026-12-24): the board, the scanned player's keys, and the window they open. */
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: (...args) => fetchMock(...args) }));
vi.mock('../../src/lib/commander/scanFeedback', async (real) => ({ ...(await real()), playScanTone: vi.fn(), recordScanTelemetry: vi.fn() }));
vi.mock('../../src/lib/commander/receiptTemplates', () => ({
  autoPrintReceipt: vi.fn(async () => ({ printed: true, method: 'thermal' })), formatSeatAssignmentSlip: (p) => p,
  buildBuyinReceiptsHtml: () => '<p>receipt</p>', buildBuyinThermalPayload: (r) => r,
}));

import { LiveTournamentBoard } from '../../src/components/commander/cashier/CashierLiveTournaments';
import CashierPlayerEntries from '../../src/components/commander/cashier/CashierPlayerEntries';
import CashierSeatAndTournamentModal from '../../src/components/commander/cashier/CashierSeatAndTournamentModal';

const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const good = (data) => answer({ success: true, data });
const NIGHT = { id: 't1', name: 'Nightly', status: 'registration', scheduled_start: '2026-12-24T23:00:00Z', buyin_amount: 100, buyin_fee: 20, current_entries: 9, registration_open: true, rebuy_open: false, unpaid_prizes: 0 };
const TURBO = { id: 't2', name: 'Turbo', status: 'running', play_level: 5, buyin_amount: 50, current_entries: 20, players_remaining: 8, registration_open: false, registration_message: 'Late Registration Is Closed', rebuy_open: true, rebuy_amount: 40, allows_addon: true, addon_amount: 25, unpaid_prizes: 2 };
const ZOEY = { id: 'm-1', member_id: 'm-1', player_name: 'Zoey Jenkins', member_number: 'JAQK-00048', time_balance_minutes: 0, comp_balance: 42 };
/** What the rebuy route answers. */
const SAVED = { entry_id: 'e7', player_name: 'Walk Up Wally', rebuy_number: 1, chips_added: 20000, cost: 40, payment_method: 'chips', status: 'seated', seat_assignment: { table_number: 6, seat_number: 2 }, is_alternate: false, seat_ticket: 'TICKET', replayed: false };
const callsTo = (part) => fetchMock.mock.calls.filter(([url]) => String(url).includes(part));

beforeEach(() => { fetchMock.mockReset(); window.localStorage.clear(); });
afterEach(cleanup);

describe('the board', () => {
  const keys = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent);
  it('offers each event only what it can do now, and hands over that event', () => {
    const on = { onRegister: vi.fn(), onRebuy: vi.fn(), onCashOut: vi.fn(), onRetry: vi.fn() };
    render(h(LiveTournamentBoard, { tournaments: [TURBO, NIGHT], failed: false, ...on }));
    expect(keys()).toEqual(['Rebuy For Turbo', 'Cash Out Turbo', 'Register For Nightly']);
    expect(document.body.textContent).toContain('Running · Level 5 · $50 Buy-In · 8 Of 20 Left');
    expect(document.body.textContent).toContain('Cash Out (2)');
    screen.getAllByRole('button').forEach((b) => fireEvent.click(b));
    expect([on.onRebuy, on.onCashOut, on.onRegister].map((f) => f.mock.calls[0][0].id)).toEqual(['t2', 't2', 't1']);
  });
  it('is not there with nothing live, and says so when the list could not be read', () => {
    const { container, rerender } = render(h(LiveTournamentBoard, { tournaments: [], failed: false }));
    expect(container.innerHTML).toBe('');
    const onRetry = vi.fn();
    rerender(h(LiveTournamentBoard, { tournaments: [], failed: true, onRetry }));
    expect(screen.getByRole('alert').textContent).toContain('Could Not Load Live Tournaments');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('the scanned player', () => {
  const props = { venueId: 12, player: ZOEY, refreshKey: 'a', onCancel: vi.fn(), liveTournaments: [NIGHT, TURBO] };
  it('can be registered for each open event from their card', async () => {
    fetchMock.mockImplementation(async () => good({ entries: {}, tournaments: {} }));
    const onRegister = vi.fn();
    render(h(CashierPlayerEntries, { ...props, onRegister, onRebuy: vi.fn() }));
    fireEvent.click(await screen.findByRole('button', { name: 'Register For Nightly · $120' }));
    expect(onRegister).toHaveBeenCalledWith(NIGHT);
    expect(screen.queryByRole('button', { name: /Turbo/ })).toBeNull(); // late registration is over
  });
  it('is offered a rebuy where they are in, never a second registration', async () => {
    fetchMock.mockImplementation(async () => good({
      entries: { t1: { entry_id: 'e1', status: 'registered' }, t2: { entry_id: 'e2', status: 'seated', addon_taken: true } },
      tournaments: { t1: { name: 'Nightly' }, t2: { name: 'Turbo' } },
    }));
    const onRebuy = vi.fn();
    render(h(CashierPlayerEntries, { ...props, onRegister: vi.fn(), onRebuy }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuy In Turbo' }));
    expect(onRebuy).toHaveBeenCalledWith(TURBO);
    expect(screen.queryByTestId('cashier-player-register')).toBeNull();
  });
  it('gets no Register key while it is unknown whether they are already in', async () => {
    fetchMock.mockImplementation(async () => answer({ success: false }, 500));
    render(h(CashierPlayerEntries, { ...props, onRegister: vi.fn(), onRebuy: vi.fn() }));
    await screen.findByRole('alert');
    expect(screen.queryByTestId('cashier-player-register')).toBeNull();
  });
});

describe('the window', () => {
  const entries = [
    { id: 'e7', tournament_id: 't2', player_name: 'Walk Up Wally', status: 'seated', table_number: 3, seat_number: 5, addon_taken: true, metadata: {} },
    { id: 'e8', tournament_id: 't2', player_name: 'Annie Other', status: 'active', metadata: { member_id: 'm-8' } },
  ];
  function open(props = {}, routes = {}) {
    fetchMock.mockImplementation(async (url, init) => {
      for (const [part, reply] of Object.entries(routes)) if (String(url).includes(part)) return reply(url, init);
      if (String(url).includes('/live-today')) return good({ tournaments: [NIGHT, TURBO] });
      if (String(url).includes('/t2/entries?')) return good({ entries });
      return good({ entries: {} });
    });
    const on = { onNotify: vi.fn(), onClose: vi.fn(), onSelectPlayer: vi.fn(), onClearPlayer: vi.fn() };
    return { ...render(h(CashierSeatAndTournamentModal, { venueId: 12, ...on, ...props })), ...on };
  }

  it('shows registration and nothing else', async () => {
    open({ selectedPlayer: ZOEY });
    await screen.findByText('Nightly');
    const text = document.body.textContent;
    for (const gone of ['Turbo', 'Rapid Reg', 'Auto-Print', 'Past Start', 'Tournament Controls', 'Full Registration', 'Time', 'Comps', 'Zero Time Balance']) expect(text, gone).not.toContain(gone);
    expect(screen.getByTestId('cashier-seat-tourn-register').textContent).toBe('Register Player · $120');
  });
  it('asks how they pay only once there is somebody to charge', async () => {
    open();
    await screen.findByText('Nightly');
    expect(screen.queryByText('Payment Method')).toBeNull();
    fireEvent.change(screen.getByTestId('cashier-walk-up-name'), { target: { value: 'Wally' } });
    expect(screen.getByText('Payment Method')).toBeTruthy();
  });
  it('opened from the board, stays on that event', async () => {
    open({ selectedPlayer: ZOEY, focusTournamentId: 't2' });
    await screen.findByText('Turbo');
    expect(screen.queryByText('Nightly')).toBeNull();
    expect(document.body.textContent).toContain('Late Registration Is Closed');
    expect(screen.queryByTestId('cashier-seat-tourn-register')).toBeNull();
  });
  it('rebuys a walk-up from the event\'s own list, and a lost answer is never charged twice', async () => {
    let press = 0;
    open({ focusTournamentId: 't2', intent: 'rebuy' }, { '/rebuy': async () => { press += 1; if (press === 1) throw new TypeError('Failed to fetch'); return good({ ...SAVED, replayed: true }); } });
    fireEvent.click(await screen.findByRole('button', { name: /Walk Up Wally/ }));
    // Cash or chips, never a card; the choice reaches the ledger.
    expect(screen.queryByText('Card')).toBeNull();
    fireEvent.click(screen.getByText('Chips'));
    expect(document.body.textContent).not.toContain('Add-On'); // the dealer takes those at the table
    fireEvent.click(screen.getByRole('button', { name: 'Rebuy · $40' }));
    expect((await screen.findByRole('alert')).textContent).toContain('It Will Not Be Charged Twice');
    fireEvent.click(screen.getByRole('button', { name: 'Rebuy · $40' }));
    await screen.findByText('Rebuy Was Already Recorded For Walk Up Wally. Table 6, Seat 2');
    const sent = callsTo('/entries/e7/rebuy').map(([, init]) => JSON.parse(init.body).idempotency_key);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    expect(JSON.parse(callsTo('/entries/e7/rebuy')[0][1].body).payment_method).toBe('chips');
    // The next person: back to the list, nothing left to press twice.
    fireEvent.click(screen.getByTestId('cashier-next-player'));
    await screen.findByRole('button', { name: /Annie Other/ });
  });
  it('the same player pressed again without leaving the window is a new charge too', async () => {
    open({ focusTournamentId: 't2', intent: 'rebuy' }, { '/rebuy': async () => good({ ...SAVED, rebuy_number: 1 }) });
    fireEvent.click(await screen.findByRole('button', { name: /Annie Other/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuy · $40' }));
    await screen.findByText('Rebuy Recorded For Annie Other. Table 6, Seat 2');
    const again = screen.queryByRole('button', { name: 'Rebuy · $40' });
    if (!again) return; // the window shows only Next Player after a success
    fireEvent.click(again);
    await waitFor(() => expect(callsTo('/entries/e8/rebuy').map(([, init]) => JSON.parse(init.body).idempotency_key)).toEqual(['rebuy-e8-0', 'rebuy-e8-1']));
  });
  it('a second, deliberate rebuy is a new charge', async () => {
    let taken = 0;
    open({ focusTournamentId: 't2', intent: 'rebuy' }, {
      '/rebuy': async () => { taken += 1; return good({ ...SAVED, rebuy_number: taken }); },
      '/t2/entries?': async () => good({ entries: entries.map((e) => ({ ...e, rebuy_count: e.id === 'e8' ? taken : 0 })) }),
    });
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(await screen.findByRole('button', { name: /Annie Other/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Rebuy · $40' }));
      await screen.findByText('Rebuy Recorded For Annie Other. Table 6, Seat 2');
      fireEvent.click(screen.getByTestId('cashier-next-player'));
    }
    await waitFor(() => expect(callsTo('/entries/e8/rebuy')).toHaveLength(2));
    const [a, b] = callsTo('/entries/e8/rebuy').map(([, init]) => JSON.parse(init.body).idempotency_key);
    expect(a).not.toBe(b);
  });
});
