// @vitest-environment jsdom
/** The player card's registrations, and the answer to "was it recorded?". */
import { createElement as h } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { checkMoneyAttempt } from '../../src/lib/commander/moneyAttemptSend';
import { playerEntryLines } from '../../src/lib/commander/cancelRegistrationRules';
import CashierPlayerEntries from '../../src/components/commander/cashier/CashierPlayerEntries';
import CashierCancelRegistrationModal from '../../src/components/commander/cashier/CashierCancelRegistrationModal';
import CashierUnconfirmed from '../../src/components/commander/cashier/CashierUnconfirmed';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const alex = { id: 'm-1', player_name: 'Alex Rivera' };
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); });

const entries = { t1: { entry_id: 'e-1', status: 'seated', table_number: 2, seat_number: 4 }, t2: { entry_id: 'e-2', status: 'eliminated' }, t3: { entry_id: 'e-3', status: 'registered' } };
const tournaments = { t1: { name: 'Friday Open', status: 'running' }, t2: { name: 'Noon Turbo', status: 'running' } };

describe('registrations on the player card', () => {
  it('lists live entries of the room only', () => {
    expect(playerEntryLines(entries, tournaments)).toEqual([{ tournamentId: 't1', entryId: 'e-1', tournament: 'Friday Open', detail: 'Seated · Table 2 Seat 4' }]);
  });
  it('asks by member id, never by name, and hands the exact entry to the cancel window', async () => {
    commanderFetch.mockImplementation(async () => answer({ success: true, data: { entries, tournaments } }));
    const onCancel = vi.fn();
    render(h(CashierPlayerEntries, { venueId: 12, player: alex, refreshKey: 'a', onCancel }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Registration For Friday Open' }));
    expect(onCancel).toHaveBeenCalledWith({ tournamentId: 't1', entryId: 'e-1' });
    const url = commanderFetch.mock.calls[0][0];
    expect(url).toContain('member_id=m-1');
    expect(url).not.toMatch(/[?&]\w*name=|Alex/);
  });
  it('a failed read is said, with a retry, and never looks like "not registered"', async () => {
    commanderFetch.mockImplementationOnce(async () => answer({ success: false }, 500)).mockImplementation(async () => answer({ success: true, data: { entries, tournaments } }));
    render(h(CashierPlayerEntries, { venueId: 12, player: alex, refreshKey: 'a', onCancel: vi.fn() }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could Not Check Tournament Registrations');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Friday Open');
  });
  it('a late answer for the previous player is dropped', async () => {
    let first;
    commanderFetch.mockImplementationOnce(() => new Promise((r) => { first = r; })).mockImplementation(async () => answer({ success: true, data: { entries: {}, tournaments } }));
    const props = { venueId: 12, refreshKey: 'a', onCancel: vi.fn() };
    const view = render(h(CashierPlayerEntries, { ...props, player: alex }));
    view.rerender(h(CashierPlayerEntries, { ...props, player: { id: 'm-2' } }));
    await act(async () => { first(answer({ success: true, data: { entries, tournaments } })); });
    expect(screen.queryByText('Friday Open')).toBeNull();
  });
  it('the cancel window opens on that entry, not on a list', async () => {
    const row = (id, name) => ({ id, player_name: name, status: 'registered', metadata: {} });
    commanderFetch.mockImplementation(async (url) => (url.includes('/entries?')
      ? answer({ success: true, data: { entries: [row('e-9', 'Somebody Else'), row('e-1', 'Alex Rivera')] } })
      : answer({ success: true, data: { tournaments: [{ id: 't0', name: 'Other' }, { id: 't1', name: 'Friday Open', status: 'registration' }] } })));
    render(h(CashierCancelRegistrationModal, { venueId: 12, selectedPlayer: alex, initial: { tournamentId: 't1', entryId: 'e-1' }, onClose: vi.fn() }));
    await screen.findByRole('button', { name: 'Cancel Registration' });
    expect(document.body.textContent).toContain('Alex Rivera');
    expect(document.body.textContent).not.toContain('Somebody Else');
  });
});

describe('a lost answer is looked up, not guessed', () => {
  const sleep = async () => {};
  it('believes a yes at once and a no only on the last look', async () => {
    const answers = [false, true];
    expect(await checkMoneyAttempt({ sleep, lookup: async () => answers.shift() })).toBe('recorded');
    const lookup = vi.fn(async () => false);
    expect(await checkMoneyAttempt({ sleep, lookup })).toBe('not_recorded');
    expect(lookup).toHaveBeenCalledTimes(3);
  });
  it('no answer is unknown, never "not recorded"', async () => {
    const seq = [false, false, undefined];
    expect(await checkMoneyAttempt({ sleep, lookup: async () => seq.shift() })).toBe('unknown');
    expect(await checkMoneyAttempt({ sleep, lookup: async () => { throw new Error('offline'); } })).toBe('unknown');
  });
  describe('the notice', () => {
    beforeEach(() => vi.useFakeTimers());
    const attempt = { key: 'cashier_key-0001', label: 'Cash-Out $300, Alex Rivera' };
    const show = (props = {}) => { const p = { venueId: 12, attempt, onRecorded: vi.fn(), onDismiss: vi.fn(), onOpenLog: vi.fn(), ...props }; render(h(CashierUnconfirmed, p)); return p; };
    const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    it('reports a recorded operation', async () => {
      commanderFetch.mockImplementation(async () => answer({ success: true, data: { recorded: true } }));
      const p = show();
      await pass(2000);
      expect(commanderFetch.mock.calls[0][0]).toContain('attempt_key=cashier_key-0001');
      expect(p.onRecorded).toHaveBeenCalledWith(attempt);
    });
    it('says Not Recorded only when the server said so', async () => {
      commanderFetch.mockImplementation(async () => answer({ success: true, data: { recorded: false } }));
      show(); await pass(20000);
      expect(screen.getByTestId('cashier-unconfirmed').textContent).toContain('Not Recorded. Enter It Again');
    });
    it('offline: points to the log, warns before closing, and asks again when the connection returns', async () => {
      commanderFetch.mockRejectedValue(new Error('offline'));
      const p = show(); await pass(20000);
      expect(screen.getByTestId('cashier-unconfirmed').dataset.state).toBe('unknown');
      fireEvent.click(screen.getByRole('button', { name: 'Open Transaction Log' }));
      expect(p.onOpenLog).toHaveBeenCalled();
      const leaving = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
      commanderFetch.mockImplementation(async () => answer({ success: true, data: { recorded: true } }));
      await act(async () => { window.dispatchEvent(new Event('online')); }); await pass(1000);
      expect(p.onRecorded).toHaveBeenCalledTimes(1);
    });
  });
});
