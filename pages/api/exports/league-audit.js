// @ts-check
/**
 * League Season & Restricted Escrow Audit Package Export API
 * GET /api/commander/exports/league-audit?venue_id=<id>[&league_id=<uuid>&format=csv|json]
 *
 * Exports complete season standings, event buy-in withholdings, paid season dues,
 * score adjustments, immutable audit trail, and Restricted League Escrow Liability
 * reconciliation for venue owners, CPAs, and gaming regulators.
 */
// Auth: STAFF (MANAGER_ROLES) - exports restricted league escrow & season audit package
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { sortStandingsByTiebreakers } from '../../../src/lib/commander/leagueStandings';
import {
  LEAGUE_ESCROW_LEAGUE_COLUMNS,
  LEAGUE_ESCROW_EVENT_RESULT_COLUMNS,
  LEAGUE_ESCROW_MEMBERSHIP_COLUMNS,
  LEAGUE_ESCROW_AUDIT_COLUMNS,
  LEAGUE_ESCROW_ADJUSTMENT_COLUMNS,
  leagueMatchesVenue,
  computeLeagueEscrowReconciliation,
  buildLeagueAuditCsvBundle,
} from '../../../src/lib/commander/leagueEscrow';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { csvSafeCell };

const STANDINGS_EXPORT_COLUMNS =
  'id, league_id, player_key, player_name, points, events_played, cashes, wins, knockouts, final_tables, previous_rank, best_finish, team_name, updated_at';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/league-audit');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function leagueAuditFileName(venueId, leagueId, ext) {
  const safeVenue = String(venueId ?? '').replace(/[^0-9]/g, '').slice(0, 16) || 'venue';
  const safeLeague = leagueId
    ? `_${String(leagueId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36)}`
    : '';
  const suffix = ext === 'json' ? 'json' : 'csv';
  return `league_escrow_audit_${safeVenue}${safeLeague}.${suffix}`;
}

