/**
 * Automatic `commander_members.user_id` Resolution Helper (Server-Only)
 *
 * When staff add a club member to a waitlist or seat them at a cash table
 * without an explicit `player_id`, resolve the member's linked Smarter.Poker
 * profile (`commander_members.user_id`) within the same venue.
 *
 * Rules:
 * - Never override an explicit valid UUID `player_id`.
 * - Never return a `commander_members.id` as `player_id` (respects `profiles(id)` FK).
 * - Only match by name/phone when the venue lookup returns an unambiguous single member.
 */
import { businessDateKey, businessDayRange } from './businessDate';
import { fetchVenueBusinessContext } from './venueTimeZone';
import { noteWrite } from './writeGuard';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEMBER_SELECT = 'id, venue_id, user_id, first_name, last_name, phone, membership_tier, membership_status, membership_active, membership_expires, notes';

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

function normalizePhoneDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

function validUuid(val) {
  const s = typeof val === 'string' ? val.trim() : '';
  return UUID_RE.test(s) ? s : null;
}

function buildPhoneVariants(targetDigits, excludeRaw) {
  const set = new Set();
  if (targetDigits.length === 10) {
    const a = targetDigits.slice(0, 3);
    const b = targetDigits.slice(3, 6);
    const c = targetDigits.slice(6);
    set.add(targetDigits);
    set.add(`+1${targetDigits}`);
    set.add(`1${targetDigits}`);
    set.add(`(${a}) ${b}-${c}`);
    set.add(`(${a})${b}-${c}`);
    set.add(`${a}-${b}-${c}`);
    set.add(`${a}.${b}.${c}`);
    set.add(`${a} ${b} ${c}`);
    set.add(`+1 (${a}) ${b}-${c}`);
    set.add(`+1-${a}-${b}-${c}`);
    set.add(`1-${a}-${b}-${c}`);
  } else if (targetDigits.length > 10) {
    set.add(targetDigits);
    set.add(`+${targetDigits}`);
  }
  if (excludeRaw) set.delete(excludeRaw);
  return Array.from(set);
}

/**
 * Resolve linked Smarter.Poker profile UUID (`user_id`) from a venue's `commander_members`.
 * Returns `{ playerId: string | null, member: object | null }`.
 */
export async function resolveMemberUserId(supabase, {
  venueId,
  memberId = null,
  playerId = null,
  playerName = null,
  playerPhone = null,
} = {}) {
  const explicitPlayerId = validUuid(playerId);
  if (explicitPlayerId) {
    return { playerId: explicitPlayerId, member: null };
  }
  if (!supabase || venueId === undefined || venueId === null || venueId === '') {
    return { playerId: null, member: null };
  }

  // 1. Direct lookup by explicit member_id (strictly scoped to venueId)
  const cleanMemberId = validUuid(memberId);
  if (cleanMemberId) {
    const { data: member, error } = await supabase
      .from('commander_members')
      .select(MEMBER_SELECT)
      .eq('venue_id', venueId)
      .eq('id', cleanMemberId)
      .maybeSingle();
    if (error) {
      console.warn('[resolveMemberUserId] member_id lookup warning:', error.message || error);
      return { playerId: null, member: null };
    }
    if (member) {
      return { playerId: validUuid(member.user_id), member };
    }
    return { playerId: null, member: null };
  }

  // 2. Exact phone match within venue, falling back to normalized-digit variants (only when unambiguous)
  const trimmedPhone = typeof playerPhone === 'string' ? playerPhone.trim() : '';
  const targetDigits = normalizePhoneDigits(trimmedPhone);
  if (trimmedPhone && targetDigits.length >= 10) {
    const { data: byPhone, error: phoneErr } = await supabase
      .from('commander_members')
      .select(MEMBER_SELECT)
      .eq('venue_id', venueId)
      .eq('phone', trimmedPhone)
      .limit(2);
    if (phoneErr) {
      console.warn('[resolveMemberUserId] phone lookup warning:', phoneErr.message || phoneErr);
    } else if (Array.isArray(byPhone) && byPhone.length === 1) {
      return { playerId: validUuid(byPhone[0].user_id), member: byPhone[0] };
    } else if (!Array.isArray(byPhone) || byPhone.length === 0) {
      const variants = buildPhoneVariants(targetDigits, trimmedPhone);
      let normalizedMatches = [];
      let variantLookupFailed = false;
      if (variants.length > 0) {
        const { data: byVariant, error: variantErr } = await supabase
          .from('commander_members')
          .select(MEMBER_SELECT)
          .eq('venue_id', venueId)
          .in('phone', variants)
          .limit(5);
        if (variantErr) {
          variantLookupFailed = true;
          console.warn('[resolveMemberUserId] formatted phone lookup warning:', variantErr.message || variantErr);
        } else if (Array.isArray(byVariant)) {
          normalizedMatches = byVariant.filter((row) => normalizePhoneDigits(row?.phone) === targetDigits);
        }
      }

      if (!variantLookupFailed && normalizedMatches.length === 0) {
        const suffix = targetDigits.slice(-4);
        const { data: bySuffix, error: suffixErr } = await supabase
          .from('commander_members')
          .select(MEMBER_SELECT)
          .eq('venue_id', venueId)
          .ilike('phone', `%${escapeIlike(suffix)}`)
          .limit(25);
        if (suffixErr) {
          console.warn('[resolveMemberUserId] phone suffix lookup warning:', suffixErr.message || suffixErr);
        } else if (Array.isArray(bySuffix)) {
          normalizedMatches = bySuffix.filter((row) => normalizePhoneDigits(row?.phone) === targetDigits);
        }
      }

      if (normalizedMatches.length === 1) {
        return { playerId: validUuid(normalizedMatches[0].user_id), member: normalizedMatches[0] };
      }
    }
  }

  // 3. Exact first + last name match within venue (only when unambiguous)
  const trimmedName = typeof playerName === 'string' ? playerName.trim() : '';
  if (trimmedName) {
    const parts = trimmedName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0];
      const last = parts.slice(1).join(' ');
      const { data: byName, error: nameErr } = await supabase
        .from('commander_members')
        .select(MEMBER_SELECT)
        .eq('venue_id', venueId)
        .ilike('first_name', escapeIlike(first))
        .ilike('last_name', escapeIlike(last))
        .limit(2);
      if (nameErr) {
        console.warn('[resolveMemberUserId] name lookup warning:', nameErr.message || nameErr);
      } else if (Array.isArray(byName) && byName.length === 1) {
        return { playerId: validUuid(byName[0].user_id), member: byName[0] };
      }
    }
  }

  return { playerId: null, member: null };
}

