// @ts-check
/**
 * Single Dealer API - GET/PATCH/DELETE /api/commander/dealers/[id]
 * Enforces strict venue ownership (zero cross-venue IDOR) and explicit PATCH allowlist.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import { UUID_RE, isValidRouteUuid } from '../../../src/lib/commander/uuidGuard';
import { isClubJaqkProtectedDemoMutation } from '../../../src/lib/commander/clubJaqkDemo24x7';

export { UUID_RE };

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const ALLOWED_PATCH_FIELDS = [
  'name',
  'employee_id',
  'skill_level',
  'certified_games',
  'is_active',
  'current_status',
  'break_started_at',
];

const VALID_DEALER_STATUSES = ['available', 'dealing', 'on_break', 'off_duty'];

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Editing, archiving and deleting dealers is an owner/manager action.
    if (req.method !== 'GET' && denyUnlessRole(res, staff, MANAGER_ROLES, 'Managing The Dealer Roster')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || !isValidRouteUuid(id, { allowLegacyTestStub: true })) {
      return res.status(400).json({ success: false, error: 'Valid Dealer UUID Is Required' });
    }

    if (!['GET', 'PATCH', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', 'GET, PATCH, DELETE');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Load dealer and enforce strict venue ownership on every method
    const { data: existing, error: fetchError } = await getSupabase()
      .from('commander_dealers')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchError || !existing) {
      return res.status(404).json({ success: false, error: 'Dealer Not Found' });
    }

    if (denyCrossVenue(res, staff, existing, 'Dealer')) return;

    if (req.method === 'GET') {
      return res.status(200).json({ success: true, data: { dealer: existing } });
    }

    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      /** @type {Record<string, any>} */
      const updates = {};

      for (const field of ALLOWED_PATCH_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
        const val = body[field];
        if (val === undefined) continue;

        if (field === 'name') {
          const trimmed = String(val || '').trim();
          if (!trimmed) {
            return res.status(400).json({ success: false, error: 'Dealer Name Cannot Be Empty' });
          }
          updates.name = trimmed;
        } else if (field === 'employee_id') {
          updates.employee_id = val === null || val === '' ? null : String(val).trim();
        } else if (field === 'skill_level') {
          const parsed = parseInt(val, 10);
          if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5) {
            return res.status(400).json({ success: false, error: 'Skill Level Must Be Between 1 And 5' });
          }
          updates.skill_level = parsed;
        } else if (field === 'certified_games') {
          if (!Array.isArray(val)) {
            return res.status(400).json({ success: false, error: 'Certified Games Must Be A List' });
          }
          updates.certified_games = val.map(g => String(g).trim().toLowerCase()).filter(Boolean);
        } else if (field === 'is_active') {
          updates.is_active = Boolean(val);
        } else if (field === 'current_status') {
          if (val !== null && !VALID_DEALER_STATUSES.includes(val)) {
            return res.status(400).json({ success: false, error: 'Invalid Dealer Status' });
          }
          updates.current_status = val;
        } else if (field === 'break_started_at') {
          updates.break_started_at = val === null ? null : String(val);
        }
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, error: 'No Valid Fields To Update' });
      }

      // If deactivating dealer, close any open rotation first AND clear dealing status
      if (updates.is_active === false) {
        if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
          return res.status(403).json({
            success: false,
            code: 'DEMO_PROTECTED',
            demo_protected: true,
            error: 'Sample Floor Dealers Cannot Be Deactivated In Shared 24/7 Demo Mode.',
          });
        }
        const { error: rotErr } = await getSupabase()
          .from('commander_dealer_rotations')
          .update({ ended_at: new Date().toISOString() })
          .eq('dealer_id', id)
          .eq('venue_id', existing.venue_id)
          .is('ended_at', null);
        if (rotErr) {
          console.warn('[dealers/[id]] close rotations error:', rotErr?.message || rotErr);
          return res.status(500).json({ success: false, error: 'Failed To Close Active Dealer Rotations' });
        }
        if (!updates.current_status || updates.current_status === 'dealing') {
          updates.current_status = 'off_duty';
        }
        if (updates.break_started_at === undefined) {
          updates.break_started_at = null;
        }
      }

      const { data, error } = await getSupabase()
        .from('commander_dealers')
        .update(updates)
        .eq('id', id)
        .eq('venue_id', existing.venue_id)
        .select()
        .maybeSingle();

      if (error || !data) {
        return res.status(500).json({ success: false, error: 'Failed To Update Dealer' });
      }
      await recordStaffAction({
        staff, req, category: 'dealer', action: updates.is_active === false ? 'archive' : 'update',
        targetType: 'commander_dealers', targetId: id, targetName: data.name,
        changes: updates,
        message: updates.is_active === false ? `Dealer Archived: ${data.name}` : `Dealer Updated: ${data.name}`,
      });
      await broadcastDealerRotationSync({ venueId: existing.venue_id, reason: 'dealer_updated' });
      return res.status(200).json({ success: true, data: { dealer: data } });
    }

    if (req.method === 'DELETE') {
      if (isClubJaqkProtectedDemoMutation(req, staff, existing.venue_id)) {
        return res.status(403).json({
          success: false,
          code: 'DEMO_PROTECTED',
          demo_protected: true,
          error: 'Sample Floor Dealers Cannot Be Deleted In Shared 24/7 Demo Mode.',
        });
      }
      // End any open rotations before removing dealer
      const { error: rotErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .update({ ended_at: new Date().toISOString() })
        .eq('dealer_id', id)
        .eq('venue_id', existing.venue_id)
        .is('ended_at', null);
      if (rotErr) {
        console.warn('[dealers/[id]] delete close rotations error:', rotErr?.message || rotErr);
        return res.status(500).json({ success: false, error: 'Failed To Close Active Dealer Rotations' });
      }

      const { error } = await getSupabase()
        .from('commander_dealers')
        .delete()
        .eq('id', id)
        .eq('venue_id', existing.venue_id);

      if (error) {
        const isFkViolation = error.code === '23503' || /foreign key constraint/i.test(String(error.message || ''));
        if (isFkViolation) {
          return res.status(409).json({
            success: false,
            error: {
              code: 'DEALER_HAS_HISTORY',
              message: 'Dealer Has Rotation History And Cannot Be Permanently Deleted. Archive This Dealer Instead.',
            },
          });
        }
        return res.status(500).json({ success: false, error: 'Failed To Delete Dealer' });
      }
      await recordStaffAction({
        staff, req, category: 'dealer', action: 'delete',
        targetType: 'commander_dealers', targetId: id, targetName: existing.name || 'Dealer',
        changes: { deleted: true },
        message: `Dealer Deleted: ${existing.name || id}`,
      });
      await broadcastDealerRotationSync({ venueId: existing.venue_id, reason: 'dealer_deleted' });
      return res.status(200).json({ success: true, data: { deleted: true } });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/dealers/[id].js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
