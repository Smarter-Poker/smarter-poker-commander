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
const ID_CHUNK_SIZE = 100;
const ROW_CAP = 50000;

function round2(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normName(v) {
  if (!v) return '';
  return String(v).trim().toLowerCase().replace(/\s+/g, ' ');
}

function laterIso(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  if (!Number.isFinite(ta)) return b;
  if (!Number.isFinite(tb)) return a;
  return tb > ta ? b : a;
}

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
    linked_user_id: m.user_id || null,
    source: 'member',
    display_name: [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Member',
    total_visits: Number(m.total_visits) || 0,
    total_hours: Number(m.total_hours_played) || 0,
    total_buyin: null,
    last_visit: m.last_visit || null,
    comp_lifetime_earned: Number(m.comp_lifetime_earned) || 0,
  };
}

/**
 * Deduplicate players who appear in both `commander_player_stats` (app account)
 * and `commander_members` (linked via `commander_members.user_id`) so one player
 * never renders twice in Top Players or Player Activity.
 */
export function deduplicateLinkedPlayers(statsRows = [], memberRows = []) {
  const statsList = Array.isArray(statsRows) ? statsRows : [];
  const membersList = Array.isArray(memberRows) ? memberRows : [];

  const statsByPlayerId = new Map();
  const merged = [];

  for (const s of statsList) {
    if (!s) continue;
    const copy = { ...s };
    if (copy.player_id) {
      statsByPlayerId.set(String(copy.player_id), copy);
    }
    merged.push(copy);
  }

  let duplicateCount = 0;
  for (const m of membersList) {
    if (!m) continue;
    const linkedUid = m.linked_user_id ? String(m.linked_user_id) : '';
    if (linkedUid && statsByPlayerId.has(linkedUid)) {
      const existing = statsByPlayerId.get(linkedUid);
      existing.member_id = m.member_id;
      existing.linked_user_id = linkedUid;
      existing.source = 'linked';
      if (!existing.display_name) {
        existing.display_name = existing.profiles?.display_name || m.display_name;
      }
      existing.total_visits = Math.max(Number(existing.total_visits) || 0, Number(m.total_visits) || 0);
      existing.total_hours = Math.max(Number(existing.total_hours) || 0, Number(m.total_hours) || 0);
      existing.last_visit = laterIso(existing.last_visit, m.last_visit);
      existing.comp_lifetime_earned = Math.max(
        Number(existing.comp_lifetime_earned) || 0,
        Number(m.comp_lifetime_earned) || 0
      );
      duplicateCount += 1;
    } else {
      merged.push(m);
    }
  }

  return { rows: merged, duplicateCount };
}

/**
 * Order-independent comp award/reversal netting per member_id.
 * Accumulates gross awards and reversals separately and ONLY clamps at 0 after
 * every row has been processed, preventing row-order corruption when reversals
 * sort before awards.
 */
export function netMemberComps(compRows = []) {
  const awards = new Map();
  const reversals = new Map();
  const seenMembers = new Set();

  for (const c of Array.isArray(compRows) ? compRows : []) {
    if (!c || typeof c !== 'object') continue;
    const key = String(c.member_id || '');
    if (!key) continue;
    const amt = Math.abs(Number(c.amount) || 0);
    if (amt <= 0) continue;

    if (isCompAwardReversal(c)) {
      seenMembers.add(key);
      reversals.set(key, round2((reversals.get(key) || 0) + amt));
    } else if (c.type === 'award' || c.type === 'auto_hourly' || !c.type) {
      seenMembers.add(key);
      awards.set(key, round2((awards.get(key) || 0) + amt));
    }
  }

  const net = new Map();
  for (const key of seenMembers) {
    const gross = awards.get(key) || 0;
    const voided = reversals.get(key) || 0;
    net.set(key, round2(Math.max(0, gross - voided)));
  }
  return net;
}

async function readChunkedByIds(sb, table, selectCols, venueId, idCol, ids) {
  if (!ids.length) return [];
  const all = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + ID_CHUNK_SIZE);
    const { rows } = await readAllPages(
      () => {
        let q = sb.from(table).select(selectCols);
        if (venueId !== null && venueId !== undefined) q = q.eq('venue_id', venueId);
        return q.in(idCol, chunk);
      },
      { maxRows: ROW_CAP }
    );
    all.push(...rows);
  }
  return all;
}