function chunkIds(ids, size = 100) {
  const list = Array.isArray(ids) ? ids : [];
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'League Season & Escrow Audit Export')) return;

    const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
    if (requestedVenueId === undefined || requestedVenueId === null || String(requestedVenueId).trim() === '') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' },
      });
    }
    if (!/^\d{1,15}$/.test(String(requestedVenueId))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Must Be A Positive Integer' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'League Audit Export')) return;
    const venueId = Number(requestedVenueId);

    const rawLeagueId = typeof req.query?.league_id === 'string' ? req.query.league_id.trim() : '';
    if (rawLeagueId && !UUID_RE.test(rawLeagueId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid League ID Format' },
      });
    }

    const rawFormat = String(req.query?.format || 'json').toLowerCase();
    if (!['csv', 'json'].includes(rawFormat)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Format Must Be CSV Or JSON' },
      });
    }

    const supabase = getSupabase();
    const venueFilter = `venue_id.eq.${venueId},venues.cs.[${venueId}]`;

    let leagues = [];
    if (rawLeagueId) {
      const { data: singleLeague, error: singleErr } = await supabase
        .from('commander_leagues')
        .select(LEAGUE_ESCROW_LEAGUE_COLUMNS)
        .eq('id', rawLeagueId)
        .maybeSingle();
      if (singleErr) throw singleErr;
      if (!singleLeague || !leagueMatchesVenue(singleLeague, venueId)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'League Not Found For This Venue' },
        });
      }
      leagues = [singleLeague];
    } else {
      const { rows: fetchedLeagues } = await readAllPages(
        () => {
          let q = supabase
            .from('commander_leagues')
            .select(LEAGUE_ESCROW_LEAGUE_COLUMNS);
          if (typeof q.or === 'function') {
            q = q.or(venueFilter);
          } else {
            q = q.eq('venue_id', venueId);
          }
          return q;
        },
        { maxRows: 5000 }
      );
      leagues = sortRows(
        (fetchedLeagues || []).filter(
          (l) => leagueMatchesVenue(l, venueId) && !parseLeagueConfig(l.scoring_system).practice
        ),
        [['created_at', 'desc']]
      );
    }

    const leagueIds = leagues.map((l) => l.id).filter(Boolean);
    const standings = [];
    const eventResults = [];
    const adjustments = [];
    const memberships = [];
    const auditLog = [];

    for (const chunk of chunkIds(leagueIds, 100)) {
      const [stRes, evRes, adjRes, memRes, audRes] = await Promise.all([
        readAllPages(
          () => supabase
            .from('commander_league_standings')
            .select(STANDINGS_EXPORT_COLUMNS)
            .in('league_id', chunk),
          { maxRows: 100000 }
        ),
        readAllPages(
          () => supabase
            .from('commander_league_event_results')
            .select(LEAGUE_ESCROW_EVENT_RESULT_COLUMNS)
            .in('league_id', chunk),
          { maxRows: 150000 }
        ),
        readAllPages(
          () => supabase
            .from('commander_league_adjustments')
            .select(LEAGUE_ESCROW_ADJUSTMENT_COLUMNS)
            .in('league_id', chunk),
          { maxRows: 100000 }
        ),
        readAllPages(
          () => supabase
            .from('commander_league_memberships')
            .select(LEAGUE_ESCROW_MEMBERSHIP_COLUMNS)
            .in('league_id', chunk),
          { maxRows: 100000 }
        ),
        readAllPages(
          () => supabase
            .from('commander_league_audit_log')
            .select(LEAGUE_ESCROW_AUDIT_COLUMNS)
            .in('league_id', chunk),
          { maxRows: 100000 }
        ),
      ]);
      standings.push(...stRes.rows);
      eventResults.push(...evRes.rows);
      adjustments.push(...adjRes.rows);
      memberships.push(...memRes.rows);
      auditLog.push(...audRes.rows);
    }

    // Rank standings deterministically per league using its configured tiebreakers.
    const leagueById = new Map(leagues.map((l) => [String(l.id), l]));
    const standingsByLeague = new Map();
    for (const row of standings) {
      const key = String(row.league_id || '');
      if (!standingsByLeague.has(key)) standingsByLeague.set(key, []);
      standingsByLeague.get(key).push(row);
    }
    const rankedStandings = [];
    for (const [lid, rows] of standingsByLeague.entries()) {
      const lg = leagueById.get(lid);
      const cfg = parseLeagueConfig(lg?.scoring_system);
      const sorted = sortStandingsByTiebreakers(rows, cfg.tiebreakers);
      sorted.forEach((s, idx) => {
        rankedStandings.push({ ...s, rank: idx + 1 });
      });
    }

    const escrow = computeLeagueEscrowReconciliation({
      leagues,
      eventResults,
      memberships,
      auditRows: auditLog,
    });

    const bundle = buildLeagueAuditCsvBundle({
      league: leagues.length === 1 ? leagues[0] : null,
      standings: rankedStandings,
      eventResults,
      adjustments,
      memberships,
      auditLog,
      escrow,
    });

    const checksum = crypto
      .createHash('sha256')
      .update(bundle.combined_csv, 'utf8')
      .digest('hex');
    res.setHeader('X-League-Audit-SHA256', checksum);

    if (rawFormat === 'csv') {
      const fileName = leagueAuditFileName(venueId, rawLeagueId || null, 'csv');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      return res.status(200).send(`\uFEFF${bundle.combined_csv}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        generated_at: new Date().toISOString(),
        venue_id: venueId,
        league_id: rawLeagueId || null,
        checksum_sha256: checksum,
        escrow,
        leagues: leagues.map((l) => ({
          id: l.id,
          name: l.name,
          season: l.season || '',
          status: l.status || 'active',
          season_start: l.season_start || l.start_date || null,
          season_end: l.season_end || l.end_date || null,
          prize_pool: Number(l.prize_pool) || 0,
        })),
        counts: {
          leagues: leagues.length,
          standings: rankedStandings.length,
          event_results: eventResults.length,
          memberships: memberships.length,
          adjustments: adjustments.length,
          audit_log: auditLog.length,
        },
        sections: bundle.sections.map(({ key, title, headers, row_count }) => ({
          key,
          title,
          headers,
          row_count,
        })),
        sheets: bundle.sheets,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[exports/league-audit] export failed:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate League Audit Package' },
      });
    }
  }
}
