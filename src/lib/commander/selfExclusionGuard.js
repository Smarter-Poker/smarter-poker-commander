// @ts-check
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

const EXCLUDED_MEMBER_STATUSES = new Set(['self_excluded', 'excluded', 'banned', 'suspended']);
const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);
const NOTE_EXCLUSION_RE = /\[SELF_EXCLUSION:([^\]]+)\]/i;

const MEMBER_SELECT_WITH_USER =
  'id, user_id, venue_id, first_name, last_name, phone, email, membership_status, membership_active, notes';
const MEMBER_SELECT_LEGACY =
  'id, venue_id, first_name, last_name, phone, email, membership_status, membership_active, notes';
const EXCLUSION_SELECT_WITH_MEMBER =
  'id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';
const EXCLUSION_SELECT_LEGACY =
  'id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeLikeExact(value) {
  return String(value ?? '').replace(/[%_\\]/g, (c) => '\\' + c);
}

/**
 * @param {unknown} rawPhone
 * @returns {Array<string>}
 */
export function buildPhoneLookupVariants(rawPhone) {
  const trimmed = String(rawPhone ?? '').trim();
  if (!trimmed) return [];
  const variants = new Set([trimmed]);
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 7) {
    variants.add(digits);
    variants.add(`+${digits}`);
  }
  /** @param {string} ten */
  const addTenDigitVariants = (ten) => {
    const a = ten.slice(0, 3);
    const b = ten.slice(3, 6);
    const c = ten.slice(6, 10);
    variants.add(ten);
    variants.add(`1${ten}`);
    variants.add(`+1${ten}`);
    variants.add(`${a}-${b}-${c}`);
    variants.add(`(${a}) ${b}-${c}`);
    variants.add(`(${a})${b}-${c}`);
    variants.add(`${a}.${b}.${c}`);
    variants.add(`${a} ${b} ${c}`);
    variants.add(`+1 ${a}-${b}-${c}`);
    variants.add(`+1 (${a}) ${b}-${c}`);
    variants.add(`1-${a}-${b}-${c}`);
  };
  if (digits.length === 10) {
    addTenDigitVariants(digits);
  } else if (digits.length === 11 && digits.startsWith('1')) {
    addTenDigitVariants(digits.slice(1));
  }
  return Array.from(variants);
}

/**
 * @param {{ exclusionType?: string | null, expiresAt?: string | null }} [options]
 * @returns {string}
 */
export function buildSelfExclusionNoteTag({ exclusionType = 'cooling_off', expiresAt = null } = {}) {
  const safeType = String(exclusionType || 'cooling_off').replace(/[^a-z0-9_-]/gi, '_').toLowerCase();
  const safeUntil = expiresAt ? String(expiresAt).trim() : 'permanent';
  return `[SELF_EXCLUSION:type=${safeType};until=${safeUntil}]`;
}

/**
 * @param {unknown} notes
 * @returns {string}
 */
