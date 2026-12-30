/**
 * Member Search API
 * GET /api/commander/members/search?q=query&limit=10&venue_id=xxx
 * Search members by name, phone number, email, or member number.
 * Also returns active venue staff alongside members.
 * Read-only: NEVER mutates commander_members on GET.
 * Includes user_id, qr_code, and ban / self-exclusion status for Responsible Gaming & Cashier.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { memberSearchRowFor } from '../../../src/lib/commander/memberPrivacy';
import { withIdExpired, venueTodayKey } from '../../../src/lib/commander/memberIdExpiry';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  parseScanPayload,
  assertCardMatchesVenue,
  lookupVenueMemberByScan,
  escapeIlikeExact,
} from '../../../src/lib/commander/memberQrLookup';
import { isMobilePassTokenFormat } from '../../../src/lib/commander/mobilePassToken';
import { isLawfullyErasedMember } from '../../../src/lib/commander/publicMemberPassLookup';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

async function loadActiveExclusionsById(supabase, results, venueFilter, nowMs) {
  const lookupIds = new Set();
  for (const r of results || []) {
    if (r?.user_id) lookupIds.add(String(r.user_id));
    if (r?.id && !String(r.id).startsWith('wl-')) lookupIds.add(String(r.id));
  }

  const exclusionByPlayerId = new Map();
  if (lookupIds.size === 0) {
    return { exclusionByPlayerId, error: null };
  }

  const idList = Array.from(lookupIds);
  const [byPlayerRes, byMemberRes] = await Promise.all([
    supabase
      .from('commander_self_exclusions')
      .select('id, player_id, member_id, venue_id, scope, exclusion_type, exclusion_status, reason, expires_at, lifted_at')
      .in('player_id', idList)
      .is('lifted_at', null)
      .limit(200),
    supabase
      .from('commander_self_exclusions')
      .select('id, player_id, member_id, venue_id, scope, exclusion_type, exclusion_status, reason, expires_at, lifted_at')
      .in('member_id', idList)
      .is('lifted_at', null)
      .limit(200),
  ]);

  if (byPlayerRes?.error) {
    return { exclusionByPlayerId, error: byPlayerRes.error };
  }
  if (byMemberRes?.error && String(byMemberRes.error.code || '') !== '42703') {
    return { exclusionByPlayerId, error: byMemberRes.error };
  }

  const allExclusions = [
    ...(Array.isArray(byPlayerRes?.data) ? byPlayerRes.data : []),
    ...(Array.isArray(byMemberRes?.data) ? byMemberRes.data : []),
  ];
  for (const ex of allExclusions) {
    if (!exclusionAppliesToVenue(ex, venueFilter)) continue;
    if (!evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs }).excluded) continue;
    if (ex.player_id && !exclusionByPlayerId.has(String(ex.player_id))) {
      exclusionByPlayerId.set(String(ex.player_id), ex);
    }
    if (ex.member_id && !exclusionByPlayerId.has(String(ex.member_id))) {
      exclusionByPlayerId.set(String(ex.member_id), ex);
    }
  }

  return { exclusionByPlayerId, error: null };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/search');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Escape SQL LIKE wildcards */
function escapeIlike(s) {
  return (s || '').replace(/[%_\\]/g, (c) => '\\' + c);
}

