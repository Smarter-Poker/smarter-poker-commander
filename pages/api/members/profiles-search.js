/**
 * Staff-only Smarter.Poker Player Account Search (for linking a club member)
 * GET /api/commander/members/profiles-search?q=<query>&limit=10
 *
 * Returns public profile identity fields (id, username, display_name, full_name,
 * avatar_url) plus whether the profile is already linked to another member in
 * this room. Never returns profile email or phone. Parameterized queries only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROFILE_SELECT = 'id, username, display_name, full_name, avatar_url';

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
  const fields = [profile.username, profile.display_name, profile.full_name]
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
        .limit(1);
      if (error) {
        console.warn('[members/profiles-search] exact id lookup failed:', error.message || error);
        return res.status(500).json({ success: false, error: 'Player Account Search Failed' });
      }
      for (const row of data || []) {
        if (row?.id) byId.set(String(row.id), row);
      }
    } else {
      const pattern = `%${escapeIlike(q)}%`;
      const [byUsername, byDisplay, byFull] = await Promise.all([
        sb.from('profiles').select(PROFILE_SELECT).ilike('username', pattern).limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('display_name', pattern).limit(limitNum),
        sb.from('profiles').select(PROFILE_SELECT).ilike('full_name', pattern).limit(limitNum),
      ]);

      const queryErr = byUsername.error || byDisplay.error || byFull.error;
      if (queryErr) {
        console.warn('[members/profiles-search] profile search failed:', queryErr.message || queryErr);
        return res.status(500).json({ success: false, error: 'Player Account Search Failed' });
      }

      for (const list of [byUsername.data, byDisplay.data, byFull.data]) {
        for (const row of list || []) {
          if (row?.id && !byId.has(String(row.id))) {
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
        const na = (a.display_name || a.full_name || a.username || '').toLowerCase();
        const nb = (b.display_name || b.full_name || b.username || '').toLowerCase();
        return na.localeCompare(nb);
      })
      .slice(0, limitNum);

    const linkedByUserId = new Map();
    if (sorted.length > 0) {
      const { data: existingLinks, error: linkErr } = await sb
        .from('commander_members')
        .select('id, user_id, first_name, last_name, member_number')
        .eq('venue_id', venueId)
        .in('user_id', sorted.map((p) => p.id));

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
        }
      }
    }

    const profiles = sorted.map((p) => ({
      id: p.id,
      username: p.username || null,
      display_name: p.display_name || null,
      full_name: p.full_name || null,
      avatar_url: p.avatar_url || null,
      linked_member: linkedByUserId.get(String(p.id)) || null,
    }));

    return res.status(200).json({ success: true, data: { profiles } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
