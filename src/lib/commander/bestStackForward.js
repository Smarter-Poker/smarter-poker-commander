/**
 * Multi-Flight Best-Stack-Forward & Automatic Secondary-Bag Min-Cash Settlement Engine (P4-18)
 *
 * Groups Day-1 bagged entries by canonical verified player identity:
 *  1. `player_id`
 *  2. `member_id` / `metadata.member_id`
 *  3. normalized 10+ digit `player_phone`
 *  4. unique walk-in entry identity (never merges distinct anonymous walk-ins sharing a name
 *     when `strictWalkInIdentity` is true)
 *
 * Selects the single highest `current_chips` stack per player to advance to Day 2, and retires
 * all smaller duplicate bags as:
 *   `{ status: 'surrendered_multi_bag', payout_status: minCashAmount > 0 ? 'pending_min_cash' : 'surrendered', payout_amount: minCashAmount }`
 */

function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 10 ? digits : '';
}

export function resolveCanonicalBagIdentityKey(
  entry,
  { strictWalkInIdentity = true, fallbackIndex = 0 } = {}
) {
  if (!entry || typeof entry !== 'object') return `walkin_entry:idx_${fallbackIndex}`;
  if (entry.player_id && String(entry.player_id).trim()) {
    return `pid:${String(entry.player_id).trim()}`;
  }
  const memberId = entry.member_id || entry.metadata?.member_id;
  if (memberId && String(memberId).trim()) {
    return `member:${String(memberId).trim()}`;
  }
  const phone = normalizePhoneDigits(entry.player_phone || entry.metadata?.player_phone);
  if (phone) {
    return `phone:${phone}`;
  }
  const normName = String(entry.player_name || '').trim().toLowerCase();
  if (!strictWalkInIdentity && normName) {
    return `walkin_name:${normName}`;
  }
  const uniqueId = entry.id
    || entry.entry_id
    || entry.metadata?.source_entry_id
    || `${entry.tournament_id || 'flight'}:${entry.seat_number || 0}:${normName}:${fallbackIndex}`;
  return `walkin_entry:${uniqueId}`;
}

/**
 * Resolve multi-flight Day-1 bags under Best-Stack-Forward rules and classify smaller duplicate bags
 * for secondary-bag min-cash settlement.
 */
export function resolveBestStackForwardBags(
  entries = [],
  { minCashAmount = 0, strictWalkInIdentity = true, bestStackForward = true } = {}
) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  const cleanMinCash = Math.max(0, Math.round((Number(minCashAmount) || 0) * 100) / 100);

  if (!bestStackForward) {
    const advancingAll = list.map((e) => ({
      ...e,
      chips: Math.max(0, Number(e.current_chips) || 0),
    }));
    return {
      advancing: advancingAll,
      surrendered: [],
      totalChips: advancingAll.reduce((sum, e) => sum + e.chips, 0),
      minCashAmount: cleanMinCash,
      minCashTotal: 0,
      duplicatePlayerCount: 0,
    };
  }

  const groups = new Map();
  const seenNameFlights = new Map();

  list.forEach((entry, idx) => {
    let key = resolveCanonicalBagIdentityKey(entry, { strictWalkInIdentity, fallbackIndex: idx });
    if (key.startsWith('walkin_name:') && entry.tournament_id) {
      const flightSet = seenNameFlights.get(key) || new Set();
      if (flightSet.has(String(entry.tournament_id))) {
        key = resolveCanonicalBagIdentityKey(entry, { strictWalkInIdentity: true, fallbackIndex: idx });
      } else {
        flightSet.add(String(entry.tournament_id));
        seenNameFlights.set(key, flightSet);
      }
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ entry, idx });
  });

  const advancing = [];
  const surrendered = [];
  let duplicatePlayerCount = 0;

  for (const [, playerBags] of groups.entries()) {
    const ranked = [...playerBags].sort((a, b) => {
      const chipsA = Math.max(0, Number(a.entry.current_chips) || 0);
      const chipsB = Math.max(0, Number(b.entry.current_chips) || 0);
      if (chipsB !== chipsA) return chipsB - chipsA;
      return a.idx - b.idx;
    });

    const winner = ranked[0].entry;
    const winnerChips = Math.max(0, Number(winner.current_chips) || 0);
    advancing.push({
      ...winner,
      chips: winnerChips,
      multi_bag_count: ranked.length,
    });

    if (ranked.length > 1) {
      duplicatePlayerCount += 1;
      for (let i = 1; i < ranked.length; i += 1) {
        const dup = ranked[i].entry;
        const dupChips = Math.max(0, Number(dup.current_chips) || 0);
        surrendered.push({
          ...dup,
          chips: dupChips,
          advancing_entry_id: winner.id || winner.entry_id || null,
          advancing_chips: winnerChips,
          status: 'surrendered_multi_bag',
          payout_status: cleanMinCash > 0 ? 'pending_min_cash' : 'surrendered',
          payout_amount: cleanMinCash,
          reason: 'best_stack_forward_surrendered',
        });
      }
    }
  }

  advancing.sort((a, b) => b.chips - a.chips);
  const totalChips = advancing.reduce((sum, e) => sum + e.chips, 0);
  const minCashTotal = Math.round(((cleanMinCash > 0 ? surrendered.length * cleanMinCash : 0) + Number.EPSILON) * 100) / 100;

  return {
    advancing,
    surrendered,
    totalChips,
    minCashAmount: cleanMinCash,
    minCashTotal,
    duplicatePlayerCount,
  };
}
