/**
 * A busy synthetic room for fakeRoom's `extra` hook (2026-12-18): seated
 * tables, a waitlist, members, staff, tournaments, calls, comps and the rest,
 * with the long names real rooms have. The plain fixture answers most lists
 * with nothing, so the keys that live in rows were never drawn, and a pass over
 * every page looked at empty pages only
 * (docs/changelog/2026-12-18-satin-key-text.md).
 *
 * Rows are a superset of the columns their readers use. Nothing here is a real
 * person, and nothing leaves the local fixture.
 */
import { MEMBER_ID, TOURNAMENT_ID, VENUE_ID } from './staffDeviceFixtures';

const NAMES = [
  ['Alexandria', 'Montgomery-Worthington'], ['Christopher', 'Vandenberghe'], ['Jo', 'Ng'], ['Maria Fernanda', 'Castellanos Rodriguez'],
  ['Sam', 'Floor'], ['Bartholomew', 'Featherstonehaugh'], ['Priya', 'Raghunathan'], ['Dwayne', 'Okonkwo-Baptiste'], ['Lee', 'Park'],
];
const uid = (kind: string, n: number) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const range = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const who = (i: number) => {
  const [first_name, last_name] = NAMES[i % NAMES.length];
  return { first_name, last_name, full: `${first_name} ${last_name}` };
};
const person = (i: number) => {
  const p = who(i);
  const id = i === 0 ? MEMBER_ID : uid('b', i);
  return {
    id, member_id: id, player_id: id, player_key: id, user_id: id, venue_id: VENUE_ID,
    first_name: p.first_name, last_name: p.last_name, player_name: p.full, member_name: p.full, display_name: p.full, name: p.full,
    member_number: `M10${10 + i}`, email: `player${i}@example.invalid`, phone: `(555) 555-01${10 + i}`,
  };
};

const GAMES = [['NLH', '1/3'], ['NLH', '2/5'], ['PLO', '5/10'], ['Mixed Big O', '10/20']] as const;
const game = (i: number) => ({ game_type: GAMES[i % 4][0], stakes: GAMES[i % 4][1] });
const ROLES = ['owner', 'manager', 'floor', 'dealer', 'dealer', 'cashier', 'security'];

const members = () => range(9, (i) => ({
  ...person(i), status: 'active', membership_status: ['active', 'expired', 'suspended'][i % 3] === 'suspended' && i ? 'suspended' : 'active',
  membership_tier: ['gold', 'standard', 'yearly'][i % 3], membership_expires: `${day(i % 2 ? 5 : 200)}T00:00:00Z`,
  comp_balance: 45.5 + i * 1234, time_balance_minutes: 120 * i, total_visits: 18 + i, total_hours: 64.5, last_visit: ago(60 * i), created_at: ago(90_000 + i),
}));

const seats = (t: number) => range(t === 2 ? 4 : 9, (i) => ({
  ...person(t + i), id: uid('5', t * 10 + i), table_id: uid('7', t), game_id: uid('6', t), seat_number: i + 1,
  status: i === 3 ? 'away' : 'occupied', seated_at: ago(35 + i * 10), time_remaining_minutes: 4 + i * 20, session_id: uid('8', t * 10 + i), buyin_amount: 300,
}));
const tables = () => range(6, (i) => {
  const t = i + 1;
  const open = t <= 4;
  const g = { id: uid('6', t), table_id: uid('7', t), ...game(i), status: 'running', current_players: t === 2 ? 4 : 9, max_players: 9, min_buyin: 100, max_buyin: 500, started_at: ago(200), is_must_move: t === 2, table_number: t };
  return {
    id: uid('7', t), table_id: uid('7', t), venue_id: VENUE_ID, table_number: t, table_name: t === 3 ? 'The High Limit Salon Table' : `Table ${t}`, max_seats: 9,
    status: open ? 'in_use' : t === 5 ? 'reserved' : 'available', mode: t === 5 ? 'tournament' : 'cash', ...(open ? game(i) : {}), tournament_id: t === 5 ? TOURNAMENT_ID : null,
    current_game_id: open ? g.id : null, commander_games: open ? [{ ...g, commander_seats: seats(t) }] : [], current_game: open ? g : null,
    active_players: open ? g.current_players : 0, player_count: open ? g.current_players : 0, seats: open ? seats(t) : [], commander_seats: open ? seats(t) : [], players: open ? seats(t) : [],
    dealer_name: open ? who(t + 2).full : null, show_vibe_badges: true, position_x: 10 + (i % 3) * 30, position_y: 15 + Math.floor(i / 3) * 40,
  };
});
const games = () => tables().filter((t) => t.current_game).map((t) => ({ ...t.current_game!, commander_tables: t, commander_seats: t.seats, seats: t.seats, players: t.seats }));

