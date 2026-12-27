/**
 * Shared Cross-Origin Player API Contracts (World Hub <-> Club Commander)
 *
 * Pure zero-dependency normalizers and validators shared between
 * `smarter-poker-commander` (API producer) and `Smarter-Poker-World-Hub`
 * (`/hub/commander/*` player consumers). Eliminates cross-repo payload,
 * status-enum, and React-child type drift.
 */

export const PLAYER_CARD_QR_PREFIX = 'CMDPLR1';
export {
  SUPPORTED_PLAYER_LOCALES,
  PLAYER_LOCALE_OPTIONS,
  normalizePlayerLocale,
  tPlayer,
  formatLocalizedWaitlistSms,
  getPlayerLocaleCatalog,
} from './playerLocaleCatalog.js';
// Shape only. Commander verifies authenticity and expiry. Keep legacy hex compatibility.
export const PLAYER_CARD_QR_RE = /^CMDPLR1\.[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\.\d+\.(?:[A-Za-z0-9_-]{24}|[0-9a-fA-F]{32,64})$/;

export function isSignedPlayerCardQr(token) {
  return typeof token === 'string' && PLAYER_CARD_QR_RE.test(token.trim());
}

export const SQUAD_STATUSES = Object.freeze([
  'forming',
  'submitted',
  'waiting',
  'called',
  'seated',
  'expired',
  'cancelled',
]);

/**
 * Normalize a waitlist group / squad record so both `group_status` and `status`,
 * `venue_name`, `is_leader`, and member `status` fields agree across repos.
 */
export function normalizeSquadRecord(raw, viewerUserId = null) {
  if (!raw || typeof raw !== 'object') return null;
  const groupStatus = String(raw.group_status || raw.status || 'forming').toLowerCase();
  const leaderId = raw.leader_id || raw.created_by || null;
  const members = Array.isArray(raw.members)
    ? raw.members.map((m) => ({
        ...m,
        player_id: m.player_id || m.user_id || null,
        status: String(m.status || m.member_status || 'joined').toLowerCase(),
        member_status: String(m.member_status || m.status || 'joined').toLowerCase(),
        display_name:
          m.display_name
          || m.player_name
          || m.profiles?.display_name
          || m.profiles?.full_name
          || 'Player',
        avatar_url: m.avatar_url || m.profiles?.avatar_url || null,
      }))
    : [];

  const venueName =
    raw.venue_name
    || raw.poker_venues?.name
    || raw.venue?.name
    || null;

  return {
    ...raw,
    status: groupStatus,
    group_status: groupStatus,
    name: raw.name || raw.group_name || `${raw.stakes || ''} ${(raw.game_type || 'NLH').toUpperCase()} Squad`.trim(),
    venue_name: venueName,
    invite_code: raw.invite_code || raw.join_code || null,
    is_leader: Boolean(
      raw.is_leader === true
      || (viewerUserId && leaderId && String(leaderId) === String(viewerUserId))
    ),
    member_count: Number.isFinite(Number(raw.member_count)) ? Number(raw.member_count) : members.length,
    members,
  };
}

/**
 * Normalize an in-seat service request `details` payload on both write and read.
 * Prevents `Objects are not valid as a React child` crashes when `details` is
 * stored as JSONB `{ note, table_id, table_number, seat_number }`.
 */
export function normalizeServiceRequestRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw.details;
  let detailText = '';
  let detailsObj = {};

  if (typeof d === 'string') {
    detailText = d.trim();
    detailsObj = detailText ? { note: detailText } : {};
  } else if (d && typeof d === 'object' && !Array.isArray(d)) {
    detailsObj = d;
    detailText = String(d.note ?? d.text ?? d.item ?? d.amount ?? '').trim();
  }

  const tableNumber = raw.table_number ?? detailsObj.table_number ?? null;
  const seatNumber = raw.seat_number ?? detailsObj.seat_number ?? null;

  return {
    ...raw,
    table_number: tableNumber,
    seat_number: seatNumber,
    detail_text: detailText,
    details_meta: detailsObj,
  };
}

/**
 * Build a JSONB `details` object for `commander_service_requests` preserving
 * both string notes (`"$100"`, `"Black coffee"`) and structured fields.
 */
export function buildServiceRequestDetailsJson({ details, table_id = null, table_number = null, seat_number = null } = {}) {
  const base = {};
  if (typeof details === 'string') {
    const trimmed = details.trim().slice(0, 500);
    if (trimmed) base.note = trimmed;
  } else if (details && typeof details === 'object' && !Array.isArray(details)) {
    Object.assign(base, details);
    if (typeof base.note === 'string') base.note = base.note.trim().slice(0, 500);
  }
  if (table_id != null) base.table_id = table_id;
  if (table_number != null) base.table_number = Number(table_number) || table_number;
  if (seat_number != null) base.seat_number = Number(seat_number) || seat_number;
  return base;
}

