/**
 * First-Class Progressive Knockout (PKO) Bounty Split Engine (P3-17).
 *
 * Implements TDA Rule 62 Progressive Knockout 50/50 Split:
 *  - Splits `eliminatedHeadBounty` 50/50 into `instantCashAward` and `addedToEliminatorHead`
 *  - Awards any odd indivisible chip/dollar unit (`minChipUnit`) to `instantCashAward`
 *  - Guarantees exact conservation invariant:
 *      instantCashAward + addedToEliminatorHead === eliminatedHeadBounty
 */

/**
 * @param {unknown} val
 * @param {number} [fallback]
 */
function toFiniteNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/** @param {number} cents */
function roundMoney(cents) {
  return Math.round(cents) / 100;
}

/** @param {any} tournament */
export function isPkoTournament(tournament) {
  if (!tournament || typeof tournament !== 'object') return false;
  if (tournament.is_pko === true) return true;
  if (tournament.settings?.is_pko === true) return true;
  const tType = String(tournament.tournament_type || '').trim().toLowerCase();
  return tType === 'pko';
}

/** @param {any} tournament */
export function resolvePkoStartingBounty(tournament) {
  if (!tournament || typeof tournament !== 'object') return 0;
  const colVal = toFiniteNumber(tournament.pko_starting_bounty, 0);
  if (colVal > 0) return roundMoney(Math.round(colVal * 100));

  const settings = tournament.settings && typeof tournament.settings === 'object' ? tournament.settings : {};
  const nestedVal = toFiniteNumber(settings.pko?.starting_bounty ?? settings.pko_starting_bounty, 0);
  if (nestedVal > 0) return roundMoney(Math.round(nestedVal * 100));

  const bountyCol = toFiniteNumber(tournament.bounty_amount, 0);
  if (bountyCol > 0) return roundMoney(Math.round(bountyCol * 100));

  if (isPkoTournament(tournament)) {
    const buyin = Math.max(0, toFiniteNumber(tournament.buyin_amount, 0));
    return Math.floor(buyin / 2);
  }
  return 0;
}

/**
 * @param {any} entry
 * @param {number} [startingBounty]
 */
export function resolveEntryPkoHeadBounty(entry, startingBounty = 0) {
  const meta = entry && typeof entry.metadata === 'object' && entry.metadata ? entry.metadata : {};
  const claimed = meta.bounty_claimed_at != null;
  if (claimed) return 0;

  if (meta.pko_head_bounty !== undefined && meta.pko_head_bounty !== null && toFiniteNumber(meta.pko_head_bounty, 0) > 0) {
    return roundMoney(Math.round(Math.max(0, toFiniteNumber(meta.pko_head_bounty, 0)) * 100));
  }
  if (entry && entry.bounty_value !== undefined && entry.bounty_value !== null && toFiniteNumber(entry.bounty_value, 0) > 0) {
    return roundMoney(Math.round(Math.max(0, toFiniteNumber(entry.bounty_value, 0)) * 100));
  }
  if (meta.bounty_value !== undefined && meta.bounty_value !== null && toFiniteNumber(meta.bounty_value, 0) > 0) {
    return roundMoney(Math.round(Math.max(0, toFiniteNumber(meta.bounty_value, 0)) * 100));
  }
  return roundMoney(Math.round(Math.max(0, toFiniteNumber(startingBounty, 0)) * 100));
}

/**
 * Compute 50/50 Progressive Knockout bounty split per TDA Rule 62.
 * Any odd indivisible chip/dollar unit goes to `instantCashAward` (awarded immediately
 * to the eliminating player), while `addedToEliminatorHead` increases their live head bounty.
 *
 * @param {object} [params]
 * @param {number | null} [params.eliminatedHeadBounty] - Current head bounty on the eliminated player
 * @param {number} [params.startingBounty=0]   - Fallback starting bounty if eliminatedHeadBounty is null/undefined
 * @param {number} [params.minChipUnit=1]      - Minimum indivisible bounty chip/currency unit (default $1)
 */
export function computePkoBountySplit({
  eliminatedHeadBounty,
  startingBounty = 0,
  minChipUnit = 1,
} = {}) {
  const effectiveRaw =
    eliminatedHeadBounty !== undefined && eliminatedHeadBounty !== null
      ? toFiniteNumber(eliminatedHeadBounty, 0)
      : toFiniteNumber(startingBounty, 0);

  const headCents = Math.max(0, Math.round(effectiveRaw * 100));
  const rawUnit = toFiniteNumber(minChipUnit, 1);
  const unitCents = Math.max(1, Math.round((rawUnit > 0 ? rawUnit : 1) * 100));

  const totalUnits = Math.floor(headCents / unitCents);
  const indivisibleRemainderCents = headCents - totalUnits * unitCents;

  const headUnits = Math.floor(totalUnits / 2);
  const instantUnits = totalUnits - headUnits; // TDA Rule 62: odd unit awarded to instant cash prize
  const oddUnitAwarded = totalUnits % 2 === 1 || indivisibleRemainderCents > 0;

  const addedToEliminatorHeadCents = headUnits * unitCents;
  const instantCashAwardCents = instantUnits * unitCents + indivisibleRemainderCents;

  const eliminatedHead = roundMoney(headCents);
  const instantCashAward = roundMoney(instantCashAwardCents);
  const addedToEliminatorHead = roundMoney(addedToEliminatorHeadCents);

  return {
    eliminatedHeadBounty: eliminatedHead,
    startingBounty: roundMoney(Math.max(0, Math.round(toFiniteNumber(startingBounty, 0) * 100))),
    minChipUnit: roundMoney(unitCents),
    instantCashAward,
    addedToEliminatorHead,
    oddUnitAwarded,
  };
}
