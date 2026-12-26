/**
 * Shared Cross-Origin Player API Contracts (World Hub <-> Club Commander)
 *
 * Pure zero-dependency normalizers and validators shared between
 * `smarter-poker-commander` (API producer) and `Smarter-Poker-World-Hub`
 * (`/hub/commander/*` player consumers). Eliminates cross-repo payload,
 * status-enum, and React-child type drift.
 */

export const PLAYER_CARD_QR_PREFIX = 'CMDPLR1';
export const PLAYER_CARD_QR_RE = /^CMDPLR1\.[0-9a-fA-F-]{36}\.\d+\.[0-9a-fA-F]{32,64}$/;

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
