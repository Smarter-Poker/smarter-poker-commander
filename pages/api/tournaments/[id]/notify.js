/**
 * Tournament Notification API
 * POST /api/commander/tournaments/[id]/notify
 * 
 * Staff-triggered push notification sender for tournament events.
 * Supports: tournament_starting, seat_assignment, level_up, break, final_table, custom
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import {
    sendPushNotification,
    isOneSignalConfigured
} from '../../../../src/lib/commander/pushNotifications';
import { sendWebPushToVenue } from '../../../../src/lib/commander/webPushSender';
import { parseBlindStructure } from '../../../../src/lib/parseBlindStructure';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { LIVE_ENTRY_STATUSES } from '../../../../src/lib/commander/tournamentEntryStatus';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { denyNonDirector } from '../../../../src/lib/commander/tournamentRoles';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/notify');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const NOTIFICATION_TYPES = [
    'tournament_starting',
    'seat_assignment',
    'level_up',
    'break',
    'break_ending',
    'late_reg_closing',
    'dinner_break',
    'dinner_break_ending',
    'bag_and_tag',
    'day2_seat_draw',
    'final_table',
    'elimination',
    'itm',
    'winner',
    'custom'
];

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
// NOT role-gated. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (!applyRateLimit(req, res, LIMITS.write)) return;
      }

    // guardStaff, not guardWriteStaff. This route only accepts POST (it 405s
    // everything else immediately below), so the GET pass-through in
    // guardWriteStaff buys nothing here - it just means _g is the BOOLEAN true
    // on a path that can still be reached if the method check is ever moved or
    // reordered. Two routes already read _g.id to attribute money
    // (rebuy/addon p_processed_by), which would silently become undefined.
    // guardStaff always returns the staff row or ends the request.
      const _g = await guardStaff(req, res); if (!_g) return;
      // 2026-12-10 (lane CMD-C): directing an event is for the Tournament Director roles the screens allow
      // (owner, manager, dual rate, floor). This route answered any staff session.
      if (denyNonDirector(res, _g)) return;

      if (req.method !== 'POST') {
          res.setHeader('Allow', ['POST']);
          return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
      }

      const { id: tournamentId } = req.query;
      const { type, player_id, message: rawCustomMessage, table_number, seat_number } = req.body || {};
      // Pushed to every entrant in the room's name: text only, and short.
      const customMessage = typeof rawCustomMessage === 'string' ? rawCustomMessage.trim().slice(0, 300) : '';

      if (!type || !NOTIFICATION_TYPES.includes(type)) {
          return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: `Invalid Type. Must Be One Of: ${NOTIFICATION_TYPES.join(', ')}` }
          });
      }

      try {
          // Get tournament details
          const { data: tournament, error: tErr } = await getSupabase()
              .from('commander_tournaments')
              .select('*, poker_venues:venue_id (name)')
              .eq('id', tournamentId)
              .maybeSingle();

          if (tErr || !tournament) {
              return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
          }
          
          // Venue scope: a valid session for one room must never reach
          // another room's tournament. See src/lib/commander/venueScope.js.
          if (denyCrossVenue(res, _g, tournament)) return;

          const venueName = tournament.poker_venues?.name || 'Venue';
          const tournamentName = tournament.name || 'Tournament';

          let targetUserIds = [];
          let sentCount = 0;
          // Resolved from the entry row below, so the seat_assignment message
          // can be built from where the player is ACTUALLY sitting.
          let targetEntry = null;

          if (player_id) {
              // Single player notification.
              // 2026-08-20 audit fix: player_id was taken from the body and
              // pushed to verbatim, with no check that the player is even in
              // this tournament. Staff-only route, so this is not an escalation
              // path, but one mistyped id sent "Your Seat Is Ready: Table 4,
              // Seat 7" to an unrelated player with no trace of why.
              // 'cancelled' entries are excluded: that registration was
              // reversed and refunded, so the player is not in the field.
              const { data: entryRows, error: pErr } = await getSupabase()
                  .from('commander_tournament_entries')
                  // table/seat are read so the seat_assignment message can be
                  // built from the player's ACTUAL chair rather than whatever
                  // the request body claimed. See below.
                  .select('id, status, table_number, seat_number')
                  .eq('tournament_id', tournamentId)
                  .eq('player_id', player_id)
                  .neq('status', 'cancelled')
                  .limit(1);

              // 22P02 is Postgres invalid_text_representation: player_id is a
              // uuid column, so a malformed id is a caller typo, not an outage.
              // Fall through to the same clear 404 rather than a bare 500.
              if (pErr && pErr.code !== '22P02') {
                  console.error('[notify.js] participant check failed', {
                      tournamentId, code: pErr.code, message: pErr.message, details: pErr.details,
                  });
                  return res.status(500).json({
                      success: false,
                      error: { code: 'DB_ERROR', message: 'Failed To Verify The Target Player' }
                  });
              }

              if (pErr || !entryRows || entryRows.length === 0) {
                  return res.status(404).json({
                      success: false,
                      error: {
                          code: 'PLAYER_NOT_IN_TOURNAMENT',
                          message: 'That Player Has No Active Entry In This Tournament. Check The Player Before Sending.'
                      }
                  });
              }

              targetEntry = entryRows[0] || null;
              targetUserIds = [player_id];
          } else {
              // Mass notification to all active/registered players.
              // 2026-08-20 audit fix: .limit(100) silently truncated the target
              // list, so in any field over 100 entries most players were never
              // told the tournament was starting and the response still said
              // the broadcast succeeded.
              let entries;
              try {
                  ({ rows: entries } = await readAllPages(
                      () => getSupabase()
                          .from('commander_tournament_entries')
                          .select('id, player_id')
                          .eq('tournament_id', tournamentId)
                          // Everyone still in the event, including 'bagged'. A bagged
                          // player is between days, not out: the resume-time
                          // announcement is aimed squarely at them.
                          .in('status', LIVE_ENTRY_STATUSES),
                      { maxRows: 50000 }
                  ));
              } catch (eErr) {
                  console.error('[notify.js] entries read failed', {
                      tournamentId, code: eErr.code, message: eErr.message, details: eErr.details,
                  });
                  return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Read Tournament Entries' } });
              }

              // De-duplicate: a re-entry player has more than one row and would
              // otherwise get the same push twice.
              targetUserIds = [...new Set((entries || [])
                  .map(e => e.player_id)
                  .filter(Boolean))];
          }

          if (targetUserIds.length === 0) {
              return res.status(200).json({
                  success: true,
                  data: { sent: 0, message: 'No Players To Notify' }
              });
          }

          // Build notification content, now that the target entry is known.
          //
          // table_number/seat_number used to come straight from the request
          // body and were rendered verbatim into "Your Seat Is Ready: Table 4,
          // Seat 7". The participant check above proves the player is IN the
          // event but says nothing about where they are sitting, so one
          // mistyped table sent a named player to somebody else's chair - and
          // the entry row had the answer the whole time. The body values
          // remain as a fallback for an entry with no seat assigned yet.
          const notification = buildNotification(type, {
              tournamentName,
              venueName,
              tournamentId,
              customMessage,
              table_number: targetEntry?.table_number ?? table_number,
              seat_number: targetEntry?.seat_number ?? seat_number,
              tournament
          });

          // Send push notification via OneSignal
          if (isOneSignalConfigured()) {
              try {
                  await sendPushNotification({
                      externalUserIds: targetUserIds,
                      title: notification.title,
                      message: notification.body,
                      url: `/hub/commander/tournament/${tournamentId}/my-status`,
                      data: {
                          type: 'tournament_notification',
                          tournament_id: tournamentId,
                          notification_type: type
                      }
                  });
                  sentCount = targetUserIds.length;
              } catch (pushErr) {
                  console.warn('[notify.js] Push notification error:', pushErr.message);
              }
          }

          // Native WebPush delivery (non-blocking)
          let webPushSent = 0;
          try {
              const wpRes = await sendWebPushToVenue(getSupabase(), {
                  venueId: tournament.venue_id,
                  playerIds: targetUserIds,
                  payload: {
                      title: notification.title,
                      body: notification.body,
                      tag: `tournament-${tournamentId}-${type}`,
                      data: {
                          url: `/hub/commander/tournament/${tournamentId}/my-status`,
                          type: 'tournament_notification',
                          tournament_id: tournamentId,
                          notification_type: type
                      }
                  }
              });
              webPushSent = wpRes?.sent || 0;
              if (sentCount === 0 && webPushSent > 0) {
                  sentCount = webPushSent;
              }
          } catch (wpErr) {
              console.warn('[notify.js] WebPush error:', wpErr?.message || wpErr);
          }

          // Also insert in-app notifications for each player
          const notificationRows = targetUserIds.map(uid => ({
              player_id: uid,
              venue_id: tournament.venue_id,
              // Every non-custom announcement was stored as
              // 'tournament_starting' - so a break, a level change, a final
              // table and a winner all wrote a row claiming the tournament had
              // started, and anything filtering or counting by
              // notification_type saw one tournament start per announcement.
              // The real type only survived in metadata.sub_type. The push
              // payload at line 188 already carried the correct value.
              notification_type: type,
              title: notification.title,
              message: notification.body,
              channel: 'push',
              status: 'sent',
              metadata: {
                  tournament_id: tournamentId,
                  tournament_name: tournamentName,
                  sub_type: type
              }
          }));

          const { error: insertErr } = await getSupabase()
              .from('commander_notifications')
              .insert(notificationRows);

          // The empty `if (insertErr) {}` swallowed every in-app write failure,
          // so the TD saw "notified" while nothing had been recorded.
          if (insertErr) {
              console.error('[notify.js] commander_notifications insert failed', {
                  tournamentId, rows: notificationRows.length,
                  code: insertErr.code, message: insertErr.message, details: insertErr.details,
              });
          }

          return res.status(200).json({
              success: true,
              data: {
                  sent: sentCount,
                  web_push_sent: webPushSent,
                  in_app: insertErr ? 0 : targetUserIds.length,
                  in_app_error: insertErr ? insertErr.message : undefined,
                  type,
                  message: notification.body
              }
          });
      } catch (error) {
          console.warn('[notify.js] Error:', error);
          return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

function buildNotification(type, ctx) {
    const { tournamentName, venueName, customMessage, table_number, seat_number, tournament } = ctx;

    switch (type) {
        case 'tournament_starting':
            return {
                title: `${tournamentName} Starting Now`,
                body: `${tournamentName} At ${venueName} Is Starting! Please Take Your Seat.`
            };

        case 'seat_assignment':
            return {
                title: 'Seat Assignment',
                body: table_number
                    ? `Your Seat Is Ready: Table ${table_number}${seat_number ? `, Seat ${seat_number}` : ''}, ${tournamentName}`
                    : `Your Seat Is Ready For ${tournamentName}. Check The Floor For Your Assignment.`
            };

        case 'level_up': {
            const blinds = parseBlindStructure(tournament?.blind_structure);
            const level = tournament?.current_level || 0;
            const current = blinds?.[level];
            // Break rows share the array with playing levels, so the index is
            // not the level number. Count non-break rows up to the current index.
            let displayLevel = 0;
            for (let i = 0; i <= level && i < (blinds?.length || 0); i++) {
                if (!blinds[i]?.is_break) displayLevel++;
            }
            if (displayLevel === 0) displayLevel = level + 1;
            return {
                title: `Level ${displayLevel}, ${tournamentName}`,
                body: current
                    ? `Blinds Now ${current.small_blind?.toLocaleString()}/${current.big_blind?.toLocaleString()}${current.ante ? ` Ante ${current.ante.toLocaleString()}` : ''}`
                    : `Level ${displayLevel} Has Started.`
            };
        }

        case 'break':
            return {
                title: 'Break Time',
                body: `${tournamentName} Is On Break. Play Resumes Shortly.`
            };

        case 'break_ending':
            return {
                title: 'Break Ending',
                body: `Break Is Ending Soon. Please Return To Your Seat For ${tournamentName}.`
            };

        case 'late_reg_closing':
            return {
                title: 'Late Registration Closing Soon',
                body: customMessage || `Late Registration And Re-Entry For ${tournamentName} Close In 15 Minutes.`
            };

        case 'dinner_break':
            return {
                title: 'Dinner Break',
                body: customMessage || `${tournamentName} Is Now On Dinner Break. Check The Clock For Resume Time.`
            };

        case 'dinner_break_ending':
            return {
                title: 'Dinner Break Ending Soon',
                body: customMessage || `Dinner Break Ends In 10 Minutes. Please Return To Your Seat For ${tournamentName}.`
            };

        case 'bag_and_tag':
            return {
                title: 'Bag & Tag Concluded',
                body: customMessage || `${tournamentName}${tournament?.flight_label ? ` (${tournament.flight_label})` : ''} Has Concluded Play. Check Your Chip Bag And Day 2 Resume Time.`
            };

        case 'day2_seat_draw':
            return {
                title: 'Day 2 Seat Draw Posted',
                body: customMessage || (table_number
                    ? `Your Day 2 Seat For ${tournamentName}: Table ${table_number}${seat_number ? `, Seat ${seat_number}` : ''}.`
                    : `Day 2 Seat Assignments Are Now Posted For ${tournamentName}.`)
            };

        case 'final_table':
            return {
                title: 'Final Table!',
                body: `${tournamentName} Has Reached The Final Table! Good Luck!`
            };

        case 'elimination':
            return {
                title: 'Tournament Result',
                body: customMessage || `Thank You For Playing ${tournamentName}!`
            };

        case 'itm':
            return {
                title: 'In The Money!',
                body: customMessage || `Congratulations! You Cashed In ${tournamentName}!`
            };

        case 'winner':
            return {
                title: 'Tournament Winner!',
                body: customMessage || `Congratulations! You Won ${tournamentName}!`
            };

        case 'custom':
            return {
                title: tournamentName,
                body: customMessage || 'You Have A New Tournament Notification.'
            };

        default:
            return {
                title: tournamentName,
                body: 'Tournament Notification'
            };
    }
}
