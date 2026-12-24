/**
 * Commander Member Enrollment Step-1 Pre-Check API
 * POST /api/members/pre-check
 *
 * Runs immediately after Step 1 ID scan / entry (before payment or member creation):
 *   1. Loads normalized venue `desk_customization.id_security` policy + `house_rules`.
 *   2. Checks same-venue duplicate member by normalized `id_number` (exact case-insensitive
 *      match when length >= 4) OR exact `(first_name, last_name, date_of_birth)` — returning
 *      only safe summary fields (NEVER exposes raw `id_number` or Storage paths to cashiers).
 *   3. Checks Responsible Gaming bans, suspensions, and self-exclusions (fail-closed 503 if
 *      RG lookup fails).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  hasRole,
  denyUnlessRole,
  CASHIER_VIEW_ROLES,
  ID_DOCUMENT_VIEW_ROLES,
} from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { coerceDateField } from './index';
import { enforcedIdSecurity } from '../../../src/lib/commander/clubWaiver';
import {
  computeAgeYears,
  normalizeIdNumberToken,
  buildNormalizedIdNumberPattern,
} from '../../../src/lib/commander/idSecurityConfig';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { findExistingSmarterPokerUserByEmail } from '../../../src/lib/commander/clubAccountLink';
import {
  evaluateMemberExclusionRecord,
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/pre-check');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

const PRE_CHECK_MEMBER_SELECT = [
  'id',
  'venue_id',
  'member_number',
  'first_name',
  'last_name',
  'membership_status',
  'membership_tier',
  'membership_expires',
  'membership_active',
  'total_visits',
  'user_id',
  'notes',
  'id_state',
].join(', ');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Pre-Check')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const trimmedIdNumber = typeof body.id_number === 'string' ? body.id_number.trim() : '';
    const trimmedIdState = typeof body.id_state === 'string' ? body.id_state.trim().toUpperCase() : '';
    const trimmedFirst = typeof body.first_name === 'string' ? body.first_name.trim() : '';
    const trimmedLast = typeof body.last_name === 'string' ? body.last_name.trim() : '';
    const trimmedEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const trimmedPhone = typeof body.phone === 'string' ? body.phone.trim() : '';

    if (trimmedIdNumber.length > 64 || trimmedFirst.length > 100 || trimmedLast.length > 100) {
      return res.status(400).json({ success: false, error: 'Input Exceeds Maximum Allowed Length' });
    }

    const canSeeIdDocs = hasRole(staff, ID_DOCUMENT_VIEW_ROLES);
    if (trimmedIdNumber && !canSeeIdDocs) {
      if (!applyRateLimit(req, res, { ...LIMITS.write, scope: ':id-lookup' })) return;
    }

    const dobResult = coerceDateField(body.date_of_birth);
    if (!dobResult.ok) {
      return res.status(400).json({ success: false, error: 'Invalid Date Of Birth Format' });
    }

    const sb = getSupabase();

    // 1. Load venue ID security policy & house rules
    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization, house_rules')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[members/pre-check] venue settings lookup error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Could Not Load Club ID Security Policy' });
    }

    const idSecurity = enforcedIdSecurity(settingsRow);
    const houseRules = typeof settingsRow?.house_rules === 'string' ? settingsRow.house_rules : '';
    const { timeZone: venueTz } = await fetchVenueBusinessContext(sb, venueId);
    const venueTodayDateKey = businessDateKey(new Date(), venueTz, 0);

    // 2. Check same-venue duplicate existing members across BOTH id_number and name+dob
    let matchedMember = null;
    let matchReason = null;
    const candidates = [];
    const seenCandidateIds = new Set();
    const collectCandidates = (rows) => {
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r?.id) continue;
        const key = String(r.id);
        if (!seenCandidateIds.has(key)) {
          seenCandidateIds.add(key);
          candidates.push(r);
        }
      }
    };

    if (normalizeIdNumberToken(trimmedIdNumber).length >= 4) {
      const idPattern = buildNormalizedIdNumberPattern(trimmedIdNumber);
      let idQuery = sb
        .from('commander_members')
        .select(PRE_CHECK_MEMBER_SELECT)
        .eq('venue_id', venueId);
      if (idPattern && typeof idQuery.filter === 'function') {
        idQuery = idQuery.filter('id_number', 'imatch', idPattern);
      } else {
        idQuery = idQuery.ilike('id_number', escapeIlike(trimmedIdNumber));
      }
      const { data: idMatches, error: idErr } = await idQuery.limit(10);

      if (idErr) {
        console.warn('[members/pre-check] id_number lookup error:', idErr.message || idErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      collectCandidates(idMatches);
      if (Array.isArray(idMatches) && idMatches.length > 0) {
        matchedMember = (trimmedIdState
          ? idMatches.find((m) => String(m.id_state || '').trim().toUpperCase() === trimmedIdState)
          : null) || idMatches[0];
        matchReason = 'id_number';
      }
    }

    if (trimmedFirst && trimmedLast && dobResult.value) {
      const { data: nameDobMatches, error: nameDobErr } = await sb
        .from('commander_members')
        .select(PRE_CHECK_MEMBER_SELECT)
        .eq('venue_id', venueId)
        .ilike('first_name', escapeIlike(trimmedFirst))
        .ilike('last_name', escapeIlike(trimmedLast))
        .eq('date_of_birth', dobResult.value)
        .limit(10);

      if (nameDobErr) {
        console.warn('[members/pre-check] name+dob lookup error:', nameDobErr.message || nameDobErr);
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Members' });
      }
      collectCandidates(nameDobMatches);
      if (!matchedMember && Array.isArray(nameDobMatches) && nameDobMatches.length > 0) {
        matchedMember = nameDobMatches[0];
        matchReason = 'name_dob';
      }
    }

    // 3. Fail-closed Responsible Gaming / ban / suspension / self-exclusion check
    //    across EVERY deduplicated candidate row + resolved Smarter.Poker email account.
    let excluded = false;
    let exclusionReason = null;

    for (const candidate of candidates) {
      const memberVerdict = evaluateMemberExclusionRecord({ member: candidate });
      if (memberVerdict.excluded) {
        excluded = true;
        exclusionReason = memberVerdict.reason || 'Member Is Restricted Or Self-Excluded';
        break;
      }
    }

    if (!excluded) {
      for (const candidate of candidates) {
        const candRg = await checkPlayerSelfExclusion(sb, {
          venueId,
          memberId: candidate.id,
          playerId: candidate.user_id || null,
        });
        if (candRg?.unavailable) {
          return res.status(503).json({
            success: false,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          });
        }
        if (candRg?.excluded) {
          excluded = true;
          exclusionReason = candRg.reason || 'Active Self-Exclusion On File';
          break;
        }
      }
    }

    if (!excluded) {
      let emailUserId = null;
      const hasResolvedUserId = candidates.some((c) => Boolean(c.user_id));
      if (trimmedEmail && !hasResolvedUserId) {
        const foundByEmail = await findExistingSmarterPokerUserByEmail(sb, trimmedEmail);
        if (foundByEmail?.error) {
          console.warn('[members/pre-check] email account lookup failed:', foundByEmail.error?.message || 'unknown');
          return res.status(503).json({
            success: false,
            code: 'ACCOUNT_LOOKUP_UNAVAILABLE',
            error: 'Could Not Verify Smarter.Poker Account Right Now. Please Try Again.',
          });
        }
        if (foundByEmail?.profile?.id) {
          emailUserId = foundByEmail.profile.id;
        }
      }

      if (emailUserId || trimmedPhone || trimmedEmail) {
        const rgCheck = await checkPlayerSelfExclusion(sb, {
          venueId,
          playerId: emailUserId || matchedMember?.user_id || null,
          memberId: matchedMember?.id || null,
          playerPhone: trimmedPhone || null,
          playerEmail: trimmedEmail || null,
        });
        if (rgCheck?.unavailable) {
          return res.status(503).json({
            success: false,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          });
        }
        if (rgCheck?.excluded) {
          excluded = true;
          exclusionReason = rgCheck.reason || 'Active Responsible Gaming Exclusion On File';
        }
      }
    }

    const duplicateMember = matchedMember
      ? {
          id: matchedMember.id,
          member_number: matchedMember.member_number || null,
          first_name: matchedMember.first_name || '',
          last_name: matchedMember.last_name || '',
          membership_status: matchedMember.membership_status || null,
          membership_tier: matchedMember.membership_tier || null,
          membership_expires: matchedMember.membership_expires || null,
          membership_active: Boolean(matchedMember.membership_active),
          total_visits: Number(matchedMember.total_visits) || 0,
          user_id: matchedMember.user_id || null,
          ...(canSeeIdDocs ? { match_reason: matchReason } : {}),
        }
      : null;

    const ageYears = dobResult.value ? computeAgeYears(dobResult.value, venueTodayDateKey) : null;
    const underMinimumAge = ageYears !== null && ageYears < idSecurity.minimum_age;

    return res.status(200).json({
      success: true,
      data: {
        duplicate_member: duplicateMember,
        excluded,
        exclusion_reason: exclusionReason,
        id_security: idSecurity,
        house_rules: houseRules,
        age_years: ageYears,
        under_minimum_age: underMinimumAge,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] members/pre-check:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
