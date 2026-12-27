/**
 * Commercial VIP & Streamed Feature-Table Curated Lineup Builder
 * Phase 3 Wave 2 - Item #15
 *
 * Manages 6-to-9 curated main seats + ordered standby alternates, HMAC-signed
 * player RSVP tokens, minimum buy-in & hours commitment validation, automatic
 * standby promotion when a main seat declines/no-shows, and public FIFO
 * waitlist seat-lock protection (`bypass_public_fifo_waitlist: true`).
 */
import crypto from 'node:crypto';

export const MIN_FEATURE_MAIN_SEATS = 6;
export const MAX_FEATURE_MAIN_SEATS = 9;
export const DEFAULT_FEATURE_MAIN_SEATS = 8;
export const VALID_LINEUP_STATUSES = Object.freeze(['curating', 'locked', 'live', 'completed', 'cancelled']);
export const VALID_RSVP_STATUSES = Object.freeze(['invited', 'confirmed', 'declined', 'no_show', 'seated']);

export function clampFeatureMainSeats(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_FEATURE_MAIN_SEATS;
  return Math.min(MAX_FEATURE_MAIN_SEATS, Math.max(MIN_FEATURE_MAIN_SEATS, Math.trunc(n)));
}

/**
 * Validate a player's buy-in & time commitment against the feature table rules.
 */
export function validateLineupPlayerCommitment({
  committedBuyinCents = 0,
  committedHours = 0,
  minBuyinCents = 0,
  minHoursCommitment = 4,
} = {}) {
  const minBuyin = Math.max(0, Math.round(Number(minBuyinCents) || 0));
  const minHours = Math.max(0, Number(minHoursCommitment) || 0);
  const offeredBuyin = Math.max(0, Math.round(Number(committedBuyinCents) || 0));
  const offeredHours = Math.max(0, Number(committedHours) || 0);

  if (offeredBuyin < minBuyin) {
    return {
      valid: false,
      code: 'BUYIN_BELOW_FEATURE_MINIMUM',
      reason: `Committed Buy-In Must Be At Least $${(minBuyin / 100).toFixed(2)}`,
    };
  }
  if (offeredHours < minHours) {
    return {
      valid: false,
      code: 'HOURS_BELOW_FEATURE_MINIMUM',
      reason: `Committed Session Length Must Be At Least ${minHours} Hours`,
    };
  }
  return {
    valid: true,
    code: 'COMMITMENT_ACCEPTED',
    committed_buyin_cents: offeredBuyin,
    committed_hours: offeredHours,
  };
}

/**
 * Mint an HMAC-SHA256 player RSVP token for a curated feature-table invite.
 */
