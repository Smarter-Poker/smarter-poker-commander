/**
 * Actionable Lock-Screen Seat-Call Response API (#24)
 * POST /api/commander/waitlist/call-action
 *
 * Authenticates EITHER:
 *   1. Signed `SEATCALL1.<waitlistId>.<venueId>.<exp>.<hmac>` action token
 *      (minted on lock-screen WebPush notification actions), OR
 *   2. Authenticated Bearer player JWT owning `entry.player_id`.
 *
 * Actions:
 *   - `'on_my_way'`: stamps `webpush_ack_at = now()`, `webpush_action = 'on_my_way'`,
 *     cancels pending 45s SMS failover (`sms_failover_due_at = null`), and extends
 *     hold window by +10 minutes.
 *   - `'slide_back'`: stamps `webpush_ack_at = now()`, `webpush_action = 'slide_back'`,
 *     returns entry to `'waiting'` shifted behind the next 2 waiting entries in the
 *     same game queue, and cancels pending SMS failover.
 *   - `'pass'`: declines/cancels the seat call (`status = 'removed'` per
 *     `commander_waitlist_status_check`, `webpush_action = 'pass'`,
 *     `sms_failover_due_at = null`) so the brush can immediately call the next player.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser } from '../../../src/lib/commander/auth';
import { verifySeatCallActionToken } from '../../../src/lib/commander/actionableSeatCall';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const VALID_SEAT_CALL_ACTIONS = Object.freeze(['on_my_way', 'slide_back', 'pass']);
export const ON_MY_WAY_HOLD_MINUTES = 10;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/call-action');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (!VALID_SEAT_CALL_ACTIONS.includes(action)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_ACTION',
          message: `Action Must Be One Of: ${VALID_SEAT_CALL_ACTIONS.join(', ')}`,
        },
      });
    }

    const headerToken = req.headers?.['x-seat-call-token'];
    const rawSeatCallToken = typeof body.action_token === 'string' && body.action_token.trim()
      ? body.action_token.trim()
      : (typeof body.token === 'string' && body.token.trim().startsWith('SEATCALL1.')
          ? body.token.trim()
          : (typeof headerToken === 'string' ? headerToken.trim() : ''));

    let verifiedToken = null;
    if (rawSeatCallToken) {
      const check = verifySeatCallActionToken(rawSeatCallToken);
      if (!check.valid) {
        return res.status(check.status || 403).json({
          success: false,
          error: { code: check.code, message: check.message },
        });
      }
      verifiedToken = check;
    }

    let user = null;
    if (!verifiedToken) {
      try {
        user = await getUser(req, res);
      } catch {
        user = null;
      }
    }

    if (!verifiedToken && !user?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Or Valid SEATCALL1 Token Required' },
      });
    }

    const waitlistId = verifiedToken
      ? verifiedToken.waitlistId
      : String(body.waitlist_id || '').trim();

    if (!waitlistId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'waitlist_id Is Required' },
      });
    }

    if (verifiedToken && body.waitlist_id && String(body.waitlist_id).trim() !== verifiedToken.waitlistId) {
      return res.status(403).json({
        success: false,
        error: { code: 'TOKEN_WAITLIST_MISMATCH', message: 'Action Token Does Not Match Requested Waitlist Entry' },
      });
    }

    const supabase = getSupabase();
    const { data: entry, error: fetchErr } = await supabase
      .from('commander_waitlist')
      .select('*')
      .eq('id', waitlistId)
      .maybeSingle();

    if (fetchErr) {
      console.warn('[waitlist/call-action] lookup failed:', fetchErr.message || fetchErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waitlist Entry' },
      });
    }

    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found' },
      });
    }

    if (verifiedToken) {
      if (String(entry.venue_id) !== String(verifiedToken.venueId)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Action Token Does Not Belong To This Venue' },
        });
      }
    } else if (!entry.player_id || String(entry.player_id) !== String(user.id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'You Can Only Respond To Your Own Waitlist Seat Call' },
      });
    }

    if (entry.status === 'seated') {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_SEATED', message: 'You Have Already Been Seated' },
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (action === 'pass') {
      if (['removed', 'passed', 'cancelled'].includes(String(entry.status || '').toLowerCase())) {
        return res.status(200).json({
          success: true,
          data: {
            entry,
            action: 'pass',
            effective_status: 'cancelled',
            declined: true,
            sms_failover_cancelled: true,
          },
        });
      }

      const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';
      const passNotes = existingNotes.includes('[Pass via Seat Call]')
        ? existingNotes
        : (existingNotes ? `${existingNotes} [Pass via Seat Call]` : '[Pass via Seat Call]');

      // Store 'removed' per commander_waitlist_status_check (WAITLIST_STATUS_STORAGE.cancelled)
      const { data: updated, error: updErr } = await supabase
        .from('commander_waitlist')
        .update({
          status: 'removed',
          webpush_ack_at: nowIso,
          webpush_action: 'pass',
          sms_failover_due_at: null,
          notes: passNotes,
        })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id)
        .select()
        .maybeSingle();

      if (updErr || !updated) {
        console.warn('[waitlist/call-action] pass update failed:', updErr?.message || updErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel Waitlist Spot' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          entry: updated,
          action: 'pass',
          effective_status: 'cancelled',
          declined: true,
          sms_failover_cancelled: true,
        },
      });
    }

    if (!['called', 'waiting'].includes(String(entry.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'INVALID_WAITLIST_STATE', message: 'This Waitlist Entry Is No Longer Active' },
      });
    }

    if (action === 'on_my_way') {
      const currentDeadlineMs = Date.parse(String(entry.call_expires_at || entry.hold_expires_at || ''));
      const baseMs = Number.isFinite(currentDeadlineMs) && currentDeadlineMs > nowMs ? currentDeadlineMs : nowMs;
      const extendedExpiresAt = new Date(baseMs + ON_MY_WAY_HOLD_MINUTES * 60_000).toISOString();
      const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';
      const omwNotes = existingNotes.includes('[On My Way +10m]')
        ? existingNotes
        : (existingNotes ? `${existingNotes} [On My Way +10m]` : '[On My Way +10m]');

      const { data: updated, error: updErr } = await supabase
        .from('commander_waitlist')
        .update({
          webpush_ack_at: nowIso,
          webpush_action: 'on_my_way',
          sms_failover_due_at: null,
          ...(entry.status === 'called'
            ? { call_expires_at: extendedExpiresAt }
            : { hold_expires_at: extendedExpiresAt }),
          notes: omwNotes,
        })
        .eq('id', entry.id)
        .eq('venue_id', entry.venue_id)
        .in('status', ['called', 'waiting'])
        .select()
        .maybeSingle();

      if (updErr || !updated) {
        console.warn('[waitlist/call-action] on_my_way update failed:', updErr?.message || updErr);
        return res.status(409).json({
          success: false,
          error: { code: 'WAITLIST_CHANGED', message: 'Waitlist Entry Status Changed — Refresh Status' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          entry: updated,
          action: 'on_my_way',
          hold_expires_at: extendedExpiresAt,
          sms_failover_cancelled: true,
        },
      });
    }

    // action === 'slide_back': return to 'waiting' shifted behind the next 2 waiting entries
    const { data: waitingRows, error: waitErr } = await supabase
      .from('commander_waitlist')
      .select('id, position, game_type, stakes, created_at')
      .eq('venue_id', entry.venue_id)
      .eq('status', 'waiting')
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(200);

    if (waitErr) {
      console.warn('[waitlist/call-action] waiting queue query failed:', waitErr.message || waitErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Waiting Queue' },
      });
    }

    const entryGame = String(entry.game_type || '').trim().toLowerCase();
    const entryStakes = normalizeStakesKey(entry.stakes);
    const sameGameWaiting = (Array.isArray(waitingRows) ? waitingRows : []).filter((r) => {
      if (!r || String(r.id) === String(entry.id)) return false;
      if (String(r.game_type || '').trim().toLowerCase() !== entryGame) return false;
      if (entryStakes && normalizeStakesKey(r.stakes) !== entryStakes) return false;
      return true;
    });

    const aheadPeers = sameGameWaiting.slice(0, 2);
    const trailingPeers = sameGameWaiting.slice(2);
    const currentPos = Number.isFinite(Number(entry.position)) && Number(entry.position) > 0
      ? Number(entry.position)
      : 1;

    let targetPosition = currentPos;
    if (aheadPeers.length > 0) {
      const anchorPeer = aheadPeers[aheadPeers.length - 1];
      const anchorPos = Number.isFinite(Number(anchorPeer.position)) && Number(anchorPeer.position) > 0
        ? Number(anchorPeer.position)
        : aheadPeers.length;
      targetPosition = anchorPos + 1;

      let cursorPos = targetPosition + 1;
      for (const peer of trailingPeers) {
        const peerPos = Number(peer.position) || 0;
        if (peerPos < cursorPos) {
          const { error: peerShiftErr } = await supabase
            .from('commander_waitlist')
            .update({ position: cursorPos })
            .eq('id', peer.id)
            .eq('venue_id', entry.venue_id)
            .eq('status', 'waiting');
          if (peerShiftErr) console.warn('[waitlist/call-action] peer shift warning:', peerShiftErr.message);
          cursorPos += 1;
        } else {
          cursorPos = peerPos + 1;
        }
      }
    }

    const existingNotes = typeof entry.notes === 'string' ? entry.notes.trim() : '';
    const slideNotes = existingNotes ? `${existingNotes} [Slid Back 2 Spots]` : '[Slid Back 2 Spots]';

    const { data: updated, error: slideErr } = await supabase
      .from('commander_waitlist')
      .update({
        status: 'waiting',
        position: targetPosition,
        call_expires_at: null,
        webpush_ack_at: nowIso,
        webpush_action: 'slide_back',
        sms_failover_due_at: null,
        pass_count: (Number(entry.pass_count) || 0) + 1,
        notes: slideNotes,
      })
      .eq('id', entry.id)
      .eq('venue_id', entry.venue_id)
      .in('status', ['called', 'waiting'])
      .select()
      .maybeSingle();

    if (slideErr || !updated) {
      console.warn('[waitlist/call-action] slide_back update failed:', slideErr?.message || slideErr);
      return res.status(409).json({
        success: false,
        error: { code: 'WAITLIST_CHANGED', message: 'Waitlist Entry Status Changed — Refresh Status' },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        entry: updated,
        action: 'slide_back',
        new_position: targetPosition,
        slid_behind_count: aheadPeers.length,
        sms_failover_cancelled: true,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* non-fatal */ }
    console.warn('[waitlist/call-action] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
