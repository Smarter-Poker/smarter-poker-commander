/**
 * Recurring Home-Game & Charity Series Engine + Auto-Promote Waitlist API
 * GET  /api/commander/home-games/recurring?group_id=<uuid>
 * POST /api/commander/home-games/recurring
 *   - action = 'schedule_series'   : generates up to 12 idempotent recurring occurrences
 *   - action = 'cancel_and_promote': cancels confirmed RSVP, promotes earliest waitlisted player
 *                                    with a 15m claim window, and fires non-blocking WebPush
 *
 * Auth: USER (`guardUser` + host/owner verification)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { sendWebPushToPlayer } from '../../../src/lib/commander/webPushSender';
import {
  selectNextWaitlistPromotion,
  computeAttendanceReliability,
} from '../../../src/lib/commander/recurringSeries';
import { previewSeries } from '../../../src/lib/home-games/series';
import { venueTimeZone } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../src/lib/home-games/homeGamesDbError';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('home-games/recurring');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function isAuthorizedHost(supabase, groupId, userId) {
  const { data: group, error: grpErr } = await supabase
    .from('commander_home_groups')
    .select('id, owner_id, name, default_game_type, default_stakes, max_players, timezone, state')
    .eq('id', groupId)
    .maybeSingle();

  if (grpErr) return { error: grpErr, authorized: false, group: null };
  if (!group) return { error: null, authorized: false, group: null };
  if (String(group.owner_id) === String(userId)) {
    return { error: null, authorized: true, group };
  }

  const { data: member, error: memErr } = await supabase
    .from('commander_home_members')
    .select('id, role, can_host, status')
    .eq('group_id', groupId)
    .eq('user_id', userId)
    .maybeSingle();

  if (memErr) return { error: memErr, authorized: false, group };
  // CMD-H 2026-12-10: an APPROVED member only. "Anything but banned" let a
  // pending, declined or removed row that still carried an admin role or
  // can_host schedule series, cancel other players' RSVPs and read RSVP
  // history.
  const canManage =
    member &&
    member.status === 'approved' &&
    (member.can_host === true || ['owner', 'admin', 'host'].includes(String(member.role || '').toLowerCase()));

  return { error: null, authorized: Boolean(canManage), group };
}

// Auth: USER - requires authenticated host or group admin/owner
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const user = await guardUser(req, res);
    if (!user) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const groupId = String(req.query?.group_id || '').trim();
      if (!groupId || !UUID_RE.test(groupId)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Group ID Is Required' },
        });
      }

      const authCheck = await isAuthorizedHost(supabase, groupId, user.id);
      if (authCheck.error) {
        console.error('[home-games/recurring] Host auth lookup error:', authCheck.error.message || authCheck.error);
        timer.flush();
        if (respondToHomeGamesDbError(res, authCheck.error)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Group Host Access' },
        });
      }
      if (!authCheck.group) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Home Game Group Not Found' },
        });
      }
      if (!authCheck.authorized) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Hosts Or Group Admins May View Series Controls' },
        });
      }

      const { data: games, error: gamesErr } = await supabase
        .from('commander_home_games')
        .select('id, group_id, title, game_type, stakes, scheduled_date, start_time, max_players, status, rsvp_yes, waitlist_count, settings')
        .eq('group_id', groupId)
        .neq('status', 'cancelled')
        .order('scheduled_date', { ascending: true })
        .limit(24);

      if (gamesErr) {
        console.error('[home-games/recurring] Games list error:', gamesErr.message || gamesErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, gamesErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Recurring Series Schedule' },
        });
      }

      const gameIds = (games || []).map((g) => g.id);
      let rsvpHistory = [];
      if (gameIds.length > 0) {
        const { data: rsvpRows, error: rsvpErr } = await supabase
          .from('commander_home_rsvps')
          .select('id, game_id, user_id, response, is_confirmed, checked_in_at, flaked, responded_at')
          .in('game_id', gameIds)
          .limit(300);

        if (rsvpErr) {
          console.warn('[home-games/recurring] RSVP reliability lookup warning:', rsvpErr.message || rsvpErr);
        } else {
          rsvpHistory = rsvpRows || [];
        }
      }

      const attendanceReliability = computeAttendanceReliability(rsvpHistory);

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          group: authCheck.group,
          upcoming_games: games || [],
          attendance_reliability: attendanceReliability,
        },
      });
    }

    // POST actions
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();

    if (action === 'schedule_series') {
      const groupId = String(body.group_id || '').trim();
      if (!groupId || !UUID_RE.test(groupId)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Group ID Is Required' },
        });
      }

      const authCheck = await isAuthorizedHost(supabase, groupId, user.id);
      if (authCheck.error) {
        console.error('[home-games/recurring] Auth check error:', authCheck.error.message || authCheck.error);
        timer.flush();
        if (respondToHomeGamesDbError(res, authCheck.error)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Group Permissions' },
        });
      }
      if (!authCheck.group) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Home Game Group Not Found' },
        });
      }
      if (!authCheck.authorized) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Hosts Or Group Admins May Schedule Series' },
        });
      }

      let occurrences;
      try {
        occurrences = previewSeries(body, venueTimeZone(authCheck.group));
      } catch (valErr) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: valErr.message || 'Invalid Recurring Series Schedule' },
        });
      }

      const targetDates = occurrences.map((o) => o.scheduled_date);
      const { data: existingGames, error: existErr } = await supabase
        .from('commander_home_games')
        .select('id, scheduled_date, start_time, status')
        .eq('group_id', groupId)
        .in('scheduled_date', targetDates)
        .neq('status', 'cancelled');

      if (existErr) {
        console.error('[home-games/recurring] Existing date check error:', existErr.message || existErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, existErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Check Existing Series Dates' },
        });
      }

      const existingDates = new Set((existingGames || []).map((g) => String(g.scheduled_date)));
      const toCreate = occurrences.filter((o) => !existingDates.has(o.scheduled_date));

      const gameType = String(body.game_type || authCheck.group.default_game_type || 'nlhe').toLowerCase();
      const stakes = String(body.stakes ?? authCheck.group.default_stakes ?? '').trim().slice(0, 60) || null;
      const maxPlayers = Math.max(2, Math.min(200, Number(body.max_players || authCheck.group.max_players) || 9));
      const baseTitle = String(body.title || `${authCheck.group.name || 'Home Game'} Series`).trim().slice(0, 120);

      let createdRows = [];
      if (toCreate.length > 0) {
        const rowsToInsert = toCreate.map((occ) => ({
          group_id: groupId,
          host_id: user.id,
          title: baseTitle,
          game_type: gameType,
          stakes,
          scheduled_date: occ.scheduled_date,
          start_time: occ.start_time,
          max_players: maxPlayers,
          timezone: venueTimeZone(authCheck.group),
          status: 'scheduled',
          settings: {
            recurring_series: true,
            cadence: occ.cadence,
            series_key: occ.series_key,
          },
        }));

        const { data: inserted, error: insErr } = await supabase
          .from('commander_home_games')
          .insert(rowsToInsert)
          .select('id, group_id, title, game_type, stakes, scheduled_date, start_time, max_players, status');

        if (insErr?.code === '23505') {
          timer.flush();
          return res.status(409).json({success:false,error:{code:'DATE_CONFLICT',message:'Schedule Changed. Review The Dates Again.'}});
        }
        if (insErr) {
          console.error('[home-games/recurring] Series insert error:', insErr.message || insErr);
          timer.flush();
          if (respondToHomeGamesDbError(res, insErr)) return;
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Schedule Recurring Series' },
          });
        }
        createdRows = inserted || [];
      }

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          created_count: createdRows.length,
          skipped_existing_count: occurrences.length - toCreate.length,
          skipped_dates: targetDates.filter(date => existingDates.has(date)),
          created: createdRows,
          occurrences,
        },
        message: `Scheduled ${createdRows.length} Recurring Game${createdRows.length === 1 ? '' : 's'}`,
      });
    }

    if (action === 'cancel_and_promote') {
      const gameId = String(body.game_id || '').trim();
      const rsvpId = String(body.rsvp_id || '').trim();

      if (!gameId || !UUID_RE.test(gameId) || !rsvpId || !UUID_RE.test(rsvpId)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Game ID And RSVP ID Are Required' },
        });
      }

      const { data: game, error: gameErr } = await supabase
        .from('commander_home_games')
        .select('id, group_id, host_id, title, scheduled_date, start_time, max_players, address_visible_to, settings')
        .eq('id', gameId)
        .maybeSingle();

      if (gameErr) {
        console.error('[home-games/recurring] Game lookup error:', gameErr.message || gameErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, gameErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Home Game' },
        });
      }
      if (!game) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Home Game Not Found' },
        });
      }

      const { data: targetRsvp, error: rsvpErr } = await supabase
        .from('commander_home_rsvps')
        .select('id, game_id, user_id, response, is_confirmed')
        .eq('id', rsvpId)
        .eq('game_id', gameId)
        .maybeSingle();

      if (rsvpErr) {
        console.error('[home-games/recurring] RSVP lookup error:', rsvpErr.message || rsvpErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, rsvpErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load RSVP Record' },
        });
      }
      if (!targetRsvp) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'RSVP Not Found For This Game' },
        });
      }

      // Authorize: either the player cancelling their own RSVP OR the game host/group admin
      const isSelf = String(targetRsvp.user_id) === String(user.id);
      let isHost = String(game.host_id) === String(user.id);
      if (!isSelf && !isHost && game.group_id) {
        const authCheck = await isAuthorizedHost(supabase, game.group_id, user.id);
        if (authCheck.error) {
          console.error('[home-games/recurring] Host check error:', authCheck.error.message || authCheck.error);
          timer.flush();
          if (respondToHomeGamesDbError(res, authCheck.error)) return;
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Host Access' },
          });
        }
        isHost = authCheck.authorized;
      }

      if (!isSelf && !isHost) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized To Cancel This RSVP' },
        });
      }

      const nowIso = new Date().toISOString();
      const { error: cancelErr } = await supabase
        .from('commander_home_rsvps')
        .update({
          response: 'no',
          is_confirmed: false,
          updated_at: nowIso,
        })
        .eq('id', rsvpId)
        .eq('game_id', gameId);

      if (cancelErr) {
        console.error('[home-games/recurring] Cancel RSVP error:', cancelErr.message || cancelErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, cancelErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel RSVP' },
        });
      }

      // Load remaining RSVPs to select earliest waitlisted player
      const { data: allRsvps, error: listErr } = await supabase
        .from('commander_home_rsvps')
        .select('id, game_id, user_id, response, is_confirmed, responded_at, updated_at')
        .eq('game_id', gameId)
        .neq('id', rsvpId)
        .limit(200);

      if (listErr) {
        console.error('[home-games/recurring] Waitlist lookup error:', listErr.message || listErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, listErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Evaluate Game Waitlist' },
        });
      }

      // H-34: Only trigger waitlist auto-promotion when the cancelled RSVP ACTUALLY vacated a
      // confirmed seat (previousRsvp.response === 'yes' && previousRsvp.is_confirmed === true)
      // AND current confirmed seats < max_players. When address_visible_to === 'approved' (default)
      // or host-approval mode is active, promote to pending host confirmation (is_confirmed: false).
      const vacatedConfirmedSeat =
        targetRsvp.response === 'yes' && targetRsvp.is_confirmed === true;
      const maxPlayers = Math.max(2, Number(game.max_players) || 9);
      const currentConfirmedSeats = (allRsvps || []).filter(
        (r) => r && r.response === 'yes' && r.is_confirmed === true
      ).length;

      let groupRequiresApproval = false;
      if (game.group_id) {
        const { data: grpRow, error: grpRowErr } = await supabase
          .from('commander_home_groups')
          .select('requires_approval')
          .eq('id', game.group_id)
          .maybeSingle();
        if (grpRowErr) {
          console.warn('[home-games/recurring] Group approval check warning:', grpRowErr.message || grpRowErr);
        }
        if (grpRow?.requires_approval === true) groupRequiresApproval = true;
      }

      const effectiveVisibility = String(game.address_visible_to || '').trim().toLowerCase() || 'approved';
      const requiresHostApproval =
        effectiveVisibility === 'approved' ||
        game.settings?.require_host_approval === true ||
        groupRequiresApproval;

      const basePromotion = selectNextWaitlistPromotion(allRsvps || []);
      const shouldPromote = Boolean(
        vacatedConfirmedSeat && currentConfirmedSeats < maxPlayers && basePromotion.promoted
      );
      const promotion = shouldPromote
        ? basePromotion
        : {
            promoted: null,
            claim_expires_at: null,
            claim_window_minutes: basePromotion.claim_window_minutes,
            remaining_waitlist_count: (allRsvps || []).filter((r) => r?.response === 'waitlist').length,
          };
      let pushResult = { sent: 0, skipped: 'no_promotion' };

      if (promotion.promoted) {
        const nextConfirmed = !requiresHostApproval;
        const promoMsg = requiresHostApproval
          ? `[Auto-Promoted Pending Host Approval | Claim By ${promotion.claim_expires_at}]`
          : `[Auto-Promoted | Claim By ${promotion.claim_expires_at}]`;
        const { error: promoErr } = await supabase
          .from('commander_home_rsvps')
          .update({
            response: 'yes',
            is_confirmed: nextConfirmed,
            message: promoMsg,
            updated_at: nowIso,
          })
          .eq('id', promotion.promoted.id)
          .eq('game_id', gameId);

        if (promoErr) {
          console.error('[home-games/recurring] Promote RSVP error:', promoErr.message || promoErr);
          timer.flush();
          if (respondToHomeGamesDbError(res, promoErr)) return;
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Promote Waitlisted Player' },
          });
        }

        promotion.promoted = {
          ...promotion.promoted,
          response: 'yes',
          is_confirmed: nextConfirmed,
          pending_host_approval: requiresHostApproval,
        };

        // Non-blocking WebPush notification to promoted player
        pushResult = await sendWebPushToPlayer(supabase, {
          playerId: promotion.promoted.user_id,
          payload: {
            title: `Seat Opened: ${game.title || 'Home Game'}`,
            body: requiresHostApproval
              ? 'A Seat Opened! Your Waitlist Spot Was Promoted Pending Host Confirmation.'
              : `You Were Promoted From The Waitlist! Claim Your Seat Within ${promotion.claim_window_minutes} Minutes.`,
            tag: `home-game-promote-${game.id}`,
            data: {
              type: 'home_game_waitlist_promoted',
              game_id: game.id,
              claim_expires_at: promotion.claim_expires_at,
              pending_host_approval: requiresHostApproval,
            },
          },
        });
      }

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          cancelled_rsvp_id: rsvpId,
          promoted_rsvp: promotion.promoted,
          claim_expires_at: promotion.claim_expires_at,
          claim_window_minutes: promotion.claim_window_minutes,
          remaining_waitlist_count: promotion.remaining_waitlist_count,
          web_push: pushResult,
        },
        message: promotion.promoted
          ? 'RSVP Cancelled And Next Waitlisted Player Promoted'
          : 'RSVP Cancelled With No Waitlisted Players Pending',
      });
    }

    timer.flush();
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Schedule Series Or Cancel And Promote' },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[home-games/recurring] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    if (respondToHomeGamesDbError(res, err)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
