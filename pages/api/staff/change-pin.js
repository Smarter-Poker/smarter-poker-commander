/**
 * Self-Service Staff PIN Change API - POST /api/commander/staff/change-pin
 *
 * Lets an authenticated staff member rotate their own 4-digit PIN without
 * manager intervention:
 *  - Verifies active signed staff session (verifyStaffSession).
 *  - Validates strict 4-digit format on both current_pin and new_pin.
 *  - Blocks weak new PINs (validateNewStaffPin) and identical PINs.
 *  - Enforces durable Postgres failure-budget lockouts (openPinGate) on wrong current_pin.
 *  - Verifies current_pin belongs to the caller via fn_verify_staff_pin.
 *  - Checks venue uniqueness via fn_staff_pin_taken.
 *  - Updates pin_code (hashed by the BEFORE UPDATE bcrypt trigger into pin_hash)
 *    and stamps pin_updated_at = now() to immediately revoke older PIN/override tokens.
 *  - Logs staff_pin_self_changed in commander_audit_logs (zero plaintext PINs logged).
 *  - Returns a freshly signed staff session whose session_ts >= pin_updated_at.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import {
  DEFAULT_PERMISSIONS,
  STAFF_SESSION_TTLS,
  invalidateCommanderStaffCache,
  signStaffSession,
  verifyStaffSession,
} from '../../../src/lib/commander/auth';
import { OVERRIDE_TTL_MS } from '../../../src/lib/commander/staffOverride';
import { logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { redactErrorForLog } from '../../../src/lib/commander/logRedaction';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isEnterableStaffPin, validateNewStaffPin } from '../../../src/lib/commander/staffPinRules';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { isClubJaqkDemoStaff } from '../../../src/lib/commander/clubJaqkDemo24x7';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staff/change-pin');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseHeaderSession(req) {
  try {
    const raw = req?.headers?.['x-staff-session'];
    if (typeof raw !== 'string' || !raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.auth)) return;

    const sessionResult = await verifyStaffSession(req);
    if (sessionResult.error) {
      return res.status(sessionResult.error.status || 401).json({
        success: false,
        error: sessionResult.error,
      });
    }
    const authStaff = sessionResult.staff;
    const incomingSession = parseHeaderSession(req);

    if (isClubJaqkDemoStaff(authStaff) || isClubJaqkDemoStaff(incomingSession)) {
      return res.status(403).json({
        success: false,
        demo_protected: true,
        error: { code: 'DEMO_PROTECTED', message: 'Sample PIN 1234 Is Locked In Club JAQK Demo Mode' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanCurrent = body.current_pin !== undefined && body.current_pin !== null
      ? String(body.current_pin).trim()
      : '';
    const cleanNew = body.new_pin !== undefined && body.new_pin !== null
      ? String(body.new_pin).trim()
      : '';

    if (!isEnterableStaffPin(cleanCurrent)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Current PIN Must Be Exactly 4 Digits' },
      });
    }

    const newPinCheck = validateNewStaffPin(cleanNew);
    if (!newPinCheck.ok) {
      return res.status(400).json({
        success: false,
        error: {
          code: newPinCheck.code === 'WEAK_PIN' ? 'WEAK_PIN' : 'VALIDATION_ERROR',
          message: newPinCheck.error,
        },
      });
    }

    if (cleanCurrent === cleanNew) {
      return res.status(400).json({
        success: false,
        error: { code: 'SAME_PIN', message: 'New PIN Must Be Different From Current PIN' },
      });
    }

    const db = getSupabase();
    let staffRow = null;

    if (authStaff.id) {
      const { data: byId, error: byIdErr } = await db
        .from('commander_staff')
        .select('id, venue_id, role, is_active, display_name, permissions, user_id, linked_user_id, pin_hash, pin_code, pin_updated_at')
        .eq('id', authStaff.id)
        .eq('venue_id', authStaff.venue_id)
        .eq('is_active', true)
        .maybeSingle();

      if (byIdErr) {
        console.warn('[staff/change-pin] staff lookup error:', redactErrorForLog(byIdErr));
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Staff Profile' },
        });
      }
      staffRow = byId || null;
    }

    if (!staffRow && authStaff.user_id) {
      const { data: linkedRows, error: linkedErr } = await db
        .from('commander_staff')
        .select('id, venue_id, role, is_active, display_name, permissions, user_id, linked_user_id, pin_hash, pin_code, pin_updated_at')
        .eq('venue_id', authStaff.venue_id)
        .or(`linked_user_id.eq.${authStaff.user_id},user_id.eq.${authStaff.user_id}`)
        .eq('is_active', true)
        .limit(10);

      if (linkedErr) {
        console.warn('[staff/change-pin] linked staff lookup error:', redactErrorForLog(linkedErr));
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Staff Profile' },
        });
      }
      staffRow = (linkedRows || []).find((r) => r.role === authStaff.role) || (linkedRows || [])[0] || null;
    }

    if (!staffRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'STAFF_PROFILE_REQUIRED', message: 'No Staff PIN Profile Found For Your Account' },
      });
    }

    // Durable Postgres lockout gate protects current PIN verification from brute-force guessing
    const gate = await openPinGate(db, {
      staff: staffRow,
      venueId: staffRow.venue_id,
      tag: 'staff/change-pin',
    });
    if (gate.refusal) return sendPinRefusal(res, gate.refusal);

    const { data: matchedStaffId, error: verifyErr } = await db.rpc('fn_verify_staff_pin', {
      p_venue_id: String(staffRow.venue_id),
      p_pin: cleanCurrent,
    });

    if (verifyErr) {
      console.warn('[staff/change-pin] fn_verify_staff_pin error:', redactErrorForLog(verifyErr));
      res.setHeader('Retry-After', 15);
      return res.status(503).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'PIN Verification Is Temporarily Unavailable. Try Again Shortly.' },
      });
    }

    if (!matchedStaffId || String(matchedStaffId) !== String(staffRow.id)) {
      const down = await gate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CURRENT_PIN', message: 'Current PIN Is Incorrect' },
      });
    }

    const { data: pinTaken, error: pinCheckError } = await db.rpc('fn_staff_pin_taken', {
      p_venue_id: String(staffRow.venue_id),
      p_pin: cleanNew,
      p_exclude_id: staffRow.id,
    });
    if (pinCheckError) {
      console.warn('[staff/change-pin] duplicate-PIN check failed:', redactErrorForLog(pinCheckError));
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Staff PIN Uniqueness' },
      });
    }
    if (pinTaken) {
      return res.status(400).json({
        success: false,
        error: { code: 'DUPLICATE_PIN', message: 'This PIN Is Already In Use By Another Employee At This Venue' },
      });
    }

    const nowMs = Date.now();
    const pinUpdatedAt = new Date(nowMs).toISOString();

    // The BEFORE UPDATE trigger on commander_staff hashes pin_code into pin_hash
    // with bcrypt and clears plaintext pin_code automatically.
    const { data: updatedStaff, error: updateError } = await db
      .from('commander_staff')
      .update({
        pin_code: cleanNew,
        pin_updated_at: pinUpdatedAt,
      })
      .eq('id', staffRow.id)
      .eq('venue_id', staffRow.venue_id)
      .eq('is_active', true)
      .select('id, venue_id, role, display_name, permissions, user_id, linked_user_id, pin_updated_at')
      .maybeSingle();

    if (updateError || !updatedStaff) {
      console.warn('[staff/change-pin] update error:', redactErrorForLog(updateError));
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Staff PIN' },
      });
    }

    invalidateCommanderStaffCache({
      staffId: staffRow.id,
      userId: updatedStaff.user_id || updatedStaff.linked_user_id || staffRow.user_id || staffRow.linked_user_id,
      venueId: staffRow.venue_id,
    });

    const displayName = updatedStaff.display_name || staffRow.display_name || 'Staff';

    try {
      await logAction(
        { action: 'staff_pin_self_changed', category: 'security' },
        {
          venueId: staffRow.venue_id,
          staffId: staffRow.id,
          userId: staffRow.user_id || staffRow.linked_user_id || null,
          targetId: staffRow.id,
          targetType: 'commander_staff',
          targetName: displayName,
          metadata: { pin_updated_at: pinUpdatedAt },
          req,
        },
      );
    } catch (auditErr) {
      console.warn('[staff/change-pin] audit error:', auditErr?.message || auditErr);
    }

    let resolvedVenueName = typeof incomingSession.venue_name === 'string' && incomingSession.venue_name.trim()
      ? incomingSession.venue_name.trim()
      : '';
    if (!resolvedVenueName && updatedStaff.venue_id) {
      const { data: venueRow, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('name')
        .eq('id', updatedStaff.venue_id)
        .maybeSingle()
        .then((r) => r, (err) => ({ data: null, error: err }));
      if (venueErr) {
        console.warn('[staff/change-pin] venue lookup warning:', redactErrorForLog(venueErr));
      } else if (venueRow?.name) {
        resolvedVenueName = String(venueRow.name).trim();
      }
    }

    const permissions = {
      ...(DEFAULT_PERMISSIONS[updatedStaff.role] || {}),
      ...(updatedStaff.permissions || {}),
    };
    const freshTs = Math.max(Date.now(), nowMs);
    const wasOverride = incomingSession.override === true;
    const validReceiptAuth = (
      incomingSession.receipt_auth === 'pin_override' || incomingSession.receipt_auth === 'badge_override'
    ) ? incomingSession.receipt_auth : null;
    const isPath2Owner = (
      !wasOverride
      && !incomingSession.id
      && Boolean(incomingSession.user_id)
      && String(incomingSession.role || '').toLowerCase() === 'owner'
    );
    const freshSession = signStaffSession({
      venue_name: resolvedVenueName || 'Poker Room',
      role: updatedStaff.role,
      venue_id: updatedStaff.venue_id,
      user_id: updatedStaff.user_id || updatedStaff.linked_user_id || incomingSession.user_id || null,
      display_name: displayName,
      permissions,
      auth_type: incomingSession.auth_type || (isPath2Owner ? 'owner' : 'pin'),
      pin_verified: true,
      ...(isPath2Owner ? {} : { id: updatedStaff.id }),
      ...(incomingSession.avatar_url ? { avatar_url: incomingSession.avatar_url } : {}),
      ...(incomingSession.sid ? { sid: incomingSession.sid } : {}),
      ...(wasOverride
        ? {
            session_ts: freshTs - STAFF_SESSION_TTLS.PIN_SESSION_TTL_MS + OVERRIDE_TTL_MS,
            override: true,
            ...(validReceiptAuth ? { receipt_auth: validReceiptAuth } : {}),
          }
        : { session_ts: freshTs }),
    });

    return res.status(200).json({
      success: true,
      data: {
        updated: true,
        pin_updated_at: pinUpdatedAt,
        staff: freshSession,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] staff/change-pin:', redactErrorForLog(err));
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
