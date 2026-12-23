/**
 * Commander Session API - GET/PATCH /api/commander/sessions/:id
 * Get or update a session (checkout)
 * Reference: Phase 2 - Session Tracking
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { fieldsError } from '../../../src/lib/commander/inputBounds';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { visitHasRunningClock, STOP_CLOCK_FIRST } from '../../../src/lib/commander/visitCheckout';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';

const SESSION_FINANCIAL_OVERRIDE_ROLES = ['owner', 'manager', 'floor', 'gm', 'admin', 'dualrate'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sessions/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
    // without verifying anything - a session id leaked the player's identity,
    // buy-in totals and staff notes. The PATCH path (checkout / abandon /
    // buy-in edits) had no venue ownership check at all, so any staff member
    // could close out another venue's player sessions.
    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Session ID Required' }
      });
    }

    const { data: owner, error: ownerErr } = await getSupabase()
      .from('commander_player_sessions')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();
    if (ownerErr) throw ownerErr;

    if (!owner) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    // 2026-12-08 (F3.10): the shared fail-closed check; the hand-written one
    // skipped the comparison whenever the session carried no venue.
    if (denyCrossVenue(res, _authResult, owner, 'Session')) return;

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, id);
      case 'PATCH':
        return handlePatch(req, res, id, _authResult);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, sessionId) {
  try {
    const { data: session, error } = await getSupabase()
      .from('commander_player_sessions')
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .eq('id', sessionId)
      .maybeSingle();

    if (error || !session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { session }
    });
  } catch (error) {
    console.warn('Commander session GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res, sessionId, staff) {
  try {
    const { action, games_played, total_buyin, comps_earned, notes } = req.body || {};
    const hasFinancialOrOverrideFields =
      total_buyin !== undefined ||
      comps_earned !== undefined ||
      games_played !== undefined ||
      action === 'abandon';
    if (
      hasFinancialOrOverrideFields &&
      denyUnlessRole(res, staff, SESSION_FINANCIAL_OVERRIDE_ROLES, 'Modifying Session Financials')
    ) {
      return;
    }
    // 2026-12-10 (security leftovers): these were stored as sent (any type,
    // any size; a negative or text buy-in reached the player's history).
    const statsError = fieldsError(req.body, {
      games_played: { type: 'number', integer: true, min: 0, max: 10000 },
      total_buyin: { type: 'number', min: 0, max: 10000000 },
      comps_earned: { type: 'number', min: 0, max: 1000000 },
      notes: { type: 'text', max: 2000 },
    });
    if (statsError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: statsError } });
    }

    // Get current session
    const { data: session, error: fetchError } = await getSupabase()
      .from('commander_player_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();

    if (fetchError || !session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    const updates = {};

    const closing = action === 'checkout' || action === 'abandon';
    if (closing && !session.check_out_at && await visitHasRunningClock(getSupabase(), session)) {
      return res.status(409).json({ success: false, error: STOP_CLOCK_FIRST });
    }

    // Handle checkout action
    if (action === 'checkout') {
      if (session.check_out_at) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Session Already Checked Out' }
        });
      }

      const checkoutTime = new Date();
      const checkInTime = new Date(session.check_in_at);
      const totalMinutes = Math.round((checkoutTime - checkInTime) / (1000 * 60));
      const hoursPlayed = Math.floor(totalMinutes / 60);

      updates.check_out_at = checkoutTime.toISOString();
      updates.total_time_minutes = totalMinutes;

      // Award XP for session completion - stored in metadata JSONB
      // 50 XP base + 10 XP per hour played
      if (session.player_id && totalMinutes >= 30) {
        const XP_FOR_SESSION_COMPLETE = 50;
        const XP_PER_HOUR = 10;
        const bonusXP = XP_FOR_SESSION_COMPLETE + (hoursPlayed * XP_PER_HOUR);
        const currentMetadata = session.metadata || {};

        updates.metadata = {
          ...currentMetadata,
          xp_earned: (currentMetadata.xp_earned || 0) + bonusXP
        };
      }
    }

    // Handle abandon action
    if (action === 'abandon') {
      if (session.check_out_at) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Session Already Checked Out' }
        });
      }
      updates.status = 'abandoned';
      updates.check_out_at = new Date().toISOString();
    }

    // Update stats
    const num = (v) => (v === null || v === '' ? null : Number(v));
    if (games_played !== undefined) updates.games_played = num(games_played);
    if (total_buyin !== undefined) updates.total_buyin = num(total_buyin);
    if (comps_earned !== undefined) updates.comps_earned = num(comps_earned);
    if (notes !== undefined) updates.notes = notes;

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    let updateQuery = getSupabase()
      .from('commander_player_sessions')
      .update(updates)
      .eq('id', sessionId);
    // A visit closes once: two checkouts at once leave one time and one count.
    if (closing) updateQuery = updateQuery.is('check_out_at', null);
    const { data: updated, error: updateError } = await updateQuery.select().maybeSingle();

    if (updateError) {
      console.warn('Commander session PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Session' }
      });
    }

    if (!updated) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Session Already Checked Out' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { session: updated }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander session PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
