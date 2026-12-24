// @vitest-environment jsdom
/**
 * Cashier Tournament Registration dialog: the 2026-12-17 follow-up work.
 * Name search inside the dialog, walk-up entries, one retry key per attempt,
 * one request for a player's existing entries, and the unprompted-scan exit.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCashierWindow } from './helpers/cashierSource.js';

const fetchMock = vi.fn();
vi.mock('../../src/lib/commander/commanderFetch', () => ({
  commanderFetch: (...args) => fetchMock(...args),
}));
vi.mock('next/router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../../src/lib/commander/scanFeedback', () => ({
  evaluateMemberScanAlerts: () => [],
  playScanTone: vi.fn(),
  recordScanTelemetry: vi.fn(),
}));
const autoPrintReceipt = vi.fn(async () => ({ printed: true, method: 'thermal' }));
vi.mock('../../src/lib/commander/receiptTemplates', () => ({
  autoPrintReceipt: (...args) => autoPrintReceipt(...args),
  formatSeatAssignmentSlip: (payload) => payload,
  buildBuyinReceiptsHtml: () => '<p>receipt</p>',
  buildBuyinThermalPayload: (receipt) => receipt,
}));

import CashierSeatAndTournamentModal from '../../src/components/commander/cashier/CashierSeatAndTournamentModal';
import { memberSearchRefusal, registrationAttemptSignature } from '../../src/components/commander/cashier/cashierRegistrationRules';

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  headers: { get: () => 'application/json' },
});

// The live-today endpoint's flags; a fixture row is open for entries unless it says otherwise.
const live = (rows) => rows.map((t) => ({ registration_open: true, rebuy_open: Boolean(t.allows_rebuys), addon_open: Boolean(t.allows_addon), ...t }));
const NIGHTLY = { id: 'tr-1', name: 'Nightly', status: 'registration', buyin_amount: 100 };
const ADA = { id: 'm-1', first_name: 'Ada', last_name: 'Lovelace', member_number: '1001', qr_code: 'CMD-1001' };

function routeFetch(routes = {}) {
  fetchMock.mockImplementation(async (url, init) => {
    const path = String(url);
    for (const [prefix, reply] of Object.entries(routes)) {
      if (path.includes(prefix)) return typeof reply === 'function' ? reply(path, init) : reply;
    }
    if (path.startsWith('/api/commander/tournaments/live-today')) return json({ success: true, data: { tournaments: live([NIGHTLY]) } });
    return json({ success: true, data: {} });
  });
}

function renderModal(props = {}) {
  const handlers = {
    onSelectPlayer: vi.fn(),
    onClearPlayer: vi.fn(),
    onNotify: vi.fn(),
    onClose: vi.fn(),
    onNoOpenTournaments: vi.fn(),
  };
  const utils = render(h(CashierSeatAndTournamentModal, { venueId: 'venue-1', ...handlers, ...props }));
  return { ...utils, ...handlers };
}

const callsTo = (fragment) => fetchMock.mock.calls.filter(([url]) => String(url).includes(fragment));

beforeEach(() => { fetchMock.mockReset(); autoPrintReceipt.mockClear(); window.localStorage.clear(); });
afterEach(() => { cleanup(); });

describe('Find By Name inside the dialog', () => {
  it('searches the member endpoint after a pause, lists name and card number, and selects without closing', async () => {
    routeFetch({
      '/members/search': json({ success: true, data: [ADA, { id: 'm-2', first_name: 'Adam', last_name: 'West', member_number: '1002' }] }),
    });
    const { onSelectPlayer, onClose } = renderModal();
    await screen.findByText('Nightly');
    const box = screen.getByTestId('cashier-seat-tourn-name-search');
    fireEvent.change(box, { target: { value: 'A' } });
    fireEvent.change(box, { target: { value: 'Ada' } });
    const rows = await screen.findAllByTestId('cashier-seat-tourn-name-result');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Ada Lovelace');
    expect(rows[0].textContent).toContain('Card #1001');
    const searches = callsTo('/members/search');
    expect(searches).toHaveLength(1); // debounced: one request for the settled text, none for "A"
    expect(String(searches[0][0])).toBe('/api/commander/members/search?q=Ada&venue_id=venue-1&limit=8');
    fireEvent.click(rows[0]);
    expect(onSelectPlayer).toHaveBeenCalledWith(ADA);
    expect(onClose).not.toHaveBeenCalled();
    expect(box.value).toBe('');
  });

  it('shows at most eight results', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `m-${i}`, first_name: 'Pat', last_name: `No${i}`, member_number: String(2000 + i) }));
    routeFetch({ '/members/search': json({ success: true, data: many }) });
    renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-seat-tourn-name-search'), { target: { value: 'Pat' } });
    expect(await screen.findAllByTestId('cashier-seat-tourn-name-result')).toHaveLength(8);
  });

  it('lists a banned, suspended or self-excluded member but will not select them', async () => {
    routeFetch({
      '/members/search': json({ success: true, data: [
        { id: 'b', first_name: 'Ban', last_name: 'Ned', member_number: '1', is_banned: true },
        { id: 's', first_name: 'Sus', last_name: 'Pended', member_number: '2', is_suspended: true },
        { id: 'x', first_name: 'Ex', last_name: 'Cluded', member_number: '3', is_excluded: true },
      ] }),
    });
    const { onSelectPlayer } = renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-seat-tourn-name-search'), { target: { value: 'ed' } });
    const rows = await screen.findAllByTestId('cashier-seat-tourn-name-result');
    expect(rows.map((row) => row.disabled)).toEqual([true, true, true]);
    expect(rows[0].textContent).toContain('Banned');
    expect(rows[1].textContent).toContain('Suspended');
    expect(rows[2].textContent).toContain('Self-Excluded');
    rows.forEach((row) => fireEvent.click(row));
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  it('knows a refusal from the status field too, and lets everyone else through', () => {
    expect(memberSearchRefusal({ membership_status: 'BANNED' })).toBe('Banned');
    expect(memberSearchRefusal({ membership_status: 'suspended' })).toBe('Suspended');
    expect(memberSearchRefusal({ self_excluded: true })).toBe('Self-Excluded');
    expect(memberSearchRefusal({ membership_status: 'active' })).toBe('');
    expect(memberSearchRefusal(null)).toBe('');
  });

  it('a refused search is an error, never "No Players Found"', async () => {
    routeFetch({ '/members/search': json({ success: false, error: 'Exclusion Check Unavailable' }, 503) });
    renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-seat-tourn-name-search'), { target: { value: 'Ada' } });
    expect((await screen.findByTestId('cashier-seat-tourn-name-error')).textContent).toMatch(/Exclusion Check Unavailable|Could Not Search Members/);
    expect(screen.queryByTestId('cashier-seat-tourn-name-empty')).toBeNull();
  });

  it('says so when nobody matches', async () => {
    routeFetch({ '/members/search': json({ success: true, data: [] }) });
    renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-seat-tourn-name-search'), { target: { value: 'Zz' } });
    expect((await screen.findByTestId('cashier-seat-tourn-name-empty')).textContent).toBe('No Players Found');
  });

  it('a card read typed into the name box is still a card read', async () => {
    routeFetch({ '/members/scan': json({ success: true, data: { member: ADA } }) });
    const { onSelectPlayer } = renderModal();
    await screen.findByText('Nightly');
    const box = screen.getByTestId('cashier-seat-tourn-name-search');
    fireEvent.change(box, { target: { value: 'CMD-1001' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onSelectPlayer).toHaveBeenCalledWith(ADA));
    expect(JSON.parse(callsTo('/members/scan')[0][1].body)).toMatchObject({ qr_code: 'CMD-1001', venue_id: 'venue-1' });
  });
});


describe('Walk-up tournament registration', () => {
  const registerBody = () => JSON.parse(callsTo('/tr-1/register')[0][1].body);

  it('cannot register until a walk-up name is entered, then registers by name only', async () => {
    routeFetch({ '/tr-1/register': json({ success: true, data: { entry: { id: 'e-9', player_name: 'Grace Hopper' } } }, 201) });
    const { onNotify, onSelectPlayer } = renderModal();
    await screen.findByText('Nightly');
    const button = screen.getByTestId('cashier-seat-tourn-register');
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('cashier-walk-up-name'), { target: { value: 'G' } });
    expect(button.disabled).toBe(true); // one letter is not a name
    fireEvent.change(screen.getByTestId('cashier-walk-up-name'), { target: { value: '  Grace   Hopper ' } });
    fireEvent.change(screen.getByTestId('cashier-walk-up-phone'), { target: { value: ' 555-0100 ' } });
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Register Walk-Up');
    fireEvent.click(button);
    await screen.findByText('Registered Walk-Up Grace Hopper For Nightly');
    const body = registerBody();
    expect(body).toMatchObject({ player_name: 'Grace Hopper', player_phone: '555-0100', payment_method: 'cash' });
    // Name only: nothing that could tie the entry to somebody's member account.
    expect(body).not.toHaveProperty('member_id');
    expect(body).not.toHaveProperty('player_id');
    expect(body).not.toHaveProperty('qr_code');
    expect(onNotify).toHaveBeenCalledWith({ type: 'success', text: 'Registered Walk-Up Grace Hopper For Nightly' });
    expect(onSelectPlayer).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('cashier-walk-up-name').value).toBe(''));
  });

  it('omits the phone when none was given', async () => {
    routeFetch({ '/tr-1/register': json({ success: true, data: { entry: { id: 'e-9' } } }, 201) });
    renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-walk-up-name'), { target: { value: 'Grace Hopper' } });
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Walk-Up Grace Hopper For Nightly');
    expect(registerBody()).not.toHaveProperty('player_phone');
  });

  it('shows the refusal the server gave and never reports success', async () => {
    routeFetch({ '/tr-1/register': json({ success: false, error: { code: 'MEMBERS_ONLY', message: 'This Event Is For Members Only' } }, 403) });
    const { onNotify, onClose } = renderModal();
    await screen.findByText('Nightly');
    fireEvent.change(screen.getByTestId('cashier-walk-up-name'), { target: { value: 'Grace Hopper' } });
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    expect((await screen.findByRole('alert')).textContent).toContain('This Event Is For Members Only');
    expect(screen.queryByText(/Registered Walk-Up/)).toBeNull();
    expect(onNotify).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(autoPrintReceipt).not.toHaveBeenCalled();
    // The name is kept so the cashier can correct and retry.
    expect(screen.getByTestId('cashier-walk-up-name').value).toBe('Grace Hopper');
  });

  it('is offered only when no member is selected', async () => {
    routeFetch();
    renderModal({ selectedPlayer: { ...ADA, player_name: 'Ada Lovelace' } });
    await screen.findByText('Nightly');
    expect(screen.queryByTestId('cashier-walk-up-panel')).toBeNull();
    expect(screen.getByTestId('cashier-seat-tourn-register').textContent).toContain('Register Player · $100');
  });

  it('a member registration still sends the member identity', async () => {
    routeFetch({ '/tr-1/register': json({ success: true, data: { entry: { id: 'e-1' } } }, 201) });
    renderModal({ selectedPlayer: { ...ADA, member_id: 'm-1', player_name: 'Ada Lovelace', phone: '555-0199' } });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Ada Lovelace For Nightly');
    expect(registerBody()).toMatchObject({ member_id: 'm-1', player_name: 'Ada Lovelace', player_phone: '555-0199', payment_method: 'cash' });
  });

  it('a waitlist-only search result registers by name and phone, not as a member id', async () => {
    routeFetch({ '/tr-1/register': json({ success: true, data: { entry: { id: 'e-1' } } }, 201) });
    renderModal({ selectedPlayer: { id: 'wl-77', member_id: 'wl-77', player_name: 'Wanda List', phone: '555-0111' } });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Wanda List For Nightly');
    const body = registerBody();
    expect(body).not.toHaveProperty('member_id');
    expect(body).toMatchObject({ player_name: 'Wanda List', player_phone: '555-0111' });
  });
});

describe('Double-submit protection (idempotency_key)', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const keys = (fragment = '/register') => callsTo(fragment).map(([, init]) => JSON.parse(init.body).idempotency_key);
  const adaSelected = { ...ADA, member_id: 'm-1', player_name: 'Ada Lovelace' };
  const ok = (extra = {}) => json({ success: true, data: { entry: { id: 'e-1' }, ...extra } }, 201);

  it('a retry after a network error reuses the key; the next attempt after success gets a new one', async () => {
    let attempt = 0;
    routeFetch({ '/tr-1/register': () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return ok();
    } });
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    expect((await screen.findByRole('alert')).textContent).toContain('The Entry May Have Been Recorded');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Ada Lovelace For Nightly');
    const [first, second] = keys();
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    // Same player again (a deliberate second entry after the confirmed one): a new attempt.
    // The window shows the result and nothing to press twice until Next Player.
    expect(screen.queryByTestId('cashier-seat-tourn-register')).toBeNull();
    fireEvent.click(screen.getByTestId('cashier-next-player'));
    await waitFor(() => expect(screen.getByTestId('cashier-seat-tourn-register').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(3));
    expect(keys()[2]).toMatch(UUID);
    expect(keys()[2]).not.toBe(first);
  });

  it('a retry after a server error or timeout status reuses the key', async () => {
    let attempt = 0;
    routeFetch({ '/tr-1/register': () => {
      attempt += 1;
      return attempt === 1 ? json({ success: false, error: { message: 'Gateway Timeout' } }, 504) : ok();
    } });
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Ada Lovelace For Nightly');
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('changing the player replaces the key; changing only the payment method does not', async () => {
    routeFetch({ '/register': json({ success: false, error: { message: 'Try Again' } }, 503) });
    const view = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByText('Chips'));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
    expect(JSON.parse(callsTo('/register')[1][1].body).payment_method).toBe('chips');
    view.rerender(h(CashierSeatAndTournamentModal, {
      venueId: 'venue-1', onNotify: vi.fn(), onClose: vi.fn(), onSelectPlayer: vi.fn(),
      selectedPlayer: { id: 'm-2', member_id: 'm-2', player_name: 'Grace Hopper', member_number: '1002', qr_code: 'CMD-1002' },
    }));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(3));
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('a reload after an unanswered attempt reuses the stored key and says the attempt is being completed', async () => {
    let attempt = 0;
    routeFetch({ '/tr-1/register': () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return json({ success: true, replayed: true, data: { entry: { id: 'e-1' } } });
    } });
    const first = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByRole('alert');
    // The cashier reloads: a new dialog instance with no memory of the first.
    first.unmount();
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    const notice = await screen.findByTestId('cashier-pending-registration');
    expect(notice.textContent).toContain('A Previous Registration Is Being Completed');
    expect(notice.textContent).toContain('Ada Lovelace In Nightly Was Sent But Not Confirmed');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Already Registered - Entry Confirmed: Ada Lovelace In Nightly');
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).toBe(keys()[0]);
    // Confirmed: the stored attempt is gone and the notice with it.
    await waitFor(() => expect(screen.queryByTestId('cashier-pending-registration')).toBeNull());
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('commander_pending_tournament_registration_v1'))).toEqual([]);
  });

  it('a deliberate refusal clears the stored attempt; a 5xx keeps it', async () => {
    let status = 503;
    routeFetch({ '/tr-1/register': () => json({ success: false, error: { message: 'No' } }, status) });
    const view = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByTestId('cashier-pending-registration');
    status = 400;
    await waitFor(() => expect(screen.getByTestId('cashier-seat-tourn-register').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(screen.queryByTestId('cashier-pending-registration')).toBeNull());
    view.unmount();
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    expect(screen.queryByTestId('cashier-pending-registration')).toBeNull();
  });

  it('a pending attempt for another player is not offered or reused', async () => {
    routeFetch({ '/tr-1/register': () => { throw new TypeError('Failed to fetch'); } });
    const first = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByRole('alert');
    first.unmount();
    renderModal({ selectedPlayer: { id: 'm-2', member_id: 'm-2', player_name: 'Grace Hopper', member_number: '1002', qr_code: 'CMD-1002' } });
    await screen.findByText('Nightly');
    expect(screen.queryByTestId('cashier-pending-registration')).toBeNull();
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('a second press before the first answer sends one request', async () => {
    let release;
    routeFetch({ '/tr-1/register': () => new Promise((done) => { release = () => done(ok()); }) });
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    const button = screen.getByTestId('cashier-seat-tourn-register');
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    expect(callsTo('/tr-1/register')).toHaveLength(1);
    release();
    await screen.findByText('Registered Ada Lovelace For Nightly');
  });

  it('a replayed answer is a confirmation: no second receipt, no second seat card', async () => {
    routeFetch({
      '/tr-1/register': json({ success: true, replayed: true, data: { entry: { id: 'e-1' }, seat_assignment: { table_number: 4, seat_number: 7 } } }),
      '/api/commander/settings': json({ success: true, data: { desk_customization: { tablet_ops: { auto_print_seat_ticket: true } } } }),
    });
    const { onNotify } = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    const text = 'Already Registered - Entry Confirmed: Ada Lovelace In Nightly, Table 4, Seat 7';
    await screen.findByText(text);
    expect(onNotify).toHaveBeenCalledWith({ type: 'success', text });
    expect(screen.queryByText(/^Registered /)).toBeNull();
    expect(autoPrintReceipt).not.toHaveBeenCalled();
    // The cashier can still reprint the seat ticket by hand.
    expect(screen.getByTestId('cashier-print-seat-ticket-btn')).toBeTruthy();
  });

  it('reads replayed from the data envelope too, and a first-time answer still prints', async () => {
    routeFetch({ '/tr-1/register': json({ success: true, data: { replayed: true, entry: { id: 'e-1' } } }) });
    const first = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Already Registered - Entry Confirmed: Ada Lovelace In Nightly');
    expect(autoPrintReceipt).not.toHaveBeenCalled();
    first.unmount();
    fetchMock.mockReset();
    routeFetch({ '/tr-1/register': ok() });
    renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await screen.findByText('Registered Ada Lovelace For Nightly');
    await waitFor(() => expect(autoPrintReceipt).toHaveBeenCalledTimes(1));
  });

  it('the attempt is the tournament, the entrant and the re-entry, nothing else', () => {
    const base = { tournamentId: 't', memberId: 'm' };
    expect(registrationAttemptSignature(base)).toBe(registrationAttemptSignature({ ...base, userId: 'u', walkUpName: 'Ada' }));
    expect(registrationAttemptSignature(base)).not.toBe(registrationAttemptSignature({ ...base, tournamentId: 't2' }));
    expect(registrationAttemptSignature(base)).not.toBe(registrationAttemptSignature({ ...base, memberId: 'm2' }));
    expect(registrationAttemptSignature(base)).not.toBe(registrationAttemptSignature({ ...base, reentryOf: 'e-1' }));
    expect(registrationAttemptSignature({ tournamentId: 't', walkUpName: ' Grace   HOPPER ' }))
      .toBe(registrationAttemptSignature({ tournamentId: 't', walkUpName: 'grace hopper' }));
    expect(registrationAttemptSignature({ tournamentId: 't', walkUpName: 'Grace' }))
      .not.toBe(registrationAttemptSignature({ tournamentId: 't', walkUpName: 'Ada' }));
  });
});

describe('Existing entries: one lookup, by id only', () => {
  const THREE = [
    { id: 'tr-1', name: 'Nightly', status: 'registration', buyin_amount: 100, allows_rebuys: true, allows_addon: true },
    { id: 'tr-2', name: 'Turbo', status: 'running', buyin_amount: 60 },
    { id: 'tr-3', name: 'Deepstack', status: 'scheduled', buyin_amount: 200 },
  ];
  const withEntries = (entries, extra = {}) => ({
    '/api/commander/tournaments/live-today': json({ success: true, data: { tournaments: live(THREE) } }),
    '/tournaments/player-entries': json({ success: true, data: { entries } }),
    ...extra,
  });

  it('asks once for all open tournaments and never calls floor-view', async () => {
    routeFetch(withEntries({}));
    renderModal({ selectedPlayer: { ...ADA, member_id: 'm-1', user_id: 'u-1', player_name: 'Ada Lovelace' } });
    await screen.findByText('Deepstack');
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(1));
    const url = new URL(String(callsTo('/tournaments/player-entries')[0][0]), 'https://x.test');
    expect(url.pathname).toBe('/api/commander/tournaments/player-entries');
    expect(url.searchParams.get('venue_id')).toBe('venue-1');
    expect(url.searchParams.get('member_id')).toBe('m-1');
    expect(url.searchParams.get('player_id')).toBe('u-1');
    expect(url.searchParams.get('tournament_ids').split(',').sort()).toEqual(['tr-1', 'tr-2', 'tr-3']);
    expect([...url.searchParams.keys()].sort()).toEqual(['member_id', 'player_id', 'tournament_ids', 'venue_id']);
    expect(url.search).not.toMatch(/Ada|Lovelace/i);
    expect(callsTo('/floor-view')).toHaveLength(0);
  });

  it('offers rebuy and add-on where the player is live, re-entry where they busted, register elsewhere', async () => {
    routeFetch(withEntries({
      'tr-1': { entry_id: 'e-1', status: 'active', table_number: 4, seat_number: 7, addon_taken: false },
      'tr-2': { entry_id: 'e-2', status: 'eliminated', table_number: null, seat_number: null, addon_taken: false },
    }, { '/tr-2/register': json({ success: true, data: { entry: { id: 'e-3' } } }, 201) }));
    renderModal({ selectedPlayer: { ...ADA, member_id: 'm-1', player_name: 'Ada Lovelace' } });
    await screen.findByText('Already Entered (Table 4 Seat 7)');
    expect(screen.getByText(/^Record Rebuy/)).toBeTruthy();
    expect(screen.getByText(/^Record Add-On/)).toBeTruthy();
    expect(screen.getByText('Out Of This Tournament. Can Re-Enter')).toBeTruthy();
    fireEvent.click(screen.getByText(/^Confirm Re-Entry/));
    await waitFor(() => expect(callsTo('/tr-2/register')).toHaveLength(1));
    expect(JSON.parse(callsTo('/tr-2/register')[0][1].body)).toMatchObject({ reentry_of: 'e-2', is_reentry: true });
    // The entry state is read again after the registration.
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(2));
  });

  it('a same-named stranger is not this player: nothing is matched by name', async () => {
    // The server found no entry for this member id. Whatever names are in the
    // field, the dialog must offer a normal registration.
    routeFetch(withEntries({}));
    renderModal({ selectedPlayer: { ...ADA, member_id: 'm-1', player_name: 'John Smith' } });
    await screen.findByText('Deepstack');
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(1));
    expect(screen.queryByText(/Already Entered/)).toBeNull();
    expect(screen.queryByText(/Can Re-Enter/)).toBeNull();
    const modal = readCashierWindow('registration');
    expect(modal).not.toContain('/floor-view');
    expect(modal).not.toMatch(/ent\.player_name/);
  });

  it('does not ask at all for a walk-up or a waitlist-only player with no account', async () => {
    routeFetch(withEntries({}));
    const first = renderModal();
    await screen.findByText('Deepstack');
    first.unmount();
    renderModal({ selectedPlayer: { id: 'wl-77', member_id: 'wl-77', player_name: 'Wanda List' } });
    await screen.findByText('Deepstack');
    expect(callsTo('/tournaments/player-entries')).toHaveLength(0);
  });

  it('says so when the check fails and still lets the cashier register (the server refuses duplicates)', async () => {
    routeFetch({
      '/api/commander/tournaments/live-today': json({ success: true, data: { tournaments: live(THREE) } }),
      '/tournaments/player-entries': json({ success: false, error: { message: 'Database Error' } }, 500),
    });
    renderModal({ selectedPlayer: { ...ADA, member_id: 'm-1', player_name: 'Ada Lovelace' } });
    await screen.findByTestId('cashier-entry-lookup-failed');
    expect(screen.getAllByTestId('cashier-seat-tourn-register')).toHaveLength(3);
  });
});

describe('Unprompted scan with no open tournament', () => {
  const none = { '/api/commander/tournaments/live-today': json({ success: true, data: { tournaments: [] } }) };
  const adaSelected = { ...ADA, member_id: 'm-1', player_name: 'Ada Lovelace' };

  it('hands the player back to the page once, after a successful load that found none', async () => {
    routeFetch(none);
    const { onNoOpenTournaments } = renderModal({ selectedPlayer: adaSelected, openedByUnpromptedScan: true });
    await waitFor(() => expect(onNoOpenTournaments).toHaveBeenCalledTimes(1));
  });

  it('opened from the tile (or a deep link) it stays open and says there are none', async () => {
    routeFetch(none);
    const { onNoOpenTournaments, onClose } = renderModal({ selectedPlayer: adaSelected });
    await screen.findByText('No Open Tournaments Available For Registration.');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a failed load never triggers it: the dialog keeps its error and retry', async () => {
    routeFetch({ '/api/commander/tournaments/live-today': json({ success: false, error: { message: 'Not Allowed' } }, 403) });
    const { onNoOpenTournaments } = renderModal({ selectedPlayer: adaSelected, openedByUnpromptedScan: true });
    await screen.findByTestId('cashier-seat-tourn-retry');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => { throw new TypeError('offline'); });
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-retry'));
    await screen.findByTestId('cashier-seat-tourn-retry');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
  });

  it('with an open tournament the scan still lands on 1-tap registration', async () => {
    routeFetch();
    const { onNoOpenTournaments } = renderModal({ selectedPlayer: adaSelected, openedByUnpromptedScan: true });
    await screen.findByText('Nightly');
    expect(screen.getByTestId('cashier-seat-tourn-register').textContent).toContain('Register Player · $100');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
  });

  it('a voucher is a tournament entry in its own right: the dialog stays', async () => {
    routeFetch(none);
    const { onNoOpenTournaments } = renderModal({ openedByUnpromptedScan: true, initialVoucherToken: 'SAT-ABCD-1234' });
    await screen.findByText('No Open Tournaments Available For Registration.');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
  });

  it('the page arms it only for the station scan default and keeps that default (source contract)', () => {
    const page = readCashierWindow('page');
    // Written true in exactly one place: the unprompted-scan branch of selectMember.
    expect(page.match(/setScanOpenedDialog\((?!false)[^)]*\)/g)).toEqual(["setScanOpenedDialog(scanFlow === 'register_tournament')"]);
    expect(page).toContain('useEffect(() => { if (!seatOrTournMode) setScanOpenedDialog(false); }, [seatOrTournMode]);');
    expect(page).toContain("openedByUnpromptedScan={scanOpenedDialog && seatOrTournMode === 'register_tournament'}");
    expect(page).toContain("setMessage({ type: 'success', text: 'No Open Tournaments - Player Pulled Up' });");
    const tools = readFileSync(resolve(__dirname, '../../src/components/commander/cashier/CashierToolsPanel.jsx'), 'utf8');
    expect(tools).toContain('<option value="register_tournament">Tournament Registration</option>');
    expect(tools).toContain('data-testid="cashier-station-scan-mode"');
  });
});
