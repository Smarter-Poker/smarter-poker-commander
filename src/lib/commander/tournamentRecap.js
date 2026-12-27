import { countsTowardPrizePool, prizePoolCounts, tournamentEntryTotal } from './prizePoolCounts';
import { collectedPrizePool, effectivePrizePool } from '../../../pages/api/tournaments/[id]/payout';
import { resolvePublicEntrantName } from './tournamentMediaFeed';
import { publicAlias } from './publicAlias';
import { isEntryPrivacyOptOut } from './entryPrivacy';

export function recapName(row) {
  const name = resolvePublicEntrantName(row);
  return isEntryPrivacyOptOut(row) || name === 'Anonymous Player' ? 'Anonymous Player' : publicAlias(name);
}

// Re-entry references point at the previous ticket, not necessarily the
// original. Join linked tickets without relying on read order or a name.
export function participantCount(field) {
  const parents = new Map();
  function root(key) {
    if (!parents.has(key)) parents.set(key,key);
    while (parents.get(key)!==key) {
      parents.set(key,parents.get(parents.get(key)));
      key=parents.get(key);
    }
    return key;
  }
  const keys=field.map((e,i)=>{
    const key='entry:'+(e.id || 'missing-'+i);
    if (e.reentry_of) parents.set(root(key),root('entry:'+e.reentry_of));
    if (e.player_id) parents.set(root(key),root('player:'+e.player_id));
    return key;
  });
  return new Set(keys.map(root)).size;
}

// Awards belong to the finishing order, regardless of when a ticket is collected.
export function tournamentRecap(tournament, rows) {
  const field = rows.filter(countsTowardPrizePool);
  const counts = prizePoolCounts(field);
  const first = field.filter(e => Number(e.finish_position) === 1);
  const winner = first.length === 1 ? first[0] : null;
  return {
    buyin: Number(tournament.buyin_amount || 0) + Number(tournament.buyin_fee || 0),
    players: participantCount(field),
    entries: tournamentEntryTotal(counts),
    pool: effectivePrizePool(tournament, collectedPrizePool(tournament, counts)),
    places: field.filter(e => Number(e.payout_amount) > 0 || e.metadata?.satellite_seat_awarded).length,
    champion: winner ? recapName(winner) : null,
    amount: Number(winner?.payout_amount || 0),
    isSeat: Boolean(winner?.metadata?.satellite_seat_awarded),
  };
}