const waitlist = () => range(8, (i) => ({
  ...person(i), id: uid('3', i), ...game(Math.floor(i / 3)), position: (i % 3) + 1, place_in_line: (i % 3) + 1, status: i % 3 === 0 ? 'called' : 'waiting',
  player_phone: '(555) 555-0110', signup_method: i % 2 ? 'app' : 'walk_in', created_at: ago(12 + i * 9), called_at: i % 3 === 0 ? ago(3) : null, last_called_at: i % 3 === 0 ? ago(3) : null,
  call_count: i % 3 === 0 ? 2 : 0, estimated_wait_minutes: 20, live_wait_minutes: 12 + i * 9, called_table_number: i % 3 === 0 ? 2 : null, notes: i === 1 ? 'Prefers A Seat By The Rail If One Opens' : null,
}));

const staff = () => range(7, (i) => ({
  ...person(i), id: uid('4', i), staff_id: uid('4', i), role: ROLES[i], staff_role: ROLES[i], is_active: i !== 6, has_pin: i % 2 === 0, qr_code: `STAFF-${i}`,
  has_phone: true, has_email: i % 2 === 0, linked_user_id: i % 2 ? uid('b', i) : null, linked_member_number: i % 2 ? `M10${i}` : null, created_at: ago(99_999),
}));
const punches = () => staff().slice(0, 5).map((s, i) => ({
  ...s, id: uid('e', i), staff_name: s.display_name, clock_in: ago(300 + i * 10), clock_out: i > 2 ? ago(10) : null, on_break: i === 1, break_start: i === 1 ? ago(8) : null,
  break_minutes: 15, hours_worked: 5.25, regular_hours: 5.25, overtime_hours: i === 4 ? 1.5 : 0, total_hours: 5.25, status: i > 2 ? 'completed' : i === 1 ? 'on_break' : 'on_shift', entries: 1,
}));
const dealers = () => range(5, (i) => ({
  ...person(i + 2), id: uid('d', i), dealer_id: uid('d', i), employee_id: `E${100 + i}`, dealer_name: who(i + 2).full, skill_level: ['novice', 'experienced', 'expert'][i % 3],
  certified_games: ['nlh', 'plo', 'mixed'].slice(0, (i % 3) + 1), is_active: true, status: ['dealing', 'on_break', 'available'][i % 3], current_status: ['dealing', 'on_break', 'available'][i % 3],
  current_table: i % 3 === 0 ? i + 1 : null, current_table_id: i % 3 === 0 ? uid('7', i + 1) : null, rotation_started: ago(25), break_started_at: i % 3 === 1 ? ago(12) : null, qr_code: `DEALER-${i}`, hourly_rate: 45,
}));
const rotations = () => range(4, (i) => ({
  id: uid('c', i), venue_id: VENUE_ID, dealer_id: uid('d', i), dealer_name: who(i + 2).full, table_id: uid('7', i + 1), table_number: i + 1, started_at: ago(20 + i * 9), ended_at: i === 3 ? ago(2) : null, status: i === 3 ? 'completed' : 'active',
  commander_dealers: dealers()[i], commander_tables: { id: uid('7', i + 1), table_number: i + 1, ...game(i) },
}));

const calls = (statuses: string[]) => range(3, (i) => ({
  id: uid('f', i), venue_id: VENUE_ID, table_number: i + 1, seat_number: i + 1, ticket_number: 40 + i,
  reason: ['floor_assist', 'chip_fill', 'dispute', 'food_beverage', 'security', 'seat_change'][i], priority: i === 2 ? 'urgent' : 'normal', description: i === 2 ? 'Two Players Dispute The Size Of The River Bet And Want The Camera Reviewed' : 'Needs A Floor Decision',
  called_by: who(i).full, player_name: who(i).full, status: statuses[i % statuses.length], created_at: ago(2 + i * 4), responded_at: ago(1), responded_by_name: who(4).full,
  runner_name: who(6).full, runner_id: uid('4', 2), fill_status: i === 1 ? 'in_transit' : null, resolved_at: statuses.includes('resolved') ? ago(1) : null, resolution: statuses.includes('resolved') ? 'Issue Resolved' : null, response_time_seconds: 75,
}));

const incidents = () => range(5, (i) => ({
  id: uid('1', i), venue_id: VENUE_ID, incident_type: ['dispute', 'rule_violation', 'medical', 'theft', 'other'][i], type: 'dispute', severity: ['low', 'medium', 'high', 'critical', 'low'][i], status: i > 2 ? 'resolved' : 'open',
  description: 'A Player Reported A Short Stack After A Color Up. Security Reviewed The Camera With The Floor.', table_number: i + 1, players_involved: [who(i).full, who(i + 1).full],
  reported_by_name: who(4).full, follow_up_required: i === 1, action_taken: 'Warning Issued', created_at: ago(40 + i * 200), resolved_at: i > 2 ? ago(10) : null, resolved_by_name: who(1).full,
}));

const sessions = () => range(6, (i) => ({
  ...person(i), id: uid('8', i), status: ['active', 'active', 'paused', 'meal_break', 'completed', 'completed'][i], table_number: i + 1, seat_number: i + 1, ...game(i), started_at: ago(45 + i * 30), start_time: ago(45 + i * 30), ended_at: i > 3 ? ago(5) : null,
  paused_at: i === 2 ? ago(6) : null, rate_per_hour: 12, duration_minutes: 45 + i * 30, total_charge: 24.5, amount_paid: i > 3 ? 24.5 : 0, time_allocated_minutes: 120, member_time_balance_minutes: 90, total_paused_minutes: 0, payment_status: i === 4 ? 'paid' : 'unpaid',
}));

