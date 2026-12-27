/**
 * Zero-Install 1920x1080 OBS / vMix RFID Stream Overlay Embargo Guard
 * Phase 3 Wave 2 - Item #14
 *
 * CRITICAL SECURITY INVARIANT:
 * If `nowMs - Date.parse(hand.recorded_at) < delayMinutes * 60000` (or if
 * `recorded_at` is missing/unparseable while `delayMinutes > 0`),
 * `hole_cards_embargoed` is `true` and ALL unshown hole cards are stripped and
 * replaced with `['??', '??']` server-side before leaving the API.
 */
import crypto from 'node:crypto';

export const MASKED_CARD = '??';
export const DEFAULT_OVERLAY_DELAY_MINUTES = 15;
export const MAX_OVERLAY_DELAY_MINUTES = 120;

const CARD_CODE_RE = /^(?:10|[2-9TJQKA])[cdhs]$/i;

/**
 * Derive a deterministic OBS Browser-Source read-only `overlay_key` from the
 * venue's stored `rfid_ingest_key_hash` so OBS never holds a write-capable key.
 */
export function deriveStreamOverlayKey(rfidIngestKeyHash, venueId) {
  const hashStr = typeof rfidIngestKeyHash === 'string' ? rfidIngestKeyHash.trim() : '';
  const vid = Number(venueId);
  if (!hashStr || !Number.isInteger(vid) || vid <= 0) return null;
  return crypto
    .createHmac('sha256', hashStr)
    .update(`commander-obs-overlay:v1:${vid}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

/**
 * Constant-time verification of an OBS `overlay_key`.
 */
export function verifyStreamOverlayKey({ rfidIngestKeyHash, venueId, candidateOverlayKey } = {}) {
  if (typeof candidateOverlayKey !== 'string' || candidateOverlayKey.trim().length !== 32) {
    return false;
  }
  const expected = deriveStreamOverlayKey(rfidIngestKeyHash, venueId);
  if (!expected || expected.length !== 32) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const candidateBuf = Buffer.from(candidateOverlayKey.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length !== candidateBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

function normalizeSeatList(rawHand) {
  if (!rawHand || typeof rawHand !== 'object') return [];
  if (Array.isArray(rawHand.seats)) return rawHand.seats;
  if (Array.isArray(rawHand.players)) return rawHand.players;
  const pc = rawHand.player_cards;
  if (Array.isArray(pc)) return pc;
  if (pc && typeof pc === 'object' && Array.isArray(pc.seats)) return pc.seats;
  return [];
}

function extractRawHoleCards(seat) {
  if (!seat || typeof seat !== 'object') return [];
  const raw = seat.hole_cards ?? seat.cards ?? [];
  if (Array.isArray(raw)) {
    return raw.map((c) => String(c || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim().split(/[\s,]+/).filter(Boolean);
  }
  return [];
}

function maskPublicPlayerDisplayName(rawName, seatNumber) {
  const clean = String(rawName || '').trim();
  if (!clean) return `Seat ${seatNumber}`;
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 18);
  return `${parts[0].slice(0, 14)} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

/**
 * Build a delay-safe 1920x1080 OBS/vMix overlay state payload.
 */
export function buildDelaySafeOverlayState({
  hand = null,
  table = {},
  clock = null,
  delayMinutes = DEFAULT_OVERLAY_DELAY_MINUTES,
  nowMs = Date.now(),
} = {}) {
  const parsedDelay = Number(delayMinutes);
  const effectiveDelayMinutes = Number.isFinite(parsedDelay) && parsedDelay >= 0
    ? Math.min(MAX_OVERLAY_DELAY_MINUTES, parsedDelay)
    : DEFAULT_OVERLAY_DELAY_MINUTES;
  const delayWindowMs = effectiveDelayMinutes * 60_000;
  const evalNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

  if (!hand || typeof hand !== 'object') {
    return {
      has_active_hand: false,
      hole_cards_embargoed: effectiveDelayMinutes > 0,
      delay_minutes: effectiveDelayMinutes,
      embargo_remaining_seconds: 0,
      table: {
        id: table?.id || null,
        table_number: table?.table_number ?? null,
        game_type: table?.game_type || 'NLH',
        stakes: table?.stakes || '',
        max_seats: Number(table?.max_seats) || 9,
      },
      clock: clock || null,
      hand: null,
      seats: [],
    };
  }

  const recordedIso =
    hand.recorded_at
    || hand.player_cards?.ingested_at
    || hand.created_at
    || null;
  const recordedMs = recordedIso ? Date.parse(String(recordedIso)) : NaN;
  const elapsedMs = Number.isFinite(recordedMs) ? (evalNowMs - recordedMs) : -1;

  // Fail-closed embargo check: mask whenever delayWindowMs > 0 and elapsedMs < delayWindowMs
  const holeCardsEmbargoed = delayWindowMs > 0 && (!Number.isFinite(recordedMs) || elapsedMs < delayWindowMs);
  const embargoRemainingMs = holeCardsEmbargoed && Number.isFinite(recordedMs)
    ? Math.max(0, delayWindowMs - Math.max(0, elapsedMs))
    : 0;

  const rawSeats = normalizeSeatList(hand);
  const safeSeats = rawSeats.slice(0, 10).map((seat, idx) => {
    const seatNumber = Number(seat?.seat_number ?? seat?.seat) || (idx + 1);
    const rawCards = extractRawHoleCards(seat);
    const cardCount = rawCards.length > 0 ? Math.min(6, Math.max(2, rawCards.length)) : 2;
    const isExplicitlyShownPublic = seat?.shown_face_up_public === true;

    let safeCards;
    if (holeCardsEmbargoed && !isExplicitlyShownPublic) {
      safeCards = Array.from({ length: cardCount }, () => MASKED_CARD);
    } else {
      safeCards = rawCards
        .filter((c) => CARD_CODE_RE.test(c) || c === MASKED_CARD)
        .slice(0, 6);
    }

    return {
      seat_number: seatNumber,
      player_alias: maskPublicPlayerDisplayName(seat?.player_name ?? seat?.name, seatNumber),
      stack_amount: Math.max(0, Number(seat?.stack ?? seat?.chips ?? 0) || 0),
      bet_amount: Math.max(0, Number(seat?.bet ?? seat?.current_bet ?? 0) || 0),
      status: String(seat?.status || (seat?.folded ? 'folded' : 'active')),
      is_dealer_button: Boolean(seat?.is_button || seat?.is_dealer),
      equity_pct: holeCardsEmbargoed ? null : (Number.isFinite(Number(seat?.equity_pct)) ? Number(seat.equity_pct) : null),
      hole_cards: safeCards,
      cards_masked: holeCardsEmbargoed && !isExplicitlyShownPublic,
    };
  });

  // During embargo, board cards from an un-aired delayed hand are also withheld unless hand is past delay
  const rawBoard = Array.isArray(hand.board) ? hand.board : [];
  const safeBoard = holeCardsEmbargoed
    ? []
    : rawBoard.map((c) => String(c || '').trim()).filter((c) => CARD_CODE_RE.test(c)).slice(0, 5);

  return {
    has_active_hand: true,
    hole_cards_embargoed: holeCardsEmbargoed,
    delay_minutes: effectiveDelayMinutes,
    embargo_remaining_seconds: Math.ceil(embargoRemainingMs / 1000),
    table: {
      id: table?.id || hand.table_id || null,
      table_number: table?.table_number ?? null,
      game_type: table?.game_type || 'NLH',
      stakes: table?.stakes || '',
      max_seats: Number(table?.max_seats) || 9,
    },
    clock: clock || null,
    hand: {
      id: hand.id || null,
      hand_number: hand.hand_number ?? null,
      pot_size: holeCardsEmbargoed ? 0 : Math.max(0, Number(hand.pot_size) || 0),
      board: safeBoard,
      recorded_at: recordedIso,
    },
    seats: safeSeats,
  };
}
