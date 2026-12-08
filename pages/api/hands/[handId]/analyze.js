/**
 * Hand Analysis API
 * POST /api/commander/hands/[handId]/analyze
 *
 * Security & Integrity Hardening (Round 2A):
 *  - Uses `guardUser` for player hand analysis authentication
 *  - Enforces real ownership/participation verification (caller must be a
 *    participant in the hand or active staff at the hand's venue)
 *  - Returns an honest HTTP 501 `NOT_CONFIGURED` response unless a real AI
 *    analysis service endpoint and API key are configured
 *  - Applies `LIMITS.ai` and sets `Cache-Control: private, no-store`
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { guardUser } from '../../../../src/lib/commander/auth';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('hands/[handId]/analyze');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isHandParticipant(hand, userId) {
  const uid = String(userId);
  if (hand.player_id && String(hand.player_id) === uid) return true;
  if (hand.user_id && String(hand.user_id) === uid) return true;
  if (hand.recorded_by && String(hand.recorded_by) === uid) return true;
  if (Array.isArray(hand.player_ids) && hand.player_ids.some((pid) => String(pid) === uid)) {
    return true;
  }
  if (
    Array.isArray(hand.players) &&
    hand.players.some(
      (p) =>
        p &&
        (String(p.player_id || '') === uid ||
          String(p.user_id || '') === uid ||
          String(p.id || '') === uid)
    )
  ) {
    return true;
  }
  return false;
}

async function isVenueStaffForHand(supabase, venueId, userId) {
  if (!venueId || !userId) return false;
  const uid = String(userId);
  const [byUser, byLinked] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', uid)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
    supabase
      .from('commander_staff')
      .select('id')
      .eq('venue_id', venueId)
      .eq('linked_user_id', uid)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle(),
  ]);
  if (byUser.error || byLinked.error) {
    throw byUser.error || byLinked.error;
  }
  return Boolean(byUser.data || byLinked.data);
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

    const user = await guardUser(req, res);
    if (!user) return;

    const { handId } = req.query;
    if (!handId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Hand ID Required' },
      });
    }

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

      // Real ownership / participation check (prevent IDOR across players/venues)
      const authorized =
        isHandParticipant(hand, user.id) ||
        (await isVenueStaffForHand(supabase, hand.venue_id, user.id));

      if (!authorized) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized To Analyze This Hand' },
        });
      }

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
          hand_id: hand.id,
          user_id: user.id,
          hand,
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