const entries = () => range(18, (i) => ({
  ...person(i), id: uid('9', i), entry_id: uid('9', i), status: i > 13 ? 'eliminated' : i === 13 ? 'registered' : 'active', table_number: i > 12 ? null : 1 + (i % 2), seat_number: i > 12 ? null : 1 + Math.floor(i / 2), current_chips: i > 13 ? 0 : 25000 + i * 1375,
  starting_chips: 25000, entry_number: i + 1, entry_count: 1, rebuys: i % 3, rebuy_count: i % 3, addon_count: i % 2, buyin_amount: 150, buyin_fee: 30, bounties: i % 4, created_at: ago(120 - i), registered_at: ago(120 - i), payment_method: 'cash', payment_status: 'paid',
  finish_position: i > 13 ? i + 1 : null, finish_place: i > 13 ? i + 1 : null, eliminated_at: i > 13 ? ago(10 + i) : null, payout_amount: i > 15 ? 0 : 250, prize: 250,
}));
const tdTables = () => [1, 2].map((n) => ({
  id: uid('7', n), table_number: n, max_seats: 9, player_count: entries().filter((e) => e.table_number === n).length, available_seats: 2, dealer_name: who(n + 2).full,
  players: entries().filter((e) => e.table_number === n),
}));
const blinds = [
  { level: 1, small_blind: 75, big_blind: 150, ante: 150, duration: 12 }, { is_break: true, duration: 7, label: 'Color Up' }, { level: 2, small_blind: 100, big_blind: 200, ante: 200, duration: 14 }, { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration: 14 },
];
const tournaments = () => ['running', 'registering', 'scheduled', 'paused', 'completed', 'cancelled'].map((status, i) => ({
  id: i ? uid('a', i + 1) : TOURNAMENT_ID, venue_id: VENUE_ID, name: ['Thursday Open', 'Saturday Deepstack Championship Guaranteed Main Event', 'Ladies Night Knockout', 'Sunday Bounty', 'Monday Turbo', 'Seniors Event'][i], status,
  tournament_type: 'freezeout', variant: 'NLH', game_type: 'NLH', buyin_amount: 150, buyin_fee: 30, starting_chips: 25000, guaranteed_pool: 10000, prize_pool: 12600, actual_prizepool: 12600,
  current_entries: 42, entries: 42, total_entries: 42, players_remaining: 18, max_entries: 120, current_level: 0, late_registration_levels: 6, rebuys_allowed: true, addon_allowed: true,
  scheduled_start: new Date(Date.now() + (i - 1) * 86_400_000).toISOString(), actual_start: ago(90), ended_at: status === 'completed' ? ago(30) : null, created_at: ago(9999), blind_structure: blinds, settings: { clock_preset_id: 'navy' },
  payouts: [{ place: 1, amount: 5000 }, { place: 2, amount: 3000 }], dealer_addon_cost: 10, dealer_addon_chips: 5000,
}));
const clock = () => ({ current_level: 0, current_blinds: blinds[0], next_blinds: blinds[2], clock_state: { status: 'running', remaining_seconds: 540 }, status: 'running', remaining_seconds: 540 });

