// @ts-check
import { entryTotalInvested } from './taxEvents';
import { entryPayoutStatus, isEntryPaid, payoutMoney } from './payoutPayments';
import { entryPlayerName } from './tournamentTicket';

/** Read the same recorded awards used by the Tournament Director cage view. */
export function cashierTournamentPayoutRows(tournament, entries) {
  return (entries || [])
    .filter(entry => entry?.id && entry.status !== 'cancelled' && payoutMoney(entry.payout_amount) > 0)
    .map(entry => ({
      entry_id: entry.id,
      player_id: entry.player_id || null,
      // A walk-in member's card id is stored in metadata (register.js); there is no member_id column.
      member_id: entry.member_id || entry.metadata?.member_id || null,
      tournament_name: tournament?.name || 'Tournament',
      player_name: entryPlayerName(entry),
      position: Number(entry.payout_position) || Number(entry.finish_position) || null,
      amount: payoutMoney(entry.payout_amount),
      invested: entryTotalInvested(tournament, entry),
      paid: isEntryPaid(entry),
      paid_at: entry.paid_at || null,
      payout_status: entryPayoutStatus(entry),
      projected: false,
    }))
    .sort((a, b) => (a.position || 9999) - (b.position || 9999));
}

/** A name is not an identity: two players with the same name may both cash. */
export function cashierPayoutBelongsToPlayer(row, player) {
  const memberId = player?.member_id || player?.id;
  const playerId = player?.user_id || player?.player_id;
  return Boolean(
    (memberId && row?.member_id && String(memberId) === String(row.member_id))
    || (playerId && row?.player_id && String(playerId) === String(row.player_id))
  );
}
