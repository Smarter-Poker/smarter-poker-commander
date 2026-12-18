// @vitest-environment jsdom
/**
 * Cashier client wired to the 2026-12-17 server contracts: nothing on the
 * cashier decides who a person is by display name.
 *   1. Title 31 in the dialog by member id; the tier is the COMBINED total
 *      (linked rows plus same-name rows linked to no card), labelled when
 *      unlinked rows are in it: a compliance alert must never under-count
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
import { mergeLedgerPages, realMemberId } from '../../src/lib/commander/cashierFlow';
import { matchChipPreorder, registrationRefusal, splitHistoryByMatch, splitTournamentsByStaleness, title31ForMember, title31NeedsAlert, playerEntryIdBatches } from '../../src/lib/commander/cashierDialogRules';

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
    // The same-name opt-in is asked for, and no name is in the address: the
    // server reads it from the member record.
    expect(url.searchParams.get('include_name_matches')).toBe('1');
    expect(url.searchParams.has('player_name')).toBe(false);
    expect(String(calls[0][0])).not.toMatch(/Ada|Lovelace/i);
    // Linked rows only: nothing is said about unlinked activity.
    expect(screen.queryByTestId('cashier-title31-includes-unlinked')).toBeNull();
  });

  // 2026-12-17 (identity gaps). These three replaced "same-name cash never
  // raises the alert" and "the alert tier is the member row, not the combined
  // row". Rows written before a buy-in carried a member link have no link, so
  // a by-id total alone can be LOWER than the truth; for a cash-reporting
  // alert that is the dangerous direction. The tier is the combined total and
  // the alert says in plain words when unlinked same-name rows are in it.
  it('linked rows only: the alert is the member total and claims nothing about unlinked activity', async () => {
    routeFetch(t31({ member: row('mtl', 3200), name_match: null, combined: row('mtl', 3200) }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 MTL Threshold Reached');
    expect(alert.textContent).toContain('3,200');
    expect(alert.textContent).not.toContain('Same-Name');
    expect(screen.queryByTestId('cashier-title31-includes-unlinked')).toBeNull();
    expect(screen.queryByTestId('cashier-title31-unconfirmed')).toBeNull();
  });

  it('linked plus unlinked crossing a threshold: the tier is the combined total and the alert says what is in it', async () => {
    routeFetch(t31({ member: row('watch', 2100), name_match: row('mtl', 3000), combined: row('mtl', 5100) }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 MTL Threshold Reached');
    expect(alert.textContent).not.toContain('Watch Level');
    expect(alert.textContent).toContain('Today Cash In: $5,100');
    expect(screen.getByTestId('cashier-title31-includes-unlinked').textContent)
      .toBe('Includes $3,000 Of Same-Name Activity Not Linked To A Card - Verify ID');
    expect(alert.getAttribute('role')).toBe('alert');
  });

  it('unlinked rows only crossing a threshold: the alert is raised, not left as a side note', async () => {
    routeFetch(t31({ member: null, name_match: row('ctr', 12000), combined: row('ctr', 12000) }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 CTR Threshold Exceeded');
    expect(alert.textContent).toContain('Today Cash In: $12,000');
    expect(alert.textContent).toContain('Includes $12,000 Of Same-Name Activity Not Linked To A Card - Verify ID');
  });

  it('linked plus unlinked that stays under every threshold raises nothing', async () => {
    routeFetch(t31({ member: row('standard', 500), name_match: row('standard', 900), combined: row('standard', 1400) }));
    renderModal({ selectedPlayer: ADA });
    await screen.findByText('Nightly');
    await waitFor(() => expect(callsTo('/cashier/title31')).toHaveLength(1));
    expect(screen.queryByTestId('cashier-title31-scan-alert')).toBeNull();
  });

  it('cash out counts in the unlinked figure the alert names', async () => {
    routeFetch(t31({
      member: row('standard', 500),
      name_match: row('mtl', 1000, { cash_out: 3500.5 }),
      combined: row('mtl', 1500, { cash_out: 3500.5 }),
    }));
    renderModal({ selectedPlayer: ADA });
    expect((await screen.findByTestId('cashier-title31-includes-unlinked')).textContent).toContain('Includes $4,500.5 Of Same-Name Activity');
  });

  it('a namesake\'s linked rows never count: the server leaves them out of combined, and the client adds nothing of its own', async () => {
    // The room list has a John-Smith-sized total under the same name (15,000,
    // another member's card). The answer for THIS member carries only its own
    // 2,100 in member and combined, and that is all the dialog may show.
    routeFetch(t31({
      member: row('watch', 2100), name_match: null, combined: row('watch', 2100),
      players: [row('watch', 2100)], ctr_count: 1,
    }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 Watch Level');
    expect(alert.textContent).not.toContain('CTR');
    expect(alert.textContent).toContain('2,100');
    expect(screen.queryByTestId('cashier-title31-includes-unlinked')).toBeNull();
    // The view is built from member, name_match and combined only.
    const view = title31ForMember({ member: row('watch', 2100), combined: row('watch', 2100), players: [row('ctr', 15000)], other_member: row('ctr', 15000) });
    expect(view.alert).toEqual(row('watch', 2100));
    expect(view.includesUnlinked).toBe(false);
  });

  it('an answer without the opt-in keeps same-name cash apart and uncounted', async () => {
    routeFetch(t31({ member: row('watch', 2100), name_match: row('mtl', 3000) }));
    renderModal({ selectedPlayer: ADA });
    const alert = await screen.findByTestId('cashier-title31-scan-alert');
    expect(alert.textContent).toContain('Title 31 Watch Level');
    const line = screen.getByTestId('cashier-title31-unconfirmed');
    expect(line.textContent).toContain('Unconfirmed: Same Name, Not Linked To This Card');
    expect(line.getAttribute('role')).toBe('note');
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

  it('title31ForMember: the alert row is combined when present, else member', () => {
    const raised = title31ForMember({ member: row('standard', 500), name_match: row('mtl', 3000), combined: row('mtl', 3500) });
    expect(raised.alert.tier).toBe('mtl');
    expect(raised.member.tier).toBe('standard');
    expect(raised).toMatchObject({ includesUnlinked: true, raisedByUnlinked: true, unlinkedTotal: 3000, unconfirmed: null });
    const same = title31ForMember({ member: row('mtl', 3000), name_match: row('standard', 10), combined: row('mtl', 3010) });
    expect(same).toMatchObject({ includesUnlinked: true, raisedByUnlinked: false, unlinkedTotal: 10 });
    expect(same.alert.cash_in).toBe(3010);
    // Structuring review that only the combined rows show is a raise too.
    expect(title31ForMember({
      member: row('standard', 900), name_match: row('standard', 900), combined: row('standard', 1800, { structuring_review: true }),
    }).raisedByUnlinked).toBe(true);
    const unlinkedOnly = title31ForMember({ member: null, name_match: row('ctr', 12000), combined: row('ctr', 12000) });
    expect(unlinkedOnly.alert.tier).toBe('ctr');
    expect(unlinkedOnly).toMatchObject({ member: null, includesUnlinked: true, raisedByUnlinked: true, unlinkedTotal: 12000 });
    expect(title31ForMember({ member: row('mtl', 3000) }))
      .toEqual({ alert: row('mtl', 3000), member: row('mtl', 3000), includesUnlinked: false, raisedByUnlinked: false, unlinkedTotal: 0, unconfirmed: null });
    expect(title31ForMember(null))
      .toEqual({ alert: null, member: null, includesUnlinked: false, raisedByUnlinked: false, unlinkedTotal: 0, unconfirmed: null });
    expect(title31NeedsAlert(row('standard', 100))).toBe(false);
    expect(title31NeedsAlert(row('standard', 100, { structuring_review: true }))).toBe(true);
    expect(['watch', 'mtl', 'ctr'].every((tier) => title31NeedsAlert(row(tier, 1)))).toBe(true);
    expect(title31NeedsAlert(null)).toBe(false);
  });

  it('source: the dialog no longer finds the player in the room list by name', () => {
    const src = read('src/components/commander/cashier/CashierSeatAndTournamentModal.jsx');
    expect(src).not.toContain("String(p.player_name || '').trim().toLowerCase() === normName");
    expect(src).not.toContain('apiData(json).players');
    // And it sends no name: the server reads it from the member record.
    expect(src).toContain("const qs = new URLSearchParams({ venue_id: String(venueId), member_id: title31MemberId, include_name_matches: '1' });");
    expect(src).not.toContain("qs.set('player_name'");
    expect(src).toContain('setTitle31Row(view.alert);');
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

  it('an order the server matched to the member record\'s name is offered as unconfirmed, whatever name the screen shows', () => {
    const named = order({ player_name: 'Augusta Ada Lovelace', matched_by: 'name' });
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada L.', memberOrders: [], nameMatchedOrders: [named] }))
      .toEqual({ order: named, confirmed: false });
    // The member's own order wins, and a name match that carries a member id is never offered.
    const own = order({ id: 'o-2', member_id: MEMBER_ID, matched_by: 'member' });
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada L.', memberOrders: [own], nameMatchedOrders: [named] }))
      .toEqual({ order: own, confirmed: true });
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada L.', nameMatchedOrders: [order({ member_id: OTHER_ID, matched_by: 'name' })] })).toBeNull();
    // With no member id the server answer is not used at all.
    expect(matchChipPreorder({ memberId: '', playerName: 'Nobody', nameMatchedOrders: [named] })).toBeNull();
  });

  it('delivered and cancelled orders are not waiting, and an empty name matches nothing', () => {
    expect(matchChipPreorder({ memberId: MEMBER_ID, playerName: 'Ada Lovelace', memberOrders: [order({ member_id: MEMBER_ID, stage: 'delivered' })] })).toBeNull();
    expect(matchChipPreorder({ memberId: '', playerName: '', venueOrders: [order({ player_name: '' })] })).toBeNull();
  });

  it('source: the page asks by member_id, sends no name, and gates the name-only dispense', () => {
    // 2026-12-18: the banner moved out of the page into a lazy-loaded component
    // (first-load weight); the page renders it for the selected player.
    const page = read('pages/commander/cashier.js');
    expect(page).toContain("import('../../src/components/commander/cashier/CashierPreorderPickupBanner')");
    expect(page).toContain('<CashierPreorderPickupBanner');
    expect(page).not.toMatch(/chip-preorder\?[^`'"]*player_name=/);
    const src = read('src/components/commander/cashier/CashierPreorderPickupBanner.jsx');
    // 2026-12-17 (identity gaps): the member lookup also asks for same-name
    // orders, which the server finds from the member record. Still no name.
    expect(src).toContain('`${base}&member_id=${encodeURIComponent(preorderMemberId)}&include_name_matches=1`');
    expect(src).toContain("nameMatchedOrders: forMember.filter((order) => order?.matched_by === 'name'),");
    expect(src).toContain('if (!matchedPreorder.confirmed && !preorderIdentityConfirmed) return;');
    expect(src).toContain('disabled={dispensingPreorder || (!matchedPreorder.confirmed && !preorderIdentityConfirmed)}');
    expect(page).toContain('<CashierToolsPanel');
    expect(readFileSync(resolve(__dirname, '../../src/components/commander/cashier/CashierToolsPanel.jsx'), 'utf8')).toContain('<ChipPreorderQueuePanel venueId={venueId} member={selectedPlayer} />');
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
    // 2026-12-17 (identity gaps): the member read also opts in to same-name
    // rows, which the server finds from the member record. A waitlist-only
    // player has no member record and is still found by name.
    expect(src).toContain("qs.set('member_id', historyMemberId);\n        qs.set('include_name_matches', '1');\n      } else qs.set('player_name', historyName);");
    expect(src.match(/qs\.set\('player_name'/g)).toHaveLength(1);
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

  it('the entry lookup covers every listed tournament in batches of 100, and a failed batch fails the lookup', async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ ...NIGHTLY, id: `tr-${i + 1}`, name: `Event ${i + 1}` }));
    expect(playerEntryIdBatches(many).map((batch) => batch.length)).toEqual([100, 100, 50]);
    expect(playerEntryIdBatches(Array.from({ length: 700 }, (_, i) => ({ id: `t${i}` }))).flat()).toHaveLength(500);
    expect(playerEntryIdBatches([{ id: 'a' }, { id: 'a' }, null, {}])).toEqual([['a']]);
    expect(playerEntryIdBatches(null)).toEqual([]);

    routeFetch({
      '/tournaments/player-entries': (path) => {
        const ids = new URL(path, 'http://x').searchParams.get('tournament_ids').split(',');
        return json({ success: true, data: { entries: ids.includes('tr-240') ? { 'tr-240': { entry_id: 'e-240', status: 'active' } } : {} } });
      },
    }, many);
    renderModal({ selectedPlayer: ADA });
    await waitFor(() => expect(callsTo('/tournaments/player-entries')).toHaveLength(3));
    const asked = callsTo('/tournaments/player-entries')
      .flatMap(([url]) => new URL(String(url), 'http://x').searchParams.get('tournament_ids').split(','));
    expect(asked).toHaveLength(250);
    expect(new Set(asked).size).toBe(250);
    expect(callsTo('/tournaments/player-entries').every(([url]) => new URL(String(url), 'http://x').searchParams.get('member_id') === MEMBER_ID)).toBe(true);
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
    expect(client).toContain('entry={playerEntryByTournament[t.id] || null}');
    expect(read('src/components/commander/cashier/CashierTournamentCard.jsx')).toContain("reentryOf: isEliminated ? (existingEntry?.entry_id || existingEntry?.id) : null");
  });
});
