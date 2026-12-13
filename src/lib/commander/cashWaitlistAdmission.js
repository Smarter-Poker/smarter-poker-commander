import { cashWaitlistProjection, isCashGame } from './cashWaitlist';
import { waitlistGameKey } from './waitlistGameChoices';
import { readWaitlistPages } from './readWaitlistPages';

/** Cash admission uses current table provenance, including converted tables. */
export async function readCashWaitlistContext(db, venueId) {
  const [tables,games] = await Promise.all([
    readWaitlistPages(()=>db.from('commander_tables').select('id, table_number, game_type, stakes, current_game_id, mode, table_purpose, tournament_id').eq('venue_id',venueId)),
    readWaitlistPages(()=>db.from('commander_games').select('id, table_id, game_type, stakes, status').eq('venue_id',venueId).order('created_at')),
  ]);
  if(tables.error || games.error) throw tables.error || games.error;
  return {tables:tables.data || [],games:games.data || []};
}

export function cashGameAdmission(context, gameType, stakes, requestedGameId = null) {
  const key = waitlistGameKey(gameType,stakes);
  const byTable = new Map(context.tables.map(table=>[String(table.id),table]));
  const matching = context.games.filter(game=>['waiting','running'].includes(game.status) && waitlistGameKey(game.game_type,game.stakes)===key);
  const cash = matching.filter(game=>(!game.table_id || byTable.has(String(game.table_id))) && isCashGame(game,byTable.get(String(game.table_id))));
  if(requestedGameId) {
    const game=cash.find(row=>String(row.id)===String(requestedGameId));
    return {allowed:Boolean(game),activeGame:game || null};
  }
  const excluded = cashWaitlistProjection(context).excludedGameKeys;
  return {allowed:cash.length>0 || !excluded.includes(key),activeGame:cash[0] || null};
}
