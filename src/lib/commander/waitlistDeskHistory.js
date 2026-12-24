/**
 * The game changes the desk history shows beside removed names: lists merged,
 * a merge undone, the main game of a game named or cleared, and a seated
 * player moved by hand. Each is a signed commander_audit_logs row; this turns
 * one into the lines the drawer prints. Pure.
 */
export const DESK_GAME_ACTIONS = Object.freeze([
  'waitlist_games_merged', 'waitlist_merge_undone', 'waitlist_main_game_set', 'waitlist_manual_seat_move',
]);

const label = value => String(value || '').replace('::', ' ').replace(/\s+/g, ' ').trim().toUpperCase();
const count = value => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const tableNumber = value => (value !== null && value !== undefined && value !== '' && Number.isSafeInteger(Number(value)) ? Number(value) : null);
const tables = value => (Array.isArray(value) ? value.map(tableNumber).filter(number => number !== null) : []);
const players = (number, verb) => `${number} ${number === 1 ? 'Player' : 'Players'} ${verb}`;
const tableList = numbers => numbers.map(number => `T${number}`).join(', ');

function links(meta) {
  const lines = [];
  const main = tableNumber(meta.main_table);
  const feeders = tables(meta.feeder_tables);
  if (main !== null) lines.push(`Main Table T${main}`);
  if (feeders.length) lines.push(`${feeders.length === 1 ? 'Feeder Table' : 'Feeder Tables'} ${tableList(feeders)}`);
  return lines;
}

/**
 * One audit row as a desk history event, or null when it is not a game change.
 * showPlayer: whether the reader may see a moved player's name.
 * Returns { id, action, title, details: string[], signed_by, created_at, merge_request_id?, undo_until? }.
 */
export function deskGameEvent(log, { showPlayer = false } = {}) {
  if (!log || !DESK_GAME_ACTIONS.includes(log.action)) return null;
  const meta = log.metadata && typeof log.metadata === 'object' && !Array.isArray(log.metadata) ? log.metadata : {};
  const game = label(log.target_id || log.target_name);
  const event = {
    id: log.id || null,
    action: log.action,
    title: '',
    details: [],
    signed_by: String(log.actor_name || '').trim() || 'Floor Staff',
    created_at: log.created_at || null,
  };
  if (log.action === 'waitlist_games_merged') {
    const merged = label(meta.merged_label);
    event.title = merged && game ? `Lists Merged: ${merged} Into ${game}` : 'Lists Merged';
    event.details.push(players(count(meta.moved_waiting), 'Moved'));
    if (count(meta.duplicates_removed)) event.details.push(`${count(meta.duplicates_removed)} ${count(meta.duplicates_removed) === 1 ? 'Duplicate' : 'Duplicates'} Removed`);
    if (count(meta.moved_tables)) event.details.push(`${count(meta.moved_tables)} ${count(meta.moved_tables) === 1 ? 'Table' : 'Tables'} Renamed`);
    event.details.push(...links(meta));
    if (meta.request_id) event.merge_request_id = String(meta.request_id);
    if (meta.undo_until) event.undo_until = String(meta.undo_until);
  } else if (log.action === 'waitlist_merge_undone') {
    const merged = label(meta.merged_label);
    event.title = merged && game ? `Merge Undone: ${merged} And ${game} Are Separate Lists Again` : 'Merge Undone';
    event.details.push(players(count(meta.restored_waiting), 'Returned To Their List'));
    if (count(meta.restored_duplicates)) event.details.push(players(count(meta.restored_duplicates), 'Restored'));
    if (count(meta.restored_tables)) event.details.push(`${count(meta.restored_tables)} ${count(meta.restored_tables) === 1 ? 'Table' : 'Tables'} Renamed Back`);
    if (meta.merge_request_id) event.merge_request_id = String(meta.merge_request_id);
  } else if (log.action === 'waitlist_main_game_set') {
    const named = label([meta.game_type, meta.stakes].filter(Boolean).join(' ')) || game;
    const main = tableNumber(meta.main_table);
    event.title = main === null ? `Main Game Cleared: ${named}` : `Main Game Set: ${named}`;
    event.details.push(...(main === null ? ['No Table Feeds Another'] : links(meta)));
  } else {
    const from = tableNumber(meta.from_table); const fromSeat = tableNumber(meta.from_seat);
    const to = tableNumber(meta.to_table); const toSeat = tableNumber(meta.to_seat);
    const seat = (table, number) => (table === null ? 'Unknown Table' : `T${table}${number === null ? '' : ` Seat ${number}`}`);
    event.title = `Player Moved: ${seat(from, fromSeat)} To ${seat(to, toSeat)}`;
    const player = String(log.target_name || '').trim();
    if (showPlayer && player) event.details.push(player);
  }
  return event;
}

/** Audit rows, newest first, as desk history events. */
export function deskGameEvents(logs, options) {
  return (Array.isArray(logs) ? logs : []).map(log => deskGameEvent(log, options)).filter(Boolean);
}
