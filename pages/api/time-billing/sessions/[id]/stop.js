/**
 * Stop Time Billing Session
 * POST /api/commander/time-billing/sessions/[id]/stop
 * Ends an active, paused, or meal-break session, calculating total charge
 * based on billable duration (excluding paused time) and hourly rate.
 * Does NOT post to cashier - payment collection handles cashier recording once.
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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

    const staff = await guardWriteStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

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

      // Allow stopping active, paused, or meal_break sessions
      if (!['active', 'paused', 'meal_break'].includes(session.status)) {
        return res.status(400).json({ success: false, error: 'Session Is Not Active' });
      }

      // Null-safe hourly rate fallback (TB-P0-3: prevents NaN or $0 when dealer tablet created session with null/0 rate)
      const rawRate = session.rate_per_hour;
      let ratePerHour = (rawRate !== null && rawRate !== undefined && rawRate !== '') ? Number(rawRate) : NaN;
      if (!Number.isFinite(ratePerHour) || ratePerHour <= 0) {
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

      const endedAt = new Date();
      const startedMs = session.started_at ? new Date(session.started_at).getTime() : endedAt.getTime();
      const priorPausedMinutes = Number(session.total_paused_minutes) || 0;
      const openPausedMinutes = session.paused_at
        ? Math.max(0, Math.round((endedAt.getTime() - new Date(session.paused_at).getTime()) / 60000))
        : 0;
      const finalTotalPausedMinutes = priorPausedMinutes + openPausedMinutes;

      const grossMs = Math.max(0, endedAt.getTime() - startedMs);
      const billableMs = Math.max(0, grossMs - finalTotalPausedMinutes * 60000);
      const hours = billableMs / 3600000;
      const halfHours = hours > 0 ? Math.ceil(hours * 2) : 0;
      const totalCharge = Math.round(((halfHours / 2) * ratePerHour) * 100) / 100;
      const durationMinutes = Math.round(billableMs / 60000);

      // Works for both PIN terminals (staff.id) and JWT logins (staff.user_id)
      const endedBy = (staff && staff !== true)
        ? (staff.user_id || staff.linked_user_id || staff.id || null)
        : null;

      const { data: updated, error } = await getSupabase()
        .from('commander_table_sessions')
        .update({
          status: 'ended',
          ended_at: endedAt.toISOString(),
          paused_at: null,
          total_paused_minutes: finalTotalPausedMinutes,
          rate_per_hour: ratePerHour,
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

      // Auto-Comp Accrual On Seat-Time Stop (100% idempotent, non-blocking)
      let autoCompAwarded = 0;
      const compPlayerId = session.member_id || session.player_id || null;
      const billableMinutes = durationMinutes;

      if (compPlayerId && billableMinutes > 0) {
        try {
          const { data: compSettings, error: compSettingsErr } = await getSupabase()
            .from('commander_venue_settings')
            .select('auto_comp_rate')
            .eq('venue_id', session.venue_id)
            .maybeSingle();
          if (compSettingsErr) console.error('[time-billing/stop] compSettings lookup failed:', compSettingsErr.message || compSettingsErr);

          const autoCompRate = Number(compSettings?.auto_comp_rate);
          if (Number.isFinite(autoCompRate) && autoCompRate > 0) {
            const compAward = Math.round((billableMinutes / 60) * autoCompRate * 100) / 100;
            if (compAward > 0) {
              const autoCompTag = `[AUTO-COMP:${session.id}]`;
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
                        description: `Seat-Time Auto-Comp (${billableMinutes} Min @ $${autoCompRate}/Hr) ${autoCompTag}`,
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
          }
        } catch (compErr) {
          console.warn('Auto-comp accrual warning:', compErr?.message || compErr);
          autoCompAwarded = 0;
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          ...updated,
          auto_comp_awarded: autoCompAwarded,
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
