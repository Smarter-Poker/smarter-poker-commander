// @ts-check
/**
 * Which entries the prize pool is built from (2026-12-24).
 *
 * The payouts screen, the bust route, the floor view, the public clock and the
 * reports each counted the field themselves. Half of them left out waiting
 * alternates and half counted them, and the bust route also counted rebuys and
 * add-ons of cancelled entries, so one event could show two prize pools and
 * pay a different number of places depending on the screen.
 *
 * One rule: an entry counts once the player is in the event. A cancelled entry
 * was refunded, and an alternate is refunded when no seat opens, so neither is
 * prize money. An alternate counts from the moment they are seated. (Cash the
 * cage took from an alternate stays in the drawer figures; this is only the
 * prize pool.)
 */
/**
 * @typedef {object} TournamentPrizePoolEntry
 * @property {string | null} [status]
 * @property {number | string | null} [rebuy_count]
 * @property {boolean | null} [addon_taken]
 */

const NOT_IN_THE_EVENT = new Set(['cancelled', 'alternate']);

/**
 * @param {TournamentPrizePoolEntry | null | undefined} entry
 * @returns {boolean}
 */
export function countsTowardPrizePool(entry) {
  return Boolean(entry) && !NOT_IN_THE_EVENT.has(String(entry?.status || '').toLowerCase());
}

/**
 * `{ entries, rebuys, addons }` as collectedPrizePool takes them.
 * @param {Array<TournamentPrizePoolEntry> | null | undefined} entries
 * @returns {{ entries: number, rebuys: number, addons: number }}
 */
export function prizePoolCounts(entries) {
  const live = (Array.isArray(entries) ? entries : []).filter(countsTowardPrizePool);
  return {
    entries: live.length,
    rebuys: live.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0),
    addons: live.filter((e) => Boolean(e.addon_taken)).length,
  };
}

/**
 * Rebuys add entries to the field without another seat. The house fee is accounted for separately.
 * @param {{ entries?: number | string | null, rebuys?: number | string | null }} counts
 * @returns {number}
 */
export function tournamentEntryTotal(counts) {
  return (Number(counts?.entries) || 0) + (Number(counts?.rebuys) || 0);
}