const gameTypes = () => range(5, (i) => ({ id: uid('2', i), venue_id: VENUE_ID, name: `${GAMES[i % 4][1]} ${GAMES[i % 4][0]}${i === 4 ? ' With A Mandatory Straddle And Bomb Pot' : ''}`, ...game(i), short_code: `${GAMES[i % 4][1]} ${GAMES[i % 4][0]}`, is_active: i !== 3, min_buyin: 100, max_buyin: 500, max_players: 9, rake_type: 'time', time_rate: 12, rake_percent: 10, rake_cap: 5, sort_order: i, color: '#1054AE' }));
const promotions = () => range(5, (i) => ({
  id: uid('2', 20 + i), venue_id: VENUE_ID, name: ['Hourly High Hand', 'Friday Night Splash Pot Giveaway For Every Table', 'Bad Beat Jackpot', 'Drawing', 'Birthday Bonus'][i], title: 'Hourly High Hand', promotion_type: ['high_hand', 'splash_pot', 'bad_beat', 'drawing', 'custom'][i], type: 'high_hand',
  status: i === 3 ? 'scheduled' : i === 4 ? 'ended' : 'active', is_active: i < 3, prize_value: 500, prize_amount: 500, start_date: day(-2), end_date: day(20), start_time: '12:00', end_time: '23:00', description: 'Paid To The Best Qualifying Hand Each Hour', created_at: ago(5000),
}));
const highHands = () => range(5, (i) => ({
  ...person(i), id: uid('2', 40 + i), table_number: i + 1, seat_number: i + 1, hand_rank: 'Quads', hand_description: 'Quad Queens With An Ace', hand_cards: ['Qs', 'Qh'], board_cards: ['Qd', 'Qc', 'Ah', '2s', '7d'], prize_amount: 500, status: i === 0 ? 'pending' : 'verified', verified: i > 0, verified_at: i ? ago(20) : null, verified_by_name: who(4).full, is_paid: i > 2, paid_at: i > 2 ? ago(9) : null, created_at: ago(30 * i + 5),
}));
const plans = () => range(4, (i) => ({ id: uid('2', 60 + i), venue_id: VENUE_ID, name: ['Annual Membership With Reserved Seating', 'Monthly', 'Day Pass', 'Student'][i], tier: ['yearly', 'monthly', 'daily', 'student'][i], is_active: i !== 3, price_daily: 10, price_weekly: 40, price_monthly: 120, price_yearly: 999, active_member_count: 12, active_members: 12, covered_members: 12, benefits: ['Free Parking', 'Priority Waitlist'], free_parking: true, color: '#1054AE', sort_order: i, price_history: [{ previous_price: 100, new_price: 120, changed_at: ago(9999), changed_by: who(1).full }] }));
const leagues = () => range(3, (i) => ({
  id: uid('2', 80 + i), venue_id: VENUE_ID, name: ['Winter Championship Series 2026 Player Of The Year', 'Tuesday League', 'Summer Series'][i], description: 'Points At Every Weekly Event', status: ['active', 'draft', 'completed'][i], season: 'Winter', season_start: day(-20), season_end: day(60), player_count: 34, events_count: 6, total_events: 12, prize_pool: 5000, game_variant: 'NLH', scoring_system: { type: 'standard', per_knockout: 5 }, payout_structure: [{ place: 1, percent: 50 }], points_config: {},
}));
const standings = () => range(9, (i) => ({ ...person(i), rank: i + 1, position: i + 1, total_points: 900 - i * 45, points: 900 - i * 45, events_played: 6, best_finish: 1 + i, rank_delta: i % 3 - 1, sessions_count: 9, hours_played: 40, prize: 100 }));
const displays = () => range(4, (i) => ({
  id: uid('2', 100 + i), venue_id: VENUE_ID, device_id: `tv-${i}`, device_name: ['Main Wall TV Over The Cage And Cashier Window', 'Rail TV', 'Lobby', 'Table 1 Tablet'][i], device_type: i === 3 ? 'table_tablet' : 'tv', display_type: 'clock', is_online: i !== 2, status: 'online', last_heartbeat: ago(i === 2 ? 90 : 0), table_id: i === 3 ? uid('7', 1) : null, table_number: i === 3 ? 1 : null, config: {}, commander_tables: i === 3 ? { id: uid('7', 1), table_number: 1 } : null, clock_tournament_id: i ? null : TOURNAMENT_ID, assigned_event: i ? null : { name: 'Thursday Open', status: 'running' }, created_at: ago(9999),
}));
const announcements = () => range(4, (i) => ({ id: uid('2', 120 + i), venue_id: VENUE_ID, title: i ? 'Seat Open' : 'Saturday Deepstack Registration Is Open At The Cage Now', message: 'Please See The Desk To Register Before Cards Are In The Air.', body: 'Please See The Desk.', type: 'info', priority: 'normal', status: ['sent', 'failed', 'scheduled', 'sent'][i], notification_type: 'announcement', message_type: 'announcement', player_name: who(i).full, recipient_count: 42, sent_count: 40, failed_count: 2, created_at: ago(30 * i), starts_at: ago(30), expires_at: ago(-600), read_at: i ? null : ago(2), channel: 'sms' }));
const freerolls = () => range(3, (i) => ({ id: uid('2', 140 + i), venue_id: VENUE_ID, name: ['Monthly Hours Freeroll For Every Qualified Member', 'Bounty Freeroll', 'Closed Freeroll'][i], status: ['active', 'draft', 'completed'][i], prize_pool: 2500, qualification_type: 'hours', qualification_threshold: 20, qualification_period: 'monthly', qualification_start: day(-10), qualification_end: day(10), qualification_game_types: ['nlhe'], max_qualifiers: 60, qualified_count: 22, checked_in_count: 4, scheduled_date: new Date(Date.now() + 6e8).toISOString(), is_public: true, stack_config: {}, tournament_config: {}, points_config: {}, created_at: ago(9999) }));
const boards = () => range(3, (i) => ({ id: uid('2', 160 + i), venue_id: VENUE_ID, name: ['Most Hours Played This Month Across Every Cash Game', 'Player Of The Year', 'Sit And Go Wins'][i], title: 'Most Hours', leaderboard_type: 'hours', period_type: 'monthly', status: i === 2 ? 'completed' : 'active', is_active: i !== 2, start_date: day(-15), end_date: day(15), season: 'Winter', season_start: day(-15), season_end: day(15), entries: standings(), standings: standings(), prizes: [{ place: 1, prize: '$500' }], point_structure: [{ place: 1, points: 100 }], eligible_games: ['nlh'], min_hours: 5, last_calculated_at: ago(60) }));
const activity = () => range(8, (i) => ({ ...person(i), id: uid('2', 180 + i), event_type: ['check_in', 'seat', 'buy_in', 'cash_out'][i % 4], type: 'check_in', action: 'check_in', description: `${who(i).full} Checked In At The Desk`, actor_name: who(4).full, created_at: ago(i * 7), table_number: i + 1, amount: 300 }));
const money = () => range(6, (i) => ({ ...person(i), id: uid('2', 200 + i), type: i % 2 ? 'cash_out' : 'buy_in', transaction_type: i % 2 ? 'cash_out' : 'buy_in', amount: 300 + i * 55, payment_method: 'cash', status: 'completed', created_at: ago(i * 11), processed_by_name: who(5).full, staff_name: who(5).full, table_number: i + 1, category: 'cash', action_label: 'Cash Buy-In', action_category: 'cage', actor_name: who(5).full, table_label: `Table ${i + 1}`, source_id: `s${i}`, receipt_number: `R${i}` }));
const comps = () => range(6, (i) => ({ ...person(i), id: uid('2', 220 + i), balance: 45, comp_balance: 45.5, amount: 12, comp_category: 'food', transaction_type: 'redeem', type: 'redeem', description: 'Dinner Comp', total_earned: 90, total_redeemed: 45, comp_lifetime_earned: 90, comp_lifetime_redeemed: 45, time_balance_minutes: 60, created_at: ago(60 * i), expires_at: ago(-9999), is_voided: false, staff_name: who(1).full }));
const presets = () => range(3, (i) => ({ id: uid('2', 240 + i), venue_id: VENUE_ID, name: ['Friday Night Full Room With Tournament', 'Weekday', 'Holiday'][i], day_of_week: [5], start_time: '17:00', is_active: i !== 2, auto_apply_schedule: i === 0, last_applied_at: ago(9000), games: [{ game_type: 'NLH', stakes: '1/3', count: 2, table_numbers: [1, 2] }], tournaments: [{ name: 'Nightly', buyin_amount: 100, start_time: '19:00' }], promotions: [{ name: 'High Hand', promotion_type: 'high_hand' }], config: { games: [], tournaments: [], promotions: [] } }));
const market = (dealer: boolean) => range(4, (i) => ({ ...person(i + 1), id: uid('2', 260 + i + (dealer ? 0 : 20)), dealer_name: who(i + 1).full, equipment_name: 'Ten Seat Oval Table With Dealer Tray', name: dealer ? who(i + 1).full : 'Ten Seat Oval Table With Dealer Tray', category: 'tables', hourly_rate: 35, daily_rate: 120, weekly_rate: 500, deposit_required: 200, rating: 4.8, reviews_count: 12, experience_years: 8, games_offered: ['NLH', 'PLO'], service_area: ['Austin'], available_days: ['fri', 'sat'], status: 'confirmed', requested_date: day(3), start_date: day(3), end_date: day(5), start_time: '18:00', bio: 'Ten Years In Tournament Rooms', condition: 'Good' }));
const jobs = () => range(5, (i) => ({ id: uid('2', 300 + i), venue_id: VENUE_ID, job_type: ['tournament_ticket', 'comp_voucher', 'cage_receipt', 'badge', 'seat_card'][i], status: i < 3 ? 'queued' : i === 3 ? 'failed' : 'printed', station: 'Front Desk', table_number: i + 1, player_name: who(i).full, receipt_count: 1, created_at: ago(i * 3), payload: { receipts: [{ kind: 'ticket', player_name: who(i).full, tournament_name: 'Thursday Open', amount: 180 }] } }));
const exclusions = () => range(4, (i) => ({ ...person(i), id: uid('2', 320 + i), exclusion_type: ['self', 'venue', 'limit', 'self'][i], type: 'self', scope: 'venue', status: i === 3 ? 'expired' : 'active', computed_status: i === 3 ? 'expired' : 'active', reason: 'Requested At The Desk', starts_at: ago(9999), expires_at: ago(-99_999), created_at: ago(9999), duration_days: 90, daily_limit: 200, origin_venue_name: 'Sister Club' }));
const shifts = () => range(8, (i) => ({ id: uid('2', 340 + i), venue_id: VENUE_ID, staff_id: uid('4', i % 5), staff_name: who(i % 5).full, role: ROLES[i % 5], staff_role: ROLES[i % 5], shift_date: day((i % 5) - 1), start_time: '10:00', end_time: '18:00', status: 'scheduled', commander_staff: staff()[i % 5], notes: '' }));
const handoffs = () => range(3, (i) => ({ id: uid('2', 360 + i), venue_id: VENUE_ID, status: i ? 'acknowledged' : 'pending', outgoing_staff_name: who(1).full, incoming_staff_name: who(4).full, from_staff_name: who(1).full, to_staff_name: who(4).full, created_by_name: who(1).full, notes: 'Table 3 Is Short Two Players And The High Hand Rolled Over.', created_at: ago(60 * (i + 1)), summary: {} }));
const changes = () => range(3, (i) => ({ ...person(i), id: uid('2', 380 + i), request_id: uid('2', 380 + i), from_table: 2, from_seat: i + 1, to_table: 1, to_seat: i + 4, target_table: '1', destination_table: 1, status: 'pending', created_at: ago(5 * i) }));
const chain = () => {
  const row = (t: number, feeder: boolean) => ({ ...tables()[t - 1].current_game!, game_id: uid('6', t), table_number: t, is_must_move: feeder, parent_game_id: feeder ? uid('6', 1) : null, players: seats(t), seats: seats(t), open_seats: feeder ? 5 : 1, player_count: feeder ? 4 : 8, waitlist_count: 3, chain_position: feeder ? 2 : 1, next_candidate: { ...seats(t)[0], seat: 1 } });
  const main = row(1, false); const feeder = row(2, true);
  return {
    must_move_groups: [{ key: 'NLH|1/3', ...game(0), main, chain: [main, feeder], games: [main, feeder], feeders: [feeder] }], single_games: [row(3, false), row(4, false)], games: [main, feeder],
    move_alerts: [{ ...seats(2)[0], id: 'alert-1', from_table: 2, from_seat: 1, to_table: 1, target_seat_number: 9, to_seat: 9, suggested_seat: 9, must_move_game_id: uid('6', 2), target_game_id: uid('6', 1), message: 'Seat Open On Table 1' }],
  };
};
const reportRows = () => range(6, (i) => ({ ...person(i), ...game(i), date: day(-i), day: day(-i), count: 12, total: 1200, hours: 9, sessions: 12, revenue: 1200, table_number: i + 1, total_hours: 45, total_sessions: 12, total_visits: 9, avg_session_minutes: 190, unique_players: 40, total_revenue: 1200 }));

