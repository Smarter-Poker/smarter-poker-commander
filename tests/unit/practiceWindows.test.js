// @vitest-environment jsdom
/**
 * Practice Cashier, every window (2026-12-18): what each cage window does on
 * the imaginary room, the refusals of the real server, and the books after a
 * long run of random work.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rawLedgerDrawer } from '../../src/lib/commander/cageReconciliationCheck';
import { classifyCashTxType } from '../../src/lib/commander/cageReport';
import { PRACTICE_PIN, PRACTICE_REFUSAL, createPracticeRoom } from '../../src/lib/commander/practiceRoom';
import { installPracticeWall } from '../../src/lib/commander/practiceWall';
import { staysInPractice } from '../../src/components/commander/cashier/staysInPractice';
import { summarizeCashierDay } from '../../pages/api/cashier';

let room;
let seq;
const ask = (method, path, { query = {}, body = {}, key, signed = true } = {}) => room.answer({
  method, path, query, body: { venue_id: 'practice', ...body }, headers: { ...(signed ? { 'x-staff-override': '{}' } : {}), ...(key ? { 'x-idempotency-key': key } : {}) },
});
const key = () => { seq += 1; return `random_key_${seq}`; };
const member = (name) => room.members.find((m) => m.first_name === name);
const code = (answer) => answer.body.code || answer.body.error?.code;
const said = (answer) => answer.body.error?.message || answer.body.error;
const vaultDesk = (body, k = key()) => ask('POST', 'cashier/vault-markers', { body, key: k });
const box = (body, k) => ask('POST', 'cashier/player-boxes', { body, key: k });
const fill = (body) => ask('POST', 'cashier/fills', { body });
const buyIn = (who, amount, extra = {}) => ask('POST', 'cashier', { key: key(), body: { type: 'buy_in', amount, player_name: `${who.first_name} ${who.last_name}`, member_id: who.id, ...extra } });

beforeEach(() => { room = createPracticeRoom(); seq = 0; });

describe('every cage window works', () => {
  it('Title 31: each side on its own, more than $10,000 for a CTR, and same-name cash counted beside the card', () => {
    const penny = member('Penny');
    const tier = () => ask('GET', 'cashier/title31').body.data.players.find((p) => p.player_name === 'Penny Practice').tier;
    expect(tier()).toBe('standard');
    buyIn(penny, 1800); expect(tier()).toBe('watch');
    buyIn(penny, 1000); expect(tier()).toBe('mtl');
    expect(room.done.has('title31')).toBe(true);
    ask('POST', 'cashier', { key: key(), body: { type: 'cash_out', amount: 9000, player_name: 'Penny Practice', member_id: penny.id } });
    expect(tier(), 'cash in and cash out are never added together').toBe('mtl');
    buyIn(penny, 7000); expect(tier(), 'exactly $10,000 is not reportable').toBe('mtl');
    buyIn({ first_name: 'Penny', last_name: 'Practice' }, 0.01); // no card: the name only
    const mine = ask('GET', 'cashier/title31', { query: { member_id: penny.id, include_name_matches: '1' } }).body.data;
    expect([mine.member.tier, mine.name_match.cash_in, mine.combined.tier]).toEqual(['mtl', 0.01, 'ctr']);
    expect(ask('GET', 'cashier/title31', { query: { date: 'yesterday' } }).status).toBe(400);
  });

  it('vault, drop box and markers: the same signatures and limits as the real cage', () => {
    expect(vaultDesk({ action: 'update_vault', cash_bills_usd: -1 }).status).toBe(400);
    expect(vaultDesk({ action: 'update_vault', cash_bills_usd: 100.5, chip_counts: { 25: 4, 777: 9 } }).body.data.vault_balance).toMatchObject({ totalChipsUsd: 100, cashBillsUsd: 100.5, markerReceivablesUsd: 500, totalCageBankrollUsd: 700.5 });

    const drop = { action: 'reconcile_drop', table_number: 2, expected_table_drop_usd: 500, counted_drop_usd: 440 };
    expect(code(vaultDesk(drop))).toBe('MANAGER_PIN_REQUIRED');
    expect(code(vaultDesk({ ...drop, tolerance_usd: 9999 })), 'a request cannot loosen the tolerance').toBe('MANAGER_PIN_REQUIRED');
    expect(code(vaultDesk({ ...drop, manager_pin: '9999' }))).toBe('INVALID_MANAGER_PIN');
    expect(vaultDesk({ ...drop, manager_pin: PRACTICE_PIN }).body.data.reconciliation).toMatchObject({ variance_usd: -60, status: 'short', manager_signoff_verified: true });

    const chip = member('Chip');
    const marker = (amount, extra) => vaultDesk({ action: 'issue_marker', player_name: 'Chip Stackwell', member_id: chip.id, member_limit_usd: 5000, requested_amount_usd: amount, ...extra });
    expect(code(marker(4701)), 'the $300 already owed counts').toBe('CREDIT_LIMIT_EXCEEDED');
    expect(code(marker(4701, { member_limit_usd: 9000 }))).toBe('MANAGER_PIN_REQUIRED');
    expect(code(marker(2500))).toBe('MANAGER_PIN_REQUIRED');
    expect(code(vaultDesk({ action: 'issue_marker', player_name: 'barry  banned-example', requested_amount_usd: 50 })), 'a typed name is checked too').toBe('PLAYER_SELF_EXCLUDED');
    const issued = marker(400).body.data;
    expect(issued.marker).toMatchObject({ member_link: 'member_id', remaining_usd: 400 });
    expect(issued.marker_ageing.totalOutstandingUsd).toBe(900);
    const repay = (id, amount, extra) => vaultDesk({ action: 'repay_marker', marker_id: id, amount_usd: amount, ...extra });
    expect(repay(issued.marker.id, 401).status).toBe(400);
    expect(repay(issued.marker.id, 400).body.data.marker.status).toBe('paid');
    expect(repay(issued.marker.id, 1).status).toBe(400);
    const nameOnly = room.vault.markers.find((m) => !m.member_id);
    expect(code(repay(nameOnly.id, 50))).toBe('IDENTITY_CONFIRMATION_REQUIRED');
    expect(repay(nameOnly.id, 50, { identity_confirmed: true }).body.data.marker.remaining_usd).toBe(150);
    expect(vaultDesk({ action: 'constructor' }).status).toBe(400);
  });

  it('one press in the vault is one record: a repeat gets the first answer back', () => {
    const chip = member('Chip');
    const issue = { action: 'issue_marker', player_name: 'Chip Stackwell', member_id: chip.id, requested_amount_usd: 100 };
    const first = vaultDesk(issue, 'vault_key_1').body.data.marker;
    expect(vaultDesk(issue, 'vault_key_1').body).toMatchObject({ replayed: true, data: { marker: { id: first.id } } });
    expect(code(vaultDesk({ ...issue, requested_amount_usd: 200 }, 'vault_key_1'))).toBe('IDEMPOTENCY_KEY_REUSED');
    const repay = { action: 'repay_marker', marker_id: first.id, amount_usd: 40 };
    vaultDesk(repay, 'vault_key_2');
    expect(vaultDesk(repay, 'vault_key_2').body.data.marker.remaining_usd).toBe(60);
    expect(code(ask('POST', 'cashier/vault-markers', { body: repay }))).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('cash for an expired ID stops, until the ID is captured or a manager overrides once with a reason', () => {
    const oldie = member('Oldie');
    const [nightly] = room.tournaments;
    const buy = (extra, signed = true) => ask('POST', 'cashier', { key: key(), signed, body: { type: 'buy_in', amount: 100, player_name: 'Oldie Expired-Card', member_id: oldie.id, ...extra } });
    const rows = room.ledger.length;
    const reason = { id_expired_override_reason: 'Passport Seen' };
    expect(code(buy())).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(code(buy({ type: 'cash_out' }))).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(code(ask('POST', `tournaments/${nightly.id}/register`, { body: { member_id: oldie.id } }))).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(code(ask('POST', 'cashier/prepaid', { key: 'prepaid_op-00009', body: { type: 'time_purchase', amount: 50, prepaid_card: { member_id: oldie.id, minutes: 300, operation_id: 'op-00009' } } }))).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(code(buy({ id_expired_override_reason: 'x' }))).toBe('ID_EXPIRED_OVERRIDE_REASON_REQUIRED');
    expect(code(buy(reason, false)), 'a cashier cannot override').toBe('MANAGER_APPROVAL_REQUIRED');
    expect(room.ledger).toHaveLength(rows);
    expect(code(buy({ payment_method: 'card' }))).toBe('INVALID_PAYMENT_METHOD');
    expect(buy({ payment_method: 'chips' }).status, 'a chips sale is not Title 31 cash').toBe(201);
    expect(buy(reason).body.data.notes).toContain('[ID EXPIRED OVERRIDE]');
    expect(code(buy()), 'the override was for one sale').toBe('ID_EXPIRED_UPDATE_REQUIRED');
    const save = (id_expiry) => ask('PUT', `members/${oldie.id}`, { body: { id_type: 'passport', id_expiry } });
    expect(code(save('2021-01-01'))).toBe('ID_EXPIRED_OVERRIDE_REQUIRED');
    expect(ask('POST', `members/${oldie.id}/id-images`, { body: { front: 'data:image/png;base64,AAAA' } }).body.data).toEqual({ member_id: oldie.id, has_front: true, has_back: false });
    expect(JSON.stringify(room.members), 'the picture is not kept').not.toContain('base64');
    expect(save('2098-01-01').body.data.member.id_expired).toBe(false);
    expect(buy().status).toBe(201);
    expect(ask('PUT', `members/${oldie.id}`, { body: { comp_balance: 1000 } }).status).toBe(403);
  });

  it('comps and split tender: two rows at once, the balance moves, and a void gives the comps back', () => {
    const penny = member('Penny');
    const split = (comp, cash, k, extra) => ask('POST', 'cashier', { key: k, body: { type: 'buy_in', amount: 100, player_name: 'Penny Practice', member_id: penny.id, split_tender: [{ method: 'comp', amount: comp }, { method: 'cash', amount: cash }], ...extra } });
    const start = room.summary().expected_cash_drawer;
    expect(code(split(10, 80, 'split_key_0'))).toBe('UNBALANCED_SPLIT_TENDER');
    expect(code(split(20, 80, 'split_key_0'))).toBe('INSUFFICIENT_COMP_BALANCE');
    expect(code(split(10, 90, 'split_key_0', { member_id: undefined }))).toBe('COMP_REQUIRES_MEMBER');
    expect(room.ledger.length).toBe(4);
    const sold = split(10, 90, 'split_key_1').body;
    expect(sold.split_transactions.map((r) => [r.payment_method, r.amount])).toEqual([['comp', 10], ['cash', 90]]);
    expect([sold.data.comp_balance_after, penny.comp_balance, room.summary().expected_cash_drawer - start]).toEqual([5, 5, 90]);
    expect(split(10, 90, 'split_key_1').body.replayed).toBe(true);
    expect(code(split(5, 95, 'split_key_1'))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect([room.ledger.length, penny.comp_balance]).toEqual([6, 5]);
    expect(ask('PATCH', 'cashier', { body: { transaction_id: sold.data.id, void_reason: 'Wrong Player' } }).body.comp_restored_balance).toBe(15);
  });

  it('a cash-out of $5,000 needs a manager, and a banned member buys nothing', () => {
    const out = (amount, signed) => ask('POST', 'cashier', { key: key(), signed, body: { type: 'cash_out', amount, player_name: 'Walk-Up' } });
    expect([out(4999.99, false).status, code(out(5000, false)), out(5000, true).status]).toEqual([201, 'MANAGER_APPROVAL_REQUIRED', 201]);
    const barry = member('Barry');
    expect(code(buyIn(barry, 20))).toBe('MEMBER_BANNED');
    expect(code(ask('POST', 'cashier/chip-preorder', { body: { player_name: 'Barry Banned-Example', member_id: barry.id, denominations: { 25: 4 } } }))).toBe('MEMBER_BANNED');
  });

  it('a closed box opens again for the player named in the deposit, never for its last holder', () => {
    const nora = room.boxes[1];
    box({ action: 'close', box_id: nora.id, identity_confirmed: true });
    expect(code(box({ action: 'deposit', box_number: '7', amount: 30 }))).toBe('BOX_CLOSED');
    const rita = member('Rita');
    expect(box({ action: 'deposit', box_number: '7', player_name: 'Rita Rehearsal', member_id: rita.id, amount: 30 }).body.data.box).toMatchObject({ player_name: 'Rita Rehearsal', member_id: rita.id, balance: 30, status: 'active' });
    expect(nora.history.at(-1)).toMatchObject({ reopened_for: 'Rita Rehearsal', previous_holder: 'Nora Name-Only' });
  });

  it('a chip fill over $1,000 needs a second person, a credit needs the last dealer, and the custody scan knows its own token', () => {
    const ticket = room.tickets.tickets[0];
    const step = (next_status, extra) => fill({ action: 'advance', ticket_id: ticket.id, next_status, ...extra });
    expect(step('verified_signed').status, 'no step is skipped').toBe(400);
    step('dispatched'); step('in_transit');
    expect(said(step('verified_signed'))).toMatch(/Dual-Custody Manager PIN/);
    expect(step('verified_signed', { co_sign_pin: '0000' }).status).toBe(403);
    expect(step('verified_signed', { co_sign_pin: PRACTICE_PIN }).body.data.ticket).toMatchObject({ status: 'verified_signed', co_sign_verified: true, authorized_by: 'Practice Manager' });
    expect(code(fill({ ticket_type: 'table_credit', table_number: 3, amount: 100 }))).toBe('PREVIOUS_DEALER_UNCONFIRMED');
    expect(fill({ ticket_type: 'table_credit', table_number: 1, amount: 100 }).body.data.ticket.receipt_previous_dealer.dealer_name).toBe('Dee Dealer-Example');
    for (const amount of [0, 'x', 500001]) expect(fill({ table_number: 1, amount }).status).toBe(400);

    const custody = (body) => ask('POST', 'custody/sign-ticket', { body });
    const { token } = custody({ action: 'sign', ticket_id: ticket.id, ticket_type: 'table_fill', table_number: 2, amount: 1200 }).body.data;
    expect(custody({ action: 'verify_handoff', token, badge_code: 'STAFF-1001' }).body.data.ticket).toEqual({ id: ticket.id, t: 'table_fill', v: 'practice', tb: 2, a: 120000 });
    expect(custody({ action: 'verify_handoff', token: `${token}x`, badge_code: 'STAFF-1001' }).status).toBe(400);
    expect(custody({ action: 'verify_handoff', token, badge_code: 'PR-1001' }).status).toBe(400);
  });

  it('a chip box is found by number, belongs to one member, and never pays out more than it holds', () => {
    const [winnies, noras] = room.boxes;
    expect(box({ action: 'withdraw', box_id: winnies.id, amount: 1000.01 }).status).toBe(400);
    expect(code(box({ action: 'deposit', box_number: '12', player_name: 'Penny Practice', member_id: member('Penny').id, amount: 5 }))).toBe('BOX_BELONGS_TO_ANOTHER_MEMBER');
    expect(code(box({ action: 'withdraw', box_id: noras.id, amount: 50 }))).toBe('IDENTITY_CONFIRMATION_REQUIRED');
    const out = { action: 'withdraw', box_id: noras.id, amount: 50, identity_confirmed: true };
    expect(box(out, 'box_key_1').body.data.total_vault_balance).toBe(1200);
    expect(box(out, 'box_key_1').body).toMatchObject({ replayed: true, data: { total_vault_balance: 1200 } });
    expect(code(box({ ...out, amount: 60 }, 'box_key_1'))).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(box({ action: 'close', box_id: noras.id, identity_confirmed: true }).body.data.box).toMatchObject({ status: 'closed', balance: 0 });
    expect(box({ action: 'deposit', box_number: '30', player_name: 'Rita Rehearsal', member_id: member('Rita').id, amount: 75 }).body.data.boxes).toHaveLength(3);
  });

  it('chip pre-orders: a name is only a possible match, and a delivered order stays delivered', () => {
    const chip = member('Chip');
    const orders = ask('GET', 'cashier/chip-preorder', { query: { member_id: chip.id, include_name_matches: '1' } }).body.data.orders;
    expect(orders.map((o) => [o.matched_by, o.member_id])).toEqual([['name', null]]);
    const move = (stage) => ask('PATCH', 'cashier/chip-preorder', { body: { id: orders[0].id, stage } });
    expect(move('racked').body.data.order.stage).toBe('racked');
    expect(move('requested').status).toBe(409);
    expect(move('delivered').status).toBe(200);
    expect(code(move('cancelled'))).toBe('INVALID_TRANSITION');
    expect(ask('POST', 'cashier/chip-preorder', { body: { player_name: 'Walk-Up', denominations: {} } }).status).toBe(400);
  });

  it('a seat takes the card\'s time, and a time sale already played cannot be refunded', () => {
    const penny = member('Penny');
    const seat = (who, table_number, seat_number) => ask('POST', 'dealer/player-scan-in', { body: { qr_code: who.qr_code, table_number, seat_number } });
    expect(said(seat(member('Rita'), 1))).toBe('Membership Is Not Active Or Has Expired.');
    expect(code(seat(penny, 1, 4))).toBe('SEAT_OCCUPIED');
    const sale = ask('POST', 'cashier/prepaid', { key: 'prepaid_op-00001', body: { type: 'time_purchase', amount: 50, prepaid_card: { member_id: penny.id, minutes: 300, operation_id: 'op-00001' } } });
    expect(seat(penny, 1).body.data).toMatchObject({ seat_number: 2, time_minutes: 420 });
    expect(penny.time_balance_minutes).toBe(0);
    expect(seat(penny, 2).body).toMatchObject({ error_code: 'ALREADY_SEATED', current_table_number: 1 });
    const refund = ask('PATCH', 'cashier/prepaid', { body: { transaction_id: sale.body.data.id, void_reason: 'Wrong Player', prepaid_void: true } });
    expect([refund.status, penny.time_balance_minutes, room.ledger.find((r) => r.id === sale.body.data.id).voided_at]).toEqual([409, 0, null]);
  });

  it('a satellite voucher enters a player once and takes no cash', () => {
    const [nightly] = room.tournaments;
    const rows = room.ledger.length;
    const redeem = (token, extra) => ask('POST', 'tournaments/satellite-voucher', { body: { token, target_tournament_id: nightly.id, ...extra } });
    expect(ask('GET', 'tournaments/satellite-voucher', { query: { token: 'sat-practice1' } }).body.data.eligible_tournaments).toHaveLength(2);
    expect(code(redeem('SAT-PRACTICE1', { target_tournament_id: undefined }))).toBe('TARGET_TOURNAMENT_REQUIRED');
    expect(redeem('SAT-PRACTICE1').body.data.entry.player_name).toBe('Chip Stackwell');
    expect(code(redeem('SAT-PRACTICE1'))).toBe('VOUCHER_ALREADY_REDEEMED');
    expect(code(redeem('SAT-USED1'))).toBe('VOUCHER_ALREADY_REDEEMED');
    expect(code(redeem('SAT-NOWHERE'))).toBe('VOUCHER_NOT_FOUND');
    expect(code(redeem(`SAT1.${'a'.repeat(20)}.${'b'.repeat(30)}`)), 'a real signed voucher is refused here').toBe('INVALID_VOUCHER_SIGNATURE');
    expect(room.ledger).toHaveLength(rows);
  });

  it('a rebuy and an add-on are charged once each', () => {
    const [, turbo] = room.tournaments;
    const entry = room.entries.find((e) => e.player_name === 'Sam Seatfiller');
    const charge = (kind, idempotency_key) => ask('POST', `tournaments/${turbo.id}/entries/${entry.id}/${kind}`, { body: { idempotency_key } });
    const start = room.summary().expected_cash_drawer;
    charge('rebuy', 'r1'); charge('rebuy', 'r1'); charge('addon', 'a1');
    expect([code(charge('rebuy', 'r2')), code(charge('addon', 'a2'))]).toEqual(['MAX_REBUYS_REACHED', 'ADDON_ALREADY_TAKEN']);
    expect([room.summary().expected_cash_drawer - start, entry.current_chips]).toEqual([70, 40000]); // a rebuy is a new stack, the add-on is on top
  });

  it('a lost card stops working the moment it is replaced, a receipt is signed for a live sale only, and leagues show what is held', () => {
    const penny = member('Penny');
    const old = penny.qr_code;
    const issued = ask('POST', `members/${penny.id}/rotate-qr`).body.data;
    expect(code(ask('POST', 'members/scan', { body: { qr_code: old } }))).toBe('CARD_REVOKED');
    expect(ask('POST', 'members/scan', { body: { qr_code: issued.new_qr } }).body.data.member.card_version).toBe(2);
    expect(ask('POST', `members/${penny.id}/card-actions`, { body: { action: 'record_print', copies: 2 } }).body.data.card_print_count).toBe(2);
    expect(code(ask('POST', `members/${member('Barry').id}/rotate-qr`))).toBe('MEMBER_BANNED');
    const sale = buyIn(penny, 20).body.data;
    const sign = () => ask('POST', 'receipts/sign-cashier', { body: { transaction_id: sale.id } });
    expect(sign().body.data.url).toContain('practice.');
    ask('PATCH', 'cashier', { body: { transaction_id: sale.id, void_reason: 'Wrong Amount' } });
    expect(sign().status).toBe(409);
    const league = ask('GET', 'leagues').body.data.leagues[0];
    expect(ask('GET', `leagues/${league.id}/standings`).body.data.summary.accrued_prize_pool).toBe(league.accrued_prize_pool);
    expect(ask('PUT', 'settings', { body: { member_card_theme: 'dark' } }).body.data.member_card_theme).toBe('dark');
    expect(ask('PUT', 'settings', { body: { time_billing_rate: 1 } }).status).toBe(403);
  });
});

describe('the books hold through random work', () => {
  const cents = (n) => Math.round(n * 100);
  const CASH_IN = new Set(['buy_in', 'add_on', 'time_purchase', 'membership']);
  /** The cash a live row moves: worked out here, not by the functions the room uses. */
  const cashOf = (row) => (row.payment_method !== 'cash' ? 0 : CASH_IN.has(row.type) ? cents(row.amount) : row.type === 'cash_out' ? -cents(row.amount) : 0);

  function checkBooks(expected, note) {
    const at = (what) => `${what} after ${note}`;
    const shown = ask('GET', 'cashier', { query: { limit: 5000 } }).body.summary;
    const live = room.ledger.filter((r) => !r.voided_at).reduce((sum, r) => sum + cashOf(r), cents(room.openingBank));
    expect(cents(shown.expected_cash_drawer), at('ledger')).toBe(live);
    expect(live, at('ledger and what the cashier did')).toBe(expected.cash);
    expect(shown.expected_cash_drawer, at('raw ledger')).toBe(rawLedgerDrawer(room.ledger, room.openingBank, classifyCashTxType));
    const server = summarizeCashierDay(room.ledger);
    for (const name of Object.keys(server)) if (name in shown && name !== 'expected_cash_drawer') expect([name, shown[name]], at('day summary')).toEqual([name, server[name]]);

    // Every cash row sits in exactly one drawer, or in none: together they are the ledger.
    const held = (id) => room.ledger.reduce((sum, r) => sum + (r.drawer_id === id ? cashOf(r) : 0) - (r.voided_at && r.void_drawer_id === id ? cashOf(r) : 0), 0);
    let all = held(null);
    for (const d of room.drawers) {
      const moved = room.moves.filter((m) => m.drawer_id === d.id).reduce((sum, m) => sum + cents(m.amount), 0);
      expect(cents(room.drawerCash(d)), at('drawer')).toBe(cents(d.opening_cash) + moved + held(d.id));
      if (d.status === 'closed') expect(d.expected_cash, at('closed drawer')).toBe(room.drawerCash(d));
      all += held(d.id);
    }
    expect(all + cents(room.openingBank), at('all drawers and the ledger')).toBe(live);

    const vault = ask('GET', 'cashier/vault-markers').body.data;
    expect(cents(vault.vault_balance.markerReceivablesUsd), at('markers')).toBe(expected.markers);
    for (const m of vault.player_markers) expect(cents(m.amount_usd) - m.repayments.reduce((sum, r) => sum + cents(r.amount_usd), 0), at(m.marker_number)).toBe(cents(m.remaining_usd));
    expect([cents(vault.vault_balance.cashBillsUsd), cents(vault.vault_balance.totalChipsUsd)], at('vault')).toEqual([expected.vaultCash, expected.vaultChips]);
    expect(cents(vault.vault_balance.totalCageBankrollUsd), at('bankroll')).toBe(expected.vaultCash + expected.vaultChips + expected.markers);
    const boxes = ask('GET', 'cashier/player-boxes').body.data;
    expect(cents(boxes.total_vault_balance), at('boxes')).toBe(expected.boxes);
    for (const b of boxes.boxes) expect(b.history.reduce((sum, h) => sum + (h.action === 'deposit' ? 1 : -1) * cents(h.amount), 0), at(`box ${b.box_number}`)).toBe(cents(b.balance));
    for (const m of room.members) {
      expect(m.time_balance_minutes, at('card time')).toBeGreaterThanOrEqual(0);
      const spent = room.ledger.filter((r) => r.payment_method === 'comp' && !r.voided_at && String(r.notes).toLowerCase().includes(m.id)).reduce((sum, r) => sum + cents(r.amount), 0);
      expect(cents(m.comp_balance) + spent, at('comps')).toBe(cents({ Penny: 15, Winnie: 40 }[m.first_name] || 0));
    }
  }

  it.each([1, 7, 42, 2026, 90210, 31337])('seed %i: 400 operations, valid and refused, and the books agree after each one', (seed) => {
    let state = seed;
    const random = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
    const pick = (list) => list[Math.floor(random() * list.length)];
    const money = (max) => Math.max(1, Math.round(random() * max * 100)) / 100;
    const expected = { cash: cents(2350), markers: cents(500), vaultCash: cents(25000), vaultChips: cents(500 + 10000 + 30000 + 40000 + 20000), boxes: cents(1250) };
    const took = (answer, effect) => { if (answer.status < 300 && !answer.body.replayed) effect(answer.body); return answer.status; };
    const cash = (row, sign) => { if (row.payment_method === 'cash') expected.cash += sign * cents(row.amount); };
    const method = () => pick(['cash', 'cash', 'chips']);
    const who = () => pick(room.members);
    const name = (m) => `${m.first_name} ${m.last_name}`;
    const pay = (amount) => ({ amount, payment_method: method() });
    const signed = () => random() > 0.2;
    const drawer = () => room.drawers.find((d) => d.status !== 'closed');

    const work = {
      sale: () => { const type = pick(['buy_in', 'cash_out', 'add_on']); const m = who(); return took(ask('POST', 'cashier', { key: key(), body: { type, player_name: name(m), member_id: m.id, ...pay(money(4000)) } }), (b) => cash(b.data, type === 'cash_out' ? -1 : 1)); },
      chips: () => took(ask('POST', 'cashier', { key: key(), signed: signed(), body: { type: pick(['chip_fill', 'table_credit']), table_number: pick([1, 2, 3]), amount: money(900) } }), () => {}),
      split: () => { const m = who(); const card = money(60); const comp = money(4); return took(ask('POST', 'cashier', { key: key(), body: { type: 'buy_in', player_name: name(m), member_id: m.id, amount: (cents(card) + cents(comp)) / 100, split_tender: [{ method: 'comp', amount: comp }, { method: 'cash', amount: card }], ...pick([{}, { id_expired_override_reason: 'Passport Seen' }]) } }), (b) => b.split_transactions.forEach((r) => cash(r, 1))); },
      repeat: () => { const k = key(); const body = { type: 'buy_in', player_name: 'Walk-Up', ...pay(money(100)) }; took(ask('POST', 'cashier', { key: k, body }), (b) => cash(b.data, 1)); return took(ask('POST', 'cashier', { key: k, body }), () => { throw new Error('sold twice'); }); },
      time: () => { const op = `op-${key()}`; return took(ask('POST', 'cashier/prepaid', { key: `prepaid_${op}`, body: { type: 'time_purchase', ...pay(50), prepaid_card: { member_id: who().id, minutes: 300, operation_id: op } } }), (b) => cash(b.data, 1)); },
      membership: () => {
        const m = who(); const plan = pick(ask('GET', 'membership-plans').body.data.plans); const op = `op-${key()}`;
        const { quote } = ask('GET', 'memberships/lifecycle', { query: { member_id: m.id, plan_id: plan.id } }).body.data;
        return took(ask('POST', 'cashier/membership', { key: `membership_${op}`, body: { type: 'membership', member_id: m.id, plan_id: plan.id, operation_id: op, ...pay(quote.final_price) } }), (b) => cash(b.data, 1));
      },
      undo: () => {
        const row = pick(room.ledger); const sign = row.type === 'cash_out' ? -1 : CASH_IN.has(row.type) ? 1 : 0; const was = { ...row };
        const path = pick(['cashier', 'cashier', 'cashier/prepaid', 'cashier/membership']);
        return took(ask('PATCH', path, { signed: signed(), body: { transaction_id: row.id, void_reason: 'Practice' } }), () => cash(was, -sign));
      },
      register: () => { const t = pick(room.tournaments); const m = who(); const held = room.entries.find((e) => e.tournament_id === t.id && e.metadata.member_id === m.id && e.status === 'eliminated'); return took(ask('POST', `tournaments/${t.id}/register`, { body: { member_id: m.id, payment_method: method(), idempotency_key: key(), ...(held ? { reentry_of: held.id } : {}) } }), () => { cash(room.ledger[0], 1); }); },
      leave: () => { const e = pick(room.entries); return took(ask('DELETE', `tournaments/${e.tournament_id}/entries`, { signed: signed(), body: { entry_id: e.id, reason: 'Practice' } }), (b) => { if (b.data.refund) expected.cash -= cents(b.data.refund.refunded_amount) - cents(cardPart(e)); }); },
      charge: () => { const e = pick(room.entries); const kind = pick(['rebuy', 'addon']); return took(ask('POST', `tournaments/${e.tournament_id}/entries/${e.id}/${kind}`, { body: { idempotency_key: key() } }), (b) => cash(b.data.transaction, 1)); },
      prize: () => { const e = room.entries[1]; const action = pick([undefined, 'void']); return took(ask('POST', `tournaments/${e.tournament_id}/entries/${e.id}/pay`, { body: { action } }), (b) => { expected.cash += action ? cents(b.data.voided_transaction?.amount || 0) : -cents(150); }); },
      voucher: () => took(ask('POST', 'tournaments/satellite-voucher', { body: { token: pick(['SAT-PRACTICE1', 'SAT-USED1']), target_tournament_id: pick(room.tournaments).id, member_id: who().id } }), () => {}),
      seat: () => took(ask('POST', 'dealer/player-scan-in', { body: { qr_code: who().qr_code, table_number: pick([1, 2, 3]) } }), () => {}),
      drawerOpen: () => took(ask('POST', 'cashier/drawers', { key: key(), body: { action: 'open', opening_cash: money(800) } }), () => {}),
      drawerMove: () => took(ask('POST', 'cashier/drawers', { key: key(), body: { action: 'move', drawer_id: drawer()?.id, direction: pick(['add', 'drop']), amount: money(300) } }), () => {}),
      drawerClose: () => took(ask('POST', 'cashier/drawers', { body: { action: 'close', drawer_id: drawer()?.id, counted_cash: pick([money(900), Math.max(0, drawer() ? room.drawerCash(drawer()) : 0)]), note: pick(['', 'Counted Twice']) } }), () => {}),
      vaultCount: () => { const bills = money(50000); const hundreds = Math.floor(random() * 500); return took(vaultDesk({ action: 'update_vault', cash_bills_usd: bills, chip_counts: { 100: hundreds } }), () => { expected.vaultCash = cents(bills); expected.vaultChips = cents(hundreds * 100); }); },
      drop: () => took(vaultDesk({ action: 'reconcile_drop', expected_table_drop_usd: 500, counted_drop_usd: pick([500, 510, 400]), manager_pin: pick(['', PRACTICE_PIN]) }), () => {}),
      marker: () => { const m = who(); const amount = money(3000); return took(vaultDesk({ action: 'issue_marker', player_name: pick([name(m), 'Walter Walk-Up']), member_limit_usd: pick([5000, 9000]), requested_amount_usd: amount, manager_pin: pick(['', PRACTICE_PIN]) }), () => { expected.markers += cents(amount); }); },
      repay: () => { const m = pick(room.vault.markers); const amount = pick([money(500), m.remaining_usd]); return took(vaultDesk({ action: 'repay_marker', marker_id: m.id, amount_usd: amount, identity_confirmed: signed() }), () => { expected.markers -= cents(amount); }); },
      boxIn: () => { const amount = money(700); return took(box({ action: 'deposit', box_number: pick(['7', '12', '30', '31']), player_name: 'Box Holder', member_id: pick([null, who().id]), amount, identity_confirmed: signed() }, key()), () => { expected.boxes += cents(amount); }); },
      boxOut: () => { const b = pick(room.boxes); const amount = money(700); return took(box({ action: 'withdraw', box_id: b.id, amount, identity_confirmed: signed() }, key()), () => { expected.boxes -= cents(amount); }); },
      boxClose: () => { const b = pick(room.boxes); const held = cents(b.balance); return took(box({ action: 'close', box_id: b.id, identity_confirmed: signed() }), () => { expected.boxes -= held; }); },
      fill: () => took(fill({ ticket_type: pick(['table_fill', 'table_credit', 'chip_runner']), table_number: pick([1, 3]), amount: money(2000) }), () => {}),
      fillStep: () => took(fill({ action: 'advance', ticket_id: pick(room.tickets.tickets).id, next_status: pick(['dispatched', 'in_transit', 'verified_signed', 'cancelled']), co_sign_pin: pick(['', PRACTICE_PIN]) }), () => {}),
      preorder: () => took(ask('POST', 'cashier/chip-preorder', { body: { player_name: name(who()), denominations: { 5: Math.floor(random() * 40) } } }), () => {}),
      preorderStep: () => took(ask('PATCH', 'cashier/chip-preorder', { body: { id: pick(room.tickets.orders).id, stage: pick(['racked', 'delivered', 'cancelled']) } }), () => {}),
    };
    // The part of a refund that went back to a card, not to the drawer.
    const cardPart = (e) => room.ledger.filter((r) => r.voided_at && r.payment_method !== 'cash' && String(r.void_reason).startsWith('Registration Cancelled') && String(r.notes).includes(`(ID: ${e.id})`)).reduce((sum, r) => sum + r.amount, 0);

    const answered = {};
    checkBooks(expected, 'opening');
    for (let i = 0; i < 400; i += 1) {
      const task = pick(Object.keys(work));
      const status = work[task]();
      (answered[task] ||= new Set()).add(status < 300);
      checkBooks(expected, `#${i} ${task} (${status})`);
    }
    expect(Object.keys(work).filter((task) => !answered[task]?.has(true) && !['voucher', 'prize'].includes(task)), 'every kind of work went through at least once').toEqual([]);
  });
});

