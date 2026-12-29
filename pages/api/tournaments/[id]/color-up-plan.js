// @ts-check
/**
 * TDA Rule 55 Automated Color-Up / Chip-Race Planner & Vault Swap Worksheet API
 * Phase 3 Wave 2 - Item #13
 *
 * GET  /api/commander/tournaments/[id]/color-up-plan
 *      Computes TDA Rule 55 table-by-table odd-chip race cards, max-1-chip wins,
 *      and vault replacement counts across active tournament tables.
 * POST /api/commander/tournaments/[id]/color-up-plan
 *      Computes and persists the signed color-up worksheet snapshot into
 *      `commander_tournaments.settings.last_color_up_worksheet`.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES, denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { planTournamentColorUpWorksheet } from '../../../../src/lib/commander/tdaChipRacePlanner';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/color-up-plan');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function buildDefaultTableInputsFromEntries(entries, retiringDenom, replacementDenom) {
  const byTable = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || ['eliminated', 'cancelled', 'cashed'].includes(String(entry.status || '').toLowerCase())) {
      continue;
    }
    const tNum = Number(entry.table_number);
    if (!Number.isInteger(tNum) || tNum <= 0) continue;
    if (!byTable.has(tNum)) byTable.set(tNum, []);
    const totalChips = Math.max(0, Math.trunc(Number(entry.current_chips) || 0));
    // Estimate retiring denomination chips from remainder below next higher denomination plus 1 barrel
    const remainderValue = totalChips % replacementDenom;
    const baseSmallValue = Math.min(totalChips, remainderValue + replacementDenom * 2);
    const retiringChips = Math.floor(baseSmallValue / retiringDenom);
    const nonRetiringValue = Math.max(0, totalChips - retiringChips * retiringDenom);

    byTable.get(tNum).push({
      seat_number: Number(entry.seat_number) || (byTable.get(tNum).length + 1),
      entry_id: entry.id,
      player_name: entry.player_name || 'Player',
      retiring_chips: retiringChips,
      non_retiring_value: nonRetiringValue,
    });
  }

  return [...byTable.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([table_number, seats]) => ({ table_number, seats }));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'TDA Rule 55 Color-Up Planner')) return;

    const tournamentId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';
    if (!tournamentId || !UUID_RE.test(tournamentId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Tournament UUID Is Required' },
      });
    }

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status, starting_chips, settings')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) throw tErr;
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament Color-Up Planner')) return;

    const params = req.method === 'GET' ? (req.query || {}) : (req.body || {});
    const retiringDenom = Math.trunc(Number(params.retiring_denom) || 25);
    const replacementDenom = Math.trunc(Number(params.replacement_denom) || 100);

    if (
      retiringDenom <= 0
      || replacementDenom <= retiringDenom
      || replacementDenom % retiringDenom !== 0
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_DENOMINATIONS',
          message: 'replacement_denom Must Be An Exact Integer Multiple Strictly Greater Than retiring_denom',
        },
      });
    }

    let tablesInput = Array.isArray(params.tables) ? params.tables : null;
    if (!tablesInput) {
      const { rows: entries } = await readAllPages(() =>
        sb
          .from('commander_tournament_entries')
          .select('id, player_name, table_number, seat_number, current_chips, status')
          .eq('tournament_id', tournamentId)
          .in('status', ['seated', 'active', 'registered']),
      );
      tablesInput = buildDefaultTableInputsFromEntries(entries || [], retiringDenom, replacementDenom);
    }

    const roundKey = String(params.round_key || `${tournamentId}:${retiringDenom}-${replacementDenom}`);
    const seedSecret = process.env.COMMANDER_STAFF_SESSION_SECRET || 'tda-rule-55-planner';

    const worksheet = planTournamentColorUpWorksheet({
      tables: tablesInput,
      retiringDenom,
      replacementDenom,
      seedSecret,
      roundKey,
    });

    if (req.method === 'POST') {
      const nowIso = new Date().toISOString();
      const prevSettings =
        tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings)
          ? tournament.settings
          : {};
      const nextSettings = {
        ...prevSettings,
        last_color_up_worksheet: {
          logged_at: nowIso,
          logged_by_staff_id: staff.id,
          retiring_denom: retiringDenom,
          replacement_denom: replacementDenom,
          totals: worksheet.totals,
        },
      };

      const { data: updatedTourney, error: saveErr } = await sb
        .from('commander_tournaments')
        .update({ settings: nextSettings, updated_at: nowIso })
        .eq('id', tournamentId)
        .eq('venue_id', tournament.venue_id)
        .select('id, updated_at')
        .maybeSingle();

      if (saveErr) throw saveErr;

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          logged_at: updatedTourney?.updated_at || nowIso,
          worksheet,
        },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        tournament_id: tournamentId,
        last_logged: tournament.settings?.last_color_up_worksheet || null,
        worksheet,
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/tournaments/[id]/color-up-plan] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