/** The answer for one GET path, or undefined to leave the plain fixture's. */
export function populatedRoom(path: string, url: URL): unknown {
  const q = url.searchParams;
  if (path === '/members') return { members: members(), total: 9, page: 1 };
  if (path === '/tables') return { tables: tables(), venue_name: 'Device Test Room' };
  if (path === '/table-assignments') return { tables: tables(), tournaments: tournaments().slice(0, 4) };
  if (path === '/waitlist') return waitlist();
  if (path.startsWith('/games/venue/')) return { games: games() };
  if (path === '/games/must-move-status') return chain();
  if (path === '/games/must-move-priority') return { priorities: waitlist().slice(0, 3) };
  if (path === '/floor/table-changes' || path === '/waitlist/table-changes') return { requests: changes(), active_requests: changes(), recent_history: changes(), total_active: 3 };
  if (path === '/floor-calls') return calls((q.get('status') || 'pending').split(','));
  if (path === '/floor/call-fill-status') return { runner_workload: staff().slice(2, 5).map((s) => ({ ...s, runner_id: s.id, runner_name: s.display_name, active_count: 1 })), available_runners: staff().slice(2, 5), overdue_fills: [] };
  if (path === '/floor/requests') return { requests: calls(['pending']).slice(0, 3) };
  if (path === '/services') return { requests: calls(['pending']).slice(0, 3), services: calls(['pending']).slice(0, 3) };
  if (path.startsWith('/staff/venue/')) return { staff: staff() };
  if (path === '/time-clock') return { entries: punches(), by_staff: punches(), summary: { total_entries: 5, on_shift: 2, on_break: 1, total_hours: 26 } };
  if (path === '/schedule/shifts') return { shifts: shifts(), staff: staff() };
  if (path === '/shift-handoff') return q.get('status') === 'pending' ? { handoffs: handoffs().slice(0, 1) } : { handoffs: handoffs(), staff_roster: staff(), live_preview: {} };
  if (path === '/dealers') return { dealers: dealers() };
  if (path === '/dealers/rotations') return { rotations: rotations() };
  if (path === '/dealers/rotation') return { rotations: rotations(), dealers: dealers() };
  if (path === '/dealer/sessions-batch') return Object.fromEntries([1, 2, 3, 4].map((t) => [t, seats(t).map((x) => ({ ...x, has_time_clock: true, time_remaining: 300 + x.seat_number * 900, is_low: x.seat_number === 1, membership_tier: 'gold', session_status: 'active' }))]));
  if (path === '/dealers/push-string') return { string_slots: rotations().slice(0, 3).map((x) => ({ ...x, ...game(0) })), on_deck: dealers().slice(2, 3), on_break: dealers().slice(1, 2), push_interval_minutes: 30, last_push_at: ago(20) };
  if (path === '/promotions/now') return { running: promotions().slice(0, 2), later_today: promotions().slice(3, 4), jackpots: [], attention: [] };
  if (path === '/incidents') return { incidents: incidents() };
  if (path === '/time-billing/sessions') return sessions();
  if (path === '/tournaments') return { tournaments: q.get('status') === 'completed' ? tournaments().filter((t) => t.status === 'completed') : tournaments() };
  if (path === '/tournaments/templates') return { templates: tournaments().slice(0, 3).map((t) => ({ ...t, template_name: t.name, usage_count: 4 })) };
  if (path === '/tournaments/leaderboards') return { leaderboards: boards(), standings: standings(), wave5_pots_standings: [] };
  if (path === `/tournaments/${TOURNAMENT_ID}`) return { tournament: tournaments()[0] };
  if (path === `/tournaments/${TOURNAMENT_ID}/floor-view` || path === `/tournaments/${TOURNAMENT_ID}/clock`) {
    return { server_now_ms: Date.now(), tournament: tournaments()[0], clock: clock(), ...clock(), alerts: {}, stats: { entries: 42, total_entries: 42, players_remaining: 18, avg_stack: 58000 }, tables: tdTables(), entries: entries().slice(0, 14), eliminated: entries().slice(14), alternates: entries().slice(13, 14), entries_page: { offset: 0, returned: 14, total: 14, has_more: false, next_offset: null } };
  }
  if (path === `/tournaments/${TOURNAMENT_ID}/tables`) return { tables: tdTables(), assigned_tables: tdTables(), available_tables: tables().slice(5), stats: { active_tables: 2, players_remaining: 18 } };
  if (path === `/tournaments/${TOURNAMENT_ID}/entries`) return { entries: entries(), total: 18 };
  if (path === `/tournaments/${TOURNAMENT_ID}/dealers`) return { available_dealers: dealers().slice(2), on_break_dealers: dealers().slice(1, 2), tables: tdTables().map((t, i) => ({ ...t, table_id: t.id, current_dealer: i ? null : { ...dealers()[0], minutes_down: 40 }, next_dealer: { ...dealers()[2], from_table_number: 2 } })) };
  if (path === `/tournaments/${TOURNAMENT_ID}/payout`) return { payouts: range(5, (i) => ({ ...entries()[i], place: i + 1, position: i + 1, percent: 30 - i * 5, percentage: 30 - i * 5, amount: 3600 - i * 500, paid: i > 3, status: i > 3 ? 'paid' : 'pending' })), prize_pool: 12600, total_prize_pool: 12600 };
  if (path === '/game-types') return gameTypes();
  if (path === '/promotions') {
    if (q.get('resource') === 'jackpots') return { jackpots: promotions().slice(2, 3).map((p) => ({ ...p, current_amount: 25000, amount: 25000 })) };
    if (q.get('resource')) return undefined;
    return { promotions: promotions() };
  }
  if (path === '/high-hands') return { high_hands: highHands(), current_high: highHands()[1], period_awarded: false, total: 5 };
  if (path === '/membership-plans') return { plans: plans(), paid_memberships_enabled: true, publish_membership_plans: true };
  if (path === '/memberships/promo-codes') return range(3, (i) => ({ id: uid('2', 400 + i), code: `WELCOME${i}`, label: 'New Member Offer', kind: 'percent', value: 20, redemptions: 3, discount_total: 60, max_redemptions: 50, is_active: i < 2, ends_at: ago(-9999) }));
  if (path === '/memberships/lifecycle' && !q.get('member_id')) return { soon: members().slice(0, 3).map((m) => ({ ...m, days_left: 3 })), grace: members().slice(3, 5).map((m) => ({ ...m, days_left: 0, grace_until: ago(-900), grace_ends_at: ago(-900) })), grace_hours: 48 };
  if (path === '/leagues') return { leagues: leagues() };
  if (path === '/leagues/templates') return { templates: leagues().slice(0, 2) };
  if (/^\/leagues\/[^/]+\/standings$/.test(path)) return { standings: standings() };
  if (path === '/freerolls') return { freerolls: freerolls() };
  if (path === '/freerolls/club-templates') return { templates: freerolls().slice(0, 2) };
  if (/^\/freerolls\/[^/]+\/qualifications$/.test(path)) return { qualifications: standings().map((s) => ({ ...s, is_qualified: true, hours_logged: 22, rsvp_status: 'confirmed' })) };
  if (path === '/leaderboards') return { leaderboards: boards() };
  if (path === '/displays') return { displays: displays() };
  if (path === '/displays/status') return displays();
  if (path === '/announcements') return announcements();
  if (path === '/notifications/my') return { notifications: announcements(), unread_count: 3, scope: 'venue' };
  if (path === '/activity') return activity();
  if (path === '/arena-ledger') return { entries: money(), summary: { total_buy_ins: 3000, total_cash_outs: 1200, net_drop: 1800, total_entries: 6 }, category_counts: { cage: 6 } };
  if (path === '/cashier' && !q.get('report')) return { transactions: money(), summary: { total_in: 3000, total_out: 1200 }, total: 6 };
  if (path === '/comps/balances') return { balances: comps(), transactions: comps(), top_earners: comps(), total_count: 6 };
  if (path === '/comps/rates') return { rates: range(3, (i) => ({ id: uid('2', 420 + i), venue_id: VENUE_ID, name: 'Standard Hourly', rate_type: 'hourly', comp_value: 2, min_stakes: '1/3', is_active: i < 2, is_default: i === 0 })), rate_per_hour: 2 };
  if (path === '/comps/expiry') return { expiring_soon_members: comps().slice(0, 3), eligible_members: comps().slice(3), expiring_soon_count: 3, expiring_soon_amount: 135, eligible_expiry_count: 3, eligible_expiry_amount: 90, policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 } };
  if (path === '/room-presets') return presets();
  if (path === '/marketplace/dealers') return q.get('my_bookings') ? { bookings: market(true) } : { dealers: market(true) };
  if (path === '/marketplace/equipment') return q.get('my_rentals') ? { rentals: market(false) } : { equipment: market(false) };
  if (path === '/print-jobs') return { jobs: jobs(), queued_count: 3 };
  if (path === '/responsible-gaming/exclusion') return { exclusions: exclusions(), summary: { total_members: 900, active_exclusions: 3, active_self_exclusions: 2, active_venue_bans: 1 } };
  if (path === '/responsible-gaming/coalition-alerts') return { opted_in: true, operator_group_label: 'Sister Clubs', sister_venue_count: 2, alerts: exclusions() };
  if (path === '/exports') return { exports: range(5, (i) => ({ id: uid('2', 440 + i), export_type: ['members', 'transactions', 'waitlist', 'tournaments', 'sessions'][i], format: 'csv', status: ['completed', 'processing', 'failed', 'completed', 'completed'][i], row_count: 420, file_size: 12000, date_from: day(-30), date_to: day(0), created_at: ago(40 * i), expires_at: ago(-999), error_message: i === 2 ? 'The Export Took Too Long' : null })) };
  if (path === '/tax/w2g') return { events: range(4, (i) => ({ ...person(i), id: uid('2', 460 + i), event_type: 'tournament_win', event_date: day(-20), tournament_name: 'Thursday Open', gross_amount: 6200, gross_payout: 6200, buy_in: 180, net_amount: 6020, withholding_amount: 0, w2g_generated: i > 1, player_acknowledged: i > 1, notes: '', tax_year: 2026, created_at: ago(9999) })), summary: { total: 4 } };
  if (path === '/promotions/w2g-queue') return { queue: highHands(), items: highHands() };
  if (path === '/ai/churn-prediction') return { predictions: range(6, (i) => ({ ...person(i), risk_score: 92 - i * 12, risk_level: ['high', 'medium', 'low'][i % 3], days_since_visit: 22, visits_last_30: 1, visits_prev_30: 9, total_sessions: 40, total_sessions_90d: 20, avg_session_minutes: 180, avg_gap_days: 6, membership_tier: 'gold', outreach_status: null })), summary: { high_risk: 2, medium_risk: 2, low_risk: 2, total_players_analyzed: 6 } };
  if (path === '/reputation') return { scores: range(6, (i) => ({ ...person(i), overall_score: 4.2 - i * 0.4, total_reviews: 5, venue_review_count: 4, latest_review_at: ago(800) })) };
  if (path === '/table-ratings') return { vibes: tables().map((t) => ({ ...t, vibe: 'action', avg_action: 4, avg_pace: 3.5, avg_friendliness: 4.5, rating_count: 12, recent_comments: ['Great Table With Plenty Of Action'] })), total_ratings: 72 };
  if (path === '/streaming') return { streams: tables().map((t, i) => ({ ...t, status: i ? 'offline' : 'live', overlay_config: {}, stream_url: 'https://example.invalid/live', platform: 'youtube' })), summary: { live_count: 1, configured_count: 6, total_tables: 6 }, recent_broadcasts: [] };
  if (path === '/admin/leads') return { leads: range(4, (i) => ({ id: uid('2', 480 + i), venue_name: 'Lone Star Social Poker Club And Lounge', contact_name: who(i).full, email: 'lead@example.invalid', phone: '(555) 555-0110', table_count: 12, current_system: 'Paper', status: ['new', 'contacted', 'demo_scheduled', 'signed'][i], created_at: ago(9999 * i), city: 'Austin', state: 'TX', notes: '' })), stats: { total: 4, new: 1, contacted: 1, demo_scheduled: 1, signed: 1, live: 0 }, total: 4 };
  if (path === '/admin/pilots') return { pilots: range(3, (i) => ({ id: uid('2', 500 + i), venue_id: VENUE_ID + i, venue_name: 'Lone Star Social Poker Club And Lounge', status: ['active', 'planning', 'completed'][i], pilot_start_date: day(-20), uptime_percentage: 99.9, support_tickets_count: 2, staff_satisfaction_score: 4.5, player_adoption_percentage: 60, live_tables_count: 8, live_active_games: 5 })), summary: { total: 3, active: 1 } };
  if (path === '/floor/presets') return { presets: presets(), zones: [], floor_map_annotations: { zones: [{ id: 'z1', name: 'Main Pit', table_numbers: [1, 2, 3] }] } };
  if (path === '/analytics/players') return { players: reportRows(), summary: { unique_players: 40 } };
  if (path === '/analytics/daily') return { daily: reportRows(), analytics: reportRows(), days: reportRows(), summary: { total_sessions: 90, total_revenue: 9000 } };
  return undefined;
}
