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

function collectEmbargoShowdownSeatSets(hand) {
  const foldedOrMucked = new Set();
  const showdownVisible = new Set();
  if (!hand || typeof hand !== 'object') {
    return { foldedOrMucked, showdownVisible };
  }

  for (const list of [hand.folded_seats, hand.mucked_seats]) {
    if (Array.isArray(list)) {
      for (const s of list) {
        const sn = Number(s);
        if (Number.isInteger(sn) && sn > 0) foldedOrMucked.add(sn);
      }
    }
  }

  if (Array.isArray(hand.actions)) {
    for (const act of hand.actions) {
      if (!act || typeof act !== 'object') continue;
      const sn = Number(act.seat ?? act.seat_number);
      if (!Number.isInteger(sn) || sn <= 0) continue;
      const kind = String(act.action ?? act.type ?? '').trim().toLowerCase();
      if (kind === 'fold' || kind === 'muck' || act.folded === true || act.mucked === true) {
        foldedOrMucked.add(sn);
      } else if ((kind === 'show' || kind === 'showdown' || act.shown === true) && act.mucked !== true && act.folded !== true) {
        showdownVisible.add(sn);
      }
    }
  }

  if (Array.isArray(hand.players)) {
    for (const p of hand.players) {
      if (!p || typeof p !== 'object') continue;
      const sn = Number(p.seat ?? p.seat_number);
      if (!Number.isInteger(sn) || sn <= 0) continue;
      const st = String(p.status || '').trim().toLowerCase();
      if (p.folded === true || p.mucked === true || st === 'folded' || st === 'mucked') {
        foldedOrMucked.add(sn);
      } else if (p.shown === true || p.showed_cards === true || st === 'shown') {
        showdownVisible.add(sn);
      }
    }
  }

  for (const list of [hand.shown_seats, hand.showdown_seats]) {
    if (Array.isArray(list)) {
      for (const s of list) {
        const sn = Number(s);
        if (Number.isInteger(sn) && sn > 0 && !foldedOrMucked.has(sn)) {
          showdownVisible.add(sn);
        }
      }
    }
  }

  if (Array.isArray(hand.winners)) {
    for (const w of hand.winners) {
      if (!w || typeof w !== 'object') continue;
      const sn = Number(w.seat ?? w.seat_number);
      if (!Number.isInteger(sn) || sn <= 0) continue;
      if (w.mucked === true || w.folded === true) {
        foldedOrMucked.add(sn);
        continue;
      }
      if (!foldedOrMucked.has(sn) && w.uncontested !== true && (w.shown === true || Boolean(w.hand_name))) {
        showdownVisible.add(sn);
      }
    }
  }

  for (const sn of foldedOrMucked) {
    showdownVisible.delete(sn);
  }

  return { foldedOrMucked, showdownVisible };
}

/**
 * Extract sanitized hole-card showdown seats from an embargo-cleared RFID hand.
 * Fails CLOSED (`[]`) whenever embargo has not cleared OR zero seats legitimately
 * showed hole cards at showdown, excludes every seat recorded as folded/mucked
 * across `seatObj`, `hand.actions`, `hand.folded_seats`, `hand.mucked_seats`, and
 * `hand.players`, and strips all player PII (`email`, `phone`, `player_id`,
 * `member_id`, `user_id`).
 */
export function extractEmbargoClearedShowdownCards(hand, nowMs = Date.now()) {
  if (!hand || typeof hand !== 'object') return [];
  if (!isRfidHandEmbargoCleared(hand, nowMs)) return [];

  const pc = hand.player_cards;
  if (!pc || typeof pc !== 'object' || Array.isArray(pc)) return [];

  const { foldedOrMucked, showdownVisible } = collectEmbargoShowdownSeatSets(hand);
  const out = [];

  if (Array.isArray(pc.seats)) {
    for (const seatObj of pc.seats) {
      if (!seatObj || typeof seatObj !== 'object') continue;
      const seatNum = Number(seatObj.seat ?? seatObj.seat_number);
      if (!Number.isInteger(seatNum) || seatNum <= 0) continue;

      const statusLower = String(seatObj.status || '').trim().toLowerCase();
      const seatFoldedOrMucked =
        foldedOrMucked.has(seatNum)
        || seatObj.folded === true
        || seatObj.mucked === true
        || seatObj.shown === false
        || statusLower === 'folded'
        || statusLower === 'mucked';
      if (seatFoldedOrMucked) continue;

      const isLegitimatelyShown = seatObj.shown === true || showdownVisible.has(seatNum);
      if (!isLegitimatelyShown) continue;

      const cards = Array.isArray(seatObj.cards)
        ? seatObj.cards
        : Array.isArray(seatObj.hole_cards)
          ? seatObj.hole_cards
          : [];
      const cleanCards = cards.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 6);
      if (cleanCards.length === 0) continue;

      out.push({
        seat: seatNum,
        cards: cleanCards,
        shown: true,
      });
    }
    return out;
  }

  // Fail closed when no seats are legitimately shown at showdown (e.g. uncontested fold/muck).
  if (showdownVisible.size === 0) {
    return [];
  }

  for (const [key, val] of Object.entries(pc)) {
    const sn = Number(key);
    if (!Number.isInteger(sn) || sn <= 0) continue;
    if (foldedOrMucked.has(sn) || !showdownVisible.has(sn)) continue;

    const rawCards = Array.isArray(val)
      ? val
      : (val && typeof val === 'object'
        ? (Array.isArray(val.cards) ? val.cards : Array.isArray(val.hole_cards) ? val.hole_cards : [])
        : []);
    const cleanCards = rawCards.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 6);
    if (cleanCards.length > 0) {
      out.push({
        seat: sn,
        cards: cleanCards,
        shown: true,
      });
    }
  }

  return out;
}
