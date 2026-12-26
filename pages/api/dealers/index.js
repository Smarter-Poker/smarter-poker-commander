/**
 * Dealers API - GET/POST
 * GET: List dealers for a venue
 * POST: Create a new dealer
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { MANAGER_ROLES, denyUnlessRole, hasRole } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { idsOutsideDealerPool } from '../../../src/lib/commander/dealerPool';
import { staffByRosterRow } from '../../../src/lib/commander/dealerRosterSync';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { settleBreakTableBreaks } from '../../../src/lib/commander/dealerBreakTable';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * The badge each roster row really scans with: the code on the staff account
 * the row belongs to. `has_staff_account: false` means no badge can scan this
 * person in until they are added under Staff. A badge code opens a table as
 * that person, so only managers (who print badges) receive the code itself.
 */
async function withBadges(rows, venueId, staff, outsidePool) {
  const { data: staffRows, error } = await getSupabase()
    .from('commander_staff')
    .select('id, user_id, linked_user_id, display_name, role, is_active, qr_code')
    .eq('venue_id', venueId)
    .eq('is_active', true)
    .limit(500);
  if (error) console.warn('[dealers/index] staff read for badges failed:', error.message || error);
  const activeRows = rows.filter((d) => d.is_active !== false);
  const owners = staffByRosterRow(staffRows || [], activeRows);
  const maySeeCodes = hasRole(staff, MANAGER_ROLES);
  return rows.map((d) => {
    const owner = owners.get(String(d.id)) || null;
    return {
      ...d,
      in_rotation_pool: !outsidePool.has(String(d.id)),
      // Left out when the staff list could not be read: unknown is not "no".
      ...(error ? {} : { has_staff_account: Boolean(owner) }),
      ...(maySeeCodes && owner?.qr_code ? { badge_code: owner.qr_code } : {}),
    };
  });
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!staff) return;
    // The dealer roster is managed from /commander/dealers, an owner/manager
    // screen. Any staff session (a dealer's tablet included) could add one.
    if (req.method !== 'GET' && denyUnlessRole(res, staff, MANAGER_ROLES, 'Managing The Dealer Roster')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const staffVenueId = (staff && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.method === 'GET') {
      const { venue_id } = req.query;
      if (staffVenueId !== null && venue_id && String(staffVenueId) !== String(venue_id)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      const effectiveVenueId = staffVenueId !== null ? staffVenueId : venue_id;
      if (!effectiveVenueId) {
        return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }

      const selectColumns = staff.isTvDevice
        ? 'id, venue_id, name, current_status, is_active, skill_level, certified_games, break_started_at'
        : '*';
      // Dealers whose break-table break is over come back before the roster is read.
      const timedBreaks = await settleBreakTableBreaks(getSupabase(), effectiveVenueId);
      const { data, error } = await getSupabase()
        .from('commander_dealers')
        .select(selectColumns)
        .eq('venue_id', effectiveVenueId)
        .order('name');
      if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
      const rows = Array.isArray(data) ? data : [];
      // Every staff account has a roster row, so screens that count or suggest
      // dealers read `in_rotation_pool` instead of the bare list.
      const outsidePool = await idsOutsideDealerPool(getSupabase(), effectiveVenueId, rows);
      const listed = staff.isTvDevice
        ? rows.map((d) => ({
            id: d.id,
            venue_id: d.venue_id,
            name: d.name,
            current_status: d.current_status,
            is_active: d.is_active,
            skill_level: d.skill_level,
            certified_games: d.certified_games,
            break_started_at: d.break_started_at,
            in_rotation_pool: !outsidePool.has(String(d.id)),
          }))
        : await withBadges(rows, effectiveVenueId, staff, outsidePool);
      const dealers = (Array.isArray(listed) ? listed : []).map((d) => (
        d.current_status === 'on_break' && timedBreaks.has(String(d.id))
          ? { ...d, break_ends_at: timedBreaks.get(String(d.id)) }
          : d
      ));
      return res.json({ success: true, data: { dealers } });
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { venue_id: vid, display_name, name, employee_id, skill_level, certified_games } = body;
      const dealerName = String(name || display_name || '').trim();
      if (staffVenueId !== null && vid && String(staffVenueId) !== String(vid)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      const effectiveVenueId = staffVenueId !== null ? staffVenueId : vid;
      if (!effectiveVenueId || !dealerName) {
        return res.status(400).json({ success: false, error: 'Venue ID And Name Are Required' });
      }

      const safeSkill = Math.min(5, Math.max(1, parseInt(skill_level, 10) || 3));
      const safeCerts = Array.isArray(certified_games)
        ? certified_games.map(g => String(g).trim().toLowerCase()).filter(Boolean)
        : ['nlh'];

      const { data, error } = await getSupabase()
        .from('commander_dealers')
        .insert({
          venue_id: effectiveVenueId,
          name: dealerName,
          employee_id: employee_id ? String(employee_id).trim() : null,
          skill_level: safeSkill,
          certified_games: safeCerts,
          is_active: true,
        })
        .select()
        .maybeSingle();

      if (error || !data) {
        return res.status(500).json({ success: false, error: 'Failed To Create Dealer' });
      }
      await recordStaffAction({
        staff, req, category: 'dealer', action: 'create',
        targetType: 'commander_dealers', targetId: data.id, targetName: data.name,
        changes: { name: data.name, skill_level: data.skill_level, certified_games: data.certified_games },
        message: `Dealer Added: ${data.name}`,
      });
      return res.status(201).json({ success: true, data: { dealer: data } });
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/dealers/index.js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
