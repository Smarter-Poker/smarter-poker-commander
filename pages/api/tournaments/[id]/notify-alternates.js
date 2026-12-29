// @ts-check
/**
 * Notify Alternates API
 * POST /api/commander/tournaments/[id]/notify-alternates
 *
 * Tells every waiting alternate where they are in the queue ("You Are 2nd In
 * Line") plus an estimated wait derived from how fast the field is actually
 * busting tonight. The queue position itself has existed since the alternates
 * flow shipped; this is the part that reaches the player.
 *
 * Body (all optional):
 *   { limit: 3 }              only the first N in the queue
 *   { entry_ids: ["..."] }    only these entries, with their true positions
 *
 * Auth: STAFF - any floor staff at the tournament's venue.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { notifyAlternates } from '../../../../src/lib/commander/alternateNotifications';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { estimateAlternateWaitMinutes } from '../../../../src/lib/commander/tournamentAnalytics';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/notify-alternates');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyNonDirector(res, staff)) return;

    const { id: tournamentId } = req.query;

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id, venue_id, name, status, actual_start, scheduled_start, current_entries, players_remaining')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr || !tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }

    // Venue scoping: staff can only message their own room's players.
    // One shared check. This was one of three hand-written spellings, and
    // this one fell OPEN on a null or 0 venue_id.
    if (denyCrossVenue(res, staff, tournament)) return;

    const rawLimit = req.body?.limit;
    const limit = (rawLimit === undefined || rawLimit === null || rawLimit === '')
      ? undefined
      // A caller asking for ZERO notifications used to get ONE: parseInt('0')
      // is 0, `|| 0` keeps it 0, and Math.max(1, 0) lifts it to 1. Same for
      // any unparseable value. An explicit 0 now means none, and a value that
      // is not a number at all is rejected rather than silently becoming 1.
      : (() => {
          const n = parseInt(rawLimit, 10);
          if (!Number.isFinite(n) || n < 0) return null;
          return Math.min(200, n);
        })();

    if (limit === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'limit Must Be A Whole Number Of Zero Or More' }
      });
    }

    const entryIds = Array.isArray(req.body?.entry_ids)
      ? req.body.entry_ids.filter(v => typeof v === 'string' && v.trim()).slice(0, 200)
      : undefined;

    const result = await notifyAlternates(getSupabase(), {
      tournament,
      limit,
      entryIds,
      seatHoldGuidance: '5 Min Seat Hold',
    });

    // Compute live alternate wait ETA telemetry
    let alternateEta = estimateAlternateWaitMinutes({
      alternatesCount: result.alternates.length,
      eliminatedCount: 0,
      elapsedMinutes: 0,
      activePlayers: Number(tournament.players_remaining) || 0,
    });
    try {
      const { rows: entryStatuses } = await readAllPages(() =>
        getSupabase()
          .from('commander_tournament_entries')
          .select('id, status')
          .eq('tournament_id', tournamentId),
      );
      if (Array.isArray(entryStatuses)) {
        const alternatesCount = entryStatuses.filter((e) => e.status === 'alternate').length || result.alternates.length;
        const eliminatedCount = entryStatuses.filter((e) => e.status === 'eliminated').length;
        const activePlayers = entryStatuses.filter((e) => ['registered', 'seated', 'active'].includes(e.status)).length
          || Number(tournament.players_remaining)
          || 0;
        const startMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
        const elapsedMinutes = Number.isFinite(startMs)
          ? Math.max(0, Math.round((Date.now() - startMs) / 60000))
          : 0;
        alternateEta = estimateAlternateWaitMinutes({
          alternatesCount,
          eliminatedCount,
          elapsedMinutes,
          activePlayers,
        });
      }
    } catch (etaErr) {
      console.warn('[notify-alternates] ETA calculation fallback:', etaErr?.message || etaErr);
    }

    if (result.alternates.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          ...result,
          alternate_eta: alternateEta,
          seat_hold_policy: '5 Min Seat Hold',
          message: 'No Waiting Alternates To Notify.'
        }
      });
    }

    await logAction({ action: 'notify_alternates', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: tournamentId,
      targetType: 'commander_tournaments',
      targetName: tournament.name || 'Tournament',
      metadata: {
        tournament_id: tournamentId,
        alternates: result.alternates.length,
        notified: result.notified,
        skipped_opt_out: result.skipped_opt_out,
        alternate_eta: alternateEta,
        seat_hold_policy: '5 Min Seat Hold',
      },
      req
    });

    const parts = [
      `${result.notified.toLocaleString()} Alternate${result.notified === 1 ? '' : 's'} Notified (5 Min Seat Hold)`
    ];
    if (result.skipped_opt_out > 0) {
      parts.push(`${result.skipped_opt_out.toLocaleString()} Opted Out Of Push`);
    }
    const unreachable = result.alternates.filter(a => a.reason === 'NO_LINKED_ACCOUNT').length;
    if (unreachable > 0) {
      parts.push(`${unreachable.toLocaleString()} Have No Linked Account, Call Them On The Floor`);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...result,
        alternate_eta: alternateEta,
        seat_hold_policy: '5 Min Seat Hold',
        message: `${parts.join('. ')}.`
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[notify-alternates] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Notify Alternates' }
      });
    }
  }
}
