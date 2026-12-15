/**
 * Commander Staff API - GET/POST /api/commander/staff
 * List or add staff members
 * Reference: API_REFERENCE.md - Staff Management section
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaffSecondFactor, verifyManagerSession } from '../../../src/lib/commander/auth';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { isDealerEligibleRole } from '../../../src/lib/commander/staffQrResolver';
import { escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { validateNewStaffPin } from '../../../src/lib/commander/staffPinRules';
import { permissionChangeRefusal } from '../../../src/lib/commander/staffPermissionRules';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('staff/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const VALID_ROLES = ['owner', 'manager', 'dualrate', 'floor', 'cashier', 'brush', 'dealer', 'security'];

function sanitizeStaffRow(row, hadPin = false) {
  if (!row || typeof row !== 'object') return row;
  const { pin_code, pin_hash, ...rest } = row;
  return {
    ...rest,
    has_pin: Boolean(pin_hash || pin_code || hadPin),
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res);
      case 'POST':
        return handlePost(req, res);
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

async function handleGet(req, res) {
  try {
    const { venue_id, include_inactive } = req.query;

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Is Required' }
      });
    }

    const authResult = await verifyManagerSession(req, venue_id);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }

    const includeInactive = include_inactive === 'true' || include_inactive === '1';

    let query = getSupabase()
      .from('commander_staff')
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .eq('venue_id', venue_id);

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data: staff, error } = await query.order('role', { ascending: true });

    if (error) {
      console.warn('Commander staff list error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Staff' }
      });
    }

    // Best-effort enrichment: attach linked player/member club number so managers
    // can see at a glance which staff have a linked player card for tablet & time-clock scans.
    const staffRows = Array.isArray(staff) ? staff : [];
    const memberById = new Map();
    const memberByUserId = new Map();
    const memberByEmail = new Map();
    if (staffRows.length > 0) {
      try {
        const { data: venueMembers, error: memErr } = await getSupabase()
          .from('commander_members')
          .select('id, user_id, email, member_number, member_type')
          .eq('venue_id', venue_id)
          .limit(500);
        if (memErr) {
          console.warn('[staff] linked member_number enrichment warning:', memErr.message || memErr);
        } else if (Array.isArray(venueMembers)) {
          for (const m of venueMembers) {
            if (!m?.member_number) continue;
            if (m.id) memberById.set(String(m.id), m);
            // Prefer personal player card over employee-only row when user_id has both
            if (m.user_id) {
              const prev = memberByUserId.get(String(m.user_id));
              if (!prev || (prev.member_type === 'employee' && m.member_type !== 'employee')) {
                memberByUserId.set(String(m.user_id), m);
              }
            }
            if (m.email && typeof m.email === 'string') {
              const key = m.email.trim().toLowerCase();
              if (key) {
                const prev = memberByEmail.get(key);
                if (!prev || (prev.member_type === 'employee' && m.member_type !== 'employee')) {
                  memberByEmail.set(key, m);
                }
              }
            }
          }
        }
      } catch (enrichErr) {
        console.warn('[staff] linked member enrichment exception (non-fatal):', enrichErr?.message || enrichErr);
      }
    }

    const enriched = staffRows.map((row) => {
      const sanitized = sanitizeStaffRow(row);
      const uid = row.user_id || row.linked_user_id;
      const emailKey = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
      const matchedMember =
        (uid ? memberByUserId.get(String(uid)) : null) ||
        (row.member_id ? memberById.get(String(row.member_id)) : null) ||
        (emailKey ? memberByEmail.get(emailKey) : null) ||
        null;
      return {
        ...sanitized,
        linked_member_number: matchedMember?.member_number || null,
      };
    });

    return res.status(200).json({
      success: true,
      data: { staff: enriched }
    });
  } catch (error) {
    console.warn('Commander staff GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res) {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { venue_id: bodyVenueId } = body;

    const authResult = await verifyManagerSession(req, bodyVenueId);
    if (authResult.error) {
      return res.status(authResult.error.status).json({
        success: false,
        error: { code: authResult.error.code, message: authResult.error.message }
      });
    }
    // Staff and role changes (PIN resets included) ask for the second factor
    // when the role's policy row says so (2026-12-10, lane W3-B).
    if (!(await guardStaffSecondFactor(req, res, authResult.staff))) return undefined;

    const {
      venue_id,
      user_id,
      display_name: _displayName,
      name,
      email,
      phone,
      role,
      permissions = {},
      pin_code,
      id_type,
      id_number,
      id_state,
      id_expiry,
      photo_url,
      date_of_birth,
    } = body;

    const display_name = (_displayName || name || '').trim();

    if (!venue_id || !role) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Venue ID And Role Are Required'
        }
      });
    }

    if (!user_id && !display_name) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Employee Name Is Required'
        }
      });
    }

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Invalid Role. Must Be One Of: ${VALID_ROLES.join(', ')}`
        }
      });
    }

    // Strict role hierarchy: only venue owners may create an owner account.
    if (role === 'owner' && authResult.staff?.role !== 'owner') {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Only Owners Can Create Owner Accounts'
        }
      });
    }

    // 2026-12-08: a new row took whatever `permissions` the request carried,
    // so a manager could create a staff member holding manage_billing (or
    // `all`) with a PIN the manager chose, then sign in as that member. The
    // same rule PATCH /api/staff/[id] applies is applied to the new row: it
    // starts with no overrides, so every override that is on is a grant.
    const permissionRefusal = permissionChangeRefusal({
      caller: authResult.staff,
      target: { id: null, role, permissions: {}, user_id: user_id || null, linked_user_id: null },
      nextRole: role,
      nextPermissions: permissions,
    });
    if (permissionRefusal) {
      return res.status(permissionRefusal.status).json({
        success: false,
        error: { code: permissionRefusal.code, message: permissionRefusal.message }
      });
    }

    const cleanPin = pin_code ? String(pin_code).trim() : '';
    if (cleanPin) {
      const pinValidation = validateNewStaffPin(cleanPin);
      if (!pinValidation.ok) {
        return res.status(400).json({
          success: false,
          error: {
            code: pinValidation.code === 'WEAK_PIN' ? 'WEAK_PIN' : 'VALIDATION_ERROR',
            message: pinValidation.error
          }
        });
      }
    }

    const { data: venue, error: venueError } = await getSupabase()
      .from('poker_venues')
      .select('id, name')
      .eq('id', venue_id)
      .maybeSingle();

    if (venueError || !venue) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
      });
    }

    if (user_id) {
      const { data: user, error: userError } = await getSupabase()
        .from('profiles')
        .select('id')
        .eq('id', user_id)
        .maybeSingle();

      if (userError || !user) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'User Not Found' }
        });
      }

      const { data: existing, error: existingError } = await getSupabase()
        .from('commander_staff')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('user_id', user_id)
        .maybeSingle();

      if (existingError) {
        console.warn('Commander staff duplicate user check error:', existingError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Staff Membership' }
        });
      }

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'User Is Already Staff At This Venue' }
        });
      }
    }

    if (cleanPin) {
      const { data: pinTaken, error: pinCheckError } = await getSupabase()
        .rpc('fn_staff_pin_taken', {
          p_venue_id: String(venue_id),
          p_pin: cleanPin,
          p_exclude_id: null
        });
      if (pinCheckError) {
        console.warn('[staff] duplicate-PIN check failed:', pinCheckError.message || pinCheckError);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Staff PIN Uniqueness' }
        });
      }
      if (pinTaken) {
        return res.status(400).json({
          success: false,
          error: { code: 'DUPLICATE_PIN', message: 'This PIN Is Already In Use By Another Employee At This Venue' }
        });
      }
    }

    const qrCode = `STAFF-${venue_id}-${crypto.randomUUID().split('-')[0]}`;

    let memberId = null;
    try {
      // Reuse an existing club member row for this user_id or unique email before
      // creating a second employee-only member_number.
      if (user_id) {
        const { data: existingByUser, error: byUserErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', venue_id)
          .eq('user_id', user_id)
          .limit(1);
        if (byUserErr) {
          console.warn('[staff] existing member user_id check warning:', byUserErr.message || byUserErr);
        } else if (existingByUser?.[0]?.id) {
          memberId = existingByUser[0].id;
        }
      }
      if (!memberId && email && email.trim().includes('@')) {
        const { data: existingByEmail, error: byEmailErr } = await getSupabase()
          .from('commander_members')
          .select('id')
          .eq('venue_id', venue_id)
          .ilike('email', escapeIlikeExact(email.trim()))
          .limit(2);
        if (byEmailErr) {
          console.warn('[staff] existing member email check warning:', byEmailErr.message || byEmailErr);
        } else if (existingByEmail?.length === 1 && existingByEmail[0]?.id) {
          memberId = existingByEmail[0].id;
        }
      }

      if (!memberId) {
        const prefix = (venue?.name || 'CLUB').replace(/[^A-Za-z]/g, '').substring(0, 4).toUpperCase();
        const { count, error: countErr } = await getSupabase()
          .from('commander_members')
          .select('id', { count: 'exact', head: true })
          .eq('venue_id', venue_id);
        if (countErr) console.error('[staff] member count lookup failed:', countErr.message || countErr);
        const memberNumber = `${prefix}-${String((count || 0) + 1).padStart(5, '0')}`;

        const nameParts = display_name.split(' ');
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';

        const { data: member, error: memberErr } = await getSupabase()
          .from('commander_members')
          .insert({
            venue_id,
            ...(user_id ? { user_id } : {}),
            member_number: memberNumber,
            qr_code: qrCode,
            first_name: firstName,
            last_name: lastName,
            email: email?.trim() || null,
            phone: phone?.trim() || null,
            date_of_birth: date_of_birth || null,
            id_type: id_type || null,
            id_number: id_number?.trim() || null,
            id_state: id_state || null,
            id_expiry: id_expiry || null,
            photo_url: photo_url || null,
            membership_tier: 'standard',
            member_type: 'employee',
            membership_status: 'active',
            notes: `Staff member - ${role}`,
          })
          .select('id')
          .maybeSingle();
        if (memberErr) console.error('[staff] auto-create member insert failed:', memberErr.message || memberErr);
        if (member) memberId = member.id;
      }
    } catch (err) {
      console.warn('Auto-create member failed (non-critical):', err.message);
    }

    const staffRecord = {
      venue_id,
      role,
      permissions: permissions && typeof permissions === 'object' ? permissions : {},
      pin_code: cleanPin || null,
      ...(cleanPin ? { pin_updated_at: new Date().toISOString() } : {}),
      is_active: true,
      display_name: display_name || null,
      email: email?.trim() || null,
      phone: phone?.trim() || null,
      qr_code: qrCode,
      member_id: memberId,
      id_type: id_type || null,
      id_number: id_number?.trim() || null,
      id_state: id_state || null,
      id_expiry: id_expiry || null,
      photo_url: photo_url || null,
      date_of_birth: date_of_birth || null,
    };
    if (user_id) {
      staffRecord.user_id = user_id;
    }

    const { data: staff, error: insertError } = await getSupabase()
      .from('commander_staff')
      .insert(staffRecord)
      .select()
      .maybeSingle();

    if (insertError) {
      console.warn('Commander staff insert error:', insertError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Add Staff Member' }
      });
    }

    // Ensure all dealer-eligible staff (dealer, dualrate, floor, manager, owner, admin)
    // immediately exist in commander_dealers so dealer badge / player-card table scan-in
    // never fails with 422 DEALER_RECORD_NOT_FOUND.
    if (staff && isDealerEligibleRole(role) && display_name) {
      try {
        const { data: existingDealer, error: existingDealerErr } = await getSupabase()
          .from('commander_dealers')
          .select('id')
          .eq('venue_id', venue_id)
          .ilike('name', escapeIlikeExact(display_name.trim()))
          .eq('is_active', true)
          .limit(1);
        if (existingDealerErr) {
          console.warn('[staff] existing commander_dealers check warning:', existingDealerErr.message || existingDealerErr);
        } else if (!existingDealer?.[0]) {
          const { error: dealerInsertErr } = await getSupabase()
            .from('commander_dealers')
            .insert({
              venue_id,
              name: display_name.trim(),
              user_id: user_id || null,
              employee_id: staff.id,
              skill_level: 3,
              certified_games: ['nlh'],
              is_active: true,
            });
          if (dealerInsertErr) {
            console.warn('[staff] auto-create commander_dealers insert warning:', dealerInsertErr.message || dealerInsertErr);
          }
        }
      } catch (dealerSyncErr) {
        console.warn('[staff] auto-create commander_dealers warning (non-critical):', dealerSyncErr?.message || dealerSyncErr);
      }
    }

    if (authResult.staff) {
      await logAction(AuditActions.STAFF_ADD, {
        venueId: venue_id,
        staffId: authResult.staff.id,
        targetId: staff.id,
        targetType: 'commander_staff',
        targetName: staff.display_name || 'Staff',
        req
      });
    }

    return res.status(201).json({
      success: true,
      data: { staff: sanitizeStaffRow(staff, Boolean(cleanPin)) }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander staff POST error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
