/**
 * Staff-only Smarter.Poker Player Account Search (for linking a club member)
 * GET /api/commander/members/profiles-search?q=<query>&limit=10
 *
 * Returns clean identity fields (id, display_full_name, full_name, display_name,
 * username, avatar_url, birth_month_year) plus whether the profile is already
 * linked to another member in this room.
 *
 * Privacy rules:
 *  - NEVER returns profile email, phone, or exact birth day-of-month.
 *  - `birth_month_year` exposes ONLY Month + Year (e.g. "Feb 1983") or Year ("1983").
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  formatBirthMonthYear,
  resolveProfileFullName,
  normalizeHubAvatarUrl,
} from '../../../src/lib/commander/clubAccountLink';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROFILE_SELECT = 'id, username, display_name, full_name, first_name, last_name, avatar_url, birthday, birth_year, is_horse';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/profiles-search');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

function profileRank(profile, queryLower) {
  const firstLast = [profile.first_name, profile.last_name].filter(Boolean).join(' ');
  const fields = [profile.full_name, firstLast, profile.display_name, profile.username]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase());
  if (fields.some((f) => f === queryLower)) return 0;
  if (fields.some((f) => f.startsWith(queryLower))) return 1;
  return 2;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (staff !== true && denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Searching Player Accounts')) {
      return;
    }

    const rawVenueId = req.query.venue_id;
    if (rawVenueId !== undefined && rawVenueId !== null && rawVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: rawVenueId }, 'Venue')) return;
    }

    const venueId = staff?.venue_id !== undefined && staff?.venue_id !== null
      ? staff.venue_id
      : rawVenueId;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length > 100) {
      return res.status(400).json({ success: false, error: 'Search Query Is Too Long' });
    }
    if (q.length < 2) {
      return res.status(200).json({ success: true, data: { profiles: [] } });
    }

    const limitNum = Math.min(Math.max(parseInt(req.query.limit || '10', 10) || 10, 1), 25);
    const sb = getSupabase();
    const byId = new Map();

    if (UUID_RE.test(q)) {
      const { data, error } = await sb
        .from('profiles')
        .select(PROFILE_SELECT)
        .eq('id', q)
        .or('is_horse.is.null,is_horse.eq.false')
        .limit(1);
      if (error) {
        console.warn('[members/profiles-search] exact id lookup failed:', error.message || error);
        return res.status(500).json({ success: false, error: 'Player Account Search Failed' });
      }
      for (const row of data || []) {
        if (row?.id && row?.is_horse !== true) byId.set(String(row.id), row);
      }
    } else {
      const pattern = `%${escapeIlike(q)}%`;
      const tokens = q.split(/\s+/).filter(Boolean);
      const queries = [
        sb.from('profiles').select(PROFILE_SELECT).ilike('username', pattern).or('is_horse.is.null,is_horse.eq.false').limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('display_name', pattern).or('is_horse.is.null,is_horse.eq.false').limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('full_name', pattern).or('is_horse.is.null,is_horse.eq.false').limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('first_name', pattern).or('is_horse.is.null,is_horse.eq.false').limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('last_name', pattern).or('is_horse.is.null,is_horse.eq.false').limit(limitNum),
      ];
      if (tokens.length >= 2) {
        const firstPattern = `%${escapeIlike(tokens[0])}%`;
        const lastPattern = `%${escapeIlike(tokens.slice(1).join(' '))}%`;
        queries.push(
          sb.from('profiles')
            .select(PROFILE_SELECT)
            .ilike('first_name', firstPattern)
            .ilike('last_name', lastPattern)
            .or('is_horse.is.null,is_horse.eq.false')
            .limit(limitNum),
        );
      }

      const results = await Promise.all(queries);
      const queryErr = results.find((r) => r?.error)?.error || null;
      if (queryErr) {
        console.warn('[members/profiles-search] profile search failed:', queryErr.message || queryErr);
        return res.status(500).json({ success: false, error: 'Player Account Search Failed' });
      }

      for (const resItem of results) {
        for (const row of resItem?.data || []) {
          if (row?.id && row?.is_horse !== true && !byId.has(String(row.id))) {
            byId.set(String(row.id), row);
          }
        }
      }
    }

    const qLower = q.toLowerCase();
    const sorted = Array.from(byId.values())
      .sort((a, b) => {
        const ra = profileRank(a, qLower);
        const rb = profileRank(b, qLower);
        if (ra !== rb) return ra - rb;
        const na = resolveProfileFullName(a).toLowerCase();
        const nb = resolveProfileFullName(b).toLowerCase();
        return na.localeCompare(nb);
      })
      .slice(0, limitNum);

    const linkedByUserId = new Map();
    const memberDobByUserId = new Map();
    if (sorted.length > 0) {
      const userIds = sorted.map((p) => p.id);
      const { data: existingLinks, error: linkErr } = await sb
        .from('commander_members')
        .select('id, user_id, first_name, last_name, member_number, date_of_birth')
        .eq('venue_id', venueId)
        .in('user_id', userIds);

      if (linkErr) {
        console.warn('[members/profiles-search] existing link lookup failed:', linkErr.message || linkErr);
        return res.status(500).json({ success: false, error: 'Could Not Verify Existing Member Links' });
      }

      for (const row of existingLinks || []) {
        if (row?.user_id) {
          linkedByUserId.set(String(row.user_id), {
            id: row.id,
            name: `${row.first_name || ''} ${row.last_name || ''}`.trim() || 'Member',
            member_number: row.member_number || null,
          });
          if (row.date_of_birth) {
            memberDobByUserId.set(String(row.user_id), row.date_of_birth);
          }
        }
      }

      // If any matched profiles lack profiles.birthday, check whether a linked
      // commander_members record in another room holds date_of_birth so staff
      // see accurate Month & Year (never day of month).
      const missingDobIds = sorted
        .filter((p) => !p.birthday && !memberDobByUserId.has(String(p.id)))
        .map((p) => p.id);
      if (missingDobIds.length > 0) {
        const { data: crossDobs, error: crossErr } = await sb
          .from('commander_members')
          .select('user_id, date_of_birth')
          .in('user_id', missingDobIds)
          .not('date_of_birth', 'is', null)
          .limit(missingDobIds.length * 2);
        if (crossErr) {
          console.warn('[members/profiles-search] fallback dob lookup warning:', crossErr.message || crossErr);
        } else {
          for (const row of crossDobs || []) {
            if (row?.user_id && row?.date_of_birth && !memberDobByUserId.has(String(row.user_id))) {
              memberDobByUserId.set(String(row.user_id), row.date_of_birth);
            }
          }
        }
      }
    }

    const profiles = sorted.map((p) => {
      const dobSource = p.birthday || memberDobByUserId.get(String(p.id)) || null;
      return {
        id: p.id,
        username: p.username || null,
        display_name: p.display_name || null,
        full_name: p.full_name || null,
        display_full_name: resolveProfileFullName(p),
        avatar_url: normalizeHubAvatarUrl(p.avatar_url),
        birth_month_year: formatBirthMonthYear(dobSource, p.birth_year),
        linked_member: linkedByUserId.get(String(p.id)) || null,
      };
    });

    return res.status(200).json({ success: true, data: { profiles } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
