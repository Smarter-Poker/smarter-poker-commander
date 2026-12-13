/**
 * Player Self-Exclusion & Responsible Gaming Guardrail
 *
 * Server-side guardrail backed strictly by REAL installed Commander tables & columns:
 *  1. `commander_self_exclusions` (`id, player_id, venue_id, exclusion_type, exclusion_status,
 *     scope, reason, duration_days, expires_at, lifted_at, lifted_by, created_at`)
 *  2. `commander_members` (`id, venue_id, first_name, last_name, phone, email,
 *     membership_status, membership_active, notes`)
 *
 * Member-level exclusions are encoded via `membership_status` (`self_excluded` / `banned` / `suspended`)
 * and/or a structured `[SELF_EXCLUSION:type=<type>;until=<ISO|permanent>]` tag inside `notes`.
 */

import { readAllPages } from './pagedRead';

const EXCLUDED_MEMBER_STATUSES = new Set(['self_excluded', 'banned', 'suspended']);
const NOTE_EXCLUSION_RE = /\[SELF_EXCLUSION:([^\]]+)\]/i;

export function buildSelfExclusionNoteTag({ exclusionType = 'cooling_off', expiresAt = null } = {}) {
  const safeType = String(exclusionType || 'cooling_off').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
  const safeUntil = expiresAt ? String(expiresAt).trim() : 'permanent';
  return `[SELF_EXCLUSION:type=${safeType};until=${safeUntil}]`;
}

export function stripSelfExclusionNoteTag(notes) {
  return String(notes || '').replace(NOTE_EXCLUSION_RE, '').replace(/\s+/g, ' ').trim();
}

export function parseSelfExclusionNoteTag(notes) {
  const match = String(notes || '').match(NOTE_EXCLUSION_RE);
  if (!match) return null;
  const parts = {};
  for (const seg of match[1].split(';')) {
    const idx = seg.indexOf('=');
    if (idx === -1) continue;
    const k = seg.slice(0, idx).trim().toLowerCase();
    const v = seg.slice(idx + 1).trim();
    if (k) parts[k] = v;
  }
  const expiresAt = parts.until && parts.until !== 'permanent' ? parts.until : null;
  return {
    exclusion_type: parts.type || 'self_exclusion',
    expires_at: expiresAt,
  };
}

/**
 * Does an exclusion row apply in this room? A network-wide row applies in
 * every room. A venue-scoped row applies only in the room it names: a
 * venue-scoped row with no room belongs to no room (it used to be shown and
 * enforced in every room, QA 2026-12-07). With no room to check against the
 * row is treated as applying, so callers that pass no venue stay fail-closed.
 */
export function exclusionAppliesToVenue(row, venueId) {
  if (!row) return false;
  if (String(row.scope || '').toLowerCase() === 'network') return true;
  if (venueId === null || venueId === undefined || venueId === '') return true;
  if (row.venue_id === null || row.venue_id === undefined) return false;
  return String(row.venue_id) === String(venueId);
}

/**
 * Pure evaluator for a `commander_members` row and/or `commander_self_exclusions` row.
 */
