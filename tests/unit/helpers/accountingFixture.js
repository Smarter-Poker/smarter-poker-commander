/**
 * One business day of money for the accounting tests (2026-12-11, lane 8):
 * cage buy-ins, time and membership sales, a voided buy-in, cash-outs, a
 * tournament with entries, comps with a reversal, and the Open Day bank.
 * Every timestamp is "now", inside today's business day in America/Chicago.
 */
export const VENUE = 12;

export function moneyDaySeed(todayKey, now = new Date().toISOString()) {
  return {
    poker_venues: [{ id: VENUE, name: 'Club Twelve', timezone: 'America/Chicago', state: 'TX' }],
    commander_venue_settings: [{
      venue_id: VENUE, room_open: true,
      desk_customization: { tc_config: { last_open_day: { business_date: todayKey, opening_bank: 2000 } } },
    }],
    commander_cash_transactions: [
      { id: 'c1', venue_id: VENUE, type: 'buy_in', amount: 500, payment_method: 'cash', notes: null, voided_at: null, created_at: now },
      { id: 'c2', venue_id: VENUE, type: 'buy_in', amount: 300.25, payment_method: 'card', notes: null, voided_at: null, created_at: now },
      { id: 'c3', venue_id: VENUE, type: 'add_on', amount: 100, payment_method: 'cash', notes: null, voided_at: null, created_at: now },
      { id: 'c4', venue_id: VENUE, type: 'time_purchase', amount: 48, payment_method: 'cash', notes: null, voided_at: null, created_at: now },
      { id: 'c5', venue_id: VENUE, type: 'membership', amount: 120, payment_method: 'card', notes: null, voided_at: null, created_at: now },
      { id: 'c6', venue_id: VENUE, type: 'buy_in', amount: 999, payment_method: 'cash', notes: null, voided_at: now, created_at: now },
      { id: 'c7', venue_id: VENUE, type: 'cash_out', amount: 650.1, payment_method: 'cash', notes: null, voided_at: null, created_at: now },
      { id: 'c8', venue_id: 99, type: 'buy_in', amount: 7777, payment_method: 'cash', notes: null, voided_at: null, created_at: now },
    ],
    commander_tournaments: [
      { id: 't1', venue_id: VENUE, name: 'Nightly', status: 'completed', buyin_amount: 100, buyin_fee: 20, rebuy_amount: 100, addon_amount: 50, scheduled_start: now, actual_start: now },
      { id: 't2', venue_id: VENUE, name: 'Cancelled', status: 'cancelled', buyin_amount: 100, buyin_fee: 20, rebuy_amount: 0, addon_amount: 0, scheduled_start: now, actual_start: null },
    ],
    commander_tournament_entries: [
      { id: 'e1', tournament_id: 't1', status: 'active', rebuy_count: 1, addon_taken: true, player_id: 'p1', player_name: 'A' },
      { id: 'e2', tournament_id: 't1', status: 'busted', rebuy_count: 0, addon_taken: false, player_id: 'p2', player_name: 'B' },
      { id: 'e3', tournament_id: 't1', status: 'cancelled', rebuy_count: 0, addon_taken: false, player_id: 'p3', player_name: 'C' },
    ],
    commander_member_comp_log: [
      { id: 'm1', venue_id: VENUE, type: 'award', amount: 25, created_at: now },
      { id: 'm2', venue_id: VENUE, type: 'auto_hourly', amount: 6, created_at: now },
      { id: 'm3', venue_id: VENUE, type: 'void', amount: -5, created_at: now },
      { id: 'm4', venue_id: VENUE, type: 'redeem', amount: -10, created_at: now },
    ],
    commander_tournaments_active: [],
    commander_time_clock: [],
    commander_floor_calls: [],
    commander_shift_handoffs: [],
    commander_day_closes: [],
  };
}
