// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { autoPrintReceipt } from '../../src/lib/commander/receiptTemplates';
import { cashierPayoutBelongsToPlayer, cashierTournamentPayoutRows } from '../../src/lib/commander/cashierTournamentPayouts';
import CashierTournamentCashOutModal from '../../src/components/commander/cashier/CashierTournamentCashOutModal';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/useClubBranding', () => ({ default: () => ({ clubName: 'Fixture Room', logoUrl: null }) }));
vi.mock('../../src/hooks/useTournamentRealtime', () => ({ default: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
vi.mock('../../src/lib/commander/receiptTemplates', async importOriginal => ({ ...await importOriginal(), autoPrintReceipt: vi.fn() }));

const tournament = { id: 'event-one', venue_id: 12, name: 'Monday Open', status: 'completed', scheduled_start: '2026-12-14T18:00:00Z', buyin_amount: 80, buyin_fee: 20 };
const recorded = { id: 'entry-one', member_id: 'member-one', player_name: 'Alex Rivera', status: 'eliminated', payout_amount: 400, finish_position: 1 };
const response = data => new Response(JSON.stringify({ success: true, data }));

beforeEach(() => { vi.mocked(autoPrintReceipt).mockResolvedValue({ printed: true }); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function fixture({ entries = [recorded], onPay } = {}) {
  commanderFetch.mockImplementation(async (url, options = {}) => {
    if (url.includes('/entries/entry-one/pay')) return onPay?.(options) || response({ transaction: { id: 'paid-row', amount: 400 }, paid_at: '2026-12-14T19:00:00Z', player_name: 'Alex Rivera', amount: 400 });
    if (url.includes('/entries?')) return response({ entries });
    if (url.includes('/event-one')) return response({ tournament });
    if (url.includes('/tournaments?')) return response({ tournaments: [tournament], next_cursor: null });
    throw new Error(`Unexpected Request: ${url}`);
  });
}

async function selectTournament() {
  const select = await screen.findByLabelText('Tournament');
  fireEvent.change(select, { target: { value: tournament.id } });
}

describe('Recorded cashier tournament payouts', () => {
  it('maps only saved positive awards and uses member or linked account identity, never a name match', () => {
    const rows = cashierTournamentPayoutRows(tournament, [recorded,
      { ...recorded, id: 'cancelled', status: 'cancelled' },
      { ...recorded, id: 'projection', payout_amount: 0, bounty_winnings: 500 },
      { ...recorded, id: 'paid', payout_amount: 200, paid_at: '2026-12-14', finish_position: 2 },
    ]);
    expect(rows.map(row => row.entry_id)).toEqual(['entry-one', 'paid']);
    expect(rows[0]).toMatchObject({ amount: 400, invested: 100, paid: false, projected: false });
    expect(rows[1].paid).toBe(true);
    expect(cashierPayoutBelongsToPlayer(rows[0], { id: 'member-one' })).toBe(true);
    expect(cashierPayoutBelongsToPlayer(rows[0], { id: 'different', player_name: 'Alex Rivera' })).toBe(false);
    expect(cashierPayoutBelongsToPlayer({ player_id: 'account' }, { id: 'member', user_id: 'account' })).toBe(true);
  });

  it('opens the shared payment sheet and records payment through the sole existing pay endpoint', async () => {
    const onPaid = vi.fn();
    const onNotify = vi.fn();
    fixture();
    render(h(CashierTournamentCashOutModal, { venueId: 12, onClose: vi.fn(), onPaid, onNotify }));
    await selectTournament();
    fireEvent.click(await screen.findByRole('button', { name: 'Pay', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Pay/ }));
    await waitFor(() => expect(onPaid).toHaveBeenCalledOnce());
    const writes = commanderFetch.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe('/api/commander/tournaments/event-one/entries/entry-one/pay');
    expect(JSON.parse(writes[0][1].body)).toMatchObject({ amount: 400, payment_method: 'cash' });
    expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    expect(autoPrintReceipt).toHaveBeenCalledOnce();
  });

  it('dismisses only the nested payment sheet on Escape and retains the selected tournament and trigger focus', async () => {
    const onClose = vi.fn();
    fixture();
    render(h(CashierTournamentCashOutModal, { venueId: 12, onClose }));
    await selectTournament();
    const pay = await screen.findByRole('button', { name: 'Pay', exact: true });
    pay.focus();
    fireEvent.click(pay);
    await screen.findByRole('button', { name: /Confirm Pay/ });

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Confirm Pay/ })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Tournament Cash Out' })).toBeTruthy();
    expect(screen.getByLabelText('Tournament').value).toBe(tournament.id);
    expect(document.activeElement).toBe(pay);
    expect(commanderFetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  });

  it('keeps keyboard focus inside the nested payment sheet while it is open', async () => {
    fixture();
    render(h(CashierTournamentCashOutModal, { venueId: 12, onClose: vi.fn() }));
    await selectTournament();
    const pay = await screen.findByRole('button', { name: 'Pay', exact: true });
    pay.focus();
    fireEvent.click(pay);
    const sheet = screen.getByRole('dialog', { name: 'Alex Rivera' });
    const close = within(sheet).getByRole('button', { name: 'Close', exact: true });
    const confirm = within(sheet).getByRole('button', { name: /Confirm Pay/ });
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(close);

    confirm.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
  });

  it('retains the payment sheet while a payout is pending, then refreshes and closes after the authoritative response', async () => {
    let finishPayment;
    const onClose = vi.fn();
    const onPaid = vi.fn();
    fixture({ onPay: () => new Promise(resolve => { finishPayment = resolve; }) });
    render(h(CashierTournamentCashOutModal, { venueId: 12, onClose, onPaid }));
    await selectTournament();
    fireEvent.click(await screen.findByRole('button', { name: 'Pay', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Pay/ }));
    await waitFor(() => expect(finishPayment).toBeTypeOf('function'));
    const sheet = screen.getByRole('dialog', { name: 'Alex Rivera' });
    expect(within(sheet).getByRole('button', { name: 'Close', exact: true }).disabled).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(sheet.parentElement);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Alex Rivera' })).toBeTruthy();
    expect(onPaid).not.toHaveBeenCalled();

    await act(async () => finishPayment(response({ transaction: { id: 'paid-row', amount: 400 },
      paid_at: '2026-12-14T19:00:00Z', player_name: 'Alex Rivera', amount: 400 })));
    await waitFor(() => expect(onPaid).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog', { name: 'Alex Rivera' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Tournament Cash Out' })).toBeTruthy();
    expect(autoPrintReceipt).toHaveBeenCalledOnce();
  });

  it('surfaces a refused payout in the existing sheet without inventing a paid state or printing a receipt', async () => {
    const onPaid = vi.fn();
    fixture({ onPay: () => new Response(JSON.stringify({ success: false, error: { code: 'FORBIDDEN', message: 'Cashier Access Required' } }), { status: 403 }) });
    render(h(CashierTournamentCashOutModal, { venueId: 12, onClose: vi.fn(), onPaid }));
    await selectTournament();
    fireEvent.click(await screen.findByRole('button', { name: 'Pay', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Pay/ }));
    expect(await screen.findByText('Cashier Access Required')).toBeTruthy();
    expect(onPaid).not.toHaveBeenCalled();
    expect(autoPrintReceipt).not.toHaveBeenCalled();
  });

  it('filters a scanned player by identity and keeps other finishers available through an explicit control', async () => {
    fixture({ entries: [recorded, { ...recorded, id: 'other-entry', member_id: 'other-member', payout_amount: 200, finish_position: 2 }] });
    render(h(CashierTournamentCashOutModal, { venueId: 12, selectedPlayer: { id: 'member-one', player_name: 'Alex Rivera' }, onClose: vi.fn() }));
    await selectTournament();
    await screen.findByRole('button', { name: 'Pay', exact: true });
    expect(screen.getAllByRole('button', { name: 'Pay', exact: true })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show All Players' }));
    expect(screen.getAllByRole('button', { name: 'Pay', exact: true })).toHaveLength(2);
  });

  it('pages the event history and ignores an old venue response after switching venues', async () => {
    let finishOldEntries;
    commanderFetch.mockImplementation(async url => {
      if (url.includes('/entries?')) return new Promise(resolve => { finishOldEntries = resolve; });
      if (url.includes('/event-one')) return response({ tournament });
      if (url.includes('venue_id=22')) return response({ tournaments: [], next_cursor: null });
      if (url.includes('after=')) return response({ tournaments: [{ ...tournament, id: 'older-event', name: 'Older Event' }], next_cursor: null });
      return response({ tournaments: [tournament], next_cursor: 'a0000000-0000-4000-8000-000000000001' });
    });
    const props = { venueId: 12, onClose: vi.fn() };
    const { rerender } = render(h(CashierTournamentCashOutModal, props));
    await selectTournament();
    expect(screen.getByRole('option', { name: /Older Event/ })).toBeTruthy();
    await waitFor(() => expect(finishOldEntries).toBeTypeOf('function'));
    rerender(h(CashierTournamentCashOutModal, { ...props, venueId: 22 }));
    await screen.findByText('No Tournaments Are Available At This Venue.');
    await act(async () => finishOldEntries(response({ entries: [recorded] })));
    expect(screen.queryByRole('button', { name: 'Pay', exact: true })).toBeNull();
    expect(screen.queryByText('Alex Rivera')).toBeNull();
  });
});
