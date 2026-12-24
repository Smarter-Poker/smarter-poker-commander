/** Who is being registered, for which event, and under which retry key. No React, no network. */
import { REGISTRATION_STATUSES, registrationRefusal } from '../../../lib/commander/registrationWindow';

/** A paused event stays on the list while late registration is open; one bagged for the night long after it does not. */
export const takesEntries = (t) => (t?.status === 'paused' ? !registrationRefusal(t) : REGISTRATION_STATUSES.includes(String(t?.status || '').toLowerCase()));
// Ask the API for open tournaments only. Unfiltered, it returns the venue's 50
// OLDEST tournaments, so a room with a long history never saw today's event.
export const OPEN_REG_QUERY = 'status=scheduled,registration,running,paused&limit=500';
export const STATUS_RANK = { running: 0, paused: 0, registration: 1, registering: 1, scheduled: 2 };

/** Events taking entries now come first; scheduled ones follow, nearest start first. */
export function sortOpenTournaments(list, now = Date.now()) {
  const startGap = (t) => {
    const ts = Date.parse(t?.scheduled_start || '');
    return Number.isFinite(ts) ? Math.abs(ts - now) : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort((a, b) => {
    const rank = (STATUS_RANK[String(a.status || '').toLowerCase()] ?? 3) - (STATUS_RANK[String(b.status || '').toLowerCase()] ?? 3);
    return rank !== 0 ? rank : startGap(a) - startGap(b);
  });
}

export const WALK_UP_NAME_MIN_CHARS = 2;
export const NAME_SEARCH_DEBOUNCE_MS = 300;
export const NAME_SEARCH_MIN_CHARS = 2;
export const NAME_SEARCH_LIMIT = 8;

/**
 * Why a search result cannot be picked, or '' when it can. The scan endpoint
 * refuses these members with a 403; the name search must not be a way round it.
 */
export function memberSearchRefusal(member) {
  if (!member) return '';
  const status = String(member.membership_status || '').toLowerCase();
  if (member.is_banned || status === 'banned') return 'Banned';
  if (member.is_excluded || member.self_excluded || member.is_self_excluded) return 'Self-Excluded';
  if (member.is_suspended || status === 'suspended') return 'Suspended';
  return '';
}

/** A v4 UUID for one registration attempt (the retry key the register route de-duplicates on). */
export function newRegistrationKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Which attempt a registration belongs to: the tournament, who is entering
 * (member id, or the walk-up's name) and whether it is a re-entry. Payment
 * method is deliberately not part of it: changing the tender and pressing
 * again after a timeout is still the same entry.
 */
export function registrationEntrant({ memberId, userId, walkUpName } = {}) {
  return memberId
    ? `member:${memberId}`
    : userId
      ? `user:${userId}`
      : `walkup:${String(walkUpName || '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

export function registrationAttemptSignature({ tournamentId, memberId, userId, walkUpName, reentryOf } = {}) {
  const who = registrationEntrant({ memberId, userId, walkUpName });
  return [String(tournamentId || ''), who, reentryOf ? `reentry:${reentryOf}` : 'entry'].join('|');
}

/**
 * Who is entering, as the register request and the attempt signature see it:
 * a member (card, QR or name search, never a waitlist-only wl- id as member_id)
 * or a walk-up typed into this dialog.
 */
export function entrantFor(selectedPlayer, entrantName) {
  const isWalkUp = !selectedPlayer;
  const rawMemberId = isWalkUp ? null : (selectedPlayer.member_id || selectedPlayer.id || null);
  const memberId = rawMemberId && !String(rawMemberId).startsWith('wl-') ? rawMemberId : null;
  const linkedUserId =
    !isWalkUp && selectedPlayer.user_id && String(selectedPlayer.user_id) !== String(memberId || '')
      ? selectedPlayer.user_id
      : null;
  return { isWalkUp, rawMemberId, memberId, linkedUserId, walkUpName: entrantName || '' };
}

export function makeIdemKey(prefix, id) {
  return `${prefix}_${id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function initialsFor(name) {
  const parts = String(name || 'M').trim().split(/\s+/);
  return `${parts[0]?.charAt(0) || ''}${parts[1]?.charAt(0) || ''}`.toUpperCase() || 'M';
}
