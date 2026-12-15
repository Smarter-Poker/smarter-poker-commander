/**
 * Freeroll Lifecycle Automation Cron API
 * GET / POST /api/cron/freeroll-automation
 *
 * Scheduled hourly Vercel cron handling per-freeroll opt-in automations:
 *   1. Auto-Freeze at Cutoff (immutable snapshot + status -> 'closed')
 *   2. Auto 24-Hr RSVP Blast (fail-closed self-exclusion + signed 1-tap RSVP links + Web Push)
 *   3. Auto 48-Hr Bubble Nudges (fail-closed self-exclusion + players within 15% of threshold)
 *   4. Nightly Auto-Sync timestamp & progressive prize pool accrual
 *   5. Recurring Auto-Rollover for completed freerolls without an existing child event
 */
// Auth: CRON_SECRET - Vercel scheduled hourly automation
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';
import {
  normalizeFreerollSettings,
  computeNextScheduledLocal,
  evaluateQualification,
} from '../../../src/lib/commander/freerollTemplates';
import {
  computeRolloverHours,
  computeProgressivePool,
} from '../../../src/lib/commander/freerollOperations';
import {
  createSignedRsvpToken,
  buildRsvpDeepLink,
  deliverFreerollNotifications,
} from '../../../src/lib/commander/freerollDelivery';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cron/freeroll-automation');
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

function verifyCronSecret(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) return { ok: false, status: 503, code: 'CRON_NOT_CONFIGURED', message: 'Cron Secret Not Configured' };
  const authHeader = String(req.headers?.authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Cron Authorization Required' };
  }
  const provided = authHeader.slice(7);
  const expectedBuf = Buffer.from(secret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, status: 401, code: 'UNAUTHORIZED', message: 'Invalid Cron Credentials' };
  }
  return { ok: true };
}

function scheduleRuleForCadence(cadence) {
  if (cadence === 'monthly') return { kind: 'first_saturday_next_month', hour: 13, minute: 0 };
  if (cadence === 'quarterly') return { kind: 'next_quarter_finale', hour: 12, minute: 0 };
  if (cadence === 'biweekly') return { kind: 'default', hour: 14, minute: 0 };
  return { kind: 'next_weekday', weekday: 0, hour: 14, minute: 0 };
}

