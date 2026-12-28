/**
 * End Player Session API - Staff-only endpoint
 * POST /api/commander/dealer/sessions/[id]/end
 *
 * Staff-session / PIN-gated ONLY (`allowDevice: false`; financial/destructive
 * operation that closes an active session, refunds unused time, and awards comps).
 *
 * Ends an active table session. Returns unused time back to member's balance.
 * Updates seat status to empty.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { releaseGameSeatForTableSeat } from '../../../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { planSessionSettlement, returnUnusedPrepaidMinutes } from '../../../../../src/lib/commander/sessionSettlement';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../../../../src/lib/commander/compRateEarning';
import {
  resolveTableTabletCaller,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../../../src/lib/commander/tableTabletAuth';
import { awardCashSessionToHybridLeagues } from '../../../../../src/lib/commander/leaguePhase7';
import { resolveEffectiveSeatRateAndComps } from '../../../../../src/lib/commander/yieldPricingEngine';
import { fetchVenueBusinessContext } from '../../../../../src/lib/commander/venueTimeZone';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../../src/lib/commander/serviceRequestReroute';

const SYNTHETIC_SESSION_ID_RE = /^(?:seat-\d+-\d+|tournament-.+)$/i;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/sessions/[id]/end');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: false });
    if (!caller.ok) return;

    const { id } = req.query;
    if (!id || SYNTHETIC_SESSION_ID_RE.test(String(id))) {
      return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
    }

    try {
      // Get session (include paused and meal_break sessions so dealers can end them cleanly!)
      const { data: session, error: fetchError } = await supabase
        .from('commander_table_sessions')
        .select('*')
        .eq('id', id)
        .in('status', ['active', 'paused', 'meal_break'])
        .maybeSingle();

      if (fetchError) {
        if (fetchError.code === '22P02') {
          return res.status(400).json({ success: false, error: 'Valid Session ID Is Required' });
        }
        console.error('[dealer/sessions/end] session lookup failed:', fetchError.message || fetchError);
        return res.status(500).json({ success: false, error: 'Failed To Load Active Session' });
      }
      if (!session) {
        return res.status(404).json({ success: false, error: 'Active Session Not Found' });
      }

      // 2026-12-08 (F3.10): this compared only when BOTH sides had a venue, so
      // a session row with no venue was open to every room's staff.
      if (denyCrossVenue(res, { venue_id: caller.venueId }, session, 'Table Session')) return;

      const now = new Date();
      // Billing freezes while paused / on meal break: subtract accumulated paused
      // minutes plus any open paused_at span so players are never overcharged.
      const duration = computeSessionBillableDuration(session, now);
      const settlement = await planSessionSettlement(getSupabase(), session, duration);
      if (settlement.error) throw settlement.error;
      const nowIso = duration.endedAtIso;

      // End the session.
      // 2026-07-28 audit fix: this wrote status='ended' unconditionally, so two
      // concurrent end requests both saw an active session, both ended it and
      // BOTH ran the refund and auto-comp below - the member got the unused
      // minutes back twice and was comped twice for one session. Atomic
      // arithmetic alone does not fix that; the payout has to belong to
      // whichever caller actually performs the active -> ended transition.
      // commander_end_table_session claims that transition
      // (UPDATE ... WHERE status <> 'ended' RETURNING *) and returns NULL to
      // everyone else, so the loser falls through to the same 404 a sequential
      // second call has always received, and pays nothing out.
      const { data: endedSession, error: endError } = await getSupabase()
        .rpc('commander_end_table_session', { p_session_id: id, p_ended_by: null });

      if (endError) throw endError;
      if (!endedSession || !endedSession.id) {
        return res.status(404).json({ success: false, error: 'Active Session Not Found' });
      }

      // Verify table mode before paying out cash-only unused-time refunds or auto-comps.
      // Tournament seats (or tables whose mode cannot be verified due to lookup error)
      // fail closed so tournament play never receives cash time refunds or hourly comps.
      let isTournamentSession = false;
      let tableModeVerified = true;
      if (session.venue_id && session.table_number != null) {
        const { data: tableRow, error: tableErr } = await getSupabase()
          .from('commander_tables')
          .select('mode, table_purpose, tournament_id')
          .eq('table_number', session.table_number)
          .eq('venue_id', session.venue_id)
          .maybeSingle();
        if (tableErr) {
          console.error('[dealer/sessions/end] table lookup failed (failing closed on cash payouts):', tableErr.message || tableErr);
          tableModeVerified = false;
        } else if (tableRow) {
          isTournamentSession = isTournamentTableRow(tableRow);
        }
      }
      const cashSessionEligible = !isTournamentSession && tableModeVerified;

      // Return unused time to member's balance (cash sessions ONLY - fail closed on tournament/unverified tables).
      // Cap refundable unused minutes to prepaid minutes so unpaid cash_at_table time is never minted into balance.
      const { returned: unusedMinutesReturned } = await returnUnusedPrepaidMinutes(getSupabase(), {
        session, plan: settlement, route: 'dealer/sessions/end',
        tableMode: isTournamentSession ? 'tournament' : tableModeVerified ? 'cash' : 'unverified',
      });

      // Auto-comp: award hourly comps based on elapsed play time (cash sessions ONLY)
      let compEarned = 0;
      let sessionCompEarned = 0;
      if (cashSessionEligible && session.member_id && session.venue_id) {
        try {
          const { data: venueSettings, error: venueSettingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('auto_comp_rate, yield_pricing_rules')
            .eq('venue_id', session.venue_id)
            .maybeSingle();
          if (venueSettingsErr) console.error('[dealer/sessions/end] venue settings lookup failed:', venueSettingsErr.message || venueSettingsErr);

          const rate = parseFloat(venueSettings?.auto_comp_rate || 0);
          const elapsedMinutes = duration.billableMinutes;
          const endedSessionForComps = { ...session, ended_at: nowIso };
          // 2026-12-11 (comp-rates-applied): a matching Comp Rate decides the
          // award; with none, the Auto Rake-Back Rate pays as before, under
          // the unified auto-comp key (src/lib/commander/compRateRules.js).
          const rateComps = await seatRateComps(getSupabase(), endedSessionForComps, elapsedMinutes);
          if (rateComps.error) console.error('[dealer/sessions/end] comp rates lookup failed:', rateComps.error.message || rateComps.error);
          const seatAward = chooseSeatAward(rateComps, rate, elapsedMinutes);
          const hourlyRate = seatAward.hourlyRate;
          if (seatAward.amount > 0) {
            let activeCompMultiplier = 1;
            const yieldRules = Array.isArray(venueSettings?.yield_pricing_rules) ? venueSettings.yield_pricing_rules : [];
            if (yieldRules.length > 0) {
              try {
                const [{ timeZone }, { data: cashTablesRows, error: cashTablesErr }] = await Promise.all([
                  fetchVenueBusinessContext(getSupabase(), session.venue_id),
                  getSupabase()
                    .from('commander_tables')
                    .select('table_number, status, mode, game_type')
                    .eq('venue_id', session.venue_id)
                    .limit(500),
                ]);
                if (cashTablesErr) {
                  console.warn('[dealer/sessions/end] yield tables warning:', cashTablesErr.message || cashTablesErr);
                }
                const cashTables = (Array.isArray(cashTablesRows) ? cashTablesRows : []).filter(
                  (t) => t && String(t.mode || 'cash').toLowerCase() !== 'tournament' && String(t.status || '').toLowerCase() !== 'maintenance',
                );
                const activeTables = cashTables.filter((t) => String(t.status || '').toLowerCase() === 'in_use');
                const occupancyPct = cashTables.length > 0
                  ? Math.round((activeTables.length / cashTables.length) * 1000) / 10
                  : 0;
                const sessionTable = cashTables.find((t) => Number(t.table_number) === Number(session.table_number)) || null;
                const yieldEval = resolveEffectiveSeatRateAndComps({
                  baseHourlyRate: Number(session.rate_per_hour) || 0,
                  baseCompRate: Number.isFinite(rate) ? rate : 1,
                  occupancyPct,
                  rules: yieldRules,
                  timezone: timeZone || 'America/Chicago',
                  gameType: sessionTable?.game_type || null,
                });
                if (yieldEval.is_yield_active && Number(yieldEval.comp_multiplier) > 1) {
                  activeCompMultiplier = Number(yieldEval.comp_multiplier);
                }
              } catch (yieldErr) {
                console.warn('[dealer/sessions/end] yield comp multiplier warning:', yieldErr?.message || yieldErr);
              }
            }
            const alreadyAwardedLegacy = await hasLegacySessionAutoComp(getSupabase(), session);
            if (!alreadyAwardedLegacy) {
              compEarned = activeCompMultiplier > 1
                ? Math.round(seatAward.amount * activeCompMultiplier * 100) / 100
                : seatAward.amount;

              if (compEarned > 0) {
                const baseReason = hourlyRate ? hourlyRate.reason : `Auto comp: ${elapsedMinutes} min × $${rate}/hr`;
                const finalReason = activeCompMultiplier > 1
                  ? `${baseReason} (${activeCompMultiplier}x Yield Comps)`
                  : baseReason;
                const { data: compResult, error: compRpcErr } = await getSupabase()
                  .rpc('commander_txn_award_comp', {
                    p_member_id: session.member_id,
                    p_venue_id: session.venue_id,
                    p_log_amount: compEarned,
                    p_comp_delta: compEarned,
                    p_time_delta: 0,
                    p_earned_delta: compEarned,
                    p_redeemed_delta: 0,
                    p_type: 'auto_hourly',
                    p_reason: finalReason,
                    p_comp_category: 'auto_hourly',
                    ...(hourlyRate ? { p_notes: `rate:${hourlyRate.rate.id}` } : {}),
                    p_idempotency_key: `auto-comp:${id}`
                  });

                if (compRpcErr) {
                  console.warn('Auto-comp award error (non-fatal):', compRpcErr.message || compRpcErr);
                  compEarned = 0;
                } else if (compResult?.replayed === true) {
                  // Already comped for this session; do not report it twice.
                  compEarned = 0;
                }
              }
            }
          }
          if (!rateComps.error && rateComps.session) {
            sessionCompEarned = await awardSessionRateComp(getSupabase(), endedSessionForComps, rateComps.session);
          }
        } catch (compErr) {
          console.warn('Auto-comp award error (non-fatal):', compErr);
        }
      }

      // Clear the seat
      const { error: seatClearErr } = await getSupabase()
        .from('commander_table_seats')
        .update({
          status: 'empty',
          player_name: null,
          member_id: null,
          seated_at: null
        })
        .eq('venue_id', session.venue_id)
        .eq('table_number', session.table_number)
        .eq('seat_number', session.seat_number);
      if (seatClearErr) {
        console.error('[dealer/sessions/end] seat clear warning:', seatClearErr.message || seatClearErr);
      }
      const gameSeat = await releaseGameSeatForTableSeat(getSupabase(), {
        venueId: session.venue_id,
        tableNumber: session.table_number,
        seatNumber: session.seat_number,
        memberId: session.member_id,
      });
      if (gameSeat.error) {
        console.error('[dealer/sessions/end] game seat clear warning:', gameSeat.error.message || gameSeat.error);
      }

      if (session.table_number != null) {
        await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
          venueId: session.venue_id,
          moves: [{
            fromTableNumber: session.table_number,
            fromSeatNumber: session.seat_number ?? null,
            toTableNumber: null,
            toSeatNumber: null,
            playerId: session.player_id || null,
            memberId: session.member_id || null,
            playerName: session.player_name || null,
          }],
          reason: 'dealer_session_end',
        });
      }

      broadcastTableSync({
        venueId: session.venue_id,
        tableNumber: session.table_number,
        reason: 'session_ended',
      });

      // Automatic Hybrid Cash-Hour League Points Hook (non-blocking; cash sessions ONLY)
      if (cashSessionEligible && duration.billableMinutes > 0 && session.venue_id) {
        awardCashSessionToHybridLeagues(getSupabase(), {
          session,
          venueId: session.venue_id,
          durationMinutes: duration.billableMinutes,
        }).catch(() => {});
      }

      return res.status(200).json({
        success: true,
        data: {
          session_id: id,
          elapsed_minutes: duration.billableMinutes,
          unused_minutes_returned: unusedMinutesReturned,
          comp_earned: compEarned,
          session_comp_earned: sessionCompEarned
        }
      });
    } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
      console.error('[dealer/sessions/end] error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
