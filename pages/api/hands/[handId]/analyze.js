/**
 * Hand Analysis API
 * POST /api/commander/hands/[handId]/analyze
 *
 * Security & Integrity Hardening:
 *  - Verifies caller participation strictly against `hand.player_seat_map`
 *    (caller's `user.id` or linked `member_id` seated in THAT exact hand) or
 *    active `SUPERVISOR_ROLES` staff at `hand.venue_id`.
 *  - Scrubs all unshown (`mucked` / folded) opponent hole cards from AI prompt
 *    inputs and player-facing responses so players never leak opponent RFID cards.
 *  - Returns an honest HTTP 501 `NOT_CONFIGURED` response unless a real AI
 *    analysis service endpoint and API key are configured.
 *  - Applies `LIMITS.ai` and sets `Cache-Control: private, no-store`.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardUser, verifyStaffSession } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { resolveHandAccess, scrubHandForPlayer } from './index';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('hands/[handId]/analyze');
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
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.ai)) return;

    const { handId } = req.query;
    if (!handId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Hand ID Required' },
      });
    }

    const staffCheck = req.headers?.['x-staff-session'] ? await verifyStaffSession(req) : null;
    const hasVerifiedStaff = Boolean(staffCheck && !staffCheck.error && staffCheck.staff);
    const authedUser = hasVerifiedStaff ? null : await guardUser(req, res);
    if (!hasVerifiedStaff && !authedUser) return;

    try {
      const supabase = getSupabase();
      const { data: hand, error } = await supabase
        .from('commander_hand_history')
        .select('*')
        .eq('id', handId)
        .maybeSingle();

      if (error) throw error;
      if (!hand) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Hand Not Found' },
        });
      }

      const access = await resolveHandAccess(req, res, supabase, hand);
      if (access.responseSent) return;
      if (!access.authorized) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized To Analyze This Hand' },
        });
      }

      // Scrub unshown/mucked/folded opponent hole cards before sending to AI or returning
      const safeHand = access.isSupervisor
        ? hand
        : (() => {
            const scrubbed = scrubHandForPlayer(hand, access.callerSeats);
            const copy = { ...scrubbed };
            // Also strip other players' user/member UUIDs from player_seat_map in AI payload
            if (copy.player_seat_map && typeof copy.player_seat_map === 'object') {
              const ownSeats = Array.from(access.callerSeats);
              copy.player_seat_map = access.user?.id && ownSeats.length > 0
                ? { [access.user.id]: ownSeats[0] }
                : {};
            }
            return copy;
          })();

      // Honest fail-closed behavior unless a real AI analysis provider is configured
      const analysisEndpoint = process.env.GODMODE_ANALYSIS_API_URL;
      const aiApiKey = process.env.OPENAI_API_KEY || process.env.GODMODE_API_KEY;
      if (!analysisEndpoint || !aiApiKey) {
        return res.status(501).json({
          success: false,
          error: {
            code: 'NOT_CONFIGURED',
            message: 'Automated Hand Analysis Service Is Not Configured',
          },
        });
      }

      const upstreamRes = await fetch(analysisEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aiApiKey}`,
        },
        body: JSON.stringify({
          hand_id: safeHand.id,
          user_id: access.user?.id || null,
          player_seat: access.callerSeats.size > 0 ? Array.from(access.callerSeats)[0] : null,
          hand: safeHand,
        }),
      });

      if (!upstreamRes.ok) {
        console.warn('[hands/analyze] upstream analysis service returned', upstreamRes.status);
        return res.status(502).json({
          success: false,
          error: { code: 'UPSTREAM_ERROR', message: 'Hand Analysis Service Unavailable' },
        });
      }

      const analysisPayload = await upstreamRes.json().catch(() => null);
      if (!analysisPayload) {
        return res.status(502).json({
          success: false,
          error: { code: 'UPSTREAM_ERROR', message: 'Invalid Response From Hand Analysis Service' },
        });
      }

      return res.status(200).json({
        success: true,
        data: analysisPayload,
      });
    } catch (error) {
      console.warn('Analyze API error:', error?.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Analyze Hand' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
