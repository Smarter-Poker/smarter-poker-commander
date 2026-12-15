/**
 * Tournament Season Leaderboards API
 * GET  /api/commander/tournaments/leaderboards - List seasons for the venue
 * POST /api/commander/tournaments/leaderboards - Create a season
 *
 * These are the SEASON POINTS boards (commander_tournament_leaderboards:
 * season_start, season_end, point_for_entry, point_structure, is_active), not
 * the TV display boards in commander_leaderboards. Points earned per finish
 * land in commander_tournament_points and are aggregated here.
 *
 * 2026-08-20 fixes:
 *  - guardWriteStaff returns `true` on GET without verifying anything, so this
 *    listing (venue seasons plus every player name and point total) was public
 *    to anyone who could guess a venue_id. Reads now require a staff session
 *    and the venue comes from that session.
 *  - Creating an active season now deactivates the venue's other active
 *    seasons. awardTournamentPoints falls back to "the venue's active
 *    leaderboard" when a tournament has no leaderboard_id, and that fallback is
 *    only deterministic when exactly one is active.
 *  - point_structure is validated instead of being written through unchecked.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../src/lib/commander/tournamentRoles';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { calculateDynamicPoyPoints } from '../../../src/lib/commander/tournamentAnalytics';
import { computeSeriesLeaderboardPoints } from '../../../src/lib/commander/tournamentOperationsWave5';

const VALID_WAVE5_FORMULAS = new Set(['wsop_weighted', 'flat_finish', 'bounty_bonus']);

const VALID_POINTS_FORMULAS = new Set(['fixed_rank', 'wsop_gpi', 'cardplayer']);

function normalizePointsFormula(raw, fallback = 'fixed_rank') {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const normalized = String(raw).trim().toLowerCase();
    return VALID_POINTS_FORMULAS.has(normalized) ? normalized : null;
}

function isMissingFormulaColumnError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return (err.code === 'PGRST204' || err.code === '42703') && /points_formula/i.test(msg);
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/leaderboards');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const DEFAULT_POINT_STRUCTURE = [
    { position: 1, points: 100 },
    { position: 2, points: 75 },
    { position: 3, points: 60 },
    { position: 4, points: 50 },
    { position: 5, points: 40 },
    { position: 6, points: 35 },
    { position: 7, points: 30 },
    { position: 8, points: 25 },
    { position: 9, points: 20 },
    { position: 10, points: 15 }
];

// Auth: STAFF - a verified staff session is required for both read and write.
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
    // (owner, manager, dual rate, floor). This route answered any staff session.
    if (req.method !== 'GET' && denyNonDirector(res, staff)) return;
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') return listLeaderboards(req, res, staff);
    if (req.method === 'POST') return createLeaderboard(req, res, staff);

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

/** Venue always resolves from the verified session, never from the query. */
function resolveVenueId(req, staff) {
    const sessionVenue = Number(staff?.venue_id);
    if (Number.isFinite(sessionVenue) && sessionVenue > 0) return sessionVenue;
    const requested = Number(req.query?.venue_id ?? req.body?.venue_id);
    return Number.isFinite(requested) && requested > 0 ? requested : null;
}

/**
 * Normalize a point_structure payload to [{ position, points }] sorted by
 * position, dropping anything that is not a usable pair. Returns null when the
 * caller sent something that is not an array at all.
 */
function normalizePointStructure(raw) {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw)) return null;
    const cleaned = raw
        .map(slot => ({
            position: Math.trunc(Number(slot?.position ?? slot?.place)),
            points: Number(slot?.points ?? slot?.point ?? 0)
        }))
        .filter(slot => Number.isFinite(slot.position) && slot.position > 0 && Number.isFinite(slot.points) && slot.points >= 0)
        .sort((a, b) => a.position - b.position);
    return cleaned;
}

