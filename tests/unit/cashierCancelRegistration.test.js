// @vitest-environment jsdom
/** Cancel A Registration: the dialog asks, the server decides, and the cashier is told what happened to the money. */
import { createElement as h } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { cancellableEntries, cancelRegistrationNotice } from '../../src/lib/commander/cancelRegistrationRules';
import CashierCancelRegistrationModal from '../../src/components/commander/cashier/CashierCancelRegistrationModal';
import { readCashierWindow } from './helpers/cashierSource.js';

vi.mock('../../src/lib/commander/commanderFetch', () => ({ commanderFetch: vi.fn() }));
vi.mock('../../src/lib/commander/useCommanderSync', () => ({ broadcastChange: vi.fn() }));
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status });
const refused = (code, message, status = 409) => answer({ success: false, error: { code, message } }, status);

const event = { id: 'ev', name: 'Nightly', status: 'registration', scheduled_start: '2026-12-18T23:00:00Z' };
const john = { id: 'e-1', player_name: 'John Smith', status: 'registered', registered_at: '2026-12-18T17:00:00Z', metadata: { member_id: 'm-1' } };
const other = { id: 'e-2', player_name: 'John Smith', status: 'seated', table_number: 2, seat_number: 4, registered_at: '2026-12-18T18:00:00Z', metadata: { member_id: 'm-2' } };
const busted = { id: 'e-3', player_name: 'Out Already', status: 'eliminated' };
let deletes; let onDelete; let events;

