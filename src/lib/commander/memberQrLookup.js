import { isPendingKioskMembership } from './kioskMembership';
/**
 * Authoritative Server Member QR Lookup & Club Isolation Guard
 *
 * Single source of truth for parsing, looking up, club-scoping, and validating
 * member QR codes across ALL Club Commander scan doors:
 *   - Front desk / Brush desk (/api/commander/members/scan)
 *   - Member search (/api/commander/members/search)
 *   - Dealer table scan & seat (/api/commander/dealer/scan, player-scan-in, seat, scan-in)
 *   - Tables dealer scan (/api/commander/tables/dealer-scan)
 *   - Self check-in (/api/commander/checkin/self)
 *   - Tournament registration (/api/commander/tournaments/[id]/register)
 *
 * Guarantees:
 *   1. Handles raw QR codes (CMD-..., STAFF-..., club member numbers), full/relative
 *      /check-in/<code> URLs, and ?code= / ?qr_code= / ?member_number= query URLs.
 *   2. Case-insensitive matching on both `qr_code` and `member_number` (escaped ILIKE)
 *      so hardware wedges or manual entries that uppercase hex tokens never false-404.
 *   3. Strict club isolation: every query filters `.eq('venue_id', venueId)`, rejects
 *      cards carrying another club's embedded venue prefix (CMD-<other>- / STAFF-<other>-)
 *      with 403 CARD_OTHER_VENUE, and detects cross-club QR codes without leaking PII.
 *   4. Fail-closed compliance check: refuses banned, suspended, and self-excluded
 *      members (both member.id and linked member.user_id, plus note tags) and returns
 *      503 if the exclusion table cannot be read.
 */
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from './selfExclusionGuard';
import { evaluateSisterClubExclusion } from './sisterClubFederation';
import { mutualSisterVenues } from './sisterClubs';
import {
  isMobilePassTokenFormat,
  parseMobilePassTokenUnverified,
  verifyMobilePassToken,
} from './mobilePassToken';
import {
  isPlayerCardQrTokenFormat,
  verifyPlayerCardQrToken,
} from './playerCardQrToken';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBEDDED_VENUE_RE = /^(?:CMD|STAFF)-(\d{1,10})-/i;
const SAFE_TOKEN_RE = /^[A-Za-z0-9._@+\-\s()]+$/;
const REVOKED_QR_NOTE_RE = /\[REVOKED_QR:([^\]]+)\]/gi;

/**
 * Unified list of retired/revoked QR codes for a member, combining BOTH
 * `previous_qr_codes` (card-actions.js) and `[REVOKED_QR:<code...>]` tags in
 * `notes` (rotate-qr.js), case-insensitively deduplicated and excluding the
 * member's active `qr_code`.
 */
export function extractRevokedQrCodesFromMember(member) {
  if (!member || typeof member !== 'object') return [];
  const seen = new Set();
  const out = [];
  const activeLower = String(member.qr_code || '').trim().toLowerCase();
  const addCode = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (lower === activeLower || seen.has(lower)) return;
    seen.add(lower);
    out.push(clean);
  };
  if (Array.isArray(member.previous_qr_codes)) {
    for (const code of member.previous_qr_codes) addCode(code);
  }
  for (const match of String(member.notes || '').matchAll(REVOKED_QR_NOTE_RE)) {
    addCode(match[1]);
  }
  return out;
}

/** Escape SQL LIKE wildcards so ILIKE acts as case-insensitive exact equality. */
export function escapeIlikeExact(value) {
  return String(value ?? '').replace(/[%_\\]/g, (c) => '\\' + c);
}

/**
 * Extract normalized scan token from raw QR code, /check-in/<code> URL,
 * query URL (?code= / ?qr_code= / ?member_number=), or member number.
 */
export function parseScanPayload(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let val = rawInput.replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!val) return '';

  const checkInMatch = val.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    try {
      val = decodeURIComponent(checkInMatch[1]).trim();
    } catch {
      val = checkInMatch[1].trim();
    }
    return val;
  }

  try {
    if (/^https?:\/\//i.test(val)) {
      const u = new URL(val);
      const qCode =
        u.searchParams.get('code') ||
        u.searchParams.get('qr_code') ||
        u.searchParams.get('member_number');
      if (qCode) return qCode.trim();
    }
  } catch { /* fall through to raw value */ }

  return val;
}