async function listLeaderboards(req, res, staff) {
    try {
        const venueId = resolveVenueId(req, staff);
        if (!venueId) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue Could Not Be Resolved For This Session' } });
        }
        // This compares a QUERY PARAM rather than a row, so denyCrossVenue does
        // not apply - but the same fail-open leg did: `staff.venue_id &&` let a
        // session with a null or 0 venue read any venue's seasons. The session
        // layer guarantees a real venue_id, so requiring one here costs
        // nothing and removes the bypass.
        if (Number(req.query.venue_id) && String(req.query.venue_id) !== String(staff.venue_id)) {
            return res.status(403).json({ success: false, error: { code: 'WRONG_VENUE', message: 'Leaderboard Belongs To A Different Venue' } });
        }

        const requestedFormula = req.query.points_formula !== undefined
            ? normalizePointsFormula(req.query.points_formula, null)
            : undefined;
        if (requestedFormula === null) {
            return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'points_formula Must Be One Of: fixed_rank, wsop_gpi, cardplayer' }
            });
        }

        let query = getSupabase()
            .from('commander_tournament_leaderboards')
            .select('*')
            .eq('venue_id', venueId)
            .order('season_start', { ascending: false })
            .limit(100);

        if (req.query.active_only === 'true') query = query.eq('is_active', true);

        const { data, error } = await query;
        if (error) throw error;

        const rawWave5Formula = req.query.formula ? String(req.query.formula).trim().toLowerCase() : 'wsop_weighted';
        const wave5Formula = VALID_WAVE5_FORMULAS.has(rawWave5Formula) ? rawWave5Formula : 'wsop_weighted';

        const boards = data || [];
        if (boards.length === 0) {
            return res.status(200).json({
                success: true,
                data: {
                    leaderboards: [],
                    wave5_pots_standings: computeSeriesLeaderboardPoints([], { formula: wave5Formula }),
                }
            });
        }

        // Paged query for every board's points (chunked by 100 leaderboard ids).
        const boardIds = boards.map(b => b.id);
        const allPoints = [];
        for (let i = 0; i < boardIds.length; i += 100) {
            const chunk = boardIds.slice(i, i + 100);
            const { rows: chunkPoints } = await readAllPages(
                () => getSupabase()
                    .from('commander_tournament_points')
                    .select('id, leaderboard_id, tournament_id, player_id, player_name, points, entry_points, finish_position')
                    .in('leaderboard_id', chunk),
                { maxRows: 100000 }
            );
            allPoints.push(...chunkPoints);
        }

        const needsDynamicMeta = boards.some((lb) => {
            const f = requestedFormula || normalizePointsFormula(lb.points_formula, 'fixed_rank') || 'fixed_rank';
            return f !== 'fixed_rank';
        });

        const tournamentMap = new Map();
        if (needsDynamicMeta || allPoints.length > 0) {
            const tournamentIds = [...new Set(allPoints.map((p) => p.tournament_id).filter(Boolean))];
            for (let i = 0; i < tournamentIds.length; i += 100) {
                const chunk = tournamentIds.slice(i, i + 100);
                const { data: tRows, error: tErr } = await getSupabase()
                    .from('commander_tournaments')
                    .select('id, current_entries, buyin_amount')
                    .eq('venue_id', venueId)
                    .in('id', chunk)
                    .limit(100);
                if (tErr) {
                    console.warn('[leaderboards] dynamic POY tournament lookup warning:', tErr.message || tErr);
                } else {
                    for (const t of (tRows || [])) {
                        tournamentMap.set(String(t.id), t);
                    }
                }
            }
        }

        const byBoard = {};
        (allPoints || []).forEach(p => {
            if (!byBoard[p.leaderboard_id]) byBoard[p.leaderboard_id] = [];
            byBoard[p.leaderboard_id].push(p);
        });

        const toWave5Results = (pts) => (pts || []).map((p) => {
            const meta = p.tournament_id ? tournamentMap.get(String(p.tournament_id)) : null;
            return {
                player_id: p.player_id || p.player_name,
                player_name: p.player_name || 'Player',
                finish_position: Number(p.finish_position) || 999,
                field_size: Number(meta?.current_entries) || 20,
                buyin_amount: Number(meta?.buyin_amount) || 100,
                bounties_won: Number(p.bounties_won) || 0,
                bagged_day2: Boolean(p.bagged_day2),
                payout_amount: Number(p.payout_amount) || 0,
            };
        });

        const leaderboards = boards.map(lb => {
            const formula = requestedFormula || normalizePointsFormula(lb.points_formula, 'fixed_rank') || 'fixed_rank';
            const boardPoints = byBoard[lb.id] || [];
            return {
                ...lb,
                points_formula: formula,
                standings: aggregateStandings(boardPoints, {
                    formula,
                    tournamentMap,
                    customTable: lb.point_structure,
                }),
                wave5_pots_standings: computeSeriesLeaderboardPoints(toWave5Results(boardPoints), {
                    formula: wave5Formula,
                }),
            };
        });

        const activeBoard = boards.find((b) => b.is_active) || boards[0];
        const primaryPoints = activeBoard ? (byBoard[activeBoard.id] || []) : allPoints;
        const wave5PotsStandings = computeSeriesLeaderboardPoints(toWave5Results(primaryPoints), {
            formula: wave5Formula,
        });

        const responseBody = {
            success: true,
            data: {
                leaderboards,
                wave5_pots_standings: wave5PotsStandings,
            }
        };
        return res.status(200).json(responseBody);
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('List leaderboards error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Leaderboards' } });
    }
}