beforeEach(() => {
  deletes = []; events = [event];
  onDelete = () => answer({ success: true, data: { refund: { voided_count: 1, refunded_amount: 120 } } });
  commanderFetch.mockImplementation(async (url, options = {}) => {
    if (options.method === 'DELETE') { deletes.push({ url, headers: options.headers, body: JSON.parse(options.body) }); return onDelete(deletes.length); }
    if (url.includes('/staff/verify-pin')) return answer({ success: true, data: { valid: true, staff: { id: 'mgr', role: 'manager', sig: 'signed' } } });
    if (url.includes('/entries?')) return answer({ success: true, data: { entries: [john, other, busted] } });
    if (url.includes('/tournaments?')) return answer({ success: true, data: { tournaments: events } });
    throw new Error(`Unexpected Request: ${url}`);
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const open = (props = {}) => {
  const p = { venueId: 12, onClose: vi.fn(), onNotify: vi.fn(), onCancelled: vi.fn(), ...props };
  render(h(CashierCancelRegistrationModal, p));
  return p;
};
const choose = async (name = /^Cancel John Smith, Registered/) => fireEvent.click(await screen.findByRole('button', { name }));
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel Registration' }));

describe('the dialog', () => {
  it('lists live registrations only, the pulled-up player first by member card, never by name', async () => {
    open({ selectedPlayer: { id: 'm-1', player_name: 'John Smith' } });
    const buttons = await screen.findAllByRole('button', { name: /^Cancel John Smith/ });
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute('aria-label')).toMatch(/Registered/);
    expect(document.querySelectorAll('[data-selected-player]')).toHaveLength(1);
    expect(screen.queryByText('Out Already')).toBeNull();
  });

  it('needs a reason, cancels that exact entry once, and tells the cashier what to hand back', async () => {
    const p = open();
    await choose();
    expect(screen.getByRole('button', { name: 'Cancel Registration' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Wrong Player' }));
    const button = screen.getByRole('button', { name: 'Cancel Registration' });
    fireEvent.click(button); fireEvent.click(button);
    await waitFor(() => expect(p.onCancelled).toHaveBeenCalledOnce());
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toBe('/api/commander/tournaments/ev/entries');
    expect(deletes[0].body).toEqual({ entry_id: 'e-1', reason: 'Wrong Player' });
    expect(p.onNotify).toHaveBeenCalledWith({ type: 'success', text: 'John Smith Cancelled. Return $120 To The Player' });
  });

  it('a refusal stays on screen and offers the cancel without a refund only where it applies', async () => {
    onDelete = (n) => (n === 1 ? refused('DAY_CLOSED', 'This Buy-In Belongs To A Closed Business Day') : answer({ success: true, data: { refund: null, buy_in_kept: true } }));
    const p = open();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Closed Business Day');
    expect(p.onNotify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Without A Refund' }));
    await waitFor(() => expect(p.onNotify).toHaveBeenCalledOnce());
    expect(deletes[1].body.keep_buy_in).toBe(true);
    expect(p.onNotify.mock.calls[0][0].text).toBe('John Smith Cancelled. The Buy-In Was Not Refunded');
  });

  it('an ordinary failure never offers to skip the refund', async () => {
    onDelete = () => refused('REFUND_CHECK_UNAVAILABLE', 'Could Not Read The Buy-In To Refund, Try Again', 503);
    open();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Wrong Event' }));
    submit();
    await screen.findByText('Could Not Read The Buy-In To Refund, Try Again');
    expect(screen.queryByRole('button', { name: 'Cancel Without A Refund' })).toBeNull();
  });

  it('a large buy-in asks for a manager PIN and repeats the same cancellation with it', async () => {
    onDelete = (n) => (n === 1 ? refused('MANAGER_APPROVAL_REQUIRED', 'Manager Or Owner PIN Required', 403) : answer({ success: true, data: { refund: { refunded_amount: 1100 } } }));
    const p = open();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Wrong Player' }));
    submit();
    await screen.findByText('Manager Approval');
    for (const d of '1234') fireEvent.keyDown(window, { key: d });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm PIN' }));
    await waitFor(() => expect(p.onNotify).toHaveBeenCalledOnce());
    expect(JSON.parse(deletes[1].headers['x-staff-override']).id).toBe('mgr');
    expect(deletes[1].body).toEqual(deletes[0].body);
    expect(p.onNotify.mock.calls[0][0].text).toContain('$1,100');
  });

  it('says plainly that a started event does not refund', async () => {
    events = [{ ...event, status: 'running' }];
    open();
    await choose();
    expect(screen.getByText('This Event Has Started')).toBeTruthy();
  });

  it('a failed list shows Retry, not an empty list', async () => {
    const base = commanderFetch.getMockImplementation();
    commanderFetch.mockImplementation(async (url, o) => (url.includes('/entries?') ? refused('X', 'Could Not Load Registrations', 500) : base(url, o)));
    open();
    await screen.findByText('Could Not Load Registrations');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('No Live Registrations In This Tournament')).toBeNull();
  });
});

describe('rules', () => {
  it('newest first, and the notice never implies money moved when it did not', () => {
    expect(cancellableEntries([john, other, busted]).map((e) => e.id)).toEqual(['e-2', 'e-1']);
    expect(cancelRegistrationNotice(john, { already_cancelled: true })).toBe('John Smith Was Already Cancelled');
    expect(cancelRegistrationNotice(john, { refund: { refunded_amount: 0 } })).toBe('John Smith Cancelled. No Buy-In Was On Record');
    expect(cancelRegistrationNotice(john, {}, { started: true })).toContain('Not Refunded');
    expect(cancelRegistrationNotice(john, { refund: { refunded_amount: 50.5 }, alternates_waiting: { count: 2, next_player_name: 'Al' } })).toBe('John Smith Cancelled. Return $50.50 To The Player. 2 Alternates Waiting, Al Is Next. The Tournament Director Seats Them');
  });
  it('the cashier page opens it and keeps keys and unprompted scans out while it is open', () => {
    const src = readCashierWindow('page');
    expect(src).toContain('cancelRegistration: () => openCancelRegistration(null)');
    expect(readFileSync(join(__dirname, '../../src/components/commander/cashier/CashierToolsPanel.jsx'), 'utf8')).toContain("label: 'Cancel A Registration', Icon: TicketX, onClick: on.cancelRegistration");
    expect(src.match(/showTournamentCashOut \|\| showCancelRegistration/g).length).toBeGreaterThanOrEqual(3);
  });
});
