/**
 * Player Stats API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET /api/commander/analytics/players - Get player stats for venue
 */
import { PLAYER_STATS_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/players');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MEMBER_SORT = { total_hours: 'total_hours_played', total_visits: 'total_visits', last_visit: 'last_visit' };

/**
 * Club members as player rows. commander_player_stats holds app accounts only;
 * a room that checks players in by member card has every visit and hour on
 * commander_members, so until 2026-12-11 its Analytics read "0 All-Time
 * Roster" and an empty Top Players table beside a roster of regulars.
 */
function memberAsPlayer(m) {
  return {
    id: `member:${m.id}`,
    member_id: m.id,
    player_id: null,
    source: 'member',
    display_name: [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Member',
    total_visits: Number(m.total_visits) || 0,
    total_hours: Number(m.total_hours_played) || 0,
    total_buyin: null,
    last_visit: m.last_visit || null,
  };
}

function sortValue(row, field) {
  if (field === 'last_visit') return row.last_visit ? new Date(row.last_visit).getTime() || 0 : 0;
  return Number(row[field]) || 0;
}

// Auth: STAFF (PIN terminal staff, linked staff, or owner session)
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardManager(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    try {
      const {
        venue_id,
        sort_by = 'total_hours',
        sort_order = 'desc',
        search,
        limit: rawLimit = '50',
        offset: rawOffset = '0',
      } = req.query;

      const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
      const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);

      if (!venue_id) {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }

      if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

      let query = getSupabase()
        .from('commander_player_stats')
        .select(`
          ${PLAYER_STATS_COLUMNS},
          profiles:player_id (id, display_name, avatar_url, email)
        `, { count: 'exact' })
        .eq('venue_id', venue_id);

      const validSortFields = ['total_hours', 'total_visits', 'last_visit', 'total_buyin'];
      const sortField = validSortFields.includes(sort_by) ? sort_by : 'total_hours';
      query = query.order(sortField, { ascending: sort_order === 'asc' });

      const searchLower = search && String(search).trim() ? String(search).trim().toLowerCase() : '';

      let filteredData = [];
      let total = 0;
      const ascending = sort_order === 'asc';
      const memberSortCol = MEMBER_SORT[sortField] || 'total_visits';
      const memberQuery = () => getSupabase()
        .from('commander_members')
        .select('id, first_name, last_name, total_visits, total_hours_played, last_visit', { count: 'exact' })
        .eq('venue_id', venue_id)
        .order(memberSortCol, { ascending, nullsFirst: false })
        .order('id', { ascending: true });
      const mergeSorted = (rows) => [...rows].sort((a, b) => (
        ascending ? sortValue(a, sortField) - sortValue(b, sortField) : sortValue(b, sortField) - sortValue(a, sortField)
      ));

      if (searchLower) {
        // Filter across full venue roster (paged past PostgREST 1,000-row cap) BEFORE paginating
        const sb = getSupabase();
        const [{ rows: statsRows }, { rows: memberRows }] = await Promise.all([
          readAllPages(
            () => sb
              .from('commander_player_stats')
              .select(`
                ${PLAYER_STATS_COLUMNS},
                profiles:player_id (id, display_name, avatar_url, email)
              `)
              .eq('venue_id', venue_id),
            { maxRows: 50000 }
          ),
          readAllPages(
            () => sb
              .from('commander_members')
              .select('id, first_name, last_name, total_visits, total_hours_played, last_visit')
              .eq('venue_id', venue_id),
            { maxRows: 50000 }
          ),
        ]);
        const matchedStats = statsRows.filter((p) =>
          p.profiles?.display_name?.toLowerCase().includes(searchLower) ||
          p.profiles?.email?.toLowerCase().includes(searchLower)
        );
        const matchedMembers = memberRows
          .map(memberAsPlayer)
          .filter((p) => p.display_name.toLowerCase().includes(searchLower));
        const matched = mergeSorted([...matchedStats, ...matchedMembers]);
        total = matched.length;
        filteredData = matched.slice(offset, offset + limit);
      } else {
        // The first offset+limit rows of each source are enough to rank the page.
        const [statsRes, membersRes] = await Promise.all([
          query.range(0, offset + limit - 1),
          memberQuery().range(0, offset + limit - 1),
        ]);
        if (statsRes.error) throw statsRes.error;
        if (membersRes.error) throw membersRes.error;
        const statsRows = Array.isArray(statsRes.data) ? statsRes.data : [];
        const memberRows = (Array.isArray(membersRes.data) ? membersRes.data : []).map(memberAsPlayer);
        filteredData = mergeSorted([...statsRows, ...memberRows]).slice(offset, offset + limit);
        total = (statsRes.count ?? statsRows.length) + (membersRes.count ?? memberRows.length);
      }

      const payload = {
        players: filteredData,
        total,
        limit,
        offset,
      };

      return res.status(200).json({
        success: true,
        data: payload,
        ...payload,
      });
    } catch (error) {
      console.warn('Get player stats error:', error);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
