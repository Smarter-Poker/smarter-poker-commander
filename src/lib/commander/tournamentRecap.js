import { countsTowardPrizePool, prizePoolCounts, tournamentEntryTotal } from './prizePoolCounts';
import { collectedPrizePool, effectivePrizePool } from '../../../pages/api/tournaments/[id]/payout';
import { resolvePublicEntrantName } from './tournamentMediaFeed';
import { publicAlias } from './publicAlias';
import { isEntryPrivacyOptOut } from './entryPrivacy';

export function recapName(row) {
  const name = resolvePublicEntrantName(row);
  return isEntryPrivacyOptOut(row) || name === 'Anonymous Player' ? 'Anonymous Player' : publicAlias(name);
}

// Awards belong to the finishing order, regardless of when a ticket is collected.
export function tournamentRecap(tournament, rows) {
  const field = rows.filter(countsTowardPrizePool);
  const counts = prizePoolCounts(field);
  const winner = field.find(e => Number(e.finish_position) === 1);
  return {
    buyin: Number(tournament.buyin_amount || 0) + Number(tournament.buyin_fee || 0),
    players: new Set(field.map(e => e.player_id || e.reentry_of || e.id)).size,
    entries: tournamentEntryTotal(counts),
    pool: effectivePrizePool(tournament, collectedPrizePool(tournament, counts)),
    places: field.filter(e => Number(e.payout_amount) > 0 || e.metadata?.satellite_seat_awarded).length,
    champion: winner ? recapName(winner) : null,
    amount: Number(winner?.payout_amount || 0),
    isSeat: Boolean(winner?.metadata?.satellite_seat_awarded),
  };
}
