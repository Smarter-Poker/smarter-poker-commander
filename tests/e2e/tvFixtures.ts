/**
 * Shared synthetic room for the TV screen specs (readability, soak, floor
 * strip). Every /api request is answered here; nothing leaves the browser.
 * The data is a realistic Thursday night: eight tables, two waitlists, a live
 * high hand, a bad beat jackpot, a points race and room announcements.
 */
import type { BrowserContext } from '@playwright/test';

export const TV_VENUE_ID = 990001;

export const TV_SCREENS: Array<[string, string]> = [
  ['waitlist', '/commander/displays/waitlist'],
  ['promotions', '/commander/displays/promotions'],
  ['high-hand', '/commander/displays/promotions?screen=high_hand'],
  ['leaderboard', '/commander/displays/leaderboard'],
  ['combined', '/commander/displays/combined'],
  ['dealers', '/commander/displays/dealers'],
  ['announcements', '/commander/displays/announcements'],
  ['tables', '/commander/displays/tables'],
];

export function screenUrl(path: string) {
  return path + (path.includes('?') ? '&' : '?') + 'venue_id=' + TV_VENUE_ID;
}

const PLAYERS = ['Riley North', 'Ava Stone', 'Marcus Lee', 'Dana Cruz', 'Sam Ortiz', 'Jo Park', 'Lena Voss', 'Theo Banks',
  'Priya Shah', 'Owen Hale', 'Maya Torres', 'Caleb Wright'];
const DEALERS = ['Kim Alvarez', 'Luis Romero', 'Tara Quinn', 'Ben Okafor', 'Nia Brooks', 'Omar Haddad', 'Sofia Petrov', 'Eli Grant'];

export type TvFixtureState = {
  offline: boolean;
  failing: boolean;
  version: string;
  floor: { dealer_rotation_tables: number[]; table_breaks: number[] };
  publicRoom: boolean;
  dimmed: boolean;
  takeover: string;
  requests: number;
};

function iso(offsetMinutes: number) {
  return new Date(Date.now() + offsetMinutes * 60000).toISOString();
}