export function evaluateMemberExclusionRecord({ member = null, exclusionRow = null, nowMs = Date.now() } = {}) {
  if (exclusionRow && !exclusionRow.lifted_at) {
    const status = String(exclusionRow.exclusion_status || 'active').toLowerCase();
    if (status !== 'lifted' && status !== 'expired' && status !== 'cancelled') {
      const expMs = exclusionRow.expires_at ? new Date(exclusionRow.expires_at).getTime() : null;
      if (!expMs || Number.isNaN(expMs) || expMs > nowMs) {
        return {
          excluded: true,
          source: 'commander_self_exclusions',
          exclusion_id: exclusionRow.id || null,
          exclusion_type: exclusionRow.exclusion_type || 'self_exclusion',
          scope: exclusionRow.scope || 'venue',
          expires_at: exclusionRow.expires_at || null,
          reason: exclusionRow.reason || 'Active Self-Exclusion On File',
        };
      }
    }
  }

  if (member && typeof member === 'object') {
    const parsedTag = parseSelfExclusionNoteTag(member.notes);
    if (parsedTag) {
      const expMs = parsedTag.expires_at ? new Date(parsedTag.expires_at).getTime() : null;
      if (!expMs || Number.isNaN(expMs) || expMs > nowMs) {
        return {
          excluded: true,
          source: 'commander_members_note',
          member_id: member.id || null,
          exclusion_type: parsedTag.exclusion_type,
          scope: 'venue',
          expires_at: parsedTag.expires_at,
          reason: 'Active Responsible Gaming Cooling-Off Or Self-Exclusion',
        };
      }
    }

    const memberStatus = String(member.membership_status || '').trim().toLowerCase();
    if (EXCLUDED_MEMBER_STATUSES.has(memberStatus)) {
      return {
        excluded: true,
        source: 'commander_members_status',
        member_id: member.id || null,
        exclusion_type: memberStatus,
        scope: 'venue',
        expires_at: null,
        reason: `Member Status Is ${memberStatus.replace(/_/g, ' ')}`,
      };
    }
  }

  return {
    excluded: false,
    source: null,
    exclusion_type: null,
    expires_at: null,
    reason: null,
  };
}

/**
 * Checks whether a player/member is actively self-excluded or in cooling-off.
 * Safe against partial identifiers (playerId, memberId, playerPhone, playerEmail).
 *
 * `excluded: true` is a refusal. `unavailable: true` means a lookup failed and
 * the answer is not known: callers must refuse that too (503), never pass.
 */
export const EXCLUSION_CHECK_UNAVAILABLE_MESSAGE = 'Could Not Verify Responsible Gaming Status, Please Try Again';

