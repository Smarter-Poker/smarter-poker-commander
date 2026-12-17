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

import CashierSeatAndTournamentModal, { memberSearchRefusal } from '../../src/components/commander/cashier/CashierSeatAndTournamentModal';

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  headers: { get: () => 'application/json' },
});

const NIGHTLY = { id: 'tr-1', name: 'Nightly', status: 'registration', buyin_amount: 100 };
const ADA = { id: 'm-1', first_name: 'Ada', last_name: 'Lovelace', member_number: '1001', qr_code: 'CMD-1001' };

function routeFetch(routes = {}) {
  fetchMock.mockImplementation(async (url, init) => {
    const path = String(url);
    for (const [prefix, reply] of Object.entries(routes)) {
      if (path.includes(prefix)) return typeof reply === 'function' ? reply(path, init) : reply;
    }
    if (path.startsWith('/api/commander/tournaments?')) return json({ success: true, data: { tournaments: [NIGHTLY] } });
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
    onNoOpenTournaments: vi.fn(),
  };
  const utils = render(h(CashierSeatAndTournamentModal, { mode: 'register_tournament', venueId: 'venue-1', ...handlers, ...props }));
  return { ...utils, ...handlers };
}

const callsTo = (fragment) => fetchMock.mock.calls.filter(([url]) => String(url).includes(fragment));

beforeEach(() => { fetchMock.mockReset(); autoPrintReceipt.mockClear(); });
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

