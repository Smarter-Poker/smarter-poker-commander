/** Who and what is in the practice room when it opens. Every player is invented. */
import { DAY_MS, PRACTICE_ROOM_NAME, PRACTICE_VENUE_ID, nameOf } from './answers';

export function setUpRoom({ newId, at }) {
  const cashier = { id: newId(), role: 'manager', venue_id: PRACTICE_VENUE_ID, user_id: null, display_name: 'Practice Cashier', auth_type: 'pin', pin_verified: true, venue_name: PRACTICE_ROOM_NAME, sig: 'practice' };
  const plans = [['daily', 'Day Pass', 10], ['monthly', 'Monthly Club', 40], ['yearly', 'Yearly Club', 360]]
    .map(([tier, name, price], i) => ({ id: newId(), venue_id: PRACTICE_VENUE_ID, tier, name, [`price_${tier}`]: price, is_active: true, sort_order: i, color: '#1054AE' }));
  const member = (first_name, last_name, number, extra = {}) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, user_id: null, first_name, last_name, member_number: number, qr_code: `PRACTICE-${number}`, card_version: 1, previous_qr_codes: [],
    phone: '(555) 555-0100', membership_tier: null, membership_status: 'none', membership_expires: null, time_balance_minutes: 0,
    comp_balance: 0, comp_lifetime_earned: 0, id_expiry: '2099-12-31', id_expired: false, is_banned: false, ...extra,
  });
  const members = [
    member('Penny', 'Practice', 'PR-1001', { membership_tier: 'monthly', membership_status: 'active', membership_expires: at(12 * DAY_MS), time_balance_minutes: 120, comp_balance: 15, comp_lifetime_earned: 60 }),
    member('Chip', 'Stackwell', 'PR-1002'),
    member('Rita', 'Rehearsal', 'PR-1003', { membership_tier: 'monthly', membership_status: 'expired', membership_expires: at(-9 * DAY_MS), time_balance_minutes: 30 }),
    member('Winnie', 'Testwinner', 'PR-1004', { membership_tier: 'yearly', membership_status: 'active', membership_expires: at(200 * DAY_MS), time_balance_minutes: 300, comp_balance: 40, comp_lifetime_earned: 250 }),
    member('Oldie', 'Expired-Card', 'PR-1005', { id_expiry: '2020-01-31', id_expired: true }),
    member('Barry', 'Banned-Example', 'PR-1006', { membership_status: 'banned', is_banned: true }),
  ];
  const [, , rita, winnie] = members;

  const event = (name, status, buyin_amount, buyin_fee, startMs, extra = {}) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, name, status, buyin_amount, buyin_fee, scheduled_start: at(startMs), starting_chips: 20000, max_entries: 50,
    allows_reentry: true, allows_rebuys: false, rebuy_amount: 0, max_rebuys: null, allows_addon: false, addon_amount: 0, settings: {}, ...extra,
  });
  const nightly = event('Practice Nightly', 'registration', 80, 20, 2 * 3600000);
  const turbo = event('Practice Turbo', 'running', 40, 10, -3 * 3600000, { allows_rebuys: true, rebuy_amount: 40, max_rebuys: 1, allows_addon: true, addon_amount: 20 });
  const newEntry = (tournament, m, extra = {}) => ({
    id: newId(), tournament_id: tournament.id, player_id: null, player_name: typeof m === 'string' ? m : nameOf(m), status: 'registered', table_number: null, seat_number: null,
    registered_at: at(), addon_taken: false, rebuy_count: 0, current_chips: 0, payout_amount: null, payout_status: null, paid_at: null, metadata: typeof m === 'string' ? {} : { member_id: m.id }, ...extra,
  });
  const entries = [
    newEntry(nightly, rita, { registered_at: at(-50 * 60000) }),
    newEntry(turbo, winnie, { status: 'eliminated', finish_position: 3, payout_position: 3, payout_amount: 150, registered_at: at(-190 * 60000) }),
    newEntry(turbo, 'Sam Seatfiller', { status: 'seated', table_number: 7, seat_number: 2, current_chips: 20000, registered_at: at(-185 * 60000) }),
  ];
  const voucher = (code, player_name, extra = {}) => ({
    id: newId(), voucher_code: code, player_name, source_tournament_id: turbo.id, source_tournament_name: 'Practice Satellite', target_tournament_id: null, buyin_value: 100,
    issued_at: at(-DAY_MS), status: 'issued', ...extra,
  });

  // `dealer` is who dealt there last: a table credit needs that name, and Table 3 has not been dealt yet.
  const tables = [1, 2, 3, 7].map((n) => ({
    id: newId(), venue_id: PRACTICE_VENUE_ID, table_number: n, table_name: `Table ${n}`, max_seats: 9, status: n === 3 ? 'available' : 'in_use', game_type: 'nlh', stakes: '1/2',
    ...(n === 7 ? { mode: 'tournament', tournament_id: turbo.id } : { mode: 'cash' }),
  }));
  const dealers = new Map([[1, 'Dee Dealer-Example'], [2, 'Dana Dealer-Example'], [7, 'Dee Dealer-Example']]);
  const sessions = [[1, 1, 'Tina Tableone'], [1, 4, 'Gus Guestman'], [2, 5, 'Rory Riverton']]
    .map(([table_number, seat_number, player_name]) => ({ id: newId(), member_id: null, table_number, seat_number, player_name, time_allocated_minutes: 180, started_at: at(-60 * 60000) }));

  return {
    cashier, plans, members, tables, dealers, sessions, tournaments: [nightly, turbo], entries, newEntry,
    vouchers: [voucher('SAT-PRACTICE1', 'Chip Stackwell'), voucher('SAT-USED1', 'Winnie Testwinner', { status: 'redeemed' })],
  };
}
