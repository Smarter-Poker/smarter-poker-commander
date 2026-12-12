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
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { computeCompToRevenueRatio } from '../../../src/lib/commander/churnOutreach';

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
    comp_lifetime_earned: Number(m.comp_lifetime_earned) || 0,
  };
}

const ID_CHUNK_SIZE = 100;

async function readChunkedByIds(sb, table, selectCols, venueId, idCol, ids) {
  if (!ids.length) return [];
  const all = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + ID_CHUNK_SIZE);
    const { rows } = await readAllPages(
      () => sb.from(table).select(selectCols).eq('venue_id', venueId).in(idCol, chunk),
      { maxRows: 50000 }
    );
    all.push(...rows);
  }
  return all;
}

async function enrichPlayersWithCompRatio(sb, venueId, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const memberIds = [...new Set(rows.map((r) => r.member_id).filter(Boolean))];
  const playerIds = [...new Set(rows.map((r) => r.player_id).filter(Boolean))];

  const memberComps = new Map();
  const memberTimeRev = new Map();
  const playerComps = new Map();

  try {
    const [memberCompRows, memberSessionRows, playerCompRows] = await Promise.all([
      readChunkedByIds(sb, 'commander_member_comp_log', 'id, member_id, type, amount, notes', venueId, 'member_id', memberIds),
      readChunkedByIds(sb, 'commander_table_sessions', 'id, member_id, total_charge, amount_paid', venueId, 'member_id', memberIds),
      readChunkedByIds(sb, 'commander_comp_transactions', 'id, player_id, transaction_type, amount', venueId, 'player_id', playerIds),
    ]);

    for (const c of memberCompRows) {
      const key = String(c.member_id || '');
      if (!key) continue;
      const amt = Math.abs(Number(c.amount) || 0);
      if (isCompAwardReversal(c)) {
        memberComps.set(key, Math.max(0, (memberComps.get(key) || 0) - amt));
      } else if (c.type === 'award' || c.type === 'auto_hourly' || !c.type) {
        memberComps.set(key, (memberComps.get(key) || 0) + amt);
      }
    }

    for (const s of memberSessionRows) {
      const key = String(s.member_id || '');
      if (!key) continue;
      const rev = Math.max(0, Number(s.amount_paid ?? s.total_charge ?? 0) || 0);
      memberTimeRev.set(key, (memberTimeRev.get(key) || 0) + rev);
    }

    for (const tx of playerCompRows) {
      const key = String(tx.player_id || '');
      if (!key) continue;
      if (tx.transaction_type === 'earn' || tx.transaction_type === 'bonus') {
        playerComps.set(key, (playerComps.get(key) || 0) + Math.max(0, Number(tx.amount) || 0));
      }
    }
  } catch (enrichErr) {
    console.warn('[analytics/players] Comp-to-revenue enrichment warning:', enrichErr?.message || enrichErr);
  }

  return rows.map((row) => {
    const mKey = row.member_id ? String(row.member_id) : '';
    const pKey = row.player_id ? String(row.player_id) : '';

    const loggedMemberComps = mKey && memberComps.has(mKey) ? memberComps.get(mKey) : 0;
    const loggedPlayerComps = pKey && playerComps.has(pKey) ? playerComps.get(pKey) : 0;
    const compsIssued = loggedMemberComps > 0 || loggedPlayerComps > 0
      ? loggedMemberComps + loggedPlayerComps
      : (Number(row.comp_lifetime_earned) || 0);

    const timeRevenue = mKey ? (memberTimeRev.get(mKey) || 0) : 0;
    const cashBuyins = Number(row.total_buyin) || 0;

    const ratio = computeCompToRevenueRatio({
      compsIssued,
      cashBuyins,
      timeRevenue,
      tournamentFees: 0,
    });

    return {
      ...row,
      comps_issued: ratio.comps_issued,
      comp_to_revenue_pct: ratio.comp_to_revenue_pct,
      comp_roi_status: ratio.status,
    };
  });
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
        .select('id, first_name, last_name, total_visits, total_hours_played, last_visit, comp_lifetime_earned', { count: 'exact' })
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
              .select('id, first_name, last_name, total_visits, total_hours_played, last_visit, comp_lifetime_earned')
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

      const enrichedPlayers = await enrichPlayersWithCompRatio(getSupabase(), venue_id, filteredData);

      const payload = {
        players: enrichedPlayers,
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