export async function checkPlayerSelfExclusion(
  supabase,
  { venueId = null, playerId = null, memberId = null, playerPhone = null, playerEmail = null } = {}
) {
  if (!supabase || (!playerId && !memberId && !playerPhone && !playerEmail)) {
    return { excluded: false, source: null, exclusion_type: null, expires_at: null, reason: null };
  }

  const nowMs = Date.now();
  // 2026-12-10 (lane CMD-C). A lookup that fails used to be logged and then
  // read as "not excluded", so an unreadable exclusion record let an excluded
  // or banned player through. The verdict now says so: `unavailable: true`
  // means the check could not be completed, and every caller refuses on it.
  let unavailable = false;

  try {
    // 1. Check `commander_self_exclusions` by playerId (venue or network scope)
    if (playerId) {
      let exQuery = supabase
        .from('commander_self_exclusions')
        .select('id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
        .eq('player_id', playerId)
        .is('lifted_at', null)
        .limit(10);

      const { data: exRows, error: exErr } = await exQuery;
      if (exErr) {
        console.warn('[selfExclusionGuard] Self-exclusions lookup warning:', exErr.message || exErr);
        unavailable = true;
      } else if (Array.isArray(exRows)) {
        for (const row of exRows) {
          if (!exclusionAppliesToVenue(row, venueId)) continue;
          const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
          if (verdict.excluded) return verdict;
        }
      }
    }

    // 2. Check `commander_members` by memberId, normalized phone, AND case-insensitive email within venue
    //    (all provided identifiers are checked so supplying a phone never masks an excluded email, and
    //    punctuation variants like "(555) 123-4567" vs "555-123-4567" still match).
    if (venueId && (memberId || playerPhone || playerEmail)) {
      const memberLookups = [];
      const selectCols = 'id, venue_id, first_name, last_name, phone, email, membership_status, membership_active, notes';

      if (memberId) {
        memberLookups.push(
          supabase
            .from('commander_members')
            .select(selectCols)
            .eq('venue_id', venueId)
            .eq('id', memberId)
            .limit(5)
        );
      }

      const trimmedPhone = playerPhone ? String(playerPhone).trim() : '';
      if (trimmedPhone) {
        const digits = trimmedPhone.replace(/\D/g, '');
        const coreDigits = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
        const basePhoneQuery = supabase
          .from('commander_members')
          .select(selectCols)
          .eq('venue_id', venueId)
          .limit(5);
        if (coreDigits.length >= 7 && typeof basePhoneQuery.filter === 'function') {
          const nonDigit = '[^0-9]*';
          const phonePattern = `^${nonDigit}(?:1${nonDigit})?${Array.from(coreDigits).join(nonDigit)}${nonDigit}$`;
          memberLookups.push(basePhoneQuery.filter('phone', 'imatch', phonePattern));
        } else {
          memberLookups.push(basePhoneQuery.eq('phone', trimmedPhone));
        }
      }

      const trimmedEmail = playerEmail ? String(playerEmail).trim() : '';
      if (trimmedEmail) {
        const baseEmailQuery = supabase
          .from('commander_members')
          .select(selectCols)
          .eq('venue_id', venueId)
          .limit(5);
        if (typeof baseEmailQuery.ilike === 'function') {
          const escapedEmail = trimmedEmail.replace(/[\\%_]/g, '\\$&');
          memberLookups.push(baseEmailQuery.ilike('email', escapedEmail));
        } else {
          memberLookups.push(baseEmailQuery.eq('email', trimmedEmail));
        }
      }

      for (const lookup of memberLookups) {
        const { data: memberRows, error: memberErr } = await lookup;
        if (memberErr) {
          console.warn('[selfExclusionGuard] Member lookup warning:', memberErr.message || memberErr);
          unavailable = true;
        } else if (Array.isArray(memberRows)) {
          for (const member of memberRows) {
            const verdict = evaluateMemberExclusionRecord({ member, nowMs });
            if (verdict.excluded) return verdict;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[selfExclusionGuard] Guard evaluation warning:', err?.message || err);
    unavailable = true;
  }

  return { excluded: false, unavailable, source: null, exclusion_type: null, expires_at: null, reason: null };
}

/**
 * Queries active excluded player/member IDs for a venue (plus network-scoped exclusions)
 * so promotional broadcasts/blasts/win-back campaigns exclude self-excluded players automatically.
 *
 * 2026-12-12 (R6-2): Filters in SQL to this venue or network scope, paginates
 * via `readAllPages` (never truncated at 500), and FAILS CLOSED (throws) on
 * database errors so callers never silently treat an outage as "nobody excluded".
 */
export async function getExcludedPlayerIdsForVenue(supabase, venueId) {
  if (!supabase || venueId === null || venueId === undefined || venueId === '') return [];
  const safeVenueId = String(venueId).trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeVenueId) return [];

  const nowMs = Date.now();
  const { rows } = await readAllPages(
    () => supabase
      .from('commander_self_exclusions')
      .select('id, player_id, member_id, venue_id, exclusion_status, scope, expires_at, lifted_at')
      .is('lifted_at', null)
      .or(`venue_id.eq.${safeVenueId},scope.eq.network`),
    { maxRows: 50000 }
  );

  const excludedIds = new Set();
  for (const row of rows || []) {
    if (!row) continue;
    if (!exclusionAppliesToVenue(row, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
    if (!verdict.excluded) continue;
    if (row.player_id) excludedIds.add(String(row.player_id));
    if (row.member_id) excludedIds.add(String(row.member_id));
  }
  return Array.from(excludedIds);
}

export function filterExcludedPlayerIds(playerIds = [], excludedPlayerIds = []) {
  const excludedSet = new Set((excludedPlayerIds || []).map((id) => String(id)));
  const allowed = [];
  const excluded = [];
  for (const id of playerIds || []) {
    const key = String(id);
    if (excludedSet.has(key)) excluded.push(id);
    else allowed.push(id);
  }
  return { allowedPlayerIds: allowed, excludedPlayerIds: excluded };
}

export default {
  buildSelfExclusionNoteTag,
  stripSelfExclusionNoteTag,
  parseSelfExclusionNoteTag,
  exclusionAppliesToVenue,
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  getExcludedPlayerIdsForVenue,
  filterExcludedPlayerIds,
};