export function tvFixture(path: string, q: URLSearchParams, state: TvFixtureState): unknown {
  const now = iso(0);
  const game = (i: number) => (i % 3 === 0 ? { game_type: 'PLO', stakes: '2/5' } : { game_type: 'NLH', stakes: i % 2 ? '1/2' : '2/5' });
  const tables = Array.from({ length: 8 }, (_, k) => {
    const i = k + 1;
    const g = game(i);
    const seats = Array.from({ length: 9 - (i % 3) }, (_, s) => ({
      seat_number: s + 1, status: 'occupied', player_name: PLAYERS[(i + s) % PLAYERS.length],
    }));
    return {
      id: 't' + i, table_number: i, ...g, mode: 'cash', status: i === 8 ? 'available' : 'in_use', is_active: true,
      current_game_id: 'g' + i, max_seats: 9, seats: i === 8 ? [] : seats, seated_count: i === 8 ? 0 : seats.length,
      dealer_name: DEALERS[k],
      commander_games: i === 8 ? [] : [{ id: 'g' + i, ...g, status: 'running', current_players: seats.length }],
    };
  });
  const waitlist = PLAYERS.slice(0, 9).map((name, i) => ({
    id: 'w' + i, player_name: name, ...(i % 3 === 0 ? { game_type: 'PLO', stakes: '2/5' } : { game_type: 'NLH', stakes: '1/2' }),
    position: i + 1, status: i === 0 ? 'called' : 'waiting', created_at: iso(-40 + i * 3), last_called_at: i === 0 ? now : null,
    call_expires_at: i === 0 ? iso(4) : null, called_table_number: i === 0 ? 3 : null,
  }));
  if (path === '/promotions' && q.get('resource') === 'jackpots') {
    return { jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 48250, seed_amount: 10000, status: 'active', qualifying_hand: 'Aces Full Of Tens Beaten' }] };
  }
  if (path === '/promotions' || path === '/promotions/active') {
    return { promotions: [
      { id: 'p1', name: 'High Hand Every 30 Minutes', description: 'Best Hand Each Half Hour Wins. Both Hole Cards Must Play.', promotion_type: 'high_hand', status: 'active', prize_value: 300, prize_type: 'cash', settings: { display_order: 1 } },
      { id: 'p2', name: 'Friday Splash Pots', description: 'Random Tables Splashed All Night.', promotion_type: 'splash_pot', status: 'active', prize_value: 100, prize_type: 'cash', settings: { display_order: 2 } },
      { id: 'p3', name: 'Monthly Drawing', description: 'One Ticket For Every Four Hours Played.', promotion_type: 'drawing', status: 'active', prize_value: 2500, prize_type: 'cash', settings: { display_order: 3 } },
    ] };
  }
  if (path === '/high-hands') {
    const hh = (id: string, n: string, d: string, t: number, c: string[]) => ({ id, player_name: n, hand_rank: d, hand_description: d, notes: d, table_number: t, cards: c, hand_cards: c, prize_amount: 300, verified_at: now, verified: true, status: 'verified', created_at: now });
    const list = [hh('h1', 'Riley North', 'Quad Nines', 4, ['9s', '9h', '9d', '9c', 'Ks']), hh('h2', 'Ava Stone', 'Aces Full Of Kings', 2, ['As', 'Ah', 'Ad', 'Ks', 'Kh']), hh('h3', 'Marcus Lee', 'Queens Full Of Tens', 7, ['Qs', 'Qh', 'Qd', 'Ts', 'Th'])];
    return { high_hands: list, current_high: list[0], interval_start: now, period_awarded: false, total: 3 };
  }
  if (path === '/leaderboards') {
    return { leaderboards: [{ id: 'lb1', name: 'December Points Race', description: 'Top Eight Share $5,000 On December 31', leaderboard_type: 'points', status: 'active', prizes: [{ place: 1, amount: 2000 }, { place: 2, amount: 1200 }, { place: 3, amount: 800 }] }] };
  }
  if (path === '/leaderboards/lb1/entries') {
    return { entries: PLAYERS.slice(0, 10).map((n, i) => ({ id: 'e' + i, rank: i + 1, player_name: n, score: 1840 - i * 151, hours_played: 62 - i * 5, sessions_count: 24 - i })) };
  }
  if (path === '/leagues') return { leagues: [] };
  if (path === '/members/hours') {
    return { players: PLAYERS.slice(0, 10).map((n, i) => ({ id: 'm' + i, rank: i + 1, display_name: n, first_name: n.split(' ')[0], last_name: n.split(' ')[1], total_hours: 96 - i * 7, session_count: 30 - i, visit_count: 28 - i, membership_tier: i < 3 ? 'gold' : 'monthly' })), has_session_data: true };
  }
  if (path === '/members') {
    return { members: PLAYERS.map((n, i) => ({ id: 'm' + i, first_name: n.split(' ')[0], last_name: n.split(' ')[1], display_name: n, membership_status: 'active', membership_tier: i < 3 ? 'gold' : i < 6 ? 'monthly' : 'daily', total_visits: 80 - i * 6, last_visit: iso(-30 - i * 20), created_at: '2025-03-01T18:00:00Z' })), total: PLAYERS.length };
  }
  if (path === '/tables') return { tables };
  if (path === '/tables/house-rules') return { rules_by_table: {} };
  if (path === '/table-ratings') return { vibes: [] };
  if (path === '/dealer/sessions-batch') {
    const byTable: Record<string, unknown[]> = {};
    tables.filter(t => t.status === 'in_use').forEach(t => {
      byTable[t.table_number] = t.seats.map((s, i) => ({ id: 's' + t.table_number + i, seat_number: s.seat_number, player_name: s.player_name, time_remaining: 1800 - i * 120, status: 'active' }));
    });
    return { sessions_by_table: byTable };
  }
  if (path === '/waitlist') return waitlist;
  if (path === '/settings') {
    return { venue_profile: { id: TV_VENUE_ID, name: 'Riverside Card Room', public_waitlist_available: state.publicRoom }, venue_name: 'Riverside Card Room', show_player_names_on_display: true, room_open: true, desk_customization: { gameTypes: ['NLH 1/2', 'NLH 2/5', 'PLO 2/5'], tickerMessage: 'Tournament Registration Closes At 7:15 PM.' } };
  }
  if (path === '/announcements') {
    return [
      { id: 'a1', title: 'Tonight: $20K Guaranteed', message: 'Registration Open At The Front Desk Until 7:15 PM.', priority: 'high', type: 'tournament', is_active: true, created_at: now },
      { id: 'a2', title: 'Kitchen Open Late', message: 'Full Menu Until 1 AM.', priority: 'normal', type: 'general', is_active: true, created_at: now },
      { id: 'a3', title: 'New PLO Game', message: 'A 2/5 PLO List Is Open. Ask The Floor To Join.', priority: 'normal', type: 'game', is_active: true, created_at: now },
    ];
  }
  if (path === '/dealers') {
    return { dealers: DEALERS.map((n, i) => ({ id: 'd' + i, name: n, display_name: n, status: i < 7 ? 'on_table' : 'on_break', is_active: true, current_table: i < 7 ? i + 1 : null })) };
  }
  if (path === '/dealers/rotations') {
    return { rotations: DEALERS.slice(0, 7).map((n, i) => ({ id: 'r' + i, dealer_id: 'd' + i, dealer_name: n, table_id: 't' + (i + 1), table_number: i + 1, started_at: iso(-25 + i * 3), next_rotation_at: iso(5 + i * 3), ended_at: null })) };
  }
  if (path === '/dealers/push-string') {
    return { on_deck: [{ dealer_id: 'd7', name: DEALERS[7], dealer_name: DEALERS[7], table_number: 1 }], string_slots: DEALERS.slice(0, 7).map((n, i) => ({ dealer_name: n, table_number: i + 1 })) };
  }
  if (path === '/tournaments') {
    return { tournaments: [{ id: 'trn1', name: 'Thursday $20K Guarantee', status: 'running', venue_id: TV_VENUE_ID, buy_in: 250, start_time: iso(-90) }] };
  }
  if (path === '/tournaments/trn1/clock') {
    return { tournament: { id: 'trn1', name: 'Thursday $20K Guarantee', status: 'running', players_remaining: 64, total_entries: 112, prize_pool: 24800 },
      clock: { current_level: 6, isRunning: true, isPaused: false, timeRemaining: 1140, time_remaining: 1140, clock_state: { status: 'running', remaining_seconds: 1140 } },
      currentBlind: { smallBlind: 400, bigBlind: 800, ante: 800, duration: 30 }, nextBlind: { smallBlind: 500, bigBlind: 1000, ante: 1000, duration: 30 } };
  }
  if (path === '/displays/room-board' && q.get('section') === 'floor') return state.floor;
  if (path === '/displays/room-board') return { items: [] };
  if (path === '/displays/takeover') {
    return { reload_nonce: null, active_takeover: state.takeover ? { id: 'tk-' + state.takeover, kind: 'announcement', headline: state.takeover, duration_seconds: 300, expires_at: iso(5) } : null };
  }
  if (path === '/displays/room-tv/config') {
    return { display: { device_id: 'room-tv', device_type: 'tv', venue_id: TV_VENUE_ID, display_mode: 'waitlist', rotation_screens: [], dimmed: state.dimmed } };
  }
  if (path === '/health') return { status: 'ok', service: 'smarter-poker-commander', version: state.version };
  if (path.startsWith('/waitlist/venue/')) return { venue_id: String(TV_VENUE_ID), mobile_waitlist_mode: 'view', mobile_games: [] };
  return {};
}