// Format phone to 555-555-5555
function formatPhone(raw) {
  if (!raw) return null;
  const d = String(raw).replace(/\D/g, '');
  const digits = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  if (digits.length !== 10) return raw;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

const MEMBER_SEARCH_SELECT = [
  'id',
  'user_id',
  'first_name',
  'last_name',
  'phone',
  'email',
  'photo_url',
  'last_visit',
  'comp_balance',
  'membership_tier',
  'membership_status',
  'membership_expires',
  'time_balance_minutes',
  'member_number',
  'qr_code',
  'notes',
  // The cashier warns on an expired ID (id_expired, memberIdExpiry.js);
  // memberSearchRowFor still strips both for roles below the desk.
  'id_expiry',
].join(', ');

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { q, limit = '10', venue_id } = req.query;
    const rawSearchQuery = typeof q === 'string' ? q.trim() : '';
    if (rawSearchQuery.length > 160) return res.status(400).json({ success: false, error: 'Search Is Too Long' });
    const searchQuery = (rawSearchQuery.includes('/check-in/') || /^https?:\/\//i.test(rawSearchQuery))
      ? parseScanPayload(rawSearchQuery)
      : rawSearchQuery;
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);

    // Strict fail-closed venue_id ownership check against authenticated staff session
    const venueFilter = venue_id ?? staff.venue_id;
    if (!venueFilter) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueFilter }, 'Members')) return;

    // Immediately detect cross-club QR card prefixes (CMD-<other>- / STAFF-<other>-) with zero PII leak
    if (searchQuery.length >= 4 && assertCardMatchesVenue(searchQuery, venueFilter)) {
      return res.status(200).json({
        success: true,
        data: [],
        card_other_venue: true,
        error_notice: 'This Card Belongs To A Different Club',
      });
    }

    // Rotating signed mobile pass QR (`CMDV2.<venue>.<member>.<window>.<sig>`)
    if (isMobilePassTokenFormat(searchQuery)) {
      const mobileLookup = await lookupVenueMemberByScan(getSupabase(), {
        venueId: venueFilter,
        rawInput: searchQuery,
        detectOtherClubQr: true,
        listedOnly: true,
      });
      if (!mobileLookup.ok) {
        return res.status(200).json({
          success: true,
          data: [],
          ...(mobileLookup.code === 'CARD_OTHER_VENUE' ? { card_other_venue: true } : {}),
          ...((mobileLookup.code === 'CARD_REVOKED' || mobileLookup.code === 'CARD_REPLACED') ? { card_revoked: true } : {}),
          error_notice: mobileLookup.error,
        });
      }
      const m = mobileLookup.member;
      if (isLawfullyErasedMember(m)) {
        return res.status(200).json({
          success: true,
          data: [],
          error_notice: 'Member Record Not Found',
        });
      }
      const nowMs = Date.now();
      const { exclusionByPlayerId, error: mobileExErr } = await loadActiveExclusionsById(
        getSupabase(),
        [m],
        venueFilter,
        nowMs
      );
      if (mobileExErr) {
        console.error('[members/search] Mobile pass self-exclusion enrichment failed:', mobileExErr.message || mobileExErr);
        return res.status(503).json({
          success: false,
          code: 'EXCLUSION_CHECK_UNAVAILABLE',
          error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
        });
      }
      const dbEx = (m.user_id && exclusionByPlayerId.get(String(m.user_id)))
        || exclusionByPlayerId.get(String(m.id))
        || null;
      const noteEval = evaluateMemberExclusionRecord({ member: m, nowMs });
      const ex = dbEx || (noteEval.excluded ? noteEval : null);
      const safeRow = memberSearchRowFor(staff, {
        ...m,
        phone: formatPhone(m.phone),
        is_banned: (m.membership_status || '').toLowerCase() === 'banned',
        is_suspended: (m.membership_status || '').toLowerCase() === 'suspended',
        is_excluded: Boolean(ex),
        exclusion_expires_at: ex?.expires_at || null,
        exclusion_reason: ex?.reason || null,
      });
      return res.status(200).json({ success: true, data: [withIdExpired(safeRow, await venueTodayKey(getSupabase(), venueFilter))] });
    }

    const results = [];

    // 1. Fetch active staff (owners, managers, floor) — READ-ONLY cross-reference
    try {
      let staffQ = getSupabase()
        .from('commander_staff')
        .select('id, display_name, role, user_id, linked_user_id, is_active').neq('commander_unlisted', true)
        .eq('venue_id', venueFilter)
        .eq('is_active', true)
        .in('role', ['owner', 'manager', 'floor'])
        .limit(100);

      if (searchQuery.length >= 2) {
        staffQ = staffQ.ilike('display_name', `%${escapeIlike(searchQuery)}%`);
      }

      const { data: staffMembers, error: staffListErr } = await staffQ.order('role', { ascending: true });
      if (staffListErr) console.warn('[members/search] staff lookup warning:', staffListErr.message || staffListErr);

      if (staffMembers && staffMembers.length > 0) {
        const staffUserIds = staffMembers
          .map((s) => s.user_id || s.linked_user_id)
          .filter(Boolean);

        let linkedMembers = [];
        if (staffUserIds.length > 0) {
          const [byIdRes, byUserRes] = await Promise.all([
            getSupabase()
              .from('commander_members')
              .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
              .eq('venue_id', venueFilter)
              .in('id', staffUserIds)
              .limit(100),
            getSupabase()
              .from('commander_members')
              .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
              .eq('venue_id', venueFilter)
              .in('user_id', staffUserIds)
              .limit(100),
          ]);
          if (byIdRes.error) console.warn('[members/search] linked staff lookup warning:', byIdRes.error.message);
          if (byUserRes.error) console.warn('[members/search] linked staff user_id lookup warning:', byUserRes.error.message);
          linkedMembers = [...(byIdRes.data || []), ...(byUserRes.data || [])];
        }

        const memberByUserId = new Map();
        for (const m of linkedMembers) {
          if (isLawfullyErasedMember(m)) continue;
          if (m.id) memberByUserId.set(String(m.id), m);
          if (m.user_id) memberByUserId.set(String(m.user_id), m);
        }

        for (const s of staffMembers) {
          const nameParts = (s.display_name || '').trim().split(/\s+/);
          const sfFirst = nameParts[0] || s.display_name || '';
          const sfLast = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';
          const staffUid = s.user_id || s.linked_user_id || null;
          const memberRec = staffUid ? memberByUserId.get(String(staffUid)) || null : null;

          results.push({
            id: memberRec?.id || s.id,
            user_id: memberRec?.user_id || staffUid,
            first_name: memberRec?.first_name || sfFirst,
            last_name: memberRec?.last_name ?? sfLast,
            name: s.display_name,
            phone: memberRec?.phone ? formatPhone(memberRec.phone) : null,
            email: memberRec?.email || null,
            photo_url: memberRec?.photo_url || null,
            last_visit: memberRec?.last_visit || null,
            comp_balance: memberRec?.comp_balance || 0,
            membership_tier: memberRec?.membership_tier || null,
            membership_status: memberRec?.membership_status || 'active',
            membership_expires: memberRec?.membership_expires || null,
            time_balance_minutes: memberRec?.time_balance_minutes || 0,
            member_number: memberRec?.member_number || null,
            qr_code: memberRec?.qr_code || null,
            ...(memberRec ? { id_expiry: memberRec.id_expiry ?? null } : {}),
            _is_staff: true,
            _staff_role: s.role,
            _staff_id: s.id,
          });
        }
      }
    } catch (staffErr) {
      console.warn('Staff search warning:', staffErr);
    }

    // 2. Search commander_members
    if (searchQuery.length >= 2) {
      const isPhone = /^\d+$/.test(searchQuery.replace(/[\s\-()]/g, ''));
      let members = null;
      let error = null;

      if (isPhone) {
        const digits = searchQuery.replace(/\D/g, '');
        const last10 = digits.length === 11 && digits.startsWith('1')
          ? digits.slice(1)
          : (digits.length === 10 ? digits : '');
        if (last10 && typeof getSupabase().rpc === 'function') {
          const rpcRes = await getSupabase().rpc('commander_lookup_phone_last10', {
            p_phone_last10: last10,
            p_venue_id: Number(venueFilter),
          });
          if (!rpcRes?.error && Array.isArray(rpcRes?.data) && rpcRes.data.length > 0) {
            const matchedIds = rpcRes.data.map((r) => r?.id).filter(Boolean).slice(0, limitNum);
            if (matchedIds.length > 0) {
              const byIdsRes = await getSupabase()
                .from('commander_members')
                .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
                .eq('venue_id', venueFilter)
                .in('id', matchedIds)
                .order('last_visit', { ascending: false, nullsFirst: false })
                .limit(limitNum);
              if (!byIdsRes.error && Array.isArray(byIdsRes.data)) {
                members = byIdsRes.data;
              }
            }
          }
        }
        if (members === null) {
          const fallbackRes = await getSupabase()
            .from('commander_members')
            .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
            .eq('venue_id', venueFilter)
            .or(`phone.ilike.%${digits}%,member_number.ilike.%${digits}%`)
            .order('last_visit', { ascending: false, nullsFirst: false })
            .limit(limitNum);
          members = fallbackRes.data;
          error = fallbackRes.error;
        }
      } else {
        const safeTerm = searchQuery.replace(/[^\p{L}\p{N} '@+-]+/gu, ' ').trim();
        if (!safeTerm) return res.status(200).json({ success: true, data: [] });
        const [first, ...rest] = safeTerm.split(/\s+/);
        const fullName = rest.length ? `,and(first_name.ilike.${first}%,last_name.ilike.${rest.join(' ')}%)` : '';
        const textRes = await getSupabase()
          .from('commander_members')
          .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
          .eq('venue_id', venueFilter)
          .or(
            `first_name.ilike.%${safeTerm}%,last_name.ilike.%${safeTerm}%,member_number.ilike.%${safeTerm}%,qr_code.ilike.%${safeTerm}%,phone.ilike.%${safeTerm}%,email.ilike.%${safeTerm}%${fullName}`
          )
          .order('last_visit', { ascending: false, nullsFirst: false })
          .limit(limitNum);
        members = textRes.data;
        error = textRes.error;
      }

      if (!error && members) {
        const existingIds = new Set(results.map((r) => String(r.id)));
        const existingUserIds = new Set(results.filter((r) => r.user_id).map((r) => String(r.user_id)));
        for (const m of members) {
          if (isLawfullyErasedMember(m)) continue;
          if (existingIds.has(String(m.id))) continue;
          if (m.user_id && existingUserIds.has(String(m.user_id))) continue;
          results.push({ ...m, phone: formatPhone(m.phone) });
        }
      }
    } else {
      // No search query - show recent members alongside staff
      try {
        const { data: recentMembers, error: recentMembersErr } = await getSupabase()
          .from('commander_members')
          .select(MEMBER_SEARCH_SELECT).neq('commander_unlisted', true)
          .eq('venue_id', venueFilter)
          .order('last_visit', { ascending: false, nullsFirst: false })
          .limit(Math.max(limitNum - results.length, 5));
        if (recentMembersErr) console.error('[members/search] recentMembers lookup failed:', recentMembersErr.message || recentMembersErr);
        if (recentMembers) {
          const existingIds = new Set(results.map((r) => String(r.id)));
          const existingUserIds = new Set(results.filter((r) => r.user_id).map((r) => String(r.user_id)));
          for (const m of recentMembers) {
            if (isLawfullyErasedMember(m)) continue;
            if (existingIds.has(String(m.id))) continue;
            if (m.user_id && existingUserIds.has(String(m.user_id))) continue;
            results.push({ ...m, phone: formatPhone(m.phone) });
          }
        }
      } catch { /* ignore */ }
    }

    // 3. Waitlist fallback (for web/kiosk sign-ups without member record)
    if (searchQuery.length >= 2 && results.length === 0) {
      try {
        let wlQuery = getSupabase()
          .from('commander_waitlist')
          .select('id, player_id, player_name, player_phone, signup_method, status, created_at').neq('commander_unlisted', true)
          .eq('venue_id', venueFilter)
          .in('status', ['waiting', 'called'])
          .limit(limitNum);

        const isPhone = /^\d+$/.test(searchQuery.replace(/[\s\-()]/g, ''));
        if (isPhone) {
          const digits = searchQuery.replace(/\D/g, '');
          wlQuery = wlQuery.ilike('player_phone', `%${escapeIlike(digits)}%`);
        } else {
          wlQuery = wlQuery.ilike('player_name', `%${escapeIlike(searchQuery)}%`);
        }

        const { data: wlMatches, error: wlListErr } = await wlQuery.order('created_at', { ascending: false });
        if (wlListErr) console.warn('[members/search] waitlist lookup warning:', wlListErr.message || wlListErr);
        if (wlMatches && wlMatches.length > 0) {
          const seen = new Set();
          for (const wl of wlMatches) {
            const dedupKey = `${(wl.player_name || '').toLowerCase()}::${wl.player_phone || ''}`;
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            const nameParts = (wl.player_name || '').trim().split(/\s+/);
            results.push({
              id: `wl-${wl.id}`,
              user_id: wl.player_id || null,
              first_name: nameParts[0] || wl.player_name,
              last_name: nameParts.length > 1 ? nameParts.slice(1).join(' ') : '',
              name: wl.player_name,
              phone: formatPhone(wl.player_phone) || null,
              email: null,
              last_visit: null,
              comp_balance: 0,
              membership_status: null,
              qr_code: null,
              _from_waitlist: true,
              _waitlist_id: wl.id,
              _signup_method: wl.signup_method,
            });
          }
        }
      } catch (wlErr) {
        console.warn('Waitlist fallback search warning:', wlErr);
      }
    }

    // 3b. Detect lost / revoked / replaced card QR searches (BOTH previous_qr_codes AND [REVOKED_QR:] notes)
    if (results.length === 0 && /^(?:CMD|STAFF|MBR|SP)-[A-Za-z0-9-]{3,}$/i.test(searchQuery)) {
      const variantSet = new Set([searchQuery, searchQuery.toUpperCase(), searchQuery.toLowerCase()]);
      const cmdMatch = /^(CMD-\d+-|STAFF-)([A-Za-z0-9-]+)$/i.exec(searchQuery);
      if (cmdMatch) {
        variantSet.add(`${cmdMatch[1].toUpperCase()}${cmdMatch[2].toLowerCase()}`);
        variantSet.add(`${cmdMatch[1].toUpperCase()}${cmdMatch[2].toUpperCase()}`);
      }
      const variants = [...variantSet];
      const prevQuery = getSupabase()
        .from('commander_members')
        .select('id, first_name, last_name, card_version, previous_qr_codes').neq('commander_unlisted', true)
        .eq('venue_id', venueFilter);
      if (typeof prevQuery?.overlaps === 'function') {
        const { data: prevRows, error: prevErr } = await prevQuery.overlaps('previous_qr_codes', variants).limit(1);
        if (prevErr) {
          if (String(prevErr.code || '') !== '42703') {
            console.warn('[members/search] replaced-card check warning:', prevErr.message || prevErr);
            return res.status(503).json({
              success: false,
              code: 'CARD_VERIFICATION_UNAVAILABLE',
              error: 'Could Not Verify Card Status. Please Try Again.',
            });
          }
        } else if (prevRows?.length > 0) {
          const revName = `${prevRows[0].first_name || ''} ${prevRows[0].last_name || ''}`.trim();
          const ver = Number(prevRows[0].card_version) || 2;
          return res.status(200).json({
            success: true,
            data: [],
            card_revoked: true,
            card_replaced: true,
            card_version: ver,
            error_notice: revName
              ? `Revoked / Lost Card For ${revName} (V${ver} Issued). Ask Member For Their Replacement Card.`
              : `This Card Was Replaced (V${ver} Issued). Ask Member For Their Current Card.`,
          });
        }
      }

      const { data: revRows, error: revErr } = await getSupabase()
        .from('commander_members')
        .select('id, first_name, last_name').neq('commander_unlisted', true)
        .eq('venue_id', venueFilter)
        .ilike('notes', `%[REVOKED_QR:${escapeIlikeExact(searchQuery)}]%`)
        .limit(1);
      if (revErr) {
        console.warn('[members/search] revoked-card check warning:', revErr.message || revErr);
        return res.status(503).json({
          success: false,
          code: 'CARD_VERIFICATION_UNAVAILABLE',
          error: 'Could Not Verify Card Status. Please Try Again.',
        });
      }
      if (revRows?.length > 0) {
        const revName = `${revRows[0].first_name || ''} ${revRows[0].last_name || ''}`.trim();
        return res.status(200).json({
          success: true,
          data: [],
          card_revoked: true,
          error_notice: revName
            ? `Revoked / Lost Card For ${revName}. Ask Member For Their Replacement Card.`
            : 'This Card Was Replaced Or Revoked. Ask Member For Their Current Card.',
        });
      }
    }

    // 4. Enrich with active self-exclusion and ban/suspension flags (query BOTH member_id & player_id)
    //    Fail closed (503) on DB errors rather than silently labeling excluded players `is_excluded: false`.
    const nowMs = Date.now();
    const { exclusionByPlayerId, error: exLookupErr } = await loadActiveExclusionsById(
      getSupabase(),
      results,
      venueFilter,
      nowMs
    );
    if (exLookupErr) {
      console.error('[members/search] Self-exclusion enrichment failed (fail-closed):', exLookupErr.message || exLookupErr);
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }

    const enriched = results.map((r) => {
      const dbEx = (r.user_id && exclusionByPlayerId.get(String(r.user_id)))
        || exclusionByPlayerId.get(String(r.id))
        || null;
      const noteEval = evaluateMemberExclusionRecord({ member: r, nowMs });
      const ex = dbEx || (noteEval.excluded ? noteEval : null);
      const status = (r.membership_status || '').toLowerCase();
      return {
        ...r,
        is_banned: status === 'banned',
        is_suspended: status === 'suspended',
        is_excluded: Boolean(ex),
        exclusion_expires_at: ex?.expires_at || null,
        exclusion_reason: ex?.reason || null,
      };
    });

    const searchTodayKey = await venueTodayKey(getSupabase(), venueFilter);
    return res.status(200).json({ success: true, data: enriched.map((row) => withIdExpired(memberSearchRowFor(staff, row), searchTodayKey)) });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
