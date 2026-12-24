import { entryPlayerName } from './tournamentTicket';
// Read-only award totals. The chest transaction already credits the selected
// amount to bounty_winnings. Neither the reveal history nor a print job is a
// second source of money. Cage settlement continues to use payout_amount only.
function cents(amount) {
  const value = Math.round(Number(amount) * 100);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function entryTotalPayout(entry) {
  return (cents(entry.payout_amount) + cents(entry.bounty_winnings ?? entry.metadata?.bounty_winnings)) / 100;
}

// One event at a time. Link re-entries by their saved registration IDs, never
// a name. A prior entry can lose its finishing position on re-entry but its
// table awards still belong to this player.
export function mysteryPayouts(entries) {
  const byId = new Map();
  const cards = new Map();
  for (const e of entries) {
    if (!e?.id || ['cancelled', 'refunded', 'voided'].includes(e.status) || byId.has(e.id)) continue;
    byId.set(e.id, e);
    if (e.player_id && e.metadata?.member_id) {
      const card = e.metadata.member_id;
      cards.set(e.player_id, cards.has(e.player_id) && cards.get(e.player_id) !== card ? null : card);
    }
  }

  // Prefer verified member IDs. Only bridge an older, account-only entry
  // to a card if the account identifies a single cardholder at this event.
  function identity(e) {
    const card = e.metadata?.member_id || cards.get(e.player_id);
    return card ? 'card:' + card : e.player_id ? 'account:' + e.player_id : null;
  }

  // A walk-in can re-enter with a card. Resolve the saved predecessor links
  // in both directions, even when entries arrive out of order. A conflicting
  // link must never merge two known identities.
  const parent = new Map();
  function root(id) {
    let key = id;
    while (parent.has(key)) key = parent.get(key);
    if (id !== key) parent.set(id, key);
    return key;
  }
  const identities = new Map([...byId.values()].map(e => [e.id, identity(e)]));
  for (const e of byId.values()) {
    const prior = byId.get(e.metadata?.reentry_of || e.reentry_of);
    if (!prior || prior.tournament_id !== e.tournament_id) continue;
    const a = root(e.id);
    const b = root(prior.id);
    const left = identities.get(a);
    const right = identities.get(b);
    if (a === b || (left && right && left !== right)) continue;
    parent.set(b, a);
    identities.set(a, left || right);
  }

  const groups = new Map();
  for (const e of byId.values()) {
    const id = root(e.id);
    const key = (e.tournament_id || '') + '/' + (identities.get(id) || 'entry:' + id);
    const group = groups.get(key) || { last: e, entries: 0, finish: 0, bounty: 0, knockouts: 0 };
    if (e.finish_position || (!group.last.finish_position && !e.metadata?.released_for_reentry)) group.last = e;
    group.entries += 1;
    group.finish += cents(e.payout_amount);
    group.bounty += cents(e.bounty_winnings ?? e.metadata?.bounty_winnings);
    group.knockouts += Math.max(0, Number(e.bounties_collected) || 0);
    groups.set(key, group);
  }

  return [...groups.values()].filter(g => g.finish || g.bounty || g.knockouts)
    .map(({ last, entries: count, finish, bounty, knockouts }) => ({
      entry_id: last.id,
      player_name: entryPlayerName(last),
      status: last.status,
      table_number: last.table_number,
      seat_number: last.seat_number,
      finish_position: last.finish_position || null,
      entries: count,
      knockouts,
      finish_prize: finish / 100,
      bounty_winnings: bounty / 100,
      total_payout: (finish + bounty) / 100,
    })).sort((a, b) => b.bounty_winnings - a.bounty_winnings || b.total_payout - a.total_payout);
}