/** Installs a signed-in floor session and answers every /api request from the fixture. */
export async function installTvRoom(context: BrowserContext, baseURL: string | undefined, overrides: Partial<TvFixtureState> = {}) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Synthetic TV fixtures require a local server.');
  const state: TvFixtureState = { offline: false, failing: false, version: 'build-a', floor: { dealer_rotation_tables: [3, 5], table_breaks: [2] }, publicRoom: true, dimmed: false, takeover: '', requests: 0, ...overrides };
  // Realtime sockets are closed; the dev server's own HMR socket is left alone,
  // because a dev client that cannot reach it reloads the page on long runs.
  await context.routeWebSocket(url => !url.pathname.startsWith('/_next/'), socket => socket.close());
  await context.addInitScript(({ origin, venueId }) => {
    if (location.origin !== origin) return;
    const venue = { id: venueId, name: 'Riverside Card Room', timezone: 'America/Chicago' };
    const started = Date.now();
    localStorage.setItem('commander_staff', JSON.stringify({ id: 'tv-fixture', role: 'owner', venue_id: venueId, venue_name: venue.name, display_name: 'Floor Host', auth_type: 'pin', pin_verified: true, sig: 'synthetic', session_ts: started, expires_at: new Date(started + 864e5 * 30).toISOString() }));
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
  }, { origin, venueId: TV_VENUE_ID });
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PATCH,POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin === origin && url.pathname.startsWith('/api/')) {
      state.requests++;
      if (state.offline) return route.abort('internetdisconnected');
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (state.failing && path !== '/health') return route.fulfill({ status: 503, headers, json: { success: false, error: 'Unavailable' } });
      const data = req.method() === 'GET' ? tvFixture(path, url.searchParams, state) : {};
      if (path === '/health') return route.fulfill({ headers: { ...headers, 'x-commander-version': state.version }, json: data });
      const body = Array.isArray(data) ? { success: true, data } : { success: true, ...(data as object), data };
      return route.fulfill({ headers, json: body });
    }
    if (url.origin !== origin) return route.fulfill({ status: 204, headers, body: '' });
    return route.continue();
  });
  return state;
}