/**
 * Close a room visit left open on an earlier business day, so today's play
 * starts its own visit. A player still in the same seat overnight keeps theirs:
 * the database decides (commander_close_finished_visit). True when it closed.
 */
export async function closeLeftOverVisit(supabase, { venueId, playerId, checkInAt, nowIso = new Date().toISOString() }) {
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const day = businessDayRange(businessDateKey(new Date(nowIso), timeZone, rolloverHour), timeZone, rolloverHour);
  if (!day || !checkInAt || Date.parse(checkInAt) >= Date.parse(day.start)) return false;
  const { data, error } = await supabase.rpc('commander_close_finished_visit', {
    p_venue: Number(venueId), p_player: playerId, p_reason: 'next_visit', p_day_start: day.start,
  });
  if (error) console.warn('[closeLeftOverVisit] warning:', error.message || error);
  return Boolean(data);
}

/** Close every visit nothing keeps open, as the room closes its day. Never blocks the close. */
export async function closeFinishedVisits(supabase, venueId) {
  const { data, error } = await supabase.rpc('commander_close_finished_visits', { p_venue: Number(venueId) });
  if (error) noteWrite({ error }, 'close-day:commander_close_finished_visits', { venueId });
  return Number(data) || 0;
}

/**
 * Non-blocking helper to ensure an active `commander_player_sessions` row exists
 * for a linked Smarter.Poker user when seated at a venue table.
 */
export async function ensureActivePlayerSession(supabase, {
  venueId,
  playerId,
  playerName = null,
  nowIso = new Date().toISOString(),
  incrementGames = false,
  xpDelta = 0,
  diamondsDelta = 0,
} = {}) {
  const validPlayerId = validUuid(playerId);
  if (!supabase || !venueId || !validPlayerId) return { ok: false, skipped: true };

  try {
    const { data: existingSession, error: sessErr } = await supabase
      .from('commander_player_sessions')
      .select('id, metadata, games_played, check_in_at')
      .eq('venue_id', venueId)
      .eq('player_id', validPlayerId)
      .is('check_out_at', null)
      .maybeSingle();

    if (sessErr) {
      console.warn('[ensureActivePlayerSession] lookup warning:', sessErr.message || sessErr);
      return { ok: false, error: sessErr };
    }

    if (existingSession && !(await closeLeftOverVisit(supabase, {
      venueId, playerId: validPlayerId, checkInAt: existingSession.check_in_at, nowIso,
    }))) {
      if (!incrementGames && !xpDelta && !diamondsDelta) {
        return { ok: true, sessionId: existingSession.id, created: false };
      }
      const curMeta = existingSession.metadata && typeof existingSession.metadata === 'object'
        ? existingSession.metadata
        : {};
      const nextMeta = {
        ...curMeta,
        ...(xpDelta ? { xp_earned: (Number(curMeta.xp_earned) || 0) + xpDelta } : {}),
        ...(diamondsDelta ? { diamonds_earned: (Number(curMeta.diamonds_earned) || 0) + diamondsDelta } : {}),
      };
      const updates = { metadata: nextMeta };
      if (incrementGames) updates.games_played = (Number(existingSession.games_played) || 0) + 1;
      const { error: updErr } = await supabase
        .from('commander_player_sessions')
        .update(updates)
        .eq('id', existingSession.id);
      if (updErr) {
        console.warn('[ensureActivePlayerSession] update warning:', updErr.message || updErr);
        return { ok: false, error: updErr };
      }
      return { ok: true, sessionId: existingSession.id, created: false };
    }

    const metadata = {};
    if (xpDelta) metadata.xp_earned = xpDelta;
    if (diamondsDelta) metadata.diamonds_earned = diamondsDelta;

    const { data: created, error: insErr } = await supabase
      .from('commander_player_sessions')
      .insert({
        venue_id: venueId,
        player_id: validPlayerId,
        player_name: playerName ? String(playerName).trim() : null,
        status: 'active',
        check_in_at: nowIso,
        games_played: incrementGames ? 1 : 0,
        metadata,
      })
      .select('id')
      .maybeSingle();

    if (insErr) {
      console.warn('[ensureActivePlayerSession] insert warning:', insErr.message || insErr);
      return { ok: false, error: insErr };
    }
    return { ok: true, sessionId: created?.id || null, created: true };
  } catch (err) {
    console.warn('[ensureActivePlayerSession] exception:', err?.message || err);
    return { ok: false, error: err };
  }
}

export default { resolveMemberUserId, ensureActivePlayerSession, closeLeftOverVisit, closeFinishedVisits };
