/**
 * Freeroll Lifecycle Automation Cron API
 * GET / POST /api/cron/freeroll-automation
 *
 * Scheduled hourly Vercel cron handling per-freeroll opt-in automations:
 *   1. Hourly/Nightly Real Qualification Auto-Sync (`runFreerollQualificationSync`, 55m throttle)
 *   2. Auto-Freeze at Cutoff (immutable snapshot + status -> 'closed')
 *   3. Auto 24-Hr RSVP Blast (fail-closed self-exclusion + dual Confirm/Decline signed 1-tap RSVP links + Web Push/SMS/Email)
 *   4. Auto 48-Hr Bubble Nudges (fail-closed self-exclusion + players within 15% of threshold)
 *   5. Recurring Auto-Rollover (`spawnNextRecurringFreeroll` with cadence shift & progressive carryover)
 */
// Auth: CRON_SECRET - Vercel scheduled hourly automation
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { getExcludedPlayerIdsForVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { QUALIFICATION_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';
import { normalizeFreerollSettings } from '../../../src/lib/commander/freerollTemplates';
import {
  createSignedRsvpToken,
  buildRsvpDeepLink,
  createDualSignedRsvpLinks,
  deliverFreerollNotifications,
} from '../../../src/lib/commander/freerollDelivery';
import {
  runFreerollQualificationSync,
  spawnNextRecurringFreeroll,
} from '../../../src/lib/commander/freerollSyncEngine';

const AUTO_SYNC_THROTTLE_MS = 55 * 60 * 1000; // 55 minutes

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
        .in('status', ['upcoming', 'qualifying', 'closed', 'running', 'completed'])
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const list = page || [];
      freerolls.push(...list);
      if (list.length < pageSize) break;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const forceSync = String(req.query?.force_sync || '') === '1';

    let processed = 0;
    let autoSynced = 0;
    let frozen = 0;
    let rsvpBlasted = 0;
    let bubbleNudged = 0;
    let rolledOver = 0;
    let expiredAlternateCalls = 0;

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
      const hasRolloverAuto =
        fr.status === 'completed' &&
        Boolean(settings.recurring?.auto_rollover || fr.recurrence_rule?.auto_rollover);
      const altState =
        fr.alternate_call_state &&
        typeof fr.alternate_call_state === 'object' &&
        !Array.isArray(fr.alternate_call_state)
          ? fr.alternate_call_state
          : null;
      const altExpMs = altState?.expires_at ? Date.parse(String(altState.expires_at)) : NaN;
      const hasExpiredAlternateCall =
        fr.status !== 'completed' &&
        Boolean(altState?.active === true && Number.isFinite(altExpMs) && altExpMs <= nowMs);

      if (!hasActiveAuto && !hasRolloverAuto && !hasExpiredAlternateCall) continue;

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

        // (d) Nightly / Hourly Real Qualification Auto-Sync (runs before freeze/blasts while active & unfrozen)
        if (
          (fr.status === 'upcoming' || fr.status === 'qualifying') &&
          !fr.frozen_at &&
          auto.auto_sync_nightly
        ) {
          const lastSyncMs = fr.last_auto_sync_at ? new Date(fr.last_auto_sync_at).getTime() : NaN;
          const shouldSync =
            forceSync ||
            !fr.last_auto_sync_at ||
            !Number.isFinite(lastSyncMs) ||
            nowMs - lastSyncMs >= AUTO_SYNC_THROTTLE_MS;

          if (shouldSync) {
            const syncSummary = await runFreerollQualificationSync(supabase, fr, { asOfIso: nowIso });
            cachedQuals = null;
            const syncPatch = {
              last_auto_sync_at: nowIso,
              updated_at: nowIso,
              ...(settings.progressive_pool?.enabled
                ? { progressive_pool_accrued: syncSummary.progressive_pool_accrued }
                : {}),
            };
            const { error: syncUpdErr } = await supabase
              .from('commander_freerolls')
              .update(syncPatch)
              .eq('id', fr.id)
              .eq('venue_id', fr.venue_id);
            if (syncUpdErr) throw syncUpdErr;

            fr.last_auto_sync_at = nowIso;
            fr.last_full_sync_at = syncSummary.last_full_sync_at || nowIso;
            if (settings.progressive_pool?.enabled) {
              fr.progressive_pool_accrued = syncSummary.progressive_pool_accrued;
            }
            autoSynced += 1;
          }
        }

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

        // (b) Auto 24-Hr RSVP Blast (Dual Confirm/Decline Signed Single-Use Links + Multi-Channel)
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

                const links = createDualSignedRsvpLinks({
                  freerollId: fr.id,
                  qualificationId: q.id,
                  playerId: q.player_id,
                  venueId: fr.venue_id,
                  scheduledDate: fr.scheduled_date || null,
                });

                notifications.push({
                  venue_id: fr.venue_id,
                  player_id: q.player_id,
                  notification_type: 'promotion',
                  channel: 'in_app',
                  title: `RSVP Required: ${fr.name}`,
                  message: `You Have Qualified For ${fr.name}! Confirm Your Seat: ${links.confirmUrl} | Can't Make It: ${links.declineUrl}`,
                  status: 'sent',
                  sent_at: nowIso,
                  metadata: {
                    kind: 'freeroll_rsvp',
                    requested_type: 'freeroll_rsvp',
                    freeroll_id: fr.id,
                    qualification_id: q.id,
                    freeroll_name: fr.name,
                    action_url: links.confirmUrl,
                    confirm_url: links.confirmUrl,
                    decline_url: links.declineUrl,
                    expires_at_ms: links.expiresAtMs,
                    auto_dispatched: true,
                  },
                });
              }

              if (notifications.length > 0) {
                await deliverFreerollNotifications(supabase, notifications, {
                  pushTag: 'freeroll-rsvp',
                  smsEnabled: settings.messaging?.sms_enabled !== false,
                  emailEnabled: Boolean(settings.messaging?.email_enabled),
                });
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

        // (e) Recurring Auto-Rollover for Completed Events
        if (hasRolloverAuto) {
          const rollResult = await spawnNextRecurringFreeroll(supabase, fr, { nowIso });
          if (rollResult?.spawned) {
            rolledOver += 1;
          }
        }

        // (f) Auto-Expire Stale Alternate Call-Ups & Advance Next Waiting Alternate
        if (hasExpiredAlternateCall) {
          const skippedIds = Array.isArray(altState.skipped_ids)
            ? [...altState.skipped_ids.map((id) => String(id))]
            : [];
          if (altState.qualification_id && !skippedIds.includes(String(altState.qualification_id))) {
            skippedIds.push(String(altState.qualification_id));
          }
          const skippedSet = new Set(skippedIds);
          const countdownMinutes = Math.max(
            1,
            Math.min(60, Number(settings.alternate_callup?.claim_countdown_minutes ?? 5) || 5)
          );

          let nextAlt = null;
          const autoAdvance = settings.alternate_callup?.auto_advance_on_expire !== false;
          if (autoAdvance) {
            let excludedSet = null;
            try {
              excludedSet = await getExcludedSetFailClosed();
            } catch (exErr) {
              console.warn(
                '[cron/freeroll-automation] Alternate advance self-exclusion unavailable for venue',
                fr.venue_id,
                exErr?.message || exErr
              );
            }

            if (excludedSet) {
              const { data: altRows, error: altErr } = await supabase
                .from('commander_freeroll_qualifications')
                .select('id, freeroll_id, player_id, player_name, rsvp_status, seat_priority, points_earned, hours_logged')
                .eq('freeroll_id', fr.id)
                .eq('is_alternate', true)
                .order('seat_priority', { ascending: true, nullsFirst: false })
                .order('points_earned', { ascending: false, nullsFirst: false })
                .order('hours_logged', { ascending: false, nullsFirst: false })
                .limit(100);
              if (altErr) throw altErr;

              nextAlt =
                (altRows || []).find(
                  (a) =>
                    a &&
                    !skippedSet.has(String(a.id)) &&
                    !['declined', 'no_show'].includes(String(a.rsvp_status || '').toLowerCase()) &&
                    !(a.player_id && excludedSet.has(String(a.player_id)))
                ) || null;
            }
          }

          const nextState = nextAlt
            ? {
                active: true,
                qualification_id: nextAlt.id,
                player_id: nextAlt.player_id || null,
                player_name: nextAlt.player_name || 'Alternate',
                called_at: nowIso,
                expires_at: new Date(nowMs + countdownMinutes * 60000).toISOString(),
                claim_countdown_minutes: countdownMinutes,
                skipped_ids: skippedIds,
                expired_previous_at: nowIso,
              }
            : {
                active: false,
                qualification_id: null,
                player_id: null,
                player_name: null,
                called_at: null,
                expires_at: null,
                claim_countdown_minutes: countdownMinutes,
                skipped_ids: skippedIds,
                expired_at: nowIso,
                updated_at: nowIso,
              };

          const { error: altUpdErr } = await supabase
            .from('commander_freerolls')
            .update({ alternate_call_state: nextState, updated_at: nowIso })
            .eq('id', fr.id)
            .eq('venue_id', fr.venue_id);
          if (altUpdErr) throw altUpdErr;

          if (nextAlt && nextAlt.player_id) {
            const rsvpToken = createSignedRsvpToken({
              freerollId: fr.id,
              qualificationId: nextAlt.id,
              playerId: nextAlt.player_id,
              venueId: fr.venue_id,
              status: 'confirmed',
            });
            const actionUrl = buildRsvpDeepLink(rsvpToken);
            await deliverFreerollNotifications(
              supabase,
              [
                {
                  venue_id: fr.venue_id,
                  player_id: nextAlt.player_id,
                  notification_type: 'promotion',
                  channel: 'in_app',
                  title: `Alternate Seat Open: ${fr.name}`,
                  message: `You Are On The Clock For ${fr.name}! Report To The Podium Within ${countdownMinutes} Minutes To Claim Your Seat.`,
                  status: 'sent',
                  sent_at: nowIso,
                  metadata: {
                    kind: 'freeroll_alternate_callup',
                    requested_type: 'freeroll_alternate_callup',
                    freeroll_id: fr.id,
                    qualification_id: nextAlt.id,
                    expires_at: nextState.expires_at,
                    action_url: actionUrl,
                    auto_dispatched: true,
                  },
                },
              ],
              {
                pushTag: 'freeroll-alternate-callup',
                smsEnabled: Boolean(settings.alternate_callup?.auto_page_sms_push),
              }
            );
          }

          fr.alternate_call_state = nextState;
          expiredAlternateCalls += 1;
        }
      } catch (itemErr) {
        console.warn('[cron/freeroll-automation] item error for freeroll', fr.id, itemErr?.message || itemErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        processed,
        auto_synced: autoSynced,
        autoSynced,
        frozen,
        rsvp_blasted: rsvpBlasted,
        bubble_nudged: bubbleNudged,
        rolled_over: rolledOver,
        expired_alternate_calls: expiredAlternateCalls,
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