/**
 * Extract the embedded numeric venue ID from CMD-<venueId>-... or STAFF-<venueId>-...
 * Returns null if the token does not embed a numeric venue ID.
 */
export function extractEmbeddedVenueId(token) {
  const match = EMBEDDED_VENUE_RE.exec(String(token || '').trim());
  return match ? match[1] : null;
}

/**
 * Verify that an embedded venue prefix on a card matches the active club.
 * Returns null when OK, or a 403 error descriptor when the card belongs to another club.
 */
export function assertCardMatchesVenue(token, venueId) {
  const cardVenue = extractEmbeddedVenueId(token);
  if (cardVenue && venueId !== null && venueId !== undefined && cardVenue !== String(venueId)) {
    return {
      status: 403,
      code: 'CARD_OTHER_VENUE',
      error: 'This Card Belongs To A Different Club',
    };
  }
  return null;
}

/**
 * Look up a member strictly within `venueId` by QR code (case-insensitive),
 * member_number (case-insensitive), optional UUID, or optional phone.
 *
 * Detects cards belonging to a different club (returning 403 CARD_OTHER_VENUE
 * with ZERO PII leaked) so staff immediately know why a card was rejected.
 */
export async function lookupVenueMemberByScan(
  supabase,
  {
    venueId,
    rawInput,
    allowMemberNumber = true,
    allowUuid = false,
    allowPhone = false,
    detectOtherClubQr = true,
    listedOnly = false,
  } = {}
) {
  const token = parseScanPayload(rawInput);
  if (!token) {
    return { ok: false, status: 400, code: 'QR_REQUIRED', error: 'QR Code Is Required', token: '' };
  }
  if (token.length > 128 || !SAFE_TOKEN_RE.test(token)) {
    return { ok: false, status: 400, code: 'INVALID_QR_FORMAT', error: 'Invalid QR Code Format', token };
  }
  if (venueId === null || venueId === undefined || venueId === '') {
    return { ok: false, status: 400, code: 'VENUE_REQUIRED', error: 'Venue ID Is Required', token };
  }

  const prefixRefusal = assertCardMatchesVenue(token, venueId);
  if (prefixRefusal) {
    return { ok: false, ...prefixRefusal, token };
  }

  // 0a. Signed rotating Smarter.Poker Player Card QR (`CMDPLR1.<userId>.<window>.<hmac>`)
  if (isPlayerCardQrTokenFormat(token)) {
    const verified = verifyPlayerCardQrToken(token);
    if (!verified.ok) {
      return {
        ok: false,
        status: verified.status,
        code: verified.code,
        error: verified.error,
        token,
      };
    }
    const { data: playerMembers, error: playerErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .eq('user_id', verified.userId)
      .limit(2);
    if (playerErr) throw playerErr;
    if (playerMembers?.length > 1) {
      return {
        ok: false,
        status: 409,
        code: 'AMBIGUOUS_CARD',
        error: 'Multiple Venue Memberships Linked To This Smarter.Poker Account',
        token,
      };
    }
    const linkedMember = playerMembers?.[0] || null;
    if (!linkedMember) {
      return {
        ok: false,
        status: 404,
        code: 'NOT_FOUND',
        error: 'Player Is Not Enrolled As A Member At This Club Yet',
        token,
        verified_user_id: verified.userId,
      };
    }
    return { ok: true, member: linkedMember, token, auth_kind: 'player_card_qr_v1' };
  }

  // 0. Signed rotating mobile pass QR (`CMDV2.<venueId>.<memberId>.<window>.<sig>`)
  // Two-step verification binds the signature to the live `member.qr_code` so
  // lost-card rotation revokes every in-flight mobile pass immediately.
  if (isMobilePassTokenFormat(token)) {
    const parsed = parseMobilePassTokenUnverified(token, { expectedVenueId: venueId });
    if (!parsed.ok) {
      return {
        ok: false,
        status: parsed.status,
        code: parsed.code,
        error: parsed.error,
        token,
      };
    }
    if (!UUID_RE.test(String(parsed.memberId || ''))) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_MOBILE_PASS',
        error: 'Invalid Mobile Pass Format',
        token,
      };
    }
    const mobileQuery = supabase.from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .eq('id', parsed.memberId);
    if (listedOnly) mobileQuery.neq('commander_unlisted', true);
    const { data: mobileMember, error: mobileErr } = await mobileQuery.maybeSingle();
    if (mobileErr) throw mobileErr;
    if (!mobileMember) {
      // Fail closed without leaking whether a memberId exists: still verify signature
      const fallbackCheck = verifyMobilePassToken(token, { expectedVenueId: venueId });
      if (!fallbackCheck.ok) {
        return {
          ok: false,
          status: fallbackCheck.status,
          code: fallbackCheck.code,
          error: fallbackCheck.error,
          token,
        };
      }
      return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Member Not Found', token };
    }

    const boundVerify = verifyMobilePassToken(token, {
      expectedVenueId: venueId,
      cardQrCode: mobileMember.qr_code || '',
    });
    if (!boundVerify.ok) {
      if (boundVerify.status === 503) {
        return {
          ok: false,
          status: boundVerify.status,
          code: boundVerify.code,
          error: boundVerify.error,
          token,
        };
      }
      // Check whether the pass was minted against ANY retired/revoked card QR
      // (both `previous_qr_codes` from card-actions and `[REVOKED_QR:...]` notes from rotate-qr).
      const revokedCodes = extractRevokedQrCodesFromMember(mobileMember);
      const matchedRevoked = revokedCodes.some((code) =>
        verifyMobilePassToken(token, {
          expectedVenueId: venueId,
          cardQrCode: code,
        }).ok
      );
      if (matchedRevoked) {
        const revName = `${mobileMember.first_name || ''} ${mobileMember.last_name || ''}`.trim();
        return {
          ok: false,
          status: 403,
          code: 'CARD_REVOKED',
          error: revName
            ? `Revoked / Lost Card Pass For ${revName}. Ask Member To Refresh Their Replacement Pass.`
            : 'This Mobile Pass Was Revoked When The Card Was Replaced. Ask Member To Refresh.',
          token,
        };
      }
      // Backwards compatibility only when member has never rotated their card and a
      // pass was minted before cardQrCode binding rolled out
      if (revokedCodes.length === 0 && Number(mobileMember.card_version || 1) <= 1 && mobileMember.qr_code) {
        const legacyVerify = verifyMobilePassToken(token, { expectedVenueId: venueId, cardQrCode: '' });
        if (legacyVerify.ok) {
          return { ok: true, member: mobileMember, token, auth_kind: 'mobile_pass_v2' };
        }
      }
      return {
        ok: false,
        status: boundVerify.status,
        code: boundVerify.code,
        error: boundVerify.error,
        token,
      };
    }
    return { ok: true, member: mobileMember, token, auth_kind: 'mobile_pass_v2' };
  }

  const exactPattern = escapeIlikeExact(token);
  let member = null;

  // 1. Primary lookup by qr_code (case-insensitive exact match, strictly scoped to venueId)
  if (!token.includes('*')) {
    const { data: byQr, error: qrErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .ilike('qr_code', exactPattern)
      .limit(2);
    if (qrErr) throw qrErr;
    if (byQr?.length > 1) {
      return { ok: false, status: 409, code: 'AMBIGUOUS_CARD', error: 'Multiple Cards Match This QR Code', token };
    }
    member = byQr?.[0] || null;
  }

  // 2. Fallback lookup by member_number (case-insensitive exact match, strictly scoped to venueId)
  if (!member && allowMemberNumber && !token.includes('*')) {
    const { data: byNum, error: numErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .ilike('member_number', exactPattern)
      .limit(2);
    if (numErr) throw numErr;
    if (byNum?.length > 1) {
      return { ok: false, status: 409, code: 'AMBIGUOUS_CARD', error: 'Multiple Cards Match This Number', token };
    }
    member = byNum?.[0] || null;

    // 2b. Forgiving hyphen/space normalization (e.g. CLUB00001 or "CLUB 00001" -> "CLUB-00001")
    if (!member) {
      const compact = token.replace(/[\s-]+/g, '');
      const hyphenMatch = /^([A-Za-z]{2,8})(\d{2,10})$/.exec(compact);
      if (hyphenMatch) {
        const normalizedCandidate = `${hyphenMatch[1]}-${hyphenMatch[2]}`;
        if (normalizedCandidate.toLowerCase() !== token.toLowerCase()) {
          const { data: byNorm, error: normErr } = await supabase
            .from('commander_members')
            .select('*')
            .eq('venue_id', venueId)
            .ilike('member_number', escapeIlikeExact(normalizedCandidate))
            .limit(2);
          if (normErr) throw normErr;
          if (byNorm?.length > 1) {
            return { ok: false, status: 409, code: 'AMBIGUOUS_CARD', error: 'Multiple Cards Match This Number', token };
          }
          member = byNorm?.[0] || null;
        }
      }
    }
  }

  // 3. Optional fallback by UUID (legacy cards / direct member id lookup)
  if (!member && allowUuid && UUID_RE.test(token)) {
    const normalizedUuid = token.toLowerCase();
    const { data: byId, error: idErr } = await supabase
      .from('commander_members')
      .select('*')
      .eq('venue_id', venueId)
      .eq('id', normalizedUuid)
      .limit(1);
    if (idErr) throw idErr;
    member = byId?.[0] || null;
  }

  // 4. Optional fallback by 10-15 digit phone number (strictly scoped to venueId)
  // Matches digits-only AND normalized formatted patterns safely via parameterized .in()
  if (!member && allowPhone) {
    const digits = token.replace(/\D/g, '');
    if (/^[+()\d .-]+$/.test(token) && digits.length >= 10 && digits.length <= 15) {
      const candidateSet = new Set([digits, `+${digits}`]);
      const addTenDigitVariants = (ten) => {
        const a = ten.slice(0, 3);
        const b = ten.slice(3, 6);
        const c = ten.slice(6, 10);
        candidateSet.add(ten);
        candidateSet.add(`1${ten}`);
        candidateSet.add(`+1${ten}`);
        candidateSet.add(`${a}-${b}-${c}`);
        candidateSet.add(`(${a}) ${b}-${c}`);
        candidateSet.add(`(${a})${b}-${c}`);
        candidateSet.add(`${a}.${b}.${c}`);
        candidateSet.add(`${a} ${b} ${c}`);
        candidateSet.add(`+1 ${a}-${b}-${c}`);
        candidateSet.add(`+1 (${a}) ${b}-${c}`);
        candidateSet.add(`1-${a}-${b}-${c}`);
      };
      if (digits.length === 10) {
        addTenDigitVariants(digits);
      } else if (digits.length === 11 && digits.startsWith('1')) {
        addTenDigitVariants(digits.slice(1));
      }
      candidateSet.add(token);

      const { data: byPhone, error: phoneErr } = await supabase
        .from('commander_members')
        .select('*')
        .eq('venue_id', venueId)
        .in('phone', [...candidateSet])
        .limit(2);
      if (phoneErr) throw phoneErr;
      if (byPhone?.length > 1) {
        return {
          ok: false,
          status: 409,
          code: 'AMBIGUOUS_PHONE',
          error: 'Multiple Members Share This Phone Number. Scan Their Card.',
          token,
        };
      }
      member = byPhone?.[0] || null;
    }
  }

  // Defense-in-depth: never return a member belonging to another venue
  if (member && member.venue_id !== undefined && member.venue_id !== null && String(member.venue_id) !== String(venueId)) {
    return {
      ok: false,
      status: 403,
      code: 'CARD_OTHER_VENUE',
      error: 'This Card Belongs To A Different Club',
      token,
    };
  }

  // 4b. Retired / rotated lost-card detection within THIS club (zero cross-venue leak)
  if (!member && !token.includes('*') && token.length >= 4) {
    const variantSet = new Set([token, token.toUpperCase(), token.toLowerCase()]);
    // Include canonical mixed-case variant (`CMD-<venue>-<lower>` / `STAFF-<lower>`)
    // so Postgres case-sensitive `overlaps()` matches legacy mixed-case entries even
    // when scanned with Caps Lock / uppercase keyboard wedges.
    const cmdPrefixMatch = /^(CMD-\d+-|STAFF-)([A-Za-z0-9-]+)$/i.exec(token);
    if (cmdPrefixMatch) {
      variantSet.add(`${cmdPrefixMatch[1].toUpperCase()}${cmdPrefixMatch[2].toLowerCase()}`);
      variantSet.add(`${cmdPrefixMatch[1].toUpperCase()}${cmdPrefixMatch[2].toUpperCase()}`);
    }
    const variants = [...variantSet];
    const q = supabase
      .from('commander_members')
      .select('id, venue_id, card_version, previous_qr_codes')
      .eq('venue_id', venueId);
    if (typeof q?.overlaps === 'function') {
      const { data: retired, error: retiredErr } = await q.overlaps('previous_qr_codes', variants).limit(1);
      if (retiredErr) {
        // Tolerate ONLY Postgres 42703 when pre-migration tables lack previous_qr_codes;
        // fail closed on any genuine DB outage so retired cards are never treated as 404.
        if (String(retiredErr.code || '') !== '42703') {
          console.warn('[memberQrLookup] Retired-card lookup failed:', retiredErr.message || retiredErr);
          return {
            ok: false,
            status: 503,
            code: 'CARD_VERIFICATION_UNAVAILABLE',
            error: 'Could Not Verify Card Status. Please Try Again.',
            token,
          };
        }
      } else {
        const replaced = retired?.[0];
        if (replaced && String(replaced.venue_id) === String(venueId)) {
          const ver = Number(replaced.card_version) || 2;
          return {
            ok: false,
            status: 409,
            code: 'CARD_REPLACED',
            card_version: ver,
            error: `This Card Was Replaced (V${ver} Issued) - Ask Player For Their New Card`,
            token,
          };
        }
      }
    }
  }

  // 4c. Legacy notes-tag Lost / Replaced Card Revocation Detection (within active club)
  if (!member && !token.includes('*') && token.length >= 6) {
    const { data: revokedRows, error: revokedErr } = await supabase
      .from('commander_members')
      .select('id, first_name, last_name')
      .eq('venue_id', venueId)
      .ilike('notes', `%[REVOKED_QR:${exactPattern}]%`)
      .limit(1);
    if (revokedErr) {
      console.warn('[memberQrLookup] Revoked-card notes lookup failed:', revokedErr.message || revokedErr);
      return {
        ok: false,
        status: 503,
        code: 'CARD_VERIFICATION_UNAVAILABLE',
        error: 'Could Not Verify Card Status. Please Try Again.',
        token,
      };
    }
    if (revokedRows?.length > 0) {
      const revName = `${revokedRows[0].first_name || ''} ${revokedRows[0].last_name || ''}`.trim();
      return {
        ok: false,
        status: 403,
        code: 'CARD_REVOKED',
        error: revName
          ? `Revoked / Lost Card For ${revName}. Ask Member For Their Replacement Card.`
          : 'This Card Was Replaced Or Revoked. Ask Member For Their Current Card.',
        token,
      };
    }
  }

  // 5. Cross-club card detection (zero PII leaked: reads only venue_id)
  if (!member && detectOtherClubQr && !token.includes('*') && token.length >= 4) {
    const otherQuery = supabase
      .from('commander_members')
      .select('venue_id')
      .ilike('qr_code', exactPattern);
    if (typeof otherQuery?.neq === 'function') {
      const { data: otherClub, error: otherClubErr } = await otherQuery.neq('venue_id', venueId).limit(1);
      if (otherClubErr) {
        console.warn('[memberQrLookup] Cross-club card lookup failed:', otherClubErr.message || otherClubErr);
        return {
          ok: false,
          status: 503,
          code: 'CARD_VERIFICATION_UNAVAILABLE',
          error: 'Could Not Verify Card Status. Please Try Again.',
          token,
        };
      }
      if (otherClub?.[0] && String(otherClub[0].venue_id) !== String(venueId)) {
        return {
          ok: false,
          status: 403,
          code: 'CARD_OTHER_VENUE',
          error: 'This Card Belongs To A Different Club',
          token,
        };
      }
    }
  }

  if (!member) {
    return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Member Not Found', token };
  }

  return { ok: true, member, token };
}

/**
 * Fail-closed compliance gate for any member scan / seat-in / registration.
 * Refuses banned, suspended, and actively self-excluded members (member status,
 * [SELF_EXCLUSION:...] note tag, and commander_self_exclusions rows on member.id
 * or linked member.user_id). Returns 503 if exclusions cannot be read.
 */
export async function checkMemberScanEligibility(supabase, { member, venueId, membershipRequired = true }) {
  if (!member) {
    return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Member Not Found' };
  }

  // Evaluate regulatory & compliance refusals BEFORE payment status so banned,
  // suspended, or self-excluded accounts (including pending-payment signups)
  // always receive the authoritative compliance block and fail closed on DB outage.
  const status = String(member.membership_status || '').toLowerCase();
  if (status === 'banned') {
    return {
      ok: false,
      status: 403,
      code: 'MEMBER_BANNED',
      error: 'Member Is Banned From This Venue',
    };
  }
  if (status === 'suspended') {
    return {
      ok: false,
      status: 403,
      code: 'MEMBER_SUSPENDED',
      error: 'Member Account Is Suspended',
    };
  }

  const memberLevelVerdict = evaluateMemberExclusionRecord({ member });
  if (memberLevelVerdict.excluded) {
    return {
      ok: false,
      status: 403,
      code: 'SELF_EXCLUDED',
      error: 'Member Is Currently Self-Excluded',
      exclusion: memberLevelVerdict,
    };
  }

  try {
    const playerIds = [...new Set([member.user_id, member.id].filter(Boolean).map(String))];
    const memberIdStr = member.id ? String(member.id) : null;
    const exclusionQueries = [];
    if (memberIdStr) {
      exclusionQueries.push(
        supabase
          .from('commander_self_exclusions')
          .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
          .eq('member_id', memberIdStr)
          .is('lifted_at', null)
          .limit(20)
      );
    }
    if (playerIds.length > 0) {
      exclusionQueries.push(
        supabase
          .from('commander_self_exclusions')
          .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
          .in('player_id', playerIds)
          .is('lifted_at', null)
          .limit(20)
      );
    }
    if (exclusionQueries.length > 0) {
      const results = await Promise.all(exclusionQueries);
      for (const r of results) {
        if (r?.error) {
          console.error('[memberQrLookup] Self-exclusion query failed:', r.error.message || r.error);
          return {
            ok: false,
            status: 503,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          };
        }
      }
      const exclusions = results.flatMap((r) => (Array.isArray(r?.data) ? r.data : []));
      const nowMs = Date.now();
      let sisterVenueIds = [];
      if (exclusions.length > 0 && venueId) {
        try {
          const sisters = await mutualSisterVenues(supabase, venueId);
          sisterVenueIds = Array.isArray(sisters) ? sisters : [];
        } catch {
          sisterVenueIds = [];
        }
      }
      const federatedResult = evaluateSisterClubExclusion({
        exclusions,
        venueId,
        sisterVenueIds,
        nowMs,
      });
      const activeExclusion = federatedResult.excluded
        ? federatedResult.matchedRow
        : exclusions.find((row) => (
            exclusionAppliesToVenue(row, venueId)
              && evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded
          ));
      if (activeExclusion) {
        return {
          ok: false,
          status: 403,
          code: 'SELF_EXCLUDED',
          error: federatedResult.federated
            ? 'Member Is Self-Excluded Across Sister Club / Network'
            : 'Member Is Currently Self-Excluded',
          exclusion: activeExclusion,
          federated_exclusion: Boolean(federatedResult.federated),
        };
      }
    }
  } catch (exErr) {
    console.error('[memberQrLookup] Self-exclusion check failed:', exErr?.message || exErr);
    return {
      ok: false,
      status: 503,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
    };
  }

  if (membershipRequired && isPendingKioskMembership(member)) {
    return {
      ok: false,
      status: 403,
      code: 'MEMBERSHIP_PAYMENT_REQUIRED',
      error: 'Please Pay For Your Membership At The Desk Before Playing',
    };
  }

  return { ok: true };
}
