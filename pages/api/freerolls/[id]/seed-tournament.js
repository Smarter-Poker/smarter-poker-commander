/**
 * Freeroll-to-Tournament Seeding Bridge API
 * POST /api/commander/freerolls/[id]/seed-tournament
 *
 * Seeds checked-in (or qualified if include_registered=true) qualifiers into the
 * linked commander_tournaments event with exact starting_chips + bonus_chips,
 * pre-assigned seat draw coordinates, dealer add-on status, and fail-closed
 * self-exclusion enforcement. Updates seeded_entry_id for strict idempotency.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  getExcludedPlayerIdsForVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../../src/lib/commander/selfExclusionGuard';
import { logAction } from '../../../../src/lib/commander/audit';
import { normalizeFreerollSettings } from '../../../../src/lib/commander/freerollTemplates';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/seed-tournament');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

async function safeAudit(actionName, params) {
  try {
    await logAction({ action: actionName, category: 'promotion' }, params);
  } catch {
    /* audit is best effort */
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (req.method !== 'POST') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Seeding Freeroll Qualifiers')) return;

    const freerollId = req.query.id;
    if (!freerollId) {
      return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
    }

    const supabase = getSupabase();
    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();

    if (frErr) throw frErr;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const settings = normalizeFreerollSettings(freeroll.settings);
    const tournamentId = settings.linked_tournament_id || null;
    if (!tournamentId) {
      return sendError(
        res,
        400,
        'TOURNAMENT_NOT_LINKED',
        'Launch Or Link A Tournament Before Seeding Qualifiers'
      );
    }

    // Verify linked tournament belongs to this same venue before writing entries.
    const { data: tournament, error: tourneyErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, buyin_amount, buyin_fee')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tourneyErr) throw tourneyErr;
    if (!tournament) {
      return sendError(res, 404, 'TOURNAMENT_NOT_FOUND', 'Linked Tournament Not Found');
    }
    if (denyCrossVenue(res, guard, tournament, 'Tournament')) return;
    if (![tournament.buyin_amount, tournament.buyin_fee].every(value => value != null && Number(value) === 0)) {
      return sendError(res, 409, 'CAGE_REQUIRED', 'Only Zero Buy-In, Zero Fee Tournaments Can Receive Freeroll Qualifiers');
    }

    // Fail-closed self-exclusion lookup before seating any player in the tournament.
    let excludedSet;
    try {
      const excludedIds = await getExcludedPlayerIdsForVenue(supabase, freeroll.venue_id);
      excludedSet = new Set(excludedIds.map((id) => String(id)));
    } catch (exErr) {
      console.warn('[freerolls/seed-tournament] self-exclusion lookup unavailable:', exErr?.message || exErr);
      return sendError(res, 503, 'EXCLUSION_CHECK_UNAVAILABLE', EXCLUSION_CHECK_UNAVAILABLE_MESSAGE);
    }

    const includeRegistered = Boolean(req.body?.include_registered);
    const rows = [];
    const pageSize = 500;
    const selectCols = `${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`;

    for (let from = 0; ; from += pageSize) {
      const { data: page, error: readErr } = await supabase
        .from('commander_freeroll_qualifications')
        .select(selectCols)
        .eq('freeroll_id', freerollId)
        .range(from, from + pageSize - 1);
      if (readErr) throw readErr;
      const list = page || [];
      rows.push(...list);
      if (list.length < pageSize) break;
    }

    let seededCount = 0;
    let skippedAlreadySeeded = 0;
    let excludedBlockedCount = 0;
    const defaultBaseChips = Math.max(0, Number(settings.stack_config?.base_chips) || 15000);

    for (const row of rows) {
      const att = Array.isArray(row.attendance) ? row.attendance[0] : row.attendance;
      const isCheckedIn = Boolean(att?.checked_in_at);
      const isEligible = includeRegistered
        ? Boolean(row.is_qualified && !row.is_alternate)
        : isCheckedIn;

      if (!isEligible) continue;

      if (row.seeded_entry_id) {
        skippedAlreadySeeded += 1;
        continue;
      }

      if (row.player_id && excludedSet.has(String(row.player_id))) {
        excludedBlockedCount += 1;
        continue;
      }

      // Atomic FOR UPDATE SQL RPC prevents concurrent duplicate tournament entries.
      const { data: seedStatus, error: seedErr } = await supabase.rpc('commander_freeroll_seed_entry', {
        p_venue_id: freeroll.venue_id,
        p_freeroll_id: freerollId,
        p_qualification_id: row.id,
        p_tournament_id: tournamentId,
        p_default_chips: defaultBaseChips,
      });
      if (seedErr) throw seedErr;

      if (seedStatus === 'ok') {
        seededCount += 1;
      } else if (seedStatus === 'already_seeded') {
        skippedAlreadySeeded += 1;
      }
    }

    await safeAudit('freeroll_seed_tournament', {
      venueId: freeroll.venue_id,
      staffId: guard?.id || null,
      targetType: 'commander_freerolls',
      targetId: freerollId,
      targetName: freeroll.name || 'Freeroll',
      metadata: {
        tournament_id: tournamentId,
        include_registered: includeRegistered,
        seeded_count: seededCount,
        skipped_already_seeded: skippedAlreadySeeded,
        excluded_blocked_count: excludedBlockedCount,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        seeded_count: seededCount,
        skipped_already_seeded: skippedAlreadySeeded,
        excluded_blocked_count: excludedBlockedCount,
        tournament_id: tournamentId,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/seed-tournament] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