describe('law: practice teaches the real rules', () => {
  const DIR = 'src/lib/commander/practice/';
  const files = readdirSync(DIR).map((name) => DIR + name).concat('src/lib/commander/practiceRoom.js');

  it('no practice file outgrows 600 lines, and only the practice page loads them', () => {
    for (const file of files) expect(readFileSync(file, 'utf8').split('\n').length, file).toBeLessThan(600);
    const importers = [];
    const walk = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const path = `${dir}/${e.name}`; if (e.isDirectory()) walk(path); else if (/\.[jt]sx?$/.test(e.name) && /from '[^']*(practiceRoom|practiceWall|practice\/[a-zA-Z]+)'/.test(readFileSync(path, 'utf8'))) importers.push(path); } };
    walk('src'); walk('pages');
    expect(importers.filter((path) => !path.startsWith(DIR)).sort()).toEqual([
      'src/components/commander/cashier/PracticeCashier.jsx', 'src/lib/commander/practiceRoom.js', 'src/lib/commander/practiceWall.js',
    ]);
  });

  it('every refusal a trainee reads is the sentence the real server sends', () => {
    const sources = ['pages/api/cashier.js', 'pages/api/cashier', 'pages/api/custody/sign-ticket.js', 'pages/api/receipts/sign-cashier.js', 'pages/api/dealer/player-scan-in.js', 'pages/api/tournaments/satellite-voucher.js',
      'pages/api/tournaments/[id]/entries/[entryId]', 'pages/api/leagues/[id]/standings.js', 'pages/api/members/[id]', 'pages/api/members/wallet-pass.js', 'src/lib/commander/memberQrLookup.js', 'src/lib/commander/venueScope.js', 'src/lib/commander/cashier', 'src/lib/commander/memberIdRules.js',
      'supabase/migrations/20261213160000_commander_adjust_card_minutes_replayed_and_user_id.sql'];
    const read = (path) => (/\.\w+$/.test(path) ? readFileSync(path, 'utf8') : readdirSync(path).map((name) => read(`${path}/${name}`)).join('\n'));
    // Names and amounts inside a sentence are compared as gaps.
    const plain = (s) => s.replace(/\\'/g, "'").replace(/\$\{[^}]*\}/g, '#');
    const real = plain(sources.map(read).join('\n'));
    const missing = [];
    for (const file of ['vaultDesk', 'chipBoxes', 'chipTickets', 'memberDesk', 'recordsDesk'].map((name) => `${DIR}${name}.js`)) {
      for (const [, coded, single, template] of readFileSync(file, 'utf8').matchAll(/refuse(Coded)?\(\d+, (?:'[A-Z_0-9]+', )?(?:'((?:\\'|[^'])+)'|`([^`]+)`)/g)) {
        const sentence = plain(single || template);
        if (!real.includes(sentence)) missing.push(`${file}${coded || ''}: ${sentence}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the server decides with the very functions practice uses, not with a copy', async () => {
    const pairs = [
      ['cageTitle31', import('../../src/lib/commander/cageTitle31'), import('../../pages/api/cashier/title31'), ['aggregateAsOnePlayer', 'cageTitle31Tier', 'ledgerNameKey', 'memberNamesToMatch']],
      ['markerRules', import('../../src/lib/commander/markerRules'), import('../../pages/api/cashier/vault-markers'), ['findPlayerOutstandingUsd', 'resolveServerMarkerLimit', 'trimMarkerLedger']],
      ['markerRules', import('../../src/lib/commander/markerRules'), import('../../src/lib/commander/cashier/vaultMarkersHelpers'), ['boundedMoney', 'isOpenMarker', 'roundMoney', 'sanitizeChipCounts']],
      ['chipPreorderRules', import('../../src/lib/commander/chipPreorderRules'), import('../../pages/api/cashier/chip-preorder'), ['computeDenominationTotal', 'normalizeDenominations', 'validateChipPreorderTransition']],
      ['chipFillRules', import('../../src/lib/commander/chipFillRules'), import('../../pages/api/cashier/fills'), ['advanceFillTicket']],
      ['expiredIdRules', import('../../src/lib/commander/expiredIdRules'), import('../../src/lib/commander/expiredIdStop'), ['countsTowardTitle31', 'decideExpiredIdStop', 'readIdExpiredOverrideReason', 'withIdExpiredOverrideMarker']],
      ['cashier/cashierSaleRules', import('../../src/lib/commander/cashier/cashierSaleRules'), import('../../src/lib/commander/cashier/cashierInflowGuards'), ['attachCompDeductedTag', 'resolvePayoutDualCustodyThreshold', 'validateSplitTenderInput']],
    ];
    for (const [rules, sharedRules, server, names] of pairs) {
      const [shared, real] = [await sharedRules, await server];
      for (const name of names) expect(real[name], `${rules} ${name}`).toBe(shared[name]);
      // Loaded in the browser with the practice page.
      expect(readFileSync(`src/lib/commander/${rules}.js`, 'utf8'), rules).not.toMatch(/from '(node:|crypto'|[^']*(supabase|\.server|\/auth'|audit'))/);
    }
  });

  it('the practice cashier sends nothing the room does not answer', () => {
    // Every address a cashier file asks for, with the method where the file names one.
    const dir = 'src/components/commander/cashier/';
    const sources = ['pages/commander/cashier.js', ...readdirSync(dir).filter((name) => /\.jsx?$/.test(name)).map((name) => dir + name)];
    // Station Check tests this computer's own printer and link: its key is not shown in practice.
    expect(readFileSync(`${dir}CashierToolsPanel.jsx`, 'utf8')).toMatch(/window\.__cashierPractice \? \[\] : \[\{ label: 'Station Check'/);
    const asked = new Set();
    for (const file of sources.filter((name) => !name.endsWith('CashierStationCheckModal.jsx'))) for (const [, path] of readFileSync(file, 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '').matchAll(/['"`]\/api\/commander\/([^'"`?]+)/g)) asked.add(path);
    expect(asked.size).toBeGreaterThan(25);
    const [nightly] = room.tournaments;
    const real = (path) => path.replace(/tournaments\/\$\{[^}]*\}/, `tournaments/${nightly.id}`).replace(/entries\/\$\{[^}]*\}/, `entries/${room.entries[0].id}`).replace(/leagues\/\$\{[^}]*\}/, `leagues/${ask('GET', 'leagues').body.data.leagues[0].id}`).replace(/members\/\$\{[^}]*\}/, `members/${room.members[0].id}`);
    const closed = [...asked].filter((path) => ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].every((method) => said(ask(method, real(path))) === PRACTICE_REFUSAL));
    // Never asked in practice: print-jobs goes to a Print Station, cage-down is a page of its own whose
    // key is not shown, and the ledger hook asks session-totals only outside practice. table-cash has no key there: the practice room holds no add-on cash at a table. The money check
    // (reconciliation) reads the real ledger and is left out of practice.
    expect(readFileSync(`${dir}CashierToolsPanel.jsx`, 'utf8')).toMatch(/window\.__cashierPractice \? \[\] : \[\{ label: 'Cage Down Slips'/);
    expect(readFileSync(`${dir}useCashierLedger.js`, 'utf8')).toMatch(/if \(!venueId \|\| practiceOn\(\) \|\| !memberId\) \{[\s\S]{0,400}session-totals/);
    expect(closed.sort()).toEqual(['cashier/cage-down', 'cashier/master-balance-sheet', 'cashier/session-totals', 'cashier/table-cash', 'print-jobs', 'tournaments/${encodeURIComponent(tournamentId)}/reconciliation']);
  });
});

describe('nothing opens the real room or a printer', () => {
  let note; let down; let opened;
  beforeEach(() => { opened = vi.fn(() => ({ document: { open() {}, write() {}, close() {} }, focus() {}, print() {} })); window.open = opened; note = vi.fn(); down = installPracticeWall({ room, note }); });
  afterEach(() => down());

  it('a report finishes without a window, and any other window of its own is refused', async () => {
    const { openPrintReport } = await import('../../src/lib/commander/reportExport');
    expect(openPrintReport({ title: 'Custody Receipt' })).toBe(true);
    expect(window.open('', '_blank')).toBeNull();
    expect(opened).not.toHaveBeenCalled();
    expect(note).toHaveBeenCalledWith('Printing Is Off In Practice');
    down();
    openPrintReport({ title: 'Custody Receipt' });
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('a beacon does not leave the tab, and a practice event is not subscribed to', () => {
    down();
    const sent = vi.fn(() => true);
    navigator.sendBeacon = sent;
    down = installPracticeWall({ room, note });
    expect(navigator.sendBeacon('/api/commander/activity', '{}')).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    down();
    expect(navigator.sendBeacon('/api/commander/activity', '{}')).toBe(true);
    delete navigator.sendBeacon;
    const dir = 'src/components/commander/cashier/';
    for (const file of readdirSync(dir).filter((name) => /\.jsx?$/.test(name))) {
      for (const [, first] of readFileSync(dir + file, 'utf8').matchAll(/\buse(?:TournamentRealtime|CommanderSync)\(\s*([^,]+),/g)) expect(first, file).toMatch(/^practiceOn\(\) \? null :/);
    }
  });

  it('the member card window goes on as if the card printed', async () => {
    const { autoPrintMemberCard } = await import('../../src/lib/commander/memberCardPrint');
    expect(await autoPrintMemberCard(room.members[0])).toMatchObject({ printed: true, method: 'practice', error: '' });
  });

  it('a cashier key that leads out of the cage stays in practice and says why', () => {
    expect(staysInPractice()).toBe(true);
    expect(note).toHaveBeenCalledWith('That Opens The Real Room. Leave Practice First');
    down();
    expect(staysInPractice()).toBe(false);
    // Every way out in the cashier's own files asks first.
    const dir = 'src/components/commander/cashier/';
    for (const file of ['pages/commander/cashier.js', ...readdirSync(dir).filter((name) => /\.jsx?$/.test(name) && !/^(PracticeCashier|CashierToolsPanel|CageDownSlip)/.test(name)).map((name) => dir + name)]) {
      const source = readFileSync(file, 'utf8');
      for (const way of source.matchAll(/router\.push\(|window\.location\.assign\(|href=\{/g)) expect(source.slice(Math.max(0, way.index - 260), way.index + 180), `${file}: ${source.slice(way.index, way.index + 60)}`).toMatch(/staysInPractice\(\)|__cashierPractice\?\.outside\(\)/);
    }
  });
});