export function mintFeatureLineupRsvpToken({
  lineupId,
  seatEntryId,
  venueId,
  expiresAtMs = Date.now() + 48 * 3600 * 1000,
  secret,
} = {}) {
  const signingKey = String(secret || process.env.COMMANDER_STAFF_SESSION_SECRET || '').trim();
  if (!signingKey || !lineupId || !seatEntryId || !venueId) {
    throw new Error('mintFeatureLineupRsvpToken Requires secret, lineupId, seatEntryId, And venueId');
  }
  const exp = Math.trunc(Number(expiresAtMs));
  const payload = `${venueId}:${lineupId}:${seatEntryId}:${exp}`;
  const sig = crypto
    .createHmac('sha256', signingKey)
    .update(`commander-feature-rsvp:v1:${payload}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `FRSVP1.${exp}.${sig}`;
}

/**
 * Verify an HMAC-SHA256 player RSVP token in constant time.
 */
export function verifyFeatureLineupRsvpToken({
  token,
  lineupId,
  seatEntryId,
  venueId,
  nowMs = Date.now(),
  secret,
} = {}) {
  const signingKey = String(secret || process.env.COMMANDER_STAFF_SESSION_SECRET || '').trim();
  if (!signingKey || typeof token !== 'string' || !token.startsWith('FRSVP1.')) {
    return { valid: false, reason: 'MALFORMED_TOKEN' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'MALFORMED_TOKEN' };
  const exp = Number(parts[1]);
  const sigCandidate = parts[2];
  if (!Number.isInteger(exp) || !/^[0-9a-f]{32}$/i.test(sigCandidate)) {
    return { valid: false, reason: 'MALFORMED_TOKEN' };
  }
  if (exp <= Number(nowMs)) {
    return { valid: false, reason: 'TOKEN_EXPIRED' };
  }

  const expectedToken = mintFeatureLineupRsvpToken({
    lineupId,
    seatEntryId,
    venueId,
    expiresAtMs: exp,
    secret: signingKey,
  });
  const expectedSig = expectedToken.split('.')[2];
  const a = Buffer.from(expectedSig, 'utf8');
  const b = Buffer.from(sigCandidate.toLowerCase(), 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }
  return { valid: true, expires_at_ms: exp };
}

/**
 * Normalize a lineup roster into 6-to-9 main seats + ordered standby alternates.
 */
export function normalizeFeatureLineupRoster(rawRoster = [], { maxMainSeats = DEFAULT_FEATURE_MAIN_SEATS } = {}) {
  const cap = clampFeatureMainSeats(maxMainSeats);
  const items = (Array.isArray(rawRoster) ? rawRoster : [])
    .filter((r) => r && typeof r === 'object' && String(r.player_name || '').trim())
    .map((r, idx) => ({
      seat_entry_id: String(r.seat_entry_id || r.id || `slot-${idx + 1}`),
      member_id: r.member_id || null,
      player_id: r.player_id || null,
      player_name: String(r.player_name).trim().slice(0, 120),
      vpip_tag: r.vpip_tag ? String(r.vpip_tag).trim().slice(0, 40) : null,
      role: r.role === 'alternate' ? 'alternate' : 'main',
      seat_number: Number.isInteger(Number(r.seat_number)) && Number(r.seat_number) > 0 ? Number(r.seat_number) : null,
      alternate_order: Number.isInteger(Number(r.alternate_order)) ? Number(r.alternate_order) : (idx + 1),
      rsvp_status: VALID_RSVP_STATUSES.includes(String(r.rsvp_status || '').toLowerCase())
        ? String(r.rsvp_status).toLowerCase()
        : 'invited',
      committed_buyin_cents: Math.max(0, Math.round(Number(r.committed_buyin_cents) || 0)),
      committed_hours: Math.max(0, Number(r.committed_hours) || 0),
    }));

  const activeMains = [];
  const alternates = [];
  const inactive = [];

  for (const entry of items) {
    if (entry.rsvp_status === 'declined' || entry.rsvp_status === 'no_show') {
      inactive.push({ ...entry, seat_number: null });
      continue;
    }
    if (entry.role === 'main' && activeMains.length < cap) {
      activeMains.push(entry);
    } else {
      alternates.push({ ...entry, role: 'alternate', seat_number: null });
    }
  }

  // Assign deterministic unique main seat numbers 1..cap
  const takenSeats = new Set();
  for (const m of activeMains) {
    if (m.seat_number && m.seat_number <= cap && !takenSeats.has(m.seat_number)) {
      takenSeats.add(m.seat_number);
    } else {
      m.seat_number = null;
    }
  }
  let nextSeat = 1;
  for (const m of activeMains) {
    if (!m.seat_number) {
      while (takenSeats.has(nextSeat) && nextSeat <= cap) nextSeat += 1;
      m.seat_number = nextSeat;
      takenSeats.add(nextSeat);
    }
  }

  activeMains.sort((a, b) => a.seat_number - b.seat_number);
  alternates.sort((a, b) => a.alternate_order - b.alternate_order);
  alternates.forEach((alt, i) => {
    alt.alternate_order = i + 1;
  });

  return [...activeMains, ...alternates, ...inactive];
}

/**
 * Update a seat's RSVP status and automatically promote the top standby alternate
 * whenever a main-lineup player declines or no-shows.
 */
export function applyFeatureLineupRsvpUpdate({
  roster = [],
  seatEntryId,
  nextStatus,
  maxMainSeats = DEFAULT_FEATURE_MAIN_SEATS,
} = {}) {
  const statusNorm = String(nextStatus || '').trim().toLowerCase();
  if (!VALID_RSVP_STATUSES.includes(statusNorm)) {
    throw new Error(`Invalid RSVP Status: ${nextStatus}`);
  }

  const cap = clampFeatureMainSeats(maxMainSeats);
  const current = normalizeFeatureLineupRoster(roster, { maxMainSeats: cap });
  const target = current.find((r) => r.seat_entry_id === String(seatEntryId));
  if (!target) {
    return { updated: false, promoted_alternate: null, roster: current };
  }

  const vacatedMainSeat =
    target.role === 'main' && (statusNorm === 'declined' || statusNorm === 'no_show')
      ? target.seat_number
      : null;

  target.rsvp_status = statusNorm;
  if (vacatedMainSeat !== null) {
    target.seat_number = null;
  }

  let promotedAlternate = null;
  if (vacatedMainSeat !== null) {
    // Prefer a 'confirmed' alternate first, then the highest-ordered 'invited' alternate
    const candidate =
      current.find((r) => r.role === 'alternate' && r.rsvp_status === 'confirmed')
      || current.find((r) => r.role === 'alternate' && r.rsvp_status === 'invited')
      || null;
    if (candidate) {
      candidate.role = 'main';
      candidate.seat_number = vacatedMainSeat;
      promotedAlternate = {
        seat_entry_id: candidate.seat_entry_id,
        player_name: candidate.player_name,
        assigned_seat_number: vacatedMainSeat,
      };
    }
  }

  const normalized = normalizeFeatureLineupRoster(current, { maxMainSeats: cap });
  return {
    updated: true,
    promoted_alternate: promotedAlternate,
    roster: normalized,
  };
}

/**
 * Compute seat-lock guard metadata for floor/waitlist desk enforcement.
 */
export function buildFeatureTableSeatLockState(lineup = {}, { maxMainSeats = DEFAULT_FEATURE_MAIN_SEATS } = {}) {
  const cap = clampFeatureMainSeats(maxMainSeats);
  const status = String(lineup?.status || 'curating').toLowerCase();
  const activeLock = ['curating', 'locked', 'live'].includes(status);
  const roster = normalizeFeatureLineupRoster(lineup?.roster || [], { maxMainSeats: cap });
  const mainSeats = roster.filter((r) => r.role === 'main' && !['declined', 'no_show'].includes(r.rsvp_status));
  const alternates = roster.filter((r) => r.role === 'alternate' && !['declined', 'no_show'].includes(r.rsvp_status));

  return {
    lineup_id: lineup?.id || null,
    table_number: lineup?.table_number ?? null,
    status,
    bypass_public_fifo_waitlist: true,
    public_waitlist_seat_locked: activeLock,
    max_main_seats: cap,
    filled_main_seats: mainSeats.length,
    open_curated_seats: Math.max(0, cap - mainSeats.length),
    standby_alternate_count: alternates.length,
    main_seats: mainSeats,
    standby_alternates: alternates,
  };
}
