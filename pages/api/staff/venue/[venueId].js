/**
 * Commander Staff at Venue API - GET /api/commander/staff/venue/:venueId
 * Get all staff at a specific venue (supports ?include_inactive=true)
 * Reference: API_REFERENCE.md - Staff Management section
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { attachLinkedMemberNumbers } from '../../../../src/lib/commander/staffMemberLinks';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/venue/[venueId]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

function isCallerOwnStaffRow(row, callerStaff) {
  if (!row || !callerStaff) return false;
  if (callerStaff.id && row.id && String(row.id) === String(callerStaff.id)) return true;
  const callerUid = callerStaff.user_id || callerStaff.linked_user_id || null;
  if (!callerUid) return false;
  return (
    (row.user_id && String(row.user_id) === String(callerUid))
    || (row.linked_user_id && String(row.linked_user_id) === String(callerUid))
  );
}

function sanitizeStaffRow(row, callerStaff = null) {
  if (!row || typeof row !== 'object') return row;
  const { pin_code, pin_hash, qr_code, ...rest } = row;
  const includeQr = isCallerOwnStaffRow(row, callerStaff);
  return {
    ...rest,
    ...(includeQr && qr_code ? { qr_code } : {}),
    has_qr: Boolean(qr_code),
    has_pin: Boolean(pin_hash || pin_code),
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const { venueId, include_inactive } = req.query;

    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' }
      });
    }

    try {
      const manager = await guardManager(req, res, venueId);
      if (!manager) return;

      const includeInactive = include_inactive === 'true' || include_inactive === '1';

      let query = getSupabase()
        .from('commander_staff')
        .select(`
          id,
          role,
          permissions,
          is_active,
          display_name,
          pin_code,
          pin_hash,
          email,
          phone,
          hired_at,
          created_at,
          qr_code,
          user_id,
          linked_user_id,
          member_id,
          id_type,
          id_number,
          id_state,
          id_expiry,
          date_of_birth,
          profiles (
            id,
            display_name,
            avatar_url
          )
        `)
        .eq('venue_id', venueId);

      if (!includeInactive) {
        query = query.eq('is_active', true);
      }

      const { data: staff, error } = await query.order('role', { ascending: true });

      if (error) {
        console.warn('Commander venue staff query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Staff' }
        });
      }

      const sanitizedStaff = (staff || []).map((row) => sanitizeStaffRow(row, manager));
      const rows = await attachLinkedMemberNumbers(getSupabase(), sanitizedStaff, venueId);

      return res.status(200).json({
        success: true,
        data: { staff: rows }
      });
    } catch (error) {
      console.warn('Commander venue staff API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