async function loadQualificationsWithAttendance(supabase, freerollId) {
  const rows = [];
  const pageSize = 500;
  const cols = `${QUALIFICATION_COLUMNS},attendance:commander_freeroll_attendance(registered_at,checked_in_at)`;
  for (let from = 0; ; from += pageSize) {
    const { data: page, error } = await supabase
      .from('commander_freeroll_qualifications')
      .select(cols)
      .eq('freeroll_id', freerollId)
      .range(from, from + pageSize - 1);
    if (error) throw error;
    const list = page || [];
    for (const r of list) {
      const att = Array.isArray(r.attendance) ? r.attendance[0] : r.attendance;
      rows.push({ ...r, attendance: att || null });
    }
    if (list.length < pageSize) break;
  }
  return rows;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET and POST allowed');
    }

    const authCheck = verifyCronSecret(req);
    if (!authCheck.ok) {
      return sendError(res, authCheck.status, authCheck.code, authCheck.message);
    }

    const supabase = getSupabase();
    const freerolls = [];
    const pageSize = 500;
    for (let from = 0; from < 5000; from += pageSize) {
      const { data: page, error } = await supabase
        .from('commander_freerolls')
        .select('*')
        .in('status', ['upcoming', 'qualifying', 'closed', 'completed'])
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const list = page || [];
      freerolls.push(...list);
      if (list.length < pageSize) break;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let processed = 0;
    let frozen = 0;
    let rsvpBlasted = 0;
    let bubbleNudged = 0;
    let rolledOver = 0;

    for (const fr of freerolls) {
      const settings = normalizeFreerollSettings(fr.settings);
      const auto = settings.automation || {};
      const hasActiveAuto =
        fr.status !== 'completed' &&
        Boolean(
          auto.auto_freeze_at_cutoff ||
            auto.auto_rsvp_24h ||
            auto.auto_bubble_48h ||
            auto.auto_sync_nightly
        );
      const hasRolloverAuto = fr.status === 'completed' && Boolean(settings.recurring?.auto_rollover);

      if (!hasActiveAuto && !hasRolloverAuto) continue;

      processed += 1;

      try {
        let cachedQuals = null;
        const getQuals = async () => {
          if (!cachedQuals) {
            cachedQuals = await loadQualificationsWithAttendance(supabase, fr.id);
          }
          return cachedQuals;
        };

        let cachedExcluded = null;
        const getExcludedSetFailClosed = async () => {
          if (cachedExcluded) return cachedExcluded;
          const ids = await getExcludedPlayerIdsForVenue(supabase, fr.venue_id);
          cachedExcluded = new Set(ids.map((id) => String(id)));
          return cachedExcluded;
        };

        // (a) Auto-Freeze at Cutoff
        if (
          fr.status !== 'completed' &&
          auto.auto_freeze_at_cutoff &&
          !fr.frozen_at &&
          fr.qualification_end
        ) {
          const endMs = new Date(fr.qualification_end).getTime();
          if (Number.isFinite(endMs) && endMs <= nowMs) {
            const quals = await getQuals();
            const qualifiedCount = quals.filter((r) => r.is_qualified && !r.is_alternate).length;
            const alternateCount = quals.filter((r) => r.is_alternate).length;

            const { error: snapErr } = await supabase.from('commander_freeroll_snapshots').insert({
              freeroll_id: fr.id,
              venue_id: fr.venue_id,
              frozen_by: null,
              frozen_by_name: 'Automated Cutoff Cron',
              reason: 'Auto-Freeze At Qualification Cutoff',
              qualified_count: qualifiedCount,
              alternate_count: alternateCount,
              total_tracked: quals.length,
              roster_snapshot: quals,
              rules_snapshot: {
                qualification_type: fr.qualification_type,
                qualification_threshold: fr.qualification_threshold,
                qualification_period: fr.qualification_period,
                qualification_start: fr.qualification_start,
                qualification_end: fr.qualification_end,
                prize_pool: fr.prize_pool,
                max_qualifiers: fr.max_qualifiers,
                settings,
              },
            });
            if (snapErr) throw snapErr;

            const { error: freezeUpdErr } = await supabase
              .from('commander_freerolls')
              .update({ status: 'closed', frozen_at: nowIso, updated_at: nowIso })
              .eq('id', fr.id)
              .eq('venue_id', fr.venue_id);
            if (freezeUpdErr) throw freezeUpdErr;

            fr.frozen_at = nowIso;
            fr.status = 'closed';
            frozen += 1;
          }
        }

        // (b) Auto 24-Hr RSVP Blast
        if (
          fr.status !== 'completed' &&
          auto.auto_rsvp_24h &&
          !fr.rsvp_sent_at &&
          fr.scheduled_date
        ) {
          const startMs = new Date(fr.scheduled_date).getTime();
          const sendHoursBefore = Math.max(1, Number(settings.rsvp?.send_hours_before) || 24);
          const hoursUntil = Number.isFinite(startMs) ? (startMs - nowMs) / 3600000 : -1;

          if (hoursUntil > 0 && hoursUntil <= sendHoursBefore) {
            let excludedSet = null;
            try {
              excludedSet = await getExcludedSetFailClosed();
            } catch (exErr) {
              console.warn('[cron/freeroll-automation] RSVP self-exclusion unavailable for venue', fr.venue_id, exErr?.message || exErr);
            }

            if (excludedSet) {
              const quals = await getQuals();
              const qualified = quals.filter((r) => r.is_qualified && !r.is_alternate);
              const notifications = [];

              for (const q of qualified) {
                if (!q.player_id) continue;
                if (excludedSet.has(String(q.player_id))) continue;

                const token = createSignedRsvpToken({
                  freerollId: fr.id,
                  qualificationId: q.id,
                  playerId: q.player_id,
                  venueId: fr.venue_id,
                  status: 'confirmed',
                });
                const actionUrl = buildRsvpDeepLink(token);

                notifications.push({
                  venue_id: fr.venue_id,
                  player_id: q.player_id,
                  notification_type: 'promotion',
                  channel: 'in_app',
                  title: `RSVP Required: ${fr.name}`,
                  message: `You Have Qualified For ${fr.name}! Confirm Your RSVP To Lock In Your Seat And Starting Stack.`,
                  status: 'sent',
                  sent_at: nowIso,
                  metadata: {
                    kind: 'freeroll_rsvp',
                    requested_type: 'freeroll_rsvp',
                    freeroll_id: fr.id,
                    qualification_id: q.id,
                    freeroll_name: fr.name,
                    action_url: actionUrl,
                    auto_dispatched: true,
                  },
                });
              }

              if (notifications.length > 0) {
                await deliverFreerollNotifications(supabase, notifications, { pushTag: 'freeroll-rsvp' });
              }

              const { error: rsvpUpdErr } = await supabase
                .from('commander_freerolls')
                .update({ rsvp_sent_at: nowIso, updated_at: nowIso })
                .eq('id', fr.id)
                .eq('venue_id', fr.venue_id);
              if (rsvpUpdErr) throw rsvpUpdErr;

              fr.rsvp_sent_at = nowIso;
              rsvpBlasted += 1;
            }
          }
        }

        // (c) Auto 48-Hr Bubble Nudges
        if (
          fr.status !== 'completed' &&
          auto.auto_bubble_48h &&
          !fr.bubble_nudged_at &&
          fr.qualification_end
        ) {
          const endMs = new Date(fr.qualification_end).getTime();
          const hoursUntilCutoff = Number.isFinite(endMs) ? (endMs - nowMs) / 3600000 : -1;

          if (hoursUntilCutoff > 0 && hoursUntilCutoff <= 48) {
            let excludedSet = null;
            try {
              excludedSet = await getExcludedSetFailClosed();
            } catch (exErr) {
              console.warn('[cron/freeroll-automation] Bubble self-exclusion unavailable for venue', fr.venue_id, exErr?.message || exErr);
            }

            if (excludedSet) {
              const quals = await getQuals();
              const threshold = Math.max(0, Number(fr.qualification_threshold) || 0);
              const pointsThreshold = Math.max(0, Number(settings.points_threshold) || threshold);
              const qType = fr.qualification_type || 'cash_hours';
              const notifications = [];

              for (const q of quals) {
                if (q.is_qualified || !q.player_id) continue;
                if (excludedSet.has(String(q.player_id))) continue;

                let isOnBubble = false;
                let remainingText = '';
                if (qType === 'tournament_points') {
                  const pts = Number(q.points_earned) || 0;
                  if (pointsThreshold > 0 && pts > 0 && pts < pointsThreshold) {
                    const remaining = pointsThreshold - pts;
                    if (remaining <= pointsThreshold * 0.15) {
                      isOnBubble = true;
                      remainingText = `${Math.ceil(remaining)} More Points`;
                    }
                  }
                } else {
                  const hrs = Number(q.hours_logged) || 0;
                  if (threshold > 0 && hrs > 0 && hrs < threshold) {
                    const remaining = Math.round((threshold - hrs) * 10) / 10;
                    if (remaining <= threshold * 0.15) {
                      isOnBubble = true;
                      remainingText = `${remaining} More Hours`;
                    }
                  }
                }

                if (!isOnBubble) continue;

                notifications.push({
                  venue_id: fr.venue_id,
                  player_id: q.player_id,
                  notification_type: 'promotion',
                  channel: 'in_app',
                  title: `Almost Qualified: ${fr.name}`,
                  message: `You Are Only ${remainingText} Away From Qualifying For ${fr.name}!`,
                  status: 'sent',
                  sent_at: nowIso,
                  metadata: {
                    kind: 'freeroll_bubble_nudge',
                    requested_type: 'freeroll_bubble_nudge',
                    freeroll_id: fr.id,
                    qualification_id: q.id,
                    remaining: remainingText,
                    action_url: '/commander/my-promos',
                    auto_dispatched: true,
                  },
                });
              }

              if (notifications.length > 0) {
                await deliverFreerollNotifications(supabase, notifications, { pushTag: 'freeroll-bubble' });
              }

              const { error: bubbleUpdErr } = await supabase
                .from('commander_freerolls')
                .update({ bubble_nudged_at: nowIso, updated_at: nowIso })
                .eq('id', fr.id)
                .eq('venue_id', fr.venue_id);
              if (bubbleUpdErr) throw bubbleUpdErr;

              fr.bubble_nudged_at = nowIso;
              bubbleNudged += 1;
            }
          }
        }

        // (d) Nightly Auto-Sync & Progressive Pool Accrual
        if (fr.status !== 'completed' && auto.auto_sync_nightly) {
          const lastSyncMs = fr.last_auto_sync_at ? new Date(fr.last_auto_sync_at).getTime() : 0;
          const staleSync = !fr.last_auto_sync_at || !Number.isFinite(lastSyncMs) || nowMs - lastSyncMs > 20 * 3600 * 1000;

          if (staleSync) {
            const syncPatch = { last_auto_sync_at: nowIso, updated_at: nowIso };
            if (settings.progressive_pool?.enabled) {
              const quals = await getQuals();
              const totalHoursLogged = quals.reduce((sum, q) => sum + (Number(q.hours_logged) || 0), 0);
              const prog = computeProgressivePool(fr, totalHoursLogged);
              syncPatch.progressive_pool_accrued = prog.accruedAmount;
            }
            const { error: syncUpdErr } = await supabase
              .from('commander_freerolls')
              .update(syncPatch)
              .eq('id', fr.id)
              .eq('venue_id', fr.venue_id);
            if (syncUpdErr) throw syncUpdErr;
          }
        }

        // (e) Recurring Auto-Rollover for Completed Events
        if (hasRolloverAuto) {
          const { data: existingChildren, error: childErr } = await supabase
            .from('commander_freerolls')
            .select('id')
            .eq('venue_id', fr.venue_id)
            .eq('parent_series_id', fr.id)
            .limit(1);
          if (childErr) throw childErr;

          if (!existingChildren || existingChildren.length === 0) {
            // Fail-closed self-exclusion lookup BEFORE creating rollover rows when hour rollover is enabled.
            let excludedSet = new Set();
            let exclusionReady = true;
            if (settings.hour_rollover?.enabled) {
              try {
                excludedSet = await getExcludedSetFailClosed();
              } catch (exErr) {
                exclusionReady = false;
                console.warn('[cron/freeroll-automation] Rollover self-exclusion unavailable for venue', fr.venue_id, exErr?.message || exErr);
              }
            }

            if (exclusionReady) {
              const cadence = settings.recurring?.cadence || fr.qualification_period || 'weekly';
              const nextScheduledDate = computeNextScheduledLocal(scheduleRuleForCadence(cadence), new Date(nowMs));
              const clonedSettings = {
                ...settings,
                linked_tournament_id: null,
              };

              const { data: created, error: createErr } = await supabase
                .from('commander_freerolls')
                .insert({
                  venue_id: fr.venue_id,
                  name: fr.name,
                  description: fr.description || null,
                  template_id: fr.template_id || null,
                  qualification_type: fr.qualification_type,
                  qualification_threshold: fr.qualification_threshold,
                  qualification_period: fr.qualification_period,
                  qualification_game_types: fr.qualification_game_types,
                  qualification_min_stakes: fr.qualification_min_stakes,
                  qualification_rules_text: fr.qualification_rules_text,
                  qualification_start: nowIso,
                  qualification_end: null,
                  scheduled_date: nextScheduledDate,
                  prize_pool: fr.prize_pool,
                  prize_description: fr.prize_description,
                  max_qualifiers: fr.max_qualifiers,
                  status: 'qualifying',
                  is_public: Boolean(fr.is_public),
                  frozen_at: null,
                  rsvp_sent_at: null,
                  bubble_nudged_at: null,
                  last_auto_sync_at: null,
                  progressive_pool_accrued: 0,
                  promo_fund_pool_key: fr.promo_fund_pool_key || null,
                  parent_series_id: fr.id,
                  settings: clonedSettings,
                  created_by: fr.created_by || null,
                })
                .select('*')
                .maybeSingle();
              if (createErr) throw createErr;

              if (created?.id && settings.hour_rollover?.enabled) {
                const sourceQuals = await getQuals();
                const rolloverRows = [];
                for (const q of sourceQuals) {
                  if (q.player_id && excludedSet.has(String(q.player_id))) continue;
                  const rolledHours = computeRolloverHours(
                    q.hours_logged,
                    fr.qualification_threshold,
                    settings.hour_rollover
                  );
                  if (rolledHours <= 0) continue;

                  const evalRes = evaluateQualification(created, {
                    hours_logged: rolledHours,
                    points_earned: 0,
                  });

                  rolloverRows.push({
                    freeroll_id: created.id,
                    player_id: q.player_id || null,
                    player_name: q.player_name || 'Club Player',
                    hours_logged: rolledHours,
                    points_earned: 0,
                    tier_label: evalRes.tierLabel || null,
                    starting_chips: evalRes.startingChips || 0,
                    bonus_chips: evalRes.bonusChips || 0,
                    is_qualified: evalRes.isQualified,
                    qualified_at: evalRes.isQualified ? nowIso : null,
                    notes: `Excess Hour Rollover From ${fr.name}`,
                    updated_at: nowIso,
                  });
                }

                if (rolloverRows.length > 0) {
                  const { error: rollErr } = await supabase
                    .from('commander_freeroll_qualifications')
                    .insert(rolloverRows);
                  if (rollErr) throw rollErr;
                }
              }

              rolledOver += 1;
            }
          }
        }
      } catch (itemErr) {
        console.warn('[cron/freeroll-automation] item error for freeroll', fr.id, itemErr?.message || itemErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        processed,
        frozen,
        rsvp_blasted: rsvpBlasted,
        bubble_nudged: bubbleNudged,
        rolled_over: rolledOver,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[cron/freeroll-automation] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
