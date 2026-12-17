// @vitest-environment jsdom
/**
 * Cashier client wired to the 2026-12-17 server contracts: nothing on the
 * cashier decides who a person is by display name.
 *   1. Title 31 in the dialog by member id; same-name cash apart and labelled
 *   2. Chip pre-order pickup by member id; a name-only order needs confirmation
 *   3. Player History by member id; same-name rows apart, outside the totals
 *   4. member_id on buy-in and cash-out writes
 *   5. Transaction Log paging (offset), one row per id
 *   6. Stale tournament rows grouped, never 1-tap, never "open"
 *   7. Comps link by member id only
 *   8. Registration refusals and the retry key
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
vi.mock('../../src/lib/commander/receiptTemplates', () => ({
  autoPrintReceipt: vi.fn(async () => ({ printed: true, method: 'thermal' })),
  formatSeatAssignmentSlip: (payload) => payload,
  buildBuyinReceiptsHtml: () => '<p>receipt</p>',
  buildBuyinThermalPayload: (receipt) => receipt,
}));

import CashierSeatAndTournamentModal from '../../src/components/commander/cashier/CashierSeatAndTournamentModal';
import PlayerHistoryModal from '../../src/components/commander/cashier/PlayerHistoryModal';
import CageOperationModal from '../../src/components/commander/cashier/CageOperationModal';
import { CashierTransactionLogPanel } from '../../src/components/commander/cashier/CashierSecondaryModals';
import {
  matchChipPreorder, mergeLedgerPages, realMemberId, registrationRefusal,
  splitHistoryByMatch, splitTournamentsByStaleness, title31ForMember,
} from '../../src/lib/commander/cashierFlow';

const read = (file) => readFileSync(resolve(process.cwd(), file), 'utf8');
const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
  headers: { get: () => 'application/json' },
});

const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const ADA = {
  id: MEMBER_ID, member_id: MEMBER_ID, player_name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace',
  member_number: '1001', qr_code: 'CMD-1001',
};
const NIGHTLY = { id: 'tr-1', name: 'Nightly', status: 'registration', buyin_amount: 100, is_stale_schedule: false };
const LEFTOVER = { id: 'tr-old', name: 'Last Week Deepstack', status: 'scheduled', buyin_amount: 200, is_stale_schedule: true };

function routeFetch(routes = {}, tournaments = [NIGHTLY], listExtra = {}) {
  fetchMock.mockImplementation(async (url, init) => {
    const path = String(url);
    for (const [prefix, reply] of Object.entries(routes)) {
      if (path.includes(prefix)) return typeof reply === 'function' ? reply(path, init) : reply;
    }
    if (path.startsWith('/api/commander/tournaments?')) return json({ success: true, data: { tournaments, ...listExtra } });
    return json({ success: true, data: {} });
  });
}

function renderModal(props = {}) {
  const handlers = {
    onChangeMode: vi.fn(), onSelectPlayer: vi.fn(), onClearPlayer: vi.fn(),
    onNotify: vi.fn(), onClose: vi.fn(), onNoOpenTournaments: vi.fn(),
  };
  const utils = render(h(CashierSeatAndTournamentModal, { mode: 'register_tournament', venueId: 'venue-1', ...handlers, ...props }));
  return { ...utils, ...handlers };
}
const callsTo = (fragment) => fetchMock.mock.calls.filter(([url]) => String(url).includes(fragment));

beforeEach(() => { fetchMock.mockReset(); });
afterEach(() => { cleanup(); });

describe('realMemberId', () => {
  it('is the member card id, and nothing for a walk-up or a waitlist-only row', () => {
    expect(realMemberId(ADA)).toBe(MEMBER_ID);
    expect(realMemberId({ id: MEMBER_ID })).toBe(MEMBER_ID);
    expect(realMemberId({ id: 'wl-42', player_name: 'Ada Lovelace' })).toBe('');
    expect(realMemberId({ id: 'm-1' })).toBe('');
    expect(realMemberId(null)).toBe('');
  });
});

describe('1. Title 31 in the dialog', () => {
  const t31 = (data) => ({ '/cashier/title31': json({ success: true, data: { member_id: MEMBER_ID, ...data } }) });
  const row = (tier, cashIn, extra = {}) => ({ tier, cash_in: cashIn, cash_out: 0, structuring_review: false, ...extra });

  it('asks for the one member by id and never downloads the room list', async () => {
    routeFetch(t31({ member: row('mtl', 3200), players: [row('mtl', 3200)] }));
    renderModal({ selectedPlayer: ADA, businessDate: '2026-12-17' });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 MTL Threshold Reached');
    expect(alert.textContent).toContain('3,200');
    const calls = callsTo('/cashier/title31');
    expect(calls).toHaveLength(1);
    const url = new URL(String(calls[0][0]), 'http://x');
    expect(url.searchParams.get('member_id')).toBe(MEMBER_ID);
    expect(url.searchParams.get('date')).toBe('2026-12-17');
    expect(url.searchParams.get('venue_id')).toBe('venue-1');
  });

  it('same-name cash is a separate labelled line and never raises the alert by itself', async () => {
    routeFetch(t31({ member: null, name_match: row('ctr', 12000), combined: row('ctr', 12000) }));
    renderModal({ selectedPlayer: ADA });
    const line = await screen.findByTestId('cashier-title31-unconfirmed');
    expect(line.textContent).toContain('Unconfirmed: Same Name, Not Linked To This Card');
    expect(line.textContent).toContain('12,000');
    expect(line.textContent).toContain('Verify Identity');
    expect(line.getAttribute('role')).toBe('note');
    expect(screen.queryByTestId('cashier-title31-scan-alert')).toBeNull();
  });

  it('the alert tier is the member row, not the combined row', async () => {
    routeFetch(t31({ member: row('watch', 2100), name_match: row('mtl', 3000), combined: row('mtl', 5100) }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 Watch Level');
    expect(alert.textContent).not.toContain('MTL');
    expect(screen.getByTestId('cashier-title31-unconfirmed').textContent).toContain('MTL Threshold');
  });

  it('an answer for a different member is ignored', async () => {
    routeFetch({ '/cashier/title31': json({ success: true, data: { member_id: OTHER_ID, member: row('ctr', 15000) } }) });
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    await waitFor(() => expect(callsTo('/cashier/title31')).toHaveLength(1));
    expect(screen.queryByTestId('cashier-title31-scan-alert')).toBeNull();
  });

  it('a waitlist-only row or a non-member has no Title 31 request at all', async () => {
    routeFetch(t31({ member: row('ctr', 15000) }));
    renderModal({ selectedPlayer: { id: 'wl-9', player_name: 'Ada Lovelace', phone: '555' } });
    await screen.findByText('Nightly');
    expect(callsTo('/cashier/title31')).toHaveLength(0);
    expect(screen.queryByTestId('cashier-title31-scan-alert')).toBeNull();
    expect(screen.queryByTestId('cashier-title31-unconfirmed')).toBeNull();
  });

  it('title31ForMember reports what the day would reach without changing the member row', () => {
    const view = title31ForMember({ member: row('standard', 500), name_match: row('mtl', 3000), combined: row('mtl', 3500) });
    expect(view.member.tier).toBe('standard');
    expect(view.wouldRaiseTo).toBe('mtl');
    expect(title31ForMember({ member: row('mtl', 3000), name_match: row('standard', 10), combined: row('mtl', 3010) }).wouldRaiseTo).toBe('');
    expect(title31ForMember({ member: row('mtl', 3000) })).toEqual({ member: row('mtl', 3000), unconfirmed: null, wouldRaiseTo: '' });
    expect(title31ForMember(null)).toEqual({ member: null, unconfirmed: null, wouldRaiseTo: '' });
  });

  it('source: the dialog no longer finds the player in the room list by name', () => {
    const src = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(src).not.toContain("String(p.player_name || '').trim().toLowerCase() === normName");
    expect(src).not.toContain('apiData(json).players');
  });
});

describe('2. Chip pre-order pickup', () => {
  const order = (extra) => ({ id: 'o-1', stage: 'requested', player_name: 'Ada Lovelace', total_amount: 500, member_id: null, ...extra });

  it('an order recorded for this member card is confirmed', () => {
    const own = order({ member_id: MEMBER_ID });
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada Lovelace', memberOrders: [own], venueOrders: [own] }))
      .toEqual({ order: own, confirmed: true });
  });

  it('an order recorded for another member with the same name is never returned', () => {
    const theirs = order({ member_id: OTHER_ID });
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada Lovelace', memberOrders: [theirs], venueOrders: [theirs] })).toBeNull();
  });

  it('a name-only order is offered as unconfirmed, for a member and for a player with no card', () => {
    const nameOnly = order();
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: ' ada  lovelace ', memberOrders: [], venueOrders: [nameOnly] }))
      .toEqual({ order: nameOnly, confirmed: false });
    expect(matchChipPreorder({ memberId: '', playerName: 'Ada Lovelace', venueOrders: [nameOnly] }))
      .toEqual({ order: nameOnly, confirmed: false });
  });

  it('delivered and cancelled orders are not waiting, and an empty name matches nothing', () => {
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada Lovelace', memberOrders: [order({ member_id: MEMBER_ID, stage: 'delivered' })] })).toBeNull();
    expect(matchChipPreorder({ memberId: '', playerName: '', venueOrders: [order({ player_name: '' })] })).toBeNull();
  });

  it('source: the page asks by member_id, sends no name, and gates the name-only dispense', () => {
    const src = read('pages/commander/cashier.js');
    expect(src).toContain('`${base}&member_id=${encodeURIComponent(preorderMemberId)}`');
    expect(src).toContain('if (!matchedPreorder.confirmed && !preorderIdentityConfirmed) return;');
    expect(src).toContain('disabled={dispensingPreorder || (!matchedPreorder.confirmed && !preorderIdentityConfirmed)}');
    expect(src).toContain('<ChipPreorderQueuePanel member={selectedPlayer} />');
    expect(src).not.toContain("String(o?.player_name || '').trim().toLowerCase() === norm");
    expect(src).not.toMatch(/chip-preorder\?[^`'"]*player_name=/);
  });
});

describe('3. Player History', () => {
  const tx = (id, amount, extra = {}) => ({ id, type: 'buy_in', amount, created_at: '2026-12-17T10:00:00Z', payment_method: 'cash', ...extra });

  it('splits rows by how the server matched them', () => {
    const rows = [tx('a', 100, { matched_by: 'member' }), tx('b', 900, { matched_by: 'name' }), tx('c', 50)];
    const { confirmed, unconfirmed } = splitHistoryByMatch(rows);
    expect(confirmed.map((r) => r.id)).toEqual(['a', 'c']);
    expect(unconfirmed.map((r) => r.id)).toEqual(['b']);
    expect(splitHistoryByMatch(null)).toEqual({ confirmed: [], unconfirmed: [] });
  });

  it('lists same-name rows in their own labelled section and keeps them out of the totals', () => {
    render(h(PlayerHistoryModal, {
      player: ADA,
      transactions: [tx('a', 100, { matched_by: 'member' }), tx('b', 900, { matched_by: 'name' })],
      onClose: vi.fn(),
    }));
    const section = screen.getByTestId('player-history-unconfirmed');
    expect(section.textContent).toContain('Unconfirmed: Same Name (1)');
    expect(section.textContent).toContain('$900');
    const confirmed = screen.getByTestId('player-history-confirmed');
    expect(confirmed.textContent).toContain('$100');
    expect(confirmed.textContent).not.toContain('$900');
    // Total In is the member's $100, not $1,000.
    expect(screen.getByText('Total In').parentElement.textContent).toContain('$100');
    expect(screen.getByText('Total In').parentElement.textContent).not.toContain('1,000');
  });

  it('a player found only by name has no totals at all', () => {
    render(h(PlayerHistoryModal, { player: { id: 'wl-1', player_name: 'Ada Lovelace' }, transactions: [tx('b', 900, { matched_by: 'name' })], onClose: vi.fn() }));
    expect(screen.queryByText('Total In')).toBeNull();
    expect(screen.getByText('No Transactions Linked To This Player By Member Card')).toBeTruthy();
    expect(screen.getByTestId('player-history-unconfirmed').textContent).toContain('$900');
  });

  it('source: a member is read by member_id and the name is not in that request', () => {
    const src = read('pages/commander/cashier.js');
    expect(src).toContain("if (historyMemberId) qs.set('member_id', historyMemberId);");
    expect(src).toContain("else qs.set('player_name', historyName);");
    expect(src).not.toContain('&player_name=${encodeURIComponent(selectedPlayer.player_name)}');
  });
});

describe('4. member_id on cashier writes', () => {
  it('the cash-out dialog sends the selected member card id with the name it shows', async () => {
    routeFetch();
    const onSubmit = vi.fn();
    const mount = (player) => render(h(CageOperationModal, { mode: 'cash_out', venueId: 'venue-1', selectedPlayer: player, onSubmit, onClose: vi.fn(), isPinCached: true }));
    const { container } = mount(ADA);
    fireEvent.change(screen.getByLabelText('Custom Amount'), { target: { value: '250' } });
    const submit = [...container.querySelectorAll('button')].filter((b) => /Cash-Out|Cash Out/.test(b.textContent)).pop();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ type: 'cash_out', amount: 250, player_name: 'Ada Lovelace', member_id: MEMBER_ID });
    // A waitlist-only row has no member card: the name goes, no id does.
    cleanup();
    onSubmit.mockClear();
    const second = mount({ id: 'wl-3', player_name: 'Ada Lovelace' });
    fireEvent.change(screen.getByLabelText('Custom Amount'), { target: { value: '40' } });
    fireEvent.click([...second.container.querySelectorAll('button')].filter((b) => /Cash-Out|Cash Out/.test(b.textContent)).pop());
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0][0].player_name).toBe('Ada Lovelace');
    expect('member_id' in onSubmit.mock.calls[0][0]).toBe(false);
  });

  it('source: no member id for a table operation, and the page forwards it on both writes', () => {
    const modal = read('src/components/commander/cashier/CageOperationModal.jsx');
    expect(modal).toContain('...(!cfg.isTableOp && realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),');
    const page = read('pages/commander/cashier.js');
    expect(page).toContain('...(realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),');
    expect(page).toContain('...(payload.member_id ? { member_id: payload.member_id } : {}),');
  });
});

describe('5. Transaction Log paging', () => {
  const tx = (id, at, extra = {}) => ({ id, created_at: at, type: 'buy_in', amount: 10, player_name: 'P', ...extra });

  it('merges pages to one row per id, newest first, the newer read winning', () => {
    const first = [tx('c', '2026-12-17T12:00:00Z'), tx('b', '2026-12-17T11:00:00Z')];
    const older = [tx('b', '2026-12-17T11:00:00Z', { voided_at: 'x' }), tx('a', '2026-12-17T10:00:00Z')];
    const merged = mergeLedgerPages(first, older);
    expect(merged.map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(merged[1].voided_at).toBe('x');
    // A refresh that brings a new row keeps the older pages and opens no gap.
    expect(mergeLedgerPages(merged, [tx('d', '2026-12-17T13:00:00Z'), tx('c', '2026-12-17T12:00:00Z')]).map((r) => r.id))
      .toEqual(['d', 'c', 'b', 'a']);
    expect(mergeLedgerPages(null, undefined)).toEqual([]);
  });

  it('shows "Showing N Of Total" with Load More, and neither once everything is loaded', () => {
    const onLoadMore = vi.fn();
    const props = { formatCurrency: (n) => `$${n}`, onPreviewReceipt: vi.fn(), onVoidTransaction: vi.fn(), onLoadMore };
    const view = render(h(CashierTransactionLogPanel, { ...props, transactions: [tx('a', '2026-12-17T10:00:00Z')], totalCount: 3 }));
    expect(screen.getByText('Showing 1 Of 3 Transactions Today')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cashier-log-load-more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    view.rerender(h(CashierTransactionLogPanel, { ...props, transactions: [tx('a', '2026-12-17T10:00:00Z')], totalCount: 3, loadingMore: true }));
    expect(screen.getByTestId('cashier-log-load-more').disabled).toBe(true);
    view.rerender(h(CashierTransactionLogPanel, { ...props, transactions: [tx('a', '2026-12-17T10:00:00Z')], totalCount: 1 }));
    expect(screen.getByText('1 Transactions Today')).toBeTruthy();
    expect(screen.queryByTestId('cashier-log-load-more')).toBeNull();
  });

  it('source: the first load is unchanged and the next page is asked for by offset', () => {
    const page = read('pages/commander/cashier.js');
    expect(page).toContain('`/api/commander/cashier?venue_id=${venueId}&date=today&limit=200`');
    expect(page).toContain("venue_id: String(venueId), date: businessDate, limit: '200', offset: String(transactions.length),");
    expect(page).toContain('setTransactions(prev => mergeLedgerPages(prev, asArray(json?.data)));');
    expect(read('src/components/commander/cashier/CashierSecondaryModals.jsx')).not.toContain('Latest ${transactions.length} Of');
  });
});

describe('6. Stale tournament rows', () => {
  it('splits on is_stale_schedule only', () => {
    expect(splitTournamentsByStaleness([NIGHTLY, LEFTOVER, { id: 'x' }])).toEqual({ open: [NIGHTLY, { id: 'x' }], stale: [LEFTOVER] });
  });

  it('one open and one stale: the open one is 1-tap, the stale one is collapsed at the bottom', async () => {
    routeFetch({}, [LEFTOVER, NIGHTLY]);
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    const buttons = screen.getAllByTestId('cashier-seat-tourn-register');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toContain('Confirm & Register (1-Tap)');
    const toggle = screen.getByTestId('cashier-seat-tourn-stale-toggle');
    expect(toggle.textContent).toContain('Past Start, Still Open (1)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Last Week Deepstack')).toBeNull();
    fireEvent.click(toggle);
    const staleCard = await screen.findByTestId('cashier-seat-tourn-stale-card');
    expect(staleCard.textContent).toContain('Last Week Deepstack');
    expect(staleCard.textContent).toContain('Past Start');
    expect(staleCard.textContent).not.toContain('1-Tap');
    // Stale rows sit after the open ones.
    const group = screen.getByTestId('cashier-seat-tourn-stale-group');
    expect(screen.getByTestId('cashier-seat-tourn-card').compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('only stale rows: an unprompted scan closes as "no open tournaments"', async () => {
    routeFetch({}, [LEFTOVER]);
    const { onNoOpenTournaments } = renderModal({ selectedPlayer: ADA, openedByUnpromptedScan: true });
    await waitFor(() => expect(onNoOpenTournaments).toHaveBeenCalledTimes(1));
  });

  it('only stale rows: opened from the tile it stays, says none are open, and offers no 1-tap', async () => {
    routeFetch({}, [LEFTOVER]);
    const { onNoOpenTournaments, onClose } = renderModal({ selectedPlayer: ADA });
    await screen.findByTestId('cashier-seat-tourn-none-open');
    expect(screen.getByTestId('cashier-seat-tourn-stale-toggle').textContent).toContain('(1)');
    expect(screen.queryByTestId('cashier-seat-tourn-register')).toBeNull();
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-stale-toggle'));
    expect((await screen.findByTestId('cashier-seat-tourn-register')).textContent).not.toContain('1-Tap');
    expect(onNoOpenTournaments).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says so when the list was cut short', async () => {
    routeFetch({}, [NIGHTLY], { truncated: true });
    renderModal({ selectedPlayer: ADA });
    expect((await screen.findByTestId('cashier-seat-tourn-truncated')).textContent).toContain('Not Every Tournament Is Listed Here');
    cleanup();
    routeFetch({}, [NIGHTLY], { truncated: false });
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    expect(screen.queryByTestId('cashier-seat-tourn-truncated')).toBeNull();
  });
});

describe('7. Comps link from the member page', () => {
  it('carries the member id and no name', () => {
    const src = read('pages/commander/members/[id].js');
    expect(src).toContain('router.push(`/commander/comps?member_id=${encodeURIComponent(id)}`)');
    expect(src).not.toContain('/commander/comps?member=');
    // The receiver already loads the member by id.
    expect(read('pages/commander/comps.js')).toContain('const targetMemberId = router.query.member_id || router.query.member;');
  });
});

describe('8. Registration refusals and the retry key', () => {
  const keys = () => callsTo('/tr-1/register').map(([, init]) => JSON.parse(init.body).idempotency_key);
  const refuse = (status, code, message) => json({ success: false, error: { code, message } }, status);
  const ok = () => json({ success: true, data: { entry: { id: 'e-1' } } }, 201);

  async function pressTwice(first) {
    let attempt = 0;
    routeFetch({ '/tr-1/register': () => { attempt += 1; return attempt === 1 ? first : ok(); } });
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    const alert = await screen.findByRole('alert');
    const text = alert.textContent;
    await waitFor(() => expect(screen.getByTestId('cashier-seat-tourn-register').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(2));
    return text;
  }

  it('409 IDEMPOTENCY_KEY_REUSED: says nothing new was recorded and the next press is a new attempt', async () => {
    const text = await pressTwice(refuse(409, 'IDEMPOTENCY_KEY_REUSED', 'This Registration Was Already Submitted For A Different Player. Start A New Registration.'));
    expect(text).toContain('Already Submitted For A Different Player');
    expect(text).toContain('Nothing New Was Recorded');
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('409 REGISTRATION_CANCELLED: the cancelled key is dropped', async () => {
    const text = await pressTwice(refuse(409, 'REGISTRATION_CANCELLED', 'This Registration Was Cancelled After It Was Submitted. Start A New Registration.'));
    expect(text).toContain('Was Cancelled After It Was Submitted');
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('400 INVALID_IDEMPOTENCY_KEY: a fresh key is made', async () => {
    const text = await pressTwice(refuse(400, 'INVALID_IDEMPOTENCY_KEY', 'idempotency_key Must Be A String Of 1 To 200 Characters'));
    expect(text).toContain('Nothing Was Recorded');
    expect(text).not.toContain('idempotency_key');
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('400 ALREADY_REGISTERED: a clear message, the key is kept, and the entries are read again', async () => {
    routeFetch({
      '/tr-1/register': refuse(400, 'ALREADY_REGISTERED', 'Already Registered'),
      '/tournaments/player-entries': json({ success: true, data: { entries: {} } }),
    });
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    expect((await screen.findByRole('alert')).textContent).toContain('Already Registered In This Tournament. No Second Entry Or Buy-In Was Recorded.');
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('cashier-seat-tourn-register').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('cashier-seat-tourn-register'));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('any other refusal shows the server message and keeps the key', () => {
    expect(registrationRefusal({ success: false, error: { code: 'TOURNAMENT_FULL', message: 'Tournament Is Full' } }))
      .toEqual({ code: 'TOURNAMENT_FULL', message: 'Tournament Is Full', resetKey: false, refreshEntries: false });
    expect(registrationRefusal({ success: false, error: 'Plain Refusal' }).message).toBe('Plain Refusal');
    expect(registrationRefusal(null, 'Walk-Up Registration Failed'))
      .toEqual({ code: '', message: 'Walk-Up Registration Failed', resetKey: false, refreshEntries: false });
    expect(registrationRefusal({ error: { code: 'REGISTRATION_CANCELLED' } }).resetKey).toBe(true);
    expect(registrationRefusal({ error: { code: 'IDEMPOTENCY_KEY_REUSED' } }).resetKey).toBe(true);
    expect(registrationRefusal({ error: { code: 'ALREADY_REGISTERED' } }).resetKey).toBe(false);
  });

  it('the client and the server agree on where the key and the replay flag live (source contract)', () => {
    const server = read('pages/api/tournaments/[id]/register.js');
    expect(server).toContain('const rawIdempotencyKey = body?.idempotency_key;');
    expect(server).toContain('replayed: true,');
    for (const code of ['IDEMPOTENCY_KEY_REUSED', 'REGISTRATION_CANCELLED', 'INVALID_IDEMPOTENCY_KEY', 'ALREADY_REGISTERED']) {
      expect(server).toContain(`code: '${code}'`);
    }
    const client = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(client).toContain('idempotency_key: idempotencyKey,');
    expect(client).toContain('const replayed = Boolean(json?.replayed || d?.replayed);');
    // The player-entries answer is keyed by tournament id and carries entry_id.
    const entries = read('pages/api/tournaments/player-entries.js');
    expect(entries).toContain('entry_id: row.id,');
    expect(client).toContain('const existingEntry = playerEntryByTournament[t.id] || null;');
    expect(client).toContain("reentryOf: isEliminated ? (existingEntry?.entry_id || existingEntry?.id) : null");
  });
});
