/**
 * What a bust or a cancellation says when players are waiting for a chair. Nobody was seated.
 * @param {{ count?: number, next_player_name?: string | null } | null | undefined} waiting
 * @returns {string}
 */
export function alternatesWaitingNotice(waiting) {
  const count = Number(waiting?.count) || 0;
  const who = waiting?.next_player_name || 'Player';
  return `${count.toLocaleString()} Alternate${count === 1 ? '' : 's'} Waiting, ${who} Is Next. The Tournament Director Seats Them.`;
}
