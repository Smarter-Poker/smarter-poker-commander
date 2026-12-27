/**
 * Home Game Host RSVP Approval & Exact-Address Privacy Shield API
 * POST /api/commander/home-games/approve-rsvp
 *
 * Host-authenticated handler to approve or decline a player's home-game RSVP
 * (`commander_home_rsvps.is_confirmed` + `response`), enforcing the exact-address
 * privacy shield. Guests contact the host for arrival details.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { respondToHomeGamesDbError } from '../../../src/lib/home-games/homeGamesDbError';
import { generalHomeGameArea } from '../../../src/lib/commander/homeGameLocation';
import { noteHomeGameAddressViews } from '../../../src/lib/commander/homeGameAddressViews';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

import { atRsvpRevision, homeAdmissionClosed } from '../../../src/lib/home-games/rsvpBoundary';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('home-games/approve-rsvp');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure Home-Game Exact-Address Privacy Shield.
 * No attendance state grants access to private arrival details.
 */
export function applyHomeGameAddressShield(game, rsvp, { isHost = false } = {}) {
  if (!game || typeof game !== 'object') return null;
  const addressUnlocked = Boolean(isHost);
  const area = generalHomeGameArea(game.approximate_lat, game.approximate_lng);

  return {
    id: game.id,
    title: game.title || 'Home Game',
    scheduled_date: game.scheduled_date || null,
    start_time: game.start_time || null,
    neighborhood: game.neighborhood || null,
    approximate_lat: addressUnlocked ? (game.approximate_lat ?? null) : area.lat,
    approximate_lng: addressUnlocked ? (game.approximate_lng ?? null) : area.lng,
    address_unlocked: addressUnlocked,
    address: addressUnlocked ? (game.address || null) : null,
    location_notes: addressUnlocked ? (game.location_notes || null) : null,
    notes_for_attendees: addressUnlocked ? (game.notes_for_attendees || null) : null,
  };
}