/**
 * Normalize a player notification row across `notification_type` / `type`
 * and `poker_venues.name` / `venue_name`.
 */
export function normalizePlayerNotificationRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type || raw.notification_type || 'general';
  const venueName = raw.venue_name || raw.poker_venues?.name || null;
  return {
    ...raw,
    type,
    notification_type: raw.notification_type || type,
    venue_name: venueName,
  };
}

/**
 * Validate and normalize a self-exclusion request supporting both temporary
 * (`duration_days > 0`) and permanent (`exclusion_type === 'permanent'`, `duration_days === null`).
 */
export function normalizeSelfExclusionRequest(body = {}) {
  const rawType = String(body.exclusion_type || '').toLowerCase().trim();
  const rawDays = body.duration_days;
  const isPermanent = rawType === 'permanent' || rawDays === null || rawDays === 'permanent';
  if (isPermanent) {
    return {
      ok: true,
      exclusion_type: 'permanent',
      duration_days: null,
      expires_at: null,
    };
  }
  const days = Number(rawDays);
  if (!Number.isFinite(days) || days < 1 || days > 36500) {
    return {
      ok: false,
      error: 'Duration Days Must Be Between 1 And 36500, Or Permanent Self-Exclusion Selected',
    };
  }
  const roundedDays = Math.round(days);
  return {
    ok: true,
    exclusion_type: rawType || 'temporary',
    duration_days: roundedDays,
    expires_at: new Date(Date.now() + roundedDays * 86400000).toISOString(),
  };
}

/**
 * Format an empirical waitlist seat-turnover ETA band (#6) for display on
 * World Hub, Lobby TVs, and Two-Way SMS without em-dashes (Rule 0).
 */
export function formatWaitlistEtaLabel(eta) {
  if (!eta || typeof eta !== 'object') return null;
  const low = Number(eta.min_minutes ?? eta.eta_low_minutes);
  const high = Number(eta.max_minutes ?? eta.eta_high_minutes);
  if (!Number.isFinite(low) || low < 0) return null;
  if (low <= 3 && (!Number.isFinite(high) || high <= 5)) {
    return '~2-5 min';
  }
  const safeLow = Math.max(1, Math.round(low));
  const safeHigh = Number.isFinite(high) && high > safeLow
    ? Math.round(high)
    : Math.round(safeLow * 1.35) + 3;
  return `~${safeLow}-${safeHigh} min`;
}

/**
 * Build Live-to-Online Smarter.Poker GTO & Leak-Drill Flywheel payload (#22)
 * for a completed live cash or tournament session.
 */
export function buildPostSessionFlywheelPayload(session = {}) {
  const sessionId = String(session.session_id || session.id || '').trim();
  const venueId = session.venue_id ?? null;
  const venueName = String(session.venue_name || 'Club Commander').trim();
  const gameType = String(session.game_type || 'NLH').toUpperCase().trim();
  const stakes = String(session.stakes || '1/3').trim();
  const durationMinutes = Math.max(0, Math.round(Number(session.duration_minutes || 0)));
  const clearedHandIds = Array.isArray(session.embargo_cleared_hand_ids)
    ? session.embargo_cleared_hand_ids.map((h) => String(h || '').trim()).filter(Boolean)
    : [];

  // Award 15 XP per played hour (minimum 10 XP for any verified session) + 5 XP per logged hand
  const loyaltyXpEarned = Math.max(
    durationMinutes > 0 ? 10 : 0,
    Math.round((durationMinutes / 60) * 15) + clearedHandIds.length * 5
  );

  const variantParam = gameType.includes('PLO') || gameType.includes('OMAHA') ? 'plo' : 'nlh';
  const handQuery = clearedHandIds.length > 0
    ? `&hand_id=${encodeURIComponent(clearedHandIds[0])}`
    : '';
  const sessionQuery = sessionId ? `&live_session=${encodeURIComponent(sessionId)}` : '';

  return {
    session_id: sessionId || null,
    venue_id: venueId,
    venue_name: venueName,
    game_type: gameType,
    stakes,
    duration_minutes: durationMinutes,
    embargo_cleared_hand_count: clearedHandIds.length,
    embargo_cleared_hand_ids: clearedHandIds,
    loyalty_xp_earned: loyaltyXpEarned,
    gto_analyzer_url: `/hub/commander/hand-history?variant=${variantParam}${handQuery}${sessionQuery}`,
    leak_drill_url: `/hub/training?source=commander_live&variant=${variantParam}&stakes=${encodeURIComponent(stakes)}${sessionQuery}`,
    club_arena_url: `/hub/club-arena?source=commander_live${venueId != null ? `&venue_id=${encodeURIComponent(String(venueId))}` : ''}`,
  };
}
