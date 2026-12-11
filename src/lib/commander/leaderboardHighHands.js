/**
 * High Hand leaderboard scoring (Leaderboard Builder Auto-Calculate),
 * 2026-12-11.
 *
 * Auto-Calculate skipped every verified high hand that had no platform
 * account id. Staff record a high hand by typing the player's name (Record
 * High Hand sends player_name only), so a High Hand board calculated to zero
 * entries in a room that had paid high hands all month. A hand now counts for
 * whoever it names: the account when there is one, otherwise the typed name
 * (the same `n:<name>` key tournament walk-ins use, playerIdentity.js). Pure.
 */
import { entryIdentity } from './playerIdentity';

/**
 * @param {Array} hands verified commander_high_hands rows
 * @param {(handRank: any) => number} scoreOf comparable hand score
 * @returns {{ [playerKey: string]: { who, qualifying_events, points_earned, best_rank } }}
 */
export function aggregateHighHands(hands, scoreOf = () => 0) {
  const out = {};
  for (const h of Array.isArray(hands) ? hands : []) {
    const who = entryIdentity({ player_id: h?.player_id || null, player_name: h?.player_name || null });
    if (!who) continue;
    const row = out[who.player_key] || (out[who.player_key] = { who, qualifying_events: 0, points_earned: 0, best_rank: 0 });
    if (!row.who.player_name && who.player_name) row.who.player_name = who.player_name;
    row.qualifying_events += 1;
    row.points_earned += Number(h.prize_amount || 0) > 0 ? Number(h.prize_amount) : 100;
    const rank = Number(scoreOf(h.hand_rank)) || 0;
    if (rank > row.best_rank) row.best_rank = rank;
  }
  return out;
}

const leaderboardHighHands = { aggregateHighHands };
export default leaderboardHighHands;
