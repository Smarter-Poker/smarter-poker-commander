/**
 * Leaderboard prize rows (Leaderboard Builder), 2026-12-11.
 *
 * A prize is stored as { position, place, amount, description } where
 * description is "<place>: <what was typed>". The edit form read the typed
 * text back from `amount` (a bare number, so "$500" came back as "500") or,
 * for a non-cash prize, from the whole description (so "Seat Entry" came back
 * as "1st Place: Seat Entry" and the next save stored
 * "1st Place: 1st Place: Seat Entry"). Every edit of a board, even one that
 * only changed its name, rewrote its prize labels on the TV and in the CSV.
 * The typed text is now stored as `prize` and read back as typed. Pure.
 */

/** What staff typed for one stored prize row. */
export function prizeTextOf(prize, placeLabel) {
  if (!prize || typeof prize !== 'object') return '';
  if (typeof prize.prize === 'string' && prize.prize.trim()) return prize.prize.trim();
  const description = typeof prize.description === 'string' ? prize.description.trim() : '';
  const place = String(placeLabel || prize.place || '').trim();
  if (description) {
    const prefix = `${place}:`;
    if (place && description.toLowerCase().startsWith(prefix.toLowerCase())) {
      const rest = description.slice(prefix.length).trim();
      if (rest) return rest;
    } else if (description.toLowerCase() !== place.toLowerCase()) {
      return description;
    }
  }
  if (prize.amount !== undefined && prize.amount !== null && prize.amount !== '') {
    const n = Number(prize.amount);
    return Number.isFinite(n) ? `$${n.toLocaleString('en-US')}` : String(prize.amount);
  }
  return '';
}

/** Stored prize rows to the form's { place, amount } rows. */
export function prizesToFormRows(prizes) {
  const list = Array.isArray(prizes) ? prizes : [];
  if (list.length === 0) return [{ place: '1st Place', amount: '' }];
  return list.map((p, i) => {
    const place = String(p?.place || (p?.position ? `Place ${p.position}` : `Place ${i + 1}`)).trim();
    return { place, amount: prizeTextOf(p, place) };
  });
}

/** The form's rows to stored prize rows; blank rows are dropped. */
export function serializePrizes(prizeRows) {
  return (prizeRows || [])
    .filter((r) => String(r?.place || '').trim() || String(r?.amount || '').trim())
    .map((r, i) => {
      const rawAmt = String(r.amount || '').trim();
      const placeLabel = String(r.place || '').trim() || `Place ${i + 1}`;
      // A cash amount only when the text is a number, with or without "$" and commas.
      const cash = /^\$?\s*[0-9][0-9,]*(\.[0-9]+)?$/.test(rawAmt) ? Number(rawAmt.replace(/[^0-9.]/g, '')) : NaN;
      return {
        position: i + 1,
        place: placeLabel,
        amount: Number.isFinite(cash) && cash > 0 ? cash : null,
        prize: rawAmt,
        description: rawAmt ? `${placeLabel}: ${rawAmt}` : placeLabel,
      };
    });
}

/**
 * The place line a TV prints for one prize row. A stored row names its place
 * ("1st Place"), and the TV used to print "Place #" in front of it, so the
 * ladder read "Place #1st Place". A place that is only a number reads
 * "Place #2"; a place that is already words is printed once, as typed.
 */
export function prizePlaceTitle(place, fallbackPosition) {
  const raw = place === undefined || place === null ? '' : String(place).trim();
  const bare = raw.replace(/^#\s*/, '');
  if (bare && /^[0-9]+$/.test(bare)) return `Place #${bare}`;
  if (bare) return bare;
  const n = Number(fallbackPosition);
  return Number.isFinite(n) && n > 0 ? `Place #${n}` : 'Prize';
}

const leaderboardPrizes = { prizeTextOf, prizesToFormRows, serializePrizes, prizePlaceTitle };
export default leaderboardPrizes;