export function stripSelfExclusionNoteTag(notes) {
  return String(notes || '').replace(NOTE_EXCLUSION_RE, '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {unknown} notes
 * @returns {{ exclusion_type: string, expires_at: string | null } | null}
 */
export function parseSelfExclusionNoteTag(notes) {
  const match = String(notes || '').match(NOTE_EXCLUSION_RE);
  if (!match) return null;
  /** @type {Record<string, string>} */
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
/**
 * @param {Record<string, any> | null | undefined} row
 * @param {number | string | null | undefined} venueId
 * @returns {boolean}
 */
export function exclusionAppliesToVenue(row, venueId) {
  if (!row) return false;
  if (GLOBAL_EXCLUSION_SCOPES.has(String(row.scope || '').trim().toLowerCase())) return true;
  if (venueId === null || venueId === undefined || venueId === '') return true;
  if (row.venue_id === null || row.venue_id === undefined) return false;
  return String(row.venue_id) === String(venueId);
}

/**
 * Pure evaluator for `[SELF_EXCLUSION:...]` note tags on a member record.
 * @param {Record<string, any> | null | undefined} member
 * @param {number} [nowMs]
 */
export function evaluateMemberSelfExclusionNotes(member, nowMs = Date.now()) {
  if (!member || typeof member !== 'object') {
    return { excluded: false, source: null, exclusion_type: null, expires_at: null, reason: null };
  }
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
  return { excluded: false, source: null, exclusion_type: null, expires_at: null, reason: null };
}

/**
 * Pure evaluator for a `commander_members` row and/or `commander_self_exclusions` row.
 * @param {{ member?: Record<string, any> | null, exclusionRow?: Record<string, any> | null, nowMs?: number }} [params]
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
    const noteVerdict = evaluateMemberSelfExclusionNotes(member, nowMs);
    if (noteVerdict.excluded) return noteVerdict;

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

/**
 * @param {any} supabase
 * @param {string} column
 * @param {Array<string>} ids
 * @param {{ allowMissingColumn?: boolean }} [options]
 * @returns {Promise<{ rows: Array<Record<string, any>>, error: any }>}
 */
async function querySelfExclusionsByColumn(supabase, column, ids, { allowMissingColumn = false } = {}) {
  if (!ids || ids.length === 0) return { rows: [], error: null };

  /** @param {string} selectCols */
  const runForBatch = async (selectCols) => {
    const base = supabase
      .from('commander_self_exclusions')
      .select(selectCols);
    if (ids.length === 1 || typeof base?.in !== 'function') {
      /** @type {Array<Record<string, any>>} */
      const collected = [];
      for (const id of ids) {
        const { data, error } = await supabase
          .from('commander_self_exclusions')
          .select(selectCols)
          .eq(column, id)
          .is('lifted_at', null)
          .limit(20);
        if (error) return { data: null, error };
        if (Array.isArray(data)) collected.push(...data);
      }
      return { data: collected, error: null };
    }
    const { data, error } = await base
      .in(column, ids)
      .is('lifted_at', null)
      .limit(50);
    return { data, error };
  };

  let res = await runForBatch(EXCLUSION_SELECT_WITH_MEMBER);
  if (res.error && String(res.error.code || '') === '42703') {
    if (allowMissingColumn && column === 'member_id') {
      return { rows: [], error: null };
    }
    res = await runForBatch(EXCLUSION_SELECT_LEGACY);
  }
  return { rows: Array.isArray(res.data) ? res.data : [], error: res.error || null };
}

/**
 * @param {any} supabase
 * @param {Array<string>} ids
 * @param {number | string | null | undefined} venueId
 * @param {number} nowMs
 */
async function querySelfExclusionsByIds(supabase, ids, venueId, nowMs) {
  let unavailable = false;
  if (!ids || ids.length === 0) return { verdict: null, unavailable: false };

  // Check player_id first, then member_id so both platform-linked and member-only rows are enforced.
  const playerRes = await querySelfExclusionsByColumn(supabase, 'player_id', ids);
  if (playerRes.error) {
    console.warn('[selfExclusionGuard] Self-exclusions player_id lookup warning:', playerRes.error.message || playerRes.error);
    unavailable = true;
  } else {
    for (const row of playerRes.rows) {
      if (!exclusionAppliesToVenue(row, venueId)) continue;
      const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
      if (verdict.excluded) return { verdict, unavailable: false };
    }
  }

  const memberRes = await querySelfExclusionsByColumn(supabase, 'member_id', ids, { allowMissingColumn: true });
  if (memberRes.error) {
    console.warn('[selfExclusionGuard] Self-exclusions member_id lookup warning:', memberRes.error.message || memberRes.error);
    unavailable = true;
  } else {
    for (const row of memberRes.rows) {
      if (!exclusionAppliesToVenue(row, venueId)) continue;
      const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
      if (verdict.excluded) return { verdict, unavailable: false };
    }
  }

  return { verdict: null, unavailable };
}

/**
 * @param {any} supabase
 * @param {number | string | null | undefined} venueId
 * @param {(q: any) => any} applyFilter
 * @param {{ allowMissingUserIdColumn?: boolean, scopeToVenue?: boolean, limit?: number }} [options]
 * @returns {Promise<{ rows: Array<Record<string, any>>, error: any }>}
 */
async function runMemberLookup(
  supabase,
  venueId,
  applyFilter,
  { allowMissingUserIdColumn = false, scopeToVenue = true, limit = 10 } = {}
) {
  /** @param {string} selectCols */
  const exec = async (selectCols) => {
    let q = supabase.from('commander_members').select(selectCols);
    if (scopeToVenue && venueId !== null && venueId !== undefined && venueId !== '') {
      q = q.eq('venue_id', venueId);
    }
    q = applyFilter(q);
    if (!q) return { data: [], error: null };
    const { data, error } = await q.limit(limit);
    return { data, error };
  };

  let res = await exec(MEMBER_SELECT_WITH_USER);
  if (res.error && String(res.error.code || '') === '42703') {
    if (allowMissingUserIdColumn) {
      return { rows: [], error: null };
    }
    res = await exec(MEMBER_SELECT_LEGACY);
  }
  return { rows: Array.isArray(res.data) ? res.data : [], error: res.error || null };
}

/**
 * @param {any} supabase
 * @param {{
 *   venueId?: number | string | null,
 *   playerId?: string | number | null,
 *   memberId?: string | number | null,
 *   playerPhone?: string | null,
 *   playerEmail?: string | null,
 * }} [params]
 */
export async function checkPlayerSelfExclusion(
  supabase,
  { venueId = null, playerId = null, memberId = null, playerPhone = null, playerEmail = null } = {}
) {
  const cleanPlayerId = playerId !== null && playerId !== undefined ? String(playerId).trim() : '';
  const cleanMemberId = memberId !== null && memberId !== undefined ? String(memberId).trim() : '';
  const cleanPhone = playerPhone !== null && playerPhone !== undefined ? String(playerPhone).trim() : '';
  const cleanEmail = playerEmail !== null && playerEmail !== undefined ? String(playerEmail).trim() : '';

  if (!supabase || (!cleanPlayerId && !cleanMemberId && !cleanPhone && !cleanEmail)) {
    return { excluded: false, unavailable: false, source: null, exclusion_type: null, expires_at: null, reason: null };
  }

  const nowMs = Date.now();
  // 2026-12-10 (lane CMD-C). A lookup that fails used to be logged and then
  // read as "not excluded", so an unreadable exclusion record let an excluded
  // or banned player through. The verdict now says so: `unavailable: true`
  // means the check could not be completed, and every caller refuses on it.
  let unavailable = false;

  try {
    const checkedExclusionIds = new Set();
    const initialIds = Array.from(new Set([cleanPlayerId, cleanMemberId].filter(Boolean)));

    // 1. Direct lookup in `commander_self_exclusions` across BOTH player_id and member_id.
    if (initialIds.length > 0) {
      const directRes = await querySelfExclusionsByIds(supabase, initialIds, venueId, nowMs);
      if (directRes.verdict?.excluded) return directRes.verdict;
      if (directRes.unavailable) unavailable = true;
      for (const id of initialIds) checkedExclusionIds.add(id);
    }

    // 2. Resolve ALL matching `commander_members` rows across EVERY provided identifier
    //    (never mutually exclusive `else if`): memberId, playerId (both id & user_id),
    //    normalized phone variants, and case-insensitive escaped email.
    const memberTasks = [];
    if (cleanMemberId) {
      memberTasks.push(
        runMemberLookup(supabase, venueId, (q) => q.eq('id', cleanMemberId))
      );
    }
    if (cleanPlayerId) {
      // Query user_id across venues so legacy network-scoped exclusions keyed on a
      // member.id from another club are still discovered; local member status/notes
      // are ONLY evaluated for rows belonging to the requesting venueId below.
      memberTasks.push(
        runMemberLookup(supabase, venueId, (q) => q.eq('user_id', cleanPlayerId), {
          allowMissingUserIdColumn: true,
          scopeToVenue: false,
          limit: 50,
        })
      );
      if (cleanPlayerId !== cleanMemberId) {
        memberTasks.push(
          runMemberLookup(supabase, venueId, (q) => q.eq('id', cleanPlayerId))
        );
      }
    }
    if (cleanPhone) {
      const phoneVariants = buildPhoneLookupVariants(cleanPhone);
      if (phoneVariants.length > 0) {
        memberTasks.push(
          runMemberLookup(supabase, venueId, (q) => (
            phoneVariants.length > 1 && typeof q?.in === 'function'
              ? q.in('phone', phoneVariants)
              : q.eq('phone', phoneVariants[0])
          ))
        );
      }
    }
    if (cleanEmail) {
      const escapedEmail = escapeLikeExact(cleanEmail);
      memberTasks.push(
        runMemberLookup(supabase, venueId, (q) => (
          typeof q?.ilike === 'function'
            ? q.ilike('email', escapedEmail)
            : q.eq('email', cleanEmail)
        ))
      );
    }

    const newlyDiscoveredIds = new Set();
    if (memberTasks.length > 0) {
      const memberResults = await Promise.all(memberTasks);
      const seenMemberIds = new Set();
      for (const res of memberResults) {
        if (res.error) {
          console.warn('[selfExclusionGuard] Member lookup warning:', res.error.message || res.error);
          unavailable = true;
          continue;
        }
        for (const member of res.rows) {
          if (!member || typeof member !== 'object') continue;
          const mKey = member.id ? String(member.id) : null;
          if (mKey && seenMemberIds.has(mKey)) continue;
          if (mKey) seenMemberIds.add(mKey);

          const hasVenueFilter = venueId !== null && venueId !== undefined && venueId !== '';
          const belongsToRequestedVenue = !hasVenueFilter || String(member.venue_id) === String(venueId);
          if (belongsToRequestedVenue) {
            const verdict = evaluateMemberExclusionRecord({ member, nowMs });
            if (verdict.excluded) return verdict;
          }

          if (member.id) {
            const idStr = String(member.id).trim();
            if (idStr && !checkedExclusionIds.has(idStr)) newlyDiscoveredIds.add(idStr);
          }
          if (member.user_id) {
            const uidStr = String(member.user_id).trim();
            if (uidStr && !checkedExclusionIds.has(uidStr)) newlyDiscoveredIds.add(uidStr);
          }
        }
      }
    }

    // 3. Follow every newly resolved member.id and member.user_id into `commander_self_exclusions`
    //    so exclusions keyed on member.id block playerId/phone/email joins and vice versa.
    if (newlyDiscoveredIds.size > 0) {
      const followRes = await querySelfExclusionsByIds(
        supabase,
        Array.from(newlyDiscoveredIds),
        venueId,
        nowMs
      );
      if (followRes.verdict?.excluded) return followRes.verdict;
      if (followRes.unavailable) unavailable = true;
    }
  } catch (err) {
    const errObj = /** @type {any} */ (err);
    console.warn('[selfExclusionGuard] Guard evaluation warning:', errObj?.message || errObj);
    unavailable = true;
  }

  return { excluded: false, unavailable, source: null, exclusion_type: null, expires_at: null, reason: null };
}

/**
 * Queries active excluded player/member IDs for a venue (plus network/global/all-scoped exclusions)
 * so promotional broadcasts/blasts/win-back campaigns exclude self-excluded players automatically.
 *
 * 2026-12-12 (R6-2) / 2026-12-13 (R7-1): Filters in SQL to this venue or network/global/all scope,
 * paginates via `readAllPages` (never truncated at 500/1,000), collects BOTH `player_id` and `member_id`,
 * and FAILS CLOSED (throws) on database errors or truncation so callers never silently treat an outage
 * as "nobody excluded".
 */
/**
 * @param {any} supabase
 * @param {number | string | null | undefined} venueId
 * @returns {Promise<Array<string>>}
 */
export async function getExcludedPlayerIdsForVenue(supabase, venueId) {
  if (!supabase || venueId === null || venueId === undefined || venueId === '') return [];
  const safeVenueId = String(venueId).trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeVenueId) return [];

  const nowMs = Date.now();
  const scopeFilter = `venue_id.eq.${safeVenueId},scope.eq.network,scope.eq.global,scope.eq.all`;

  let pageResult;
  try {
    pageResult = await readAllPages(
      () => supabase
        .from('commander_self_exclusions')
        .select('id, player_id, member_id, venue_id, exclusion_status, scope, expires_at, lifted_at')
        .is('lifted_at', null)
        .or(scopeFilter),
      { maxRows: 50000 }
    );
  } catch (err) {
    const errObj = /** @type {any} */ (err);
    if (String(errObj?.code || '') === '42703') {
      pageResult = await readAllPages(
        () => supabase
          .from('commander_self_exclusions')
          .select('id, player_id, venue_id, exclusion_status, scope, expires_at, lifted_at')
          .is('lifted_at', null)
          .or(scopeFilter),
        { maxRows: 50000 }
      );
    } else {
      throw err;
    }
  }

  if (pageResult?.truncated) {
    throw new Error('Self-Exclusion Registry Exceeded Safe Pagination Limit (Fail-Closed)');
  }

  const excludedIds = new Set();
  for (const row of pageResult?.rows || []) {
    if (!row) continue;
    if (!exclusionAppliesToVenue(row, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
    if (!verdict.excluded) continue;
    if (row.player_id) excludedIds.add(String(row.player_id));
    if (row.member_id) excludedIds.add(String(row.member_id));
  }
  return Array.from(excludedIds);
}

/**
 * @param {Array<string | number>} [playerIds]
 * @param {Array<string | number>} [excludedPlayerIds]
 */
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
  buildPhoneLookupVariants,
  exclusionAppliesToVenue,
  evaluateMemberSelfExclusionNotes,
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  getExcludedPlayerIdsForVenue,
  filterExcludedPlayerIds,
};
