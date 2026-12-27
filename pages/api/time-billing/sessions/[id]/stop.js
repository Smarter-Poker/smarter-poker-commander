/**
 * Stop Time Billing Session
 * POST /api/commander/time-billing/sessions/[id]/stop
 * Ends an active, paused, or meal-break session, calculating total charge
 * based on billable duration (excluding paused time) and hourly rate.
 * Does NOT post to cashier - payment collection handles cashier recording once.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../../../src/lib/commander/auth';
import { guardWriteStaff } from '../../../../../src/lib/commander/auth';
import { closeDepartedPlayerSessions } from '../../../../../src/lib/commander/playerSessionClose';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { refuseIfDayClosed } from '../../../../../src/lib/commander/closedDayGuard';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, CASHIER_ROLES } from '../../../../../src/lib/commander/roleGuard';
import {
  seatRateComps,
  awardSessionRateComp,
  chooseSeatAward,
  computeSessionBillableDuration,
  hasLegacySessionAutoComp,
} from '../../../../../src/lib/commander/compRateEarning';
import { resolveEffectiveMemberPerks } from '../../../../../src/lib/commander/rewardTierEvents';
import { awardSessionBonus } from '../../../../../src/lib/commander/loyaltyAwards';
import { readMemberPlayRewards } from '../../../../../src/lib/commander/sisterClubs';
import { syncTierAndAlert } from '../../../../../src/lib/commander/hostAlerts';
import { planSessionSettlement, returnUnusedPrepaidMinutes } from '../../../../../src/lib/commander/sessionSettlement';
import { releaseGameSeatForTableSeat, releaseTableSeat } from '../../../../../src/lib/commander/tableSeatMirror';
import { broadcastTableSync } from '../../../../../src/lib/commander/tableTabletAuth';
import { recordDepartureRatholeLock } from '../../../../../src/lib/commander/ratholeSessionBridge';
import { resolveEffectiveSeatRateAndComps } from '../../../../../src/lib/commander/yieldPricingEngine';
import { fetchVenueBusinessContext } from '../../../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('time-billing/sessions/[id]/stop');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF_WRITE - accepts PIN-authenticated staff terminals and owner JWT sessions
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const terminalStaff = await guardWriteStaff(req, res);
    if (!terminalStaff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Honor manager/cashier PIN or badge QR override on lower-role terminals (e.g. floor desk)
    let staff = terminalStaff;
    let receiptAuthorization;
    const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
    if (rawOverride && typeof commanderAuth.verifyStaffSession === 'function') {
      const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
      const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
      if (!verified?.staff) {
        return res.status(403).json({ success: false, error: 'Invalid Or Expired Staff Override Session' });
      }
      if (
        terminalStaff &&
        terminalStaff !== true &&
        terminalStaff.venue_id !== undefined &&
        terminalStaff.venue_id !== null &&
        String(verified.staff.venue_id) !== String(terminalStaff.venue_id)
      ) {
        return res.status(403).json({ success: false, error: 'Override Staff Is Not Authorized For This Venue' });
      }
      staff = verified.staff;
      receiptAuthorization = verified.receiptAuthorization;
    }

    // 2026-12-10 (lane CMD-C): stopping a session fixes its charge and awards
    // seat-time comps. It is cage work on the Time Billing page and answered
    // any staff session.
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Time Billing')) return;

    try {
      const { id } = req.query;
      if (!id) {
        return res.status(400).json({ success: false, error: 'Session ID Required' });
      }

      const { data: session, error: fetchErr } = await getSupabase()
        .from('commander_table_sessions')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr) {
        // A malformed id is the caller's mistake, not a server fault.
        if (fetchErr.code === '22P02') {
          return res.status(400).json({ success: false, error: 'Invalid Session ID' });
        }
        console.warn('Stop session fetch error:', fetchErr);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!session) return res.status(404).json({ success: false, error: 'Session Not Found' });

      // Enforce venue ownership
      if (staff && staff !== true && denyCrossVenue(res, staff, session, 'Session')) {
        return;
      }
      // No time billing writes into a business day Close Day has filed (O-6).
      if (await refuseIfDayClosed(getSupabase(), res, session.venue_id)) return;

      // Allow stopping active, paused, or meal_break sessions
      if (!['active', 'paused', 'meal_break'].includes(session.status)) {
        return res.status(400).json({ success: false, error: 'Session Is Not Active' });
      }

      // What the member already paid for (sessionSettlement.js): a prepaid
      // session is not billed by the clock, and its unused minutes go back.
      const endedAt = new Date();
      const duration = computeSessionBillableDuration(session, endedAt);
      const settlement = await planSessionSettlement(getSupabase(), session, duration);
      if (settlement.error) {
        console.error('[time-billing/stop] added minutes lookup failed:', settlement.error.message || settlement.error);
        return res.status(503).json({ success: false, error: 'Could Not Read The Prepaid Minutes, Try Again' });
      }

      // Null-safe hourly rate fallback (TB-P0-3: prevents NaN or $0 when dealer tablet created session with null/0 rate).
      // Preserve an intentional $0/hr rate when the member holds a 100% seat-fee discount perk.
      const rawRate = session.rate_per_hour;
      let ratePerHour = (rawRate !== null && rawRate !== undefined && rawRate !== '') ? Number(rawRate) : NaN;
      let intentionalZeroRate = false;
      if (Number.isFinite(ratePerHour) && ratePerHour === 0 && session.member_id) {
        try {
          const perks = await resolveEffectiveMemberPerks(getSupabase(), {
            venueId: session.venue_id,
            memberId: session.member_id,
          });
          if (perks.seat_fee_discount_pct >= 100) {
            intentionalZeroRate = true;
          }
        } catch { /* fail safe to venue default rate if perks lookup is unavailable */ }
      }
      if (!settlement.prepaid && (!Number.isFinite(ratePerHour) || (ratePerHour <= 0 && !intentionalZeroRate))) {
        const { data: settings, error: settingsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('time_billing_rate')
          .eq('venue_id', session.venue_id)
          .maybeSingle();
        if (settingsErr) {
          console.error('[time-billing/stop] venue settings lookup failed:', settingsErr.message || settingsErr);
          return res.status(500).json({ success: false, error: 'Failed To Load Time Billing Rate' });
        }
        const venueRate = Number(settings?.time_billing_rate);
        ratePerHour = Number.isFinite(venueRate) && venueRate >= 0 ? venueRate : 0;
      }

      const finalTotalPausedMinutes = duration.totalPausedMinutes;
      const billableMs = duration.billableMs;
      const hours = billableMs / 3600000;
      const halfHours = hours > 0 ? Math.ceil(hours * 2) : 0;
      const totalCharge = settlement.prepaid ? 0 : Math.round(((halfHours / 2) * ratePerHour) * 100) / 100;
      const durationMinutes = duration.billableMinutes;
      const endedAtIso = duration.endedAtIso;

      // Works for both PIN terminals (staff.id) and JWT logins (staff.user_id)
      const endedBy = (staff && staff !== true)
        ? (staff.user_id || staff.linked_user_id || staff.id || null)
        : null;

      const { data: updated, error } = await getSupabase()
        .from('commander_table_sessions')
        .update({
          status: 'ended',
          ended_at: endedAtIso,
          paused_at: null,
          total_paused_minutes: finalTotalPausedMinutes,
          rate_per_hour: Number.isFinite(ratePerHour) ? ratePerHour : null,
          total_charge: totalCharge,
          duration_minutes: durationMinutes,
          ended_by: endedBy,
        })
        .eq('id', id)
        .eq('venue_id', session.venue_id)
        .in('status', ['active', 'paused', 'meal_break'])
        .select()
        .maybeSingle();

      if (error) {
        console.warn('Stop session update error:', error);
        return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }
      if (!updated) return res.status(409).json({ success: false, error: 'Session Already Stopped' });

      // H-07: Clear physical seat occupancy in commander_table_seats + game seat in commander_seats + broadcast live sync
      if (session.table_number != null && session.seat_number != null) {
        const { error: seatClearErr } = await releaseTableSeat(getSupabase(), {
          venueId: session.venue_id,
          tableNumber: session.table_number,
          seatNumber: session.seat_number,
        });
        if (seatClearErr) {
          console.error('[time-billing/stop] commander_table_seats clear warning:', seatClearErr.message || seatClearErr);
        }
        const gameSeat = await releaseGameSeatForTableSeat(getSupabase(), {
          venueId: session.venue_id,
          tableNumber: session.table_number,
          seatNumber: session.seat_number,
          memberId: session.member_id || null,
        });
        if (gameSeat.error) {
          console.error('[time-billing/stop] commander_seats clear warning:', gameSeat.error.message || gameSeat.error);
        }
      }

      if (session.table_number != null) {
        broadcastTableSync({
          venueId: session.venue_id,
          tableNumber: session.table_number,
          reason: 'session_ended',
        });
      }

      // Stopping the clock is how a player with no seat record leaves the table.
      await closeDepartedPlayerSessions(getSupabase(), {
        venueId: session.venue_id, playerIds: [session.player_id], memberIds: [session.member_id], nowIso: endedAtIso,
      });

      // Auto-Comp Accrual On Seat-Time Stop (idempotent, non-blocking).
      // A room member's comps live on commander_members.comp_balance and its
      // ledger commander_member_comp_log (what the Comps screen, close-day and
      // the revenue report read). commander_comp_balances is keyed to platform
      // profiles, so writing a member id there failed its foreign key and the
      // award was silently dropped for every member session.
      let autoCompAwarded = 0;
      let sessionCompAwarded = 0;
      const billableMinutes = durationMinutes;

      // Verify table mode before accruing cash-only auto-comps. Fail closed on
      // tournament tables or table lookup errors so tournament seats never earn cash comps.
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
          console.error('[time-billing/stop] table lookup failed (failing closed on auto-comps):', tableErr.message || tableErr);
          tableModeVerified = false;
        } else if (tableRow) {
          isTournamentSession =
            tableRow.mode === 'tournament'
            || tableRow.table_purpose === 'tournament'
            || Boolean(tableRow.tournament_id);
        }
      }
      const cashCompEligible = !isTournamentSession && tableModeVerified;

      // This request ended the session, so this request returns the minutes.
      const minutesReturn = await returnUnusedPrepaidMinutes(getSupabase(), {
        session, plan: settlement, route: 'time-billing/sessions/[id]/stop',
        tableMode: isTournamentSession ? 'tournament' : tableModeVerified ? 'cash' : 'unverified',
        staffId: (staff && staff !== true && staff.id) || null, actorName: staff?.display_name || null,
      });

      if (cashCompEligible && (session.member_id || session.player_id) && billableMinutes > 0) {
        try {
          const { data: compSettings, error: compSettingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('auto_comp_rate, yield_pricing_rules')
            .eq('venue_id', session.venue_id)
            .maybeSingle();
          if (compSettingsErr) console.error('[time-billing/stop] compSettings lookup failed:', compSettingsErr.message || compSettingsErr);

          const autoCompRate = Number(compSettings?.auto_comp_rate);
          // 2026-12-11 (comp-rates-applied): the room's Comp Rates decide the
          // award when one matches the session (src/lib/commander/
          // compRateRules.js). With no matching hourly rate the Auto
          // Rake-Back Rate pays exactly as before. Both go under the one key
          // below, so a session is never paid twice.
          const endedSessionForComps = { ...session, ended_at: endedAtIso };
          const rateComps = await seatRateComps(getSupabase(), endedSessionForComps, billableMinutes);
          if (rateComps.error) console.error('[time-billing/stop] comp rates lookup failed:', rateComps.error.message || rateComps.error);
          // The higher of the matching rate and the rake-back pays; unreadable
          // rates fall back to the rake-back (chooseSeatAward).
          const seatAward = chooseSeatAward(rateComps, autoCompRate, billableMinutes);
          const hourlyRate = seatAward.hourlyRate;
          let activeCompMultiplier = 1;
          const yieldRules = Array.isArray(compSettings?.yield_pricing_rules) ? compSettings.yield_pricing_rules : [];
          if (yieldRules.length > 0 && seatAward.amount > 0) {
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
                console.warn('[time-billing/stop] yield tables warning:', cashTablesErr.message || cashTablesErr);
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
                baseHourlyRate: Number(ratePerHour) || 0,
                baseCompRate: Number.isFinite(autoCompRate) ? autoCompRate : 1,
                occupancyPct,
                rules: yieldRules,
                timezone: timeZone || 'America/Chicago',
                gameType: sessionTable?.game_type || null,
              });
              if (yieldEval.is_yield_active && Number(yieldEval.comp_multiplier) > 1) {
                activeCompMultiplier = Number(yieldEval.comp_multiplier);
              }
            } catch (yieldCompErr) {
              console.warn('[time-billing/stop] yield comp multiplier warning:', yieldCompErr?.message || yieldCompErr);
            }
          }
          const compAward = activeCompMultiplier > 1
            ? Math.round(seatAward.amount * activeCompMultiplier * 100) / 100
            : seatAward.amount;
          const baseCompReason = hourlyRate
            ? hourlyRate.reason
            : `Seat-Time Auto-Comp (${billableMinutes} Min @ $${autoCompRate}/Hr)`;
          const compReason = activeCompMultiplier > 1
            ? `${baseCompReason} (${activeCompMultiplier}x Yield Comps)`
            : baseCompReason;
          const autoCompTag = `[AUTO-COMP:${session.id}]`;
          const description = `${compReason} ${autoCompTag}`;

          if (compAward > 0 && session.member_id) {
            const alreadyAwardedLegacy = await hasLegacySessionAutoComp(getSupabase(), session);
            if (!alreadyAwardedLegacy) {
              const { data: compResult, error: awardErr } = await getSupabase()
                .rpc('commander_txn_award_comp', {
                  p_member_id: session.member_id,
                  p_venue_id: session.venue_id,
                  p_log_amount: compAward,
                  p_comp_delta: compAward,
                  p_time_delta: 0,
                  p_earned_delta: compAward,
                  p_redeemed_delta: 0,
                  p_type: 'auto_hourly',
                  p_reason: compReason,
                  p_authorized_by: 'Auto-Comp',
                  p_authorized_pin: false,
                  p_processed_by: (staff && staff !== true && staff.id) ? staff.id : null,
                  p_comp_category: 'auto_hourly',
                  p_notes: hourlyRate ? `rate:${hourlyRate.rate.id}` : null,
                  p_idempotency_key: `auto-comp:${session.id}`,
                });
              if (awardErr) {
                console.warn('Auto-comp award warning:', awardErr?.message || awardErr);
              } else if (compResult?.replayed !== true) {
                autoCompAwarded = compAward;
              }
            }
          } else if (compAward > 0 && session.player_id) {
            // Platform player without a room membership: profile-keyed balance.
            const compPlayerId = session.player_id;
            const { data: existingComp, error: existingCompErr } = await getSupabase()
              .from('commander_comp_transactions')
              .select('id')
              .eq('venue_id', session.venue_id)
              .eq('player_id', compPlayerId)
              .ilike('description', `%${autoCompTag}%`)
              .limit(1)
              .maybeSingle();

            if (existingCompErr) {
              console.error('[time-billing/stop] existingComp lookup failed:', existingCompErr.message || existingCompErr);
            } else if (!existingComp) {
              const { data: existingBalance, error: existingBalanceErr } = await getSupabase()
                .from('commander_comp_balances')
                .select('current_balance, lifetime_earned, lifetime_redeemed')
                .eq('venue_id', session.venue_id)
                .eq('player_id', compPlayerId)
                .maybeSingle();

              if (existingBalanceErr) {
                console.error('[time-billing/stop] existingBalance lookup failed:', existingBalanceErr.message || existingBalanceErr);
              } else {
                const nextBalance = Math.round(((Number(existingBalance?.current_balance) || 0) + compAward) * 100) / 100;
                const nextLifetime = Math.round(((Number(existingBalance?.lifetime_earned) || 0) + compAward) * 100) / 100;
                const nowIso = endedAt.toISOString();

                const { error: balErr } = await getSupabase()
                  .from('commander_comp_balances')
                  .upsert(
                    {
                      venue_id: session.venue_id,
                      player_id: compPlayerId,
                      current_balance: nextBalance,
                      lifetime_earned: nextLifetime,
                      lifetime_redeemed: Number(existingBalance?.lifetime_redeemed) || 0,
                      last_earned_at: nowIso,
                      updated_at: nowIso,
                    },
                    { onConflict: 'venue_id,player_id' }
                  );

                if (balErr) {
                  console.warn('Auto-comp balance upsert warning:', balErr?.message || balErr);
                } else {
                  const { error: txErr } = await getSupabase()
                    .from('commander_comp_transactions')
                    .insert({
                      venue_id: session.venue_id,
                      player_id: compPlayerId,
                      transaction_type: 'earn',
                      amount: compAward,
                      balance_after: nextBalance,
                      description,
                      approved_by: (staff && staff !== true && staff.id) ? staff.id : null,
                    });

                  if (txErr) {
                    console.warn('Auto-comp transaction insert warning:', txErr?.message || txErr);
                  } else {
                    autoCompAwarded = compAward;
                  }
                }
              }
            }
          }
          if (!rateComps.error && rateComps.session && session.member_id) {
            sessionCompAwarded = await awardSessionRateComp(getSupabase(), session, rateComps.session, {
              processedBy: (staff && staff !== true && staff.id) ? staff.id : null,
            });
          }
        } catch (compErr) {
          console.warn('Auto-comp accrual warning:', compErr?.message || compErr);
          autoCompAwarded = 0;
        }
      }

      const rewardBonus = session.member_id ? await awardSessionBonus(getSupabase(), session.venue_id, id) : null;

      // Automated 2-Hour Rathole Departure Lock when cash session ends with chips > 0 (Phase 4 - P4-08)
      const explicitDepartCents = Number(req.body?.departing_stack_cents);
      const departedChipsCents = Number.isFinite(explicitDepartCents) && explicitDepartCents > 0
        ? Math.round(explicitDepartCents)
        : (Number(session.current_chips) > 0 ? Math.round(Number(session.current_chips) * 100) : 0);
      if (!isTournamentSession && departedChipsCents > 0 && (session.member_id || session.player_id)) {
        await recordDepartureRatholeLock(getSupabase(), {
          venueId: session.venue_id,
          playerId: session.player_id || null,
          memberId: session.member_id || null,
          playerName: session.player_name || 'Player',
          gameType: req.body?.game_type || '',
          stakes: req.body?.stakes || '',
          departedChipsCents,
          tableNumber: session.table_number,
        });
      }

      // A tier crossed by this session is recorded now (not on the next profile
      // view) so the tier-up host alert reaches the floor while the player is here.
      if (session.member_id) {
        try {
          const { data: earned } = await readMemberPlayRewards(getSupabase(), session.venue_id, session.member_id);
          if (earned && typeof earned === 'object' && earned.enabled === true) {
            await syncTierAndAlert(getSupabase(), { venueId: session.venue_id, memberId: session.member_id, earned });
          }
        } catch (tierErr) {
          console.warn('[sessions/stop] tier milestone warning:', tierErr?.message || tierErr);
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          ...updated,
          reward_bonus: rewardBonus?.awarded || [],
          receipt_attribution: {
            employee_name: terminalStaff?.display_name || staff?.display_name || null,
            authorized_by: ['pin_override', 'badge_override'].includes(receiptAuthorization) ? staff?.display_name || null : null,
          },
          auto_comp_awarded: autoCompAwarded,
          session_comp_awarded: sessionCompAwarded,
          prepaid: settlement.prepaid,
          unused_minutes_returned: minutesReturn.returned,
          ...(minutesReturn.failed > 0 ? { unused_minutes_not_returned: minutesReturn.failed } : {}),
        },
      });
    } catch (err) {
      console.warn('Stop session error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