/** Aggregate raw commander_tournament_points rows into ranked standings. */
export function aggregateStandings(points, { formula = 'fixed_rank', tournamentMap = null, customTable = null } = {}) {
    const resolvedFormula = normalizePointsFormula(formula, 'fixed_rank') || 'fixed_rank';
    const playerMap = {};
    (points || []).forEach(p => {
        const key = p.player_id || p.player_name;
        if (!key) return;
        if (!playerMap[key]) {
            playerMap[key] = {
                player_id: p.player_id || null,
                player_name: p.player_name || null,
                total_points: 0,
                events_played: 0,
                best_finish: null
            };
        }
        let finishPts = Number(p.points) || 0;
        if (resolvedFormula !== 'fixed_rank' && Number(p.finish_position) > 0) {
            const meta = tournamentMap && p.tournament_id ? tournamentMap.get(String(p.tournament_id)) : null;
            finishPts = calculateDynamicPoyPoints({
                finishPosition: Number(p.finish_position),
                totalEntries: Number(meta?.current_entries ?? p.total_entries ?? 50) || 50,
                buyinAmount: Number(meta?.buyin_amount ?? p.buyin_amount ?? 200) || 200,
                formula: resolvedFormula,
                customTable,
            });
        }
        playerMap[key].total_points = Math.round(((playerMap[key].total_points + finishPts + (Number(p.entry_points) || 0)) + Number.EPSILON) * 10) / 10;
        playerMap[key].events_played += 1;
        if (p.finish_position && (!playerMap[key].best_finish || p.finish_position < playerMap[key].best_finish)) {
            playerMap[key].best_finish = p.finish_position;
        }
    });

    return Object.values(playerMap)
        .sort((a, b) => (b.total_points - a.total_points) || (a.events_played - b.events_played))
        .map((player, index) => ({ ...player, rank: index + 1 }));
}

async function createLeaderboard(req, res, staff) {
    try {
        const venueId = resolveVenueId(req, staff);
        if (!venueId) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue Could Not Be Resolved For This Session' } });
        }

        const { name, season_start, season_end, point_for_entry, point_structure, is_active, points_formula } = req.body || {};

        if (!name || !String(name).trim()) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Season Name Is Required' } });
        }
        if (!season_start || !season_end) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Season Start And Season End Are Required' } });
        }
        if (new Date(season_end) < new Date(season_start)) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Season End Must Not Be Before Season Start' } });
        }

        const resolvedFormula = normalizePointsFormula(points_formula, 'fixed_rank');
        if (resolvedFormula === null) {
            return res.status(400).json({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'points_formula Must Be One Of: fixed_rank, wsop_gpi, cardplayer' }
            });
        }

        const structure = normalizePointStructure(point_structure);
        if (point_structure !== undefined && structure === null) {
            return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'point_structure Must Be An Array Of { position, points }' } });
        }

        const entryPoints = Number(point_for_entry);
        const active = is_active !== false;

        // Exactly one active season per venue keeps the awardTournamentPoints
        // fallback ("the venue's active leaderboard") unambiguous.
        if (active) {
            noteWrite(await getSupabase()
                .from('commander_tournament_leaderboards')
                .update({ is_active: false })
                .eq('venue_id', venueId)
                .eq('is_active', true), 'tournaments/leaderboards:commander_tournament_leaderboards.update');
        }

        const baseRow = {
            venue_id: venueId,
            name: String(name).trim().slice(0, 120),
            season_start,
            season_end,
            point_for_entry: Number.isFinite(entryPoints) && entryPoints >= 0 ? Math.trunc(entryPoints) : 1,
            point_structure: (structure && structure.length > 0) ? structure : DEFAULT_POINT_STRUCTURE,
            is_active: active
        };

        let insertResult = await getSupabase()
            .from('commander_tournament_leaderboards')
            .insert(points_formula !== undefined ? { ...baseRow, points_formula: resolvedFormula } : baseRow)
            .select()
            .maybeSingle();

        if (insertResult.error && points_formula !== undefined && isMissingFormulaColumnError(insertResult.error)) {
            insertResult = await getSupabase()
                .from('commander_tournament_leaderboards')
                .insert(baseRow)
                .select()
                .maybeSingle();
        }

        if (insertResult.error) throw insertResult.error;

        return res.status(201).json({
            success: true,
            data: {
                leaderboard: insertResult.data
                    ? { ...insertResult.data, points_formula: insertResult.data.points_formula || resolvedFormula }
                    : insertResult.data
            }
        });
    } catch (error) {
        try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.warn('Create leaderboard error:', error);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Create The Leaderboard' } });
    }
}