async function enrichPlayersWithCompRatio(sb, venueId, rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { players: [], compRatioUnavailable: false, compRatioWarning: null };
  }

  const memberIds = [...new Set(rows.map((r) => r.member_id).filter(Boolean))];
  const playerIds = [...new Set(rows.map((r) => r.player_id || r.linked_user_id).filter(Boolean))];
  const targetNames = new Set(
    rows
      .map((r) => normName(r.profiles?.display_name || r.display_name))
      .filter(Boolean)
  );

  let memberComps = new Map();
  const memberTimeRev = new Map();
  const playerComps = new Map();
  const cashierMembershipByName = new Map();
  const cashierTimeByName = new Map();
  const cashierBuyinByName = new Map();
  const tourneyFeesByPlayerId = new Map();
  const tourneyFeesByName = new Map();

  try {
    const [memberCompRows, memberSessionRows, playerCompRows, cashTxRead, tournamentsRead] = await Promise.all([
      readChunkedByIds(sb, 'commander_member_comp_log', 'id, member_id, type, amount, notes, created_at', venueId, 'member_id', memberIds),
      readChunkedByIds(sb, 'commander_table_sessions', 'id, member_id, total_charge, amount_paid', venueId, 'member_id', memberIds),
      readChunkedByIds(sb, 'commander_comp_transactions', 'id, player_id, transaction_type, amount', venueId, 'player_id', playerIds),
      readAllPages(
        () => sb
          .from('commander_cash_transactions')
          .select('id, player_name, type, amount, voided_at, notes')
          .eq('venue_id', venueId)
          .is('voided_at', null),
        { maxRows: ROW_CAP }
      ),
      readAllPages(
        () => sb
          .from('commander_tournaments')
          .select('id, buyin_fee, buyin_amount')
          .eq('venue_id', venueId),
        { maxRows: ROW_CAP }
      ),
    ]);

    // Order-independent comp netting (awards minus reversals, clamped once at the end)
    memberComps = netMemberComps(memberCompRows);

    for (const s of memberSessionRows) {
      const key = String(s.member_id || '');
      if (!key) continue;
      const rev = Math.max(0, Number(s.amount_paid ?? s.total_charge ?? 0) || 0);
      memberTimeRev.set(key, round2((memberTimeRev.get(key) || 0) + rev));
    }

    for (const tx of playerCompRows) {
      const key = String(tx.player_id || '');
      if (!key) continue;
      if (tx.transaction_type === 'earn' || tx.transaction_type === 'bonus') {
        playerComps.set(key, round2((playerComps.get(key) || 0) + Math.max(0, Number(tx.amount) || 0)));
      }
    }

    // Membership, time, and buy-in cashier revenue matched to active players/members
    for (const tx of cashTxRead.rows || []) {
      if (!tx || tx.voided_at || tx.type === 'void' || tx.type === 'chip_fill' || tx.type === 'table_credit') continue;
      if (/^\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/.test(String(tx.notes || ''))) continue;
      const nKey = normName(tx.player_name);
      if (!nKey || !targetNames.has(nKey)) continue;
      const amt = Math.max(0, Number(tx.amount) || 0);
      if (amt <= 0) continue;
      if (tx.type === 'membership') {
        cashierMembershipByName.set(nKey, round2((cashierMembershipByName.get(nKey) || 0) + amt));
      } else if (tx.type === 'time_purchase') {
        cashierTimeByName.set(nKey, round2((cashierTimeByName.get(nKey) || 0) + amt));
      } else if (tx.type === 'buy_in' || tx.type === 'add_on') {
        cashierBuyinByName.set(nKey, round2((cashierBuyinByName.get(nKey) || 0) + amt));
      }
    }

    // Tournament house fees matched by player_id or normalized player_name
    const tournaments = tournamentsRead.rows || [];
    if (tournaments.length > 0) {
      const feeByTourneyId = new Map();
      const tIds = [];
      for (const t of tournaments) {
        if (!t?.id) continue;
        const fee = Math.max(0, Number(t.buyin_fee) || 0);
        if (fee > 0) {
          feeByTourneyId.set(String(t.id), fee);
          tIds.push(t.id);
        }
      }
      if (tIds.length > 0) {
        const entryRows = await readChunkedByIds(
          sb,
          'commander_tournament_entries',
          'id, tournament_id, player_id, player_name, status',
          null,
          'tournament_id',
          tIds
        );
        for (const e of entryRows) {
          if (!e || e.status === 'cancelled') continue;
          const fee = feeByTourneyId.get(String(e.tournament_id || '')) || 0;
          if (fee <= 0) continue;
          if (e.player_id) {
            const pKey = String(e.player_id);
            tourneyFeesByPlayerId.set(pKey, round2((tourneyFeesByPlayerId.get(pKey) || 0) + fee));
          } else {
            const nKey = normName(e.player_name);
            if (nKey && targetNames.has(nKey)) {
              tourneyFeesByName.set(nKey, round2((tourneyFeesByName.get(nKey) || 0) + fee));
            }
          }
        }
      }
    }
  } catch (enrichErr) {
    console.warn('[analytics/players] Comp-to-revenue enrichment unavailable:', enrichErr?.message || enrichErr);
    return {
      players: rows.map((row) => ({
        ...row,
        comps_issued: null,
        comp_to_revenue_pct: null,
        comp_roi_status: 'unavailable',
        comp_ratio_unavailable: true,
      })),
      compRatioUnavailable: true,
      compRatioWarning: 'Comp-To-Revenue Ratio Temporarily Unavailable',
    };
  }

  const players = rows.map((row) => {
    const mKey = row.member_id ? String(row.member_id) : '';
    const pKey = (row.player_id || row.linked_user_id) ? String(row.player_id || row.linked_user_id) : '';
    const nKey = normName(row.profiles?.display_name || row.display_name);

    const hasMemberCompLog = Boolean(mKey && memberComps.has(mKey));
    const loggedMemberComps = hasMemberCompLog ? memberComps.get(mKey) : 0;
    const hasPlayerCompLog = Boolean(pKey && playerComps.has(pKey));
    const loggedPlayerComps = hasPlayerCompLog ? playerComps.get(pKey) : 0;

    // If comp log rows exist for this member (even if fully reversed to $0), trust the net log total!
    const compsIssued = (hasMemberCompLog || hasPlayerCompLog)
      ? round2(loggedMemberComps + loggedPlayerComps)
      : (Number(row.comp_lifetime_earned) || 0);

    const sessionTimeRev = mKey ? (memberTimeRev.get(mKey) || 0) : 0;
    const cashierTimeRev = nKey ? (cashierTimeByName.get(nKey) || 0) : 0;
    const timeRevenue = Math.max(sessionTimeRev, cashierTimeRev);

    const membershipRevenue = nKey ? (cashierMembershipByName.get(nKey) || 0) : 0;
    const cashierBuyins = nKey ? (cashierBuyinByName.get(nKey) || 0) : 0;
    const cashBuyins = Math.max(Number(row.total_buyin) || 0, cashierBuyins);

    const tournamentFees = round2(
      (pKey ? (tourneyFeesByPlayerId.get(pKey) || 0) : 0) +
      (nKey ? (tourneyFeesByName.get(nKey) || 0) : 0)
    );

    const ratio = computeCompToRevenueRatio({
      compsIssued,
      cashBuyins,
      timeRevenue,
      membershipRevenue,
      tournamentFees,
    });

    return {
      ...row,
      comps_issued: ratio.comps_issued,
      comp_to_revenue_pct: ratio.comp_to_revenue_pct,
      comp_roi_status: ratio.status,
      comp_ratio_unavailable: false,
    };
  });

  return { players, compRatioUnavailable: false, compRatioWarning: null };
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
        .select('id, user_id, first_name, last_name, total_visits, total_hours_played, last_visit, comp_lifetime_earned', { count: 'exact' })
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
            { maxRows: ROW_CAP }
          ),
          readAllPages(
            () => sb
              .from('commander_members')
              .select('id, user_id, first_name, last_name, total_visits, total_hours_played, last_visit, comp_lifetime_earned')
              .eq('venue_id', venue_id),
            { maxRows: ROW_CAP }
          ),
        ]);
        const { rows: dedupedAll } = deduplicateLinkedPlayers(
          statsRows,
          memberRows.map(memberAsPlayer)
        );
        const matched = mergeSorted(
          dedupedAll.filter((p) =>
            p.profiles?.display_name?.toLowerCase().includes(searchLower) ||
            p.profiles?.email?.toLowerCase().includes(searchLower) ||
            String(p.display_name || '').toLowerCase().includes(searchLower)
          )
        );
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
        const { rows: deduped, duplicateCount } = deduplicateLinkedPlayers(statsRows, memberRows);
        filteredData = mergeSorted(deduped).slice(offset, offset + limit);
        const rawTotal = (statsRes.count ?? statsRows.length) + (membersRes.count ?? memberRows.length);
        total = Math.max(filteredData.length, rawTotal - duplicateCount);
      }

      const enrichment = await enrichPlayersWithCompRatio(getSupabase(), venue_id, filteredData);

      const payload = {
        players: enrichment.players,
        total,
        limit,
        offset,
        comp_ratio_unavailable: enrichment.compRatioUnavailable,
        ...(enrichment.compRatioWarning ? { comp_ratio_warning: enrichment.compRatioWarning } : {}),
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
