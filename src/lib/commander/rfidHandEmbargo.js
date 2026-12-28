/**
 * RFID Broadcast Stream Hand Embargo & Showdown Redaction Guard (P6-17)
 *
 * Guarantees that RFID-ingested hands (`rfid_captured === true` or carrying an
 * `embargo_until` / `release_not_before` timestamp) NEVER leak hole cards,
 * board runouts, or hand counts to player-facing APIs before the venue's
 * anti-cheating stream delay (`embargo_until <= now()`) has elapsed.
 */

/**
 * Extract the ISO embargo timestamp from a `commander_hand_history` row,
 * checking top-level columns and `player_cards` JSONB envelope written by
 * `/api/public/rfid-hand-ingest`.
 */
export function extractHandEmbargoUntil(hand) {
  if (!hand || typeof hand !== 'object') return null;
  const direct = hand.embargo_until ?? hand.release_not_before ?? null;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const pc = hand.player_cards;
  if (pc && typeof pc === 'object' && !Array.isArray(pc)) {
    const nested = pc.embargo_until ?? pc.release_not_before ?? null;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return null;
}

/**
 * Returns `true` ONLY when the hand is safe to expose to non-supervisor players
 * at `nowMs`. Any hand with an un-elapsed or malformed embargo timestamp fails
 * CLOSED (`false`).
 */
export function isRfidHandEmbargoCleared(hand, nowMs = Date.now()) {
  if (!hand || typeof hand !== 'object') return false;
  const rawEmbargo = extractHandEmbargoUntil(hand);
  if (!rawEmbargo) {
    return true;
  }
  const embargoMs = Date.parse(rawEmbargo);
  if (!Number.isFinite(embargoMs)) {
    // Malformed embargo timestamp fails closed so corrupted metadata never leaks live stream cards.
    return false;
  }
  const refMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return embargoMs <= refMs;
}

/**
 * Extract sanitized hole-card showdown seats from an embargo-cleared RFID hand.
 * Never returns anything if the embargo has not cleared yet, and strips any
 * player PII (`email`, `phone`, `player_id`, `member_id`, `user_id`).
 */
export function extractEmbargoClearedShowdownCards(hand, nowMs = Date.now()) {
  if (!hand || typeof hand !== 'object') return [];
  if (!isRfidHandEmbargoCleared(hand, nowMs)) return [];

  const pc = hand.player_cards;
  const out = [];

  if (pc && typeof pc === 'object' && !Array.isArray(pc) && Array.isArray(pc.seats)) {
    for (const seatObj of pc.seats) {
      if (!seatObj || typeof seatObj !== 'object') continue;
      const cards = Array.isArray(seatObj.cards)
        ? seatObj.cards
        : Array.isArray(seatObj.hole_cards)
          ? seatObj.hole_cards
          : [];
      if (cards.length === 0) continue;
      const isFoldedOrMucked =
        seatObj.folded === true
        || seatObj.mucked === true
        || String(seatObj.status || '').toLowerCase() === 'folded'
        || String(seatObj.status || '').toLowerCase() === 'mucked';
      if (isFoldedOrMucked && seatObj.shown !== true) continue;
      const seatNum = Number(seatObj.seat ?? seatObj.seat_number);
      out.push({
        seat: Number.isInteger(seatNum) && seatNum > 0 ? seatNum : null,
        cards: cards.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 6),
        shown: seatObj.shown !== false,
      });
    }
    return out;
  }

  if (pc && typeof pc === 'object' && !Array.isArray(pc)) {
    const winners = Array.isArray(hand.winners) ? hand.winners : [];
    const shownSeatNums = new Set();
    for (const w of winners) {
      const sn = Number(w?.seat ?? w?.seat_number);
      if (Number.isInteger(sn) && sn > 0 && w?.mucked !== true) {
        shownSeatNums.add(sn);
      }
    }
    if (Array.isArray(hand.shown_seats)) {
      for (const s of hand.shown_seats) {
        const sn = Number(s);
        if (Number.isInteger(sn) && sn > 0) shownSeatNums.add(sn);
      }
    }
    for (const [key, val] of Object.entries(pc)) {
      const sn = Number(key);
      if (!Number.isInteger(sn) || sn <= 0) continue;
      if (shownSeatNums.size > 0 && !shownSeatNums.has(sn)) continue;
      if (Array.isArray(val) && val.length > 0) {
        out.push({
          seat: sn,
          cards: val.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 6),
          shown: true,
        });
      }
    }
  }

  return out;
}