// Auth: USER - requires authenticated host or group admin/owner
/** True when approving `rsvp` would put the game past `maxPlayers` seats. Pure. */
export function approvalExceedsCap(otherYesRows, rsvp, maxPlayers) {
  const cap = Number(maxPlayers);
  if (!Number.isFinite(cap)) return false;
  const seats = (r) => 1 + Math.max(0, Number(r?.bringing_guests) || 0);
  const taken = (otherYesRows || []).reduce((sum, r) => sum + seats(r), 0);
  return taken + seats(rsvp) > cap;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const user = await guardUser(req, res);
    if (!user) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rsvpId = String(body.rsvp_id || '').trim();
    const action = String(body.action || '').trim().toLowerCase();

    if (!rsvpId || !UUID_RE.test(rsvpId)) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid RSVP ID Is Required' },
      });
    }

    if (action !== 'approve' && action !== 'decline') {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Approve Or Decline' },
      });
    }

    const supabase = getSupabase();

    const { data: rsvp, error: rsvpErr } = await supabase
      .from('commander_home_rsvps')
      .select('id, game_id, user_id, response, is_confirmed, message, seat_number, bringing_guests, updated_at')
      .eq('id', rsvpId)
      .maybeSingle();

    if (rsvpErr) {
      console.error('[home-games/approve-rsvp] RSVP lookup error:', rsvpErr.message || rsvpErr);
      timer.flush();
      if (respondToHomeGamesDbError(res, rsvpErr)) return;
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load RSVP Record' },
      });
    }

    if (!rsvp) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'RSVP Record Not Found' },
      });
    }

    const { data: game, error: gameErr } = await supabase
      .from('commander_home_games')
      .select('id, group_id, host_id, title, scheduled_date, start_time, address, address_visible_to, location_notes, notes_for_attendees, neighborhood, approximate_lat, approximate_lng, max_players, status, cancelled_at, rsvps_closed, rsvp_closes_at, timezone, commander_home_groups(is_active, timezone, state)')
      .eq('id', rsvp.game_id)
      .maybeSingle();

    if (gameErr) {
      console.error('[home-games/approve-rsvp] Game lookup error:', gameErr.message || gameErr);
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

    // Fail-closed host authorization check
    let isAuthorizedHost = Boolean(game.host_id && String(game.host_id) === String(user.id));
    if (!isAuthorizedHost && game.group_id) {
      const { data: membership, error: memErr } = await supabase
        .from('commander_home_members')
        .select('id, role, status')
        .eq('group_id', game.group_id)
        .eq('user_id', user.id)
        .maybeSingle();

      if (memErr) {
        console.error('[home-games/approve-rsvp] Membership check error:', memErr.message || memErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, memErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Host Authorization' },
        });
      }

      if (
        membership &&
        membership.status === 'approved' &&
        ['owner', 'admin'].includes(String(membership.role || '').toLowerCase())
      ) {
        isAuthorizedHost = true;
      }
    }

    if (!isAuthorizedHost) {
      timer.flush();
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only The Home Game Host May Approve Or Decline RSVPs' },
      });
    }

    const isApproving = action === 'approve';
    if (isApproving && homeAdmissionClosed(game)) {
      timer.flush();
      return res.status(409).json({ success: false, error: { code: 'RSVPS_CLOSED', message: 'Registration Is Closed' } });
    }

    // CMD-H 2026-12-10: refuse an approval past the game's seat cap, counted
    // as the database trigger fn_hg_enforce_rsvp_capacity counts it (every
    // other "yes" RSVP plus its guests, plus this one and its guests). Before,
    // the trigger silently turned such an approval into a waitlist entry while
    // this route answered "Approved, Address Unlocked". No screen sends an
    // override, so none is offered.
    if (isApproving && game.max_players !== null && game.max_players !== undefined) {
      const { data: yesRows, error: yesErr } = await supabase
        .from('commander_home_rsvps')
        .select('id, bringing_guests')
        .eq('game_id', game.id)
        .eq('response', 'yes')
        .neq('id', rsvp.id);
      if (yesErr) {
        console.error('[home-games/approve-rsvp] Seat count error:', yesErr.message || yesErr);
        timer.flush();
        if (respondToHomeGamesDbError(res, yesErr)) return;
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Count Seats' },
        });
      }
      if (approvalExceedsCap(yesRows || [], rsvp, game.max_players)) {
        timer.flush();
        return res.status(409).json({
          success: false,
          error: { code: 'GAME_FULL', message: 'This Game Is Full. Free A Seat Before Approving Another Player.' },
        });
      }
    }

    const nowIso = new Date().toISOString();
    const nextPatch = {
      response: isApproving ? 'yes' : 'no',
      is_confirmed: isApproving,
      updated_at: nowIso,
    };

    const write = supabase.from('commander_home_rsvps').update(nextPatch).eq('id', rsvp.id);
    const { data: updatedRsvp, error: updErr } = await atRsvpRevision(write, rsvp)
      .select('id, game_id, user_id, response, is_confirmed, seat_number, updated_at')
      .maybeSingle();

    if (!updErr && !updatedRsvp) {
      timer.flush();
      return res.status(409).json({ success: false, error: { code: 'STALE_RSVP', message: 'Reply Changed. Reload Before Saving.' } });
    }
    if (updErr) {
      console.error('[home-games/approve-rsvp] Update error:', updErr?.message || updErr);
      timer.flush();
      if (respondToHomeGamesDbError(res, updErr)) return;
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update RSVP Status' },
      });
    }

    // A seat approval never shares private host details with the guest or manager.
    const guestGameView = applyHomeGameAddressShield(game, updatedRsvp, { isHost: false });
    await noteHomeGameAddressViews(supabase, { viewerId: user.id, games: guestGameView, source: 'route' });
    // The database is the last word on capacity (another approval can land
    // between the count above and this write): report what it kept.
    if (isApproving && !(updatedRsvp.response === 'yes' && updatedRsvp.is_confirmed === true)) {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'GAME_FULL', message: 'This Game Filled Up. The Player Is On The Waitlist.' },
        data: { action, rsvp: updatedRsvp, guest_game_view: guestGameView, address_unlocked_for_guest: false },
      });
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        action,
        rsvp: updatedRsvp,
        guest_game_view: guestGameView,
        address_unlocked_for_guest: guestGameView.address_unlocked,
      },
      message: isApproving
        ? 'Guest Seat Approved. Contact The Host For The Address'
        : 'Guest Seat Request Declined. Address Remains Shielded',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[home-games/approve-rsvp] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    if (respondToHomeGamesDbError(res, err)) return;
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
