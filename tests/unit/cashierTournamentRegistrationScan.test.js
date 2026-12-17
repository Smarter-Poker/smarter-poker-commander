// @vitest-environment jsdom
/**
 * Cashier Tournament Registration and its scanner (2026-12-17).
 *
 * Two owner-reported defects are pinned here:
 *  1. The Tournament Registration tile opened a dialog that flipped itself to
 *     "Seat In Cash Game" whenever no tournament was open, and offered cash
 *     seating as a tab. Tournament Registration is tournament only.
 *  2. Scanning from inside the dialog closed it and dropped the cashier back on
 *     the main page (or into whatever flow a stale lookup target named, such as
 *     Add Time). A scan now stays inside the dialog.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import CashierSeatAndTournamentModal from '../../src/components/commander/cashier/CashierSeatAndTournamentModal';
import { HARDWARE_SCAN_EVENT } from '../../src/lib/commander/hardwareWedgeState';
import * as flow from '../../src/lib/commander/cashierFlow';

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  headers: { get: () => 'application/json' },
});

const MEMBER = { id: 'm-1', first_name: 'Ada', last_name: 'Lovelace', member_number: '1001', qr_code: 'CMD-1001' };

function routeFetch({ tournaments = [], scan = json({ success: true, data: { member: MEMBER } }) } = {}) {
  fetchMock.mockImplementation(async (url) => {
    const path = String(url);
    if (path.startsWith('/api/commander/tournaments?')) return json({ success: true, data: { tournaments } });
    if (path.startsWith('/api/commander/tables?')) return json({ success: true, data: { tables: [{ id: 't1', table_number: 1, status: 'open' }] } });
    if (path.startsWith('/api/commander/members/scan')) return scan;
    if (path.includes('/floor-view')) return json({ success: true, data: { entries: [] } });
    return json({ success: true, data: {} });
  });
}

function renderModal(props = {}) {
  const handlers = {
    onChangeMode: vi.fn(),
    onSelectPlayer: vi.fn(),
    onClearPlayer: vi.fn(),
    onNotify: vi.fn(),
    onClose: vi.fn(),
  };
  const utils = render(h(CashierSeatAndTournamentModal, {
    mode: 'register_tournament',
    venueId: 'venue-1',
    ...handlers,
    ...props,
  }));
  return { ...utils, ...handlers };
}

beforeEach(() => { fetchMock.mockReset(); });
afterEach(() => { cleanup(); });

describe('Cashier Tournament Registration dialog', () => {
  it('stays on Tournament Registration when no tournament is open and never offers cash seating', async () => {
    routeFetch({ tournaments: [] });
    const { onChangeMode, onClose } = renderModal();
    await screen.findByText('No Open Tournaments Available For Registration.');
    expect(onChangeMode).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: /Tournament Registration/ })).toBeTruthy();
    expect(screen.queryByText(/Seat In Cash Game/)).toBeNull();
    expect(screen.queryByText(/Switched To Cash Game Seating/)).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('opened for cash seating, it is cash seating only', async () => {
    routeFetch();
    const { onChangeMode } = renderModal({ mode: 'seat_cash' });
    await screen.findByText('Select Cash Table');
    expect(screen.getByRole('heading', { name: /Seat In Cash Game/ })).toBeTruthy();
    expect(screen.queryByText('Tournament Registration')).toBeNull();
    expect(onChangeMode).not.toHaveBeenCalled();
  });

  it('a typed or scanned card number selects the player without closing the dialog', async () => {
    routeFetch({ tournaments: [{ id: 'tr-1', name: 'Nightly', status: 'registering', buyin_amount: 100 }] });
    const { onSelectPlayer, onClose, onChangeMode } = renderModal();
    await screen.findByText('Nightly');
    const input = screen.getByPlaceholderText('Scan QR Code Or Card Number...');
    fireEvent.change(input, { target: { value: '1001' } });
    fireEvent.submit(input.closest('form'));
    await waitFor(() => expect(onSelectPlayer).toHaveBeenCalledWith(MEMBER));
    const scanCall = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/commander/members/scan'));
    expect(JSON.parse(scanCall[1].body)).toMatchObject({ qr_code: '1001', venue_id: 'venue-1', record_visit: false });
    expect(onClose).not.toHaveBeenCalled();
    expect(onChangeMode).not.toHaveBeenCalled();
  });

  it('a hardware scanner replaces an already selected player in place', async () => {
    routeFetch({ tournaments: [{ id: 'tr-1', name: 'Nightly', status: 'registering', buyin_amount: 100 }] });
    const { onSelectPlayer, onClose } = renderModal({
      selectedPlayer: { id: 'm-0', player_name: 'Grace Hopper', member_number: '0999', qr_code: 'CMD-0999' },
    });
    await screen.findByText('Nightly');
    const event = new CustomEvent(HARDWARE_SCAN_EVENT, {
      detail: { kind: 'member_card', code: 'CMD-1001', raw: 'CMD-1001' },
      cancelable: true,
    });
    await act(async () => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(onSelectPlayer).toHaveBeenCalledWith(MEMBER));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores a staff badge and leaves a scan another listener already claimed alone', async () => {
    routeFetch({ tournaments: [] });
    const { onSelectPlayer } = renderModal();
    await screen.findByText('No Open Tournaments Available For Registration.');
    const badge = new CustomEvent(HARDWARE_SCAN_EVENT, { detail: { kind: 'member_card', code: 'STAFF-77' }, cancelable: true });
    const claimed = new CustomEvent(HARDWARE_SCAN_EVENT, { detail: { kind: 'member_card', code: 'CMD-1001' }, cancelable: true });
    claimed.preventDefault();
    await act(async () => { window.dispatchEvent(badge); window.dispatchEvent(claimed); });
    expect(badge.defaultPrevented).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/commander/members/scan'))).toBe(false);
    expect(onSelectPlayer).not.toHaveBeenCalled();
  });

  it('shows a refused card inline and keeps the dialog open', async () => {
    routeFetch({ tournaments: [], scan: json({ success: false, error: { message: 'Member Is Self-Excluded' } }, 403) });
    const { onSelectPlayer, onClose } = renderModal();
    await screen.findByText('No Open Tournaments Available For Registration.');
    const input = screen.getByPlaceholderText('Scan QR Code Or Card Number...');
    fireEvent.change(input, { target: { value: '1001' } });
    fireEvent.submit(input.closest('form'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Self-Excluded|Card Scan Failed/);
    expect(onSelectPlayer).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Change Player keeps the current player until another card is read, and Find By Name stays in the dialog', async () => {
    routeFetch({ tournaments: [] });
    const { onClearPlayer, onClose } = renderModal({
      selectedPlayer: { id: 'm-0', player_name: 'Grace Hopper', member_number: '0999', qr_code: 'CMD-0999' },
    });
    await screen.findByText('No Open Tournaments Available For Registration.');
    expect(screen.queryByPlaceholderText('Scan QR Code Or Card Number...')).toBeNull();
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-change-player'));
    expect(screen.getByPlaceholderText('Scan QR Code Or Card Number...')).toBeTruthy();
    expect(screen.getByText('Grace Hopper')).toBeTruthy();
    expect(onClearPlayer).not.toHaveBeenCalled();
    // 2026-12-17: Find By Name is a search box in the same panel; it no longer
    // hands off to the page search (which closed the dialog).
    expect(screen.getByTestId('cashier-seat-tourn-name-search')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Cashier audit repairs', () => {
  it('asks only for open tournaments (the unfiltered list is the 50 oldest) and lists live events first', async () => {
    routeFetch({ tournaments: [
      { id: 'a', name: 'Next Week', status: 'scheduled', scheduled_start: new Date(Date.now() + 7 * 864e5).toISOString() },
      { id: 'b', name: 'Running Now', status: 'running', scheduled_start: new Date(Date.now() - 36e5).toISOString() },
      { id: 'c', name: 'Tonight', status: 'scheduled', scheduled_start: new Date(Date.now() + 36e5).toISOString() },
      { id: 'd', name: 'Finished', status: 'completed' },
    ] });
    renderModal();
    await screen.findByText('Running Now');
    const listCall = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/commander/tournaments?'));
    expect(String(listCall[0])).toContain('status=scheduled,registration,running&limit=500');
    const names = ['Running Now', 'Tonight', 'Next Week'].map(name => screen.getByText(name));
    expect(names[0].compareDocumentPosition(names[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(names[1].compareDocumentPosition(names[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('Finished')).toBeNull();
  });

  it('a refused tournament load is an error with a retry, never "no open tournaments"', async () => {
    fetchMock.mockImplementation(async (url) => (String(url).startsWith('/api/commander/tournaments?')
      ? json({ success: false, error: { message: 'Not Allowed' } }, 403)
      : json({ success: true, data: {} })));
    renderModal();
    await screen.findByTestId('cashier-seat-tourn-retry');
    expect(screen.getByRole('alert').textContent).toMatch(/Not Allowed|Could Not Load Tournaments/);
    expect(screen.queryByText('No Open Tournaments Available For Registration.')).toBeNull();
  });

  it('does not offer a table that is linked to a tournament for cash seating', async () => {
    fetchMock.mockImplementation(async (url) => (String(url).startsWith('/api/commander/tables?')
      ? json({ success: true, data: { tables: [
        { id: 't1', table_number: 1, status: 'open' },
        { id: 't2', table_number: 2, status: 'open', tournament_id: 'tr-9' },
      ] } })
      : json({ success: true, data: {} })));
    renderModal({ mode: 'seat_cash' });
    await screen.findByText('Table 1');
    expect(screen.queryByText('Table 2')).toBeNull();
  });

  it('matches a tournament payout to a walk-in member whose card id lives in entry metadata', async () => {
    const { cashierTournamentPayoutRows, cashierPayoutBelongsToPlayer } = await import('../../src/lib/commander/cashierTournamentPayouts');
    const [row] = cashierTournamentPayoutRows({ name: 'Nightly' }, [
      { id: 'e1', status: 'eliminated', payout_amount: 500, player_id: null, metadata: { member_id: 'm-1' } },
    ]);
    expect(row.member_id).toBe('m-1');
    expect(cashierPayoutBelongsToPlayer(row, { id: 'm-1' })).toBe(true);
    expect(cashierPayoutBelongsToPlayer(row, { id: 'm-2' })).toBe(false);
  });

  it('reads the signed receipt link from the field the signer returns', async () => {
    const { signCashierReceiptUrl } = await import('../../src/components/commander/cashier/cashierUtils');
    const fetchFn = vi.fn(async () => json({ success: true, data: { token: 't', url: 'https://x.test/verify?t=1' } }));
    expect(await signCashierReceiptUrl(fetchFn, 'tx-1', 'venue-1')).toBe('https://x.test/verify?t=1');
  });
});

describe('Cashier page lookup return path (source contract)', () => {
  const page = readFileSync(resolve(__dirname, '../../pages/commander/cashier.js'), 'utf8');
  const modal = readFileSync(resolve(__dirname, '../../src/components/commander/cashier/CashierSeatAndTournamentModal.jsx'), 'utf8');

  it('the dialog owns its scanner: the page no longer closes it to scan', () => {
    expect(page).not.toContain('onRequestScan');
    expect(modal).not.toContain('onRequestScan');
    expect(modal).toContain("import('./cashierDeviceActions')");
    expect(modal).not.toContain('Switched To Cash Game Seating');
    // Nor does it close to search by name: the hand-off prop is gone on both sides.
    expect(page).not.toContain('onRequestSearch');
    expect(modal).not.toContain('onRequestSearch');
  });

  it('every lookup exit returns to the flow it came from and clears the target', () => {
    expect(page).toContain("const resumePendingFlow = (outcome = 'cancelled') => {");
    expect(page).toContain('onClosePlayerSearch={closePlayerSearch}');
    expect(page).toContain('onClick={cancelScan}');
    // The lookup target is written in three places only, and every one of them
    // takes its value from src/lib/commander/cashierFlow.js (start, settle,
    // club features switched off). The page never assigns a flow name itself.
    const writes = page.match(/pendingModalRef\.current = [^;]+;/g) || [];
    expect(writes.sort()).toEqual([
      'pendingModalRef.current = settled.state;',
      'pendingModalRef.current = startLookup(returnTo);',
      'pendingModalRef.current = withoutClubOnlyTarget(pendingModalRef.current);',
    ].sort());
    expect(page).toContain('const settled = settleLookup(pendingModalRef.current, outcome, { showClubFeatures });');
    expect(page).toContain("openPlayerSearch('addtime')");
    // Tournament Registration and Seat In Cash Game are valid return targets (rule lives in the module).
    expect(flow.startLookup('register_tournament').returnTo).toBe('register_tournament');
    expect(flow.startLookup('seat_cash').returnTo).toBe('seat_cash');
    expect(flow.flowSurface('seat_cash')).toEqual({ surface: 'seat_or_tournament', value: 'seat_cash' });
  });

  it('a card read started inside a flow returns to that flow before the station default applies', () => {
    expect(page).toMatch(/const resumed = resumePendingFlow\('selected'\);[\s\S]{0,260}const scanFlow = unpromptedScanFlow\(\{\s*fromQrScan,\s*resumed,/);
    expect(flow.unpromptedScanFlow({ fromQrScan: true, resumed: true, anyFlowOpen: false, defaultScanMode: 'register_tournament' })).toBeNull();
    expect(flow.unpromptedScanFlow({ fromQrScan: true, resumed: false, anyFlowOpen: false, defaultScanMode: 'register_tournament' })).toBe('register_tournament');
  });
});
