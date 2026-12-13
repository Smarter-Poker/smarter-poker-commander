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
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseScanPayload, assertCardMatchesVenue } from '../../../src/lib/commander/memberQrLookup';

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

    const results = [];

    // 1. Fetch active staff (owners, managers, floor) — READ-ONLY cross-reference
    try {
      let staffQ = getSupabase()
        .from('commander_staff')
        .select('id, display_name, role, user_id, linked_user_id, is_active')
        .eq('venue_id', venueFilter)
        .eq('is_active', true)
        .in('role', ['owner', 'manager', 'floor'])
        .limit(100);

      if (searchQuery.length >= 2) {
        staffQ = staffQ.ilike('display_name', `%${escapeIlike(searchQuery)}%`);
      }

      const { data: staffMembers } = await staffQ.order('role', { ascending: true });

      if (staffMembers && staffMembers.length > 0) {
        const staffUserIds = staffMembers
          .map((s) => s.user_id || s.linked_user_id)
          .filter(Boolean);

        let linkedMembers = [];
        if (staffUserIds.length > 0) {
          const [byIdRes, byUserRes] = await Promise.all([
            getSupabase()
              .from('commander_members')
              .select(MEMBER_SEARCH_SELECT)
              .eq('venue_id', venueFilter)
              .in('id', staffUserIds)
              .limit(100),
            getSupabase()
              .from('commander_members')
              .select(MEMBER_SEARCH_SELECT)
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
      let query = getSupabase()
        .from('commander_members')
        .select(MEMBER_SEARCH_SELECT)
        .eq('venue_id', venueFilter)
        .limit(limitNum);

      if (isPhone) {
        const digits = searchQuery.replace(/\D/g, '');
        query = query.or(`phone.ilike.%${digits}%,member_number.ilike.%${digits}%`);
      } else {
        const safeTerm = searchQuery.replace(/[^\p{L}\p{N} '@+-]+/gu, ' ').trim();
        if (!safeTerm) return res.status(200).json({ success: true, data: [] });
        {
          const [first, ...rest] = safeTerm.split(/\s+/);
          const fullName = rest.length ? `,and(first_name.ilike.${first}%,last_name.ilike.${rest.join(' ')}%)` : '';
          query = query.or(
            `first_name.ilike.%${safeTerm}%,last_name.ilike.%${safeTerm}%,member_number.ilike.%${safeTerm}%,qr_code.ilike.%${safeTerm}%,phone.ilike.%${safeTerm}%,email.ilike.%${safeTerm}%${fullName}`
          );
        }
      }

      const { data: members, error } = await query.order('last_visit', { ascending: false, nullsFirst: false });
      if (!error && members) {
        const existingIds = new Set(results.map((r) => String(r.id)));
        const existingUserIds = new Set(results.filter((r) => r.user_id).map((r) => String(r.user_id)));
        for (const m of members) {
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
          .select(MEMBER_SEARCH_SELECT)
          .eq('venue_id', venueFilter)
          .order('last_visit', { ascending: false, nullsFirst: false })
          .limit(Math.max(limitNum - results.length, 5));
        if (recentMembersErr) console.error('[members/search] recentMembers lookup failed:', recentMembersErr.message || recentMembersErr);
        if (recentMembers) {
          const existingIds = new Set(results.map((r) => String(r.id)));
          const existingUserIds = new Set(results.filter((r) => r.user_id).map((r) => String(r.user_id)));
          for (const m of recentMembers) {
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
          .select('id, player_id, player_name, player_phone, signup_method, status, created_at')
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

        const { data: wlMatches } = await wlQuery.order('created_at', { ascending: false });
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

    // 4. Enrich with active self-exclusion and ban/suspension flags (single batch query)
    const lookupIds = new Set();
    for (const r of results) {
      if (r.user_id) lookupIds.add(String(r.user_id));
      if (r.id && !String(r.id).startsWith('wl-')) lookupIds.add(String(r.id));
    }

    const exclusionByPlayerId = new Map();
    if (lookupIds.size > 0) {
      try {
        const safeVenueId = String(venueFilter).replace(/[^a-zA-Z0-9-]/g, '');
        let exQuery = getSupabase()
          .from('commander_self_exclusions')
          .select('id, player_id, venue_id, exclusion_type, reason, expires_at, lifted_at')
          .in('player_id', Array.from(lookupIds))
          .is('lifted_at', null)
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
          .limit(200);

        if (safeVenueId) {
          exQuery = exQuery.or(`venue_id.eq.${safeVenueId},scope.eq.network`);
        }

        const { data: exclusions } = await exQuery;
        if (Array.isArray(exclusions)) {
          for (const ex of exclusions) {
            if (ex.player_id && !exclusionByPlayerId.has(String(ex.player_id))) {
              exclusionByPlayerId.set(String(ex.player_id), ex);
            }
          }
        }
      } catch (exErr) {
        console.warn('Self-exclusion enrichment warning:', exErr);
      }
    }

    const enriched = results.map((r) => {
      const ex = (r.user_id && exclusionByPlayerId.get(String(r.user_id)))
        || exclusionByPlayerId.get(String(r.id))
        || null;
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

    return res.status(200).json({ success: true, data: enriched.map((row) => memberSearchRowFor(staff, row)) });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
