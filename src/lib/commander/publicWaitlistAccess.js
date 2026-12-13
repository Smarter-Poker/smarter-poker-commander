import { deadlineElapsed } from './waitlistDeadline';
import { isRemoteHoldOverdue } from './remoteHold';
import { readWaitlistPages } from './readWaitlistPages';
import { readCashWaitlistContext } from './cashWaitlistAdmission';
import { cashWaitlistProjection, isCashGame } from './cashWaitlist';
import { normalizeWaitStakes } from './waitEstimate';

export function hasPublicWaitlist(venue) {
  return venue?.is_active === true && venue.is_suppressed !== true && venue.canonical_venue_id == null;
}

export function mobileGameKey(row) {
  const game = String(row?.game_type || '').trim().toLowerCase();
  const stakes = normalizeWaitStakes(row?.stakes);
  return game && stakes ? game + '|' + stakes : null;
}

// The public board and mobile join guard share the same visible interest list.
export async function readPublicWaitlist(client, venueId, holdMinutes, { includePlayers = false, now = Date.now() } = {}) {
  const since = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const columns = 'id, game_id, game_type, stakes, status, signup_method, notes, created_at, checked_in_at, hold_expires_at, call_expires_at';
  const result = await readWaitlistPages(() => client.from('commander_waitlist')
    .select(includePlayers ? columns + ', position, player_name, call_count' : columns)
    .eq('venue_id', venueId).in('status', ['waiting', 'called']).gte('created_at', since));
  if (result.error) return result;
  let context;
  try { context = await readCashWaitlistContext(client,venueId); } catch(error) { return {data:[],error}; }
  const data = cashWaitlistProjection({...context,waitlist:result.data}).waitlist.filter(row => !deadlineElapsed(row, now) && !isRemoteHoldOverdue(row, holdMinutes, now));
  if (includePlayers) data.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity)
    || Date.parse(a.created_at) - Date.parse(b.created_at));
  return { data, error: null };
}

// The Hub's public floor requires an in-use cash table with a current seat
// or a linked open game. Configured desk headings alone do not publish games.
export async function mobileWaitlistAccess(client, venue, holdMinutes, publicQueues, placesNeeded = 1) {
  const settings = await client.from('commander_venue_settings').select('room_open, max_waitlist_size')
    .eq('venue_id', venue.id).maybeSingle();
  if (settings.error) throw settings.error;
  const roomOpen = typeof settings.data?.room_open === 'boolean' ? settings.data.room_open : null;
  const result = { venue_id: venue.id, room_open: roomOpen, mobile_waitlist_mode: 'view', mobile_waitlist_reason: 'unavailable', mobile_games: [] };
  if (venue.commander_enabled !== true || roomOpen === null) return result;
  if (!roomOpen) return { ...result, mobile_waitlist_reason: 'closed' };

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const cap = Number(settings.data.max_waitlist_size);
  const now = new Date().toISOString();
  const activeCount = (status, deadline) => cap > 0 ? client.from('commander_waitlist')
    .select('id', { count: 'exact', head: true }).eq('venue_id', venue.id).eq('status', status)
    .or(`${deadline}.is.null,${deadline}.gt.${now}`) : null;
  const [tables, games, sessions, queues, waiting, called] = await Promise.all([
    readWaitlistPages(() => client.from('commander_tables').select('id, table_number, game_type, stakes, current_game_id, mode, table_purpose, tournament_id, status')
      .eq('venue_id', venue.id)),
    readWaitlistPages(() => client.from('commander_games').select('id, table_id, game_type, stakes, status').eq('venue_id', venue.id)),
    readWaitlistPages(() => client.from('commander_table_sessions').select('id, table_number').eq('venue_id', venue.id)
      .in('status', ['active', 'paused', 'meal_break']).gte('started_at', since), 500),
    publicQueues === undefined
      ? readPublicWaitlist(client, venue.id, holdMinutes)
      : null,
    activeCount('waiting', 'hold_expires_at'), activeCount('called', 'call_expires_at'),
  ]);
  for (const read of [tables, games, sessions, queues, waiting, called]) {
    if (read?.error) throw read.error;
  }
  const cashProjection = cashWaitlistProjection({tables:tables.data || [],games:games.data || [],waitlist:publicQueues ?? queues.data ?? []});
  const byTable = new Map((tables.data || []).map(table=>[String(table.id),table]));
  const cashGames = (games.data || []).filter(game=>['running','waiting'].includes(game.status) && (!game.table_id || byTable.has(String(game.table_id))) && isCashGame(game,byTable.get(String(game.table_id))));
  const openTableIds = new Set(cashGames.map(game=>game.table_id).filter(Boolean));
  const openGameIds = new Set(cashGames.map(game=>game.id));
  const seatedTableNumbers = new Set((sessions.data || []).map(seat => seat.table_number).filter(n => n != null));
  const options = new Map();
  function add(row, kind) {
    const key = mobileGameKey(row);
    if (key) options.set(key, { game_type: String(row.game_type).toUpperCase(), stakes: String(row.stakes), kind });
  }
  for (const row of cashProjection.waitlist) {
    add(row, 'interest');
  }
  for (const table of cashProjection.tables.filter(table=>table.status==='in_use').sort((a, b) => a.table_number - b.table_number)) {
    if (table.mode === 'tournament' || table.table_purpose === 'tournament' || table.tournament_id) continue;
    if (openTableIds.has(table.id) || openGameIds.has(table.current_game_id) || seatedTableNumbers.has(table.table_number)) add(table, 'running');
  }
  result.mobile_games = Array.from(options.values());
  if (cap > 0) {
    if (![waiting.count, called.count].every(n => Number.isSafeInteger(n) && n >= 0)) return result;
    if (waiting.count + called.count + placesNeeded > cap) return { ...result, mobile_waitlist_reason: 'full' };
  }
  return options.size
    ? { ...result, mobile_waitlist_mode: 'join', mobile_waitlist_reason: 'open' }
    : { ...result, mobile_waitlist_reason: 'no_games' };
}
