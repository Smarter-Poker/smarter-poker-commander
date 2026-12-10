/**
 * Player Self-Exclusion & Responsible Gaming Compliance API
 * GET  /api/commander/compliance/self-exclusion - List active exclusions & cooling-off windows for venue
 * POST /api/commander/compliance/self-exclusion - Set or clear cooling-off / self-exclusion window + audit log
 *
 * Uses strictly REAL columns on `commander_self_exclusions`, `commander_members`, and `commander_audit_logs`.
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import {
  buildSelfExclusionNoteTag,
  stripSelfExclusionNoteTag,
  evaluateMemberExclusionRecord,
} from '../../../src/lib/commander/selfExclusionGuard';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_EXCLUSION_TYPES = new Set(['cooling_off', 'self_exclusion', 'permanent', 'temporary']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/self-exclusion');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): any staff session (dealer, brush,
    // security) could list the room's self-excluded players with reasons and
    // LIFT a self-exclusion. The Responsible Gaming page (owner, manager) is
    // where exclusions are read and lifted; PATCH /api/responsible-gaming/
    // exclusion already lifts for managers only.
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Self-Exclusion Records')) return;

    const rawVenueId =
      req.method === 'GET' ? (req.query?.venue_id ?? staff.venue_id) : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const [exRes, memRes] = await Promise.all([
        supabase
          .from('commander_self_exclusions')
          .select('id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, duration_days, expires_at, lifted_at, created_at')
          .eq('venue_id', venueId)
          .is('lifted_at', null)
          .order('created_at', { ascending: false })
          .limit(100),
        supabase
          .from('commander_members')
          .select('id, venue_id, first_name, last_name, membership_status, membership_active, notes, updated_at')
          .eq('venue_id', venueId)
          .or('membership_status.in.(self_excluded,banned,suspended),notes.ilike.%[SELF_EXCLUSION:%')
          .limit(100),
      ]);

      if (exRes.error) {
        console.error('[compliance/self-exclusion] Exclusions lookup error:', exRes.error.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Self-Exclusion Records' },
        });
      }
      if (memRes.error) {
        console.warn('[compliance/self-exclusion] Members lookup warning:', memRes.error.message);
      }

      const nowMs = Date.now();
      const activeExclusions = (exRes.data || []).filter(
        (row) => evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded
      );
      const excludedMembers = (memRes.data || [])
        .map((m) => ({
          ...m,
          evaluation: evaluateMemberExclusionRecord({ member: m, nowMs }),
        }))
        .filter((m) => m.evaluation.excluded);

      timer.flush();
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          active_exclusions: activeExclusions,
          excluded_members: excludedMembers,
          total_active: activeExclusions.length + excludedMembers.length,
        },
      });
    }

    // POST — set or clear self-exclusion / cooling-off
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'set').trim().toLowerCase();
    if (action !== 'set' && action !== 'clear') {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Set Or Clear' },
      });
    }

    const playerId = body.player_id && UUID_RE.test(String(body.player_id).trim()) ? String(body.player_id).trim() : null;
    const memberId = body.member_id && UUID_RE.test(String(body.member_id).trim()) ? String(body.member_id).trim() : null;

    if (!playerId && !memberId) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Player ID Or Member ID Is Required' },
      });
    }

    const rawType = String(body.exclusion_type || 'cooling_off').trim().toLowerCase();
    const exclusionType = VALID_EXCLUSION_TYPES.has(rawType) ? rawType : 'cooling_off';
    const durationDays =
      body.duration_days != null && body.duration_days !== ''
        ? Math.max(1, Math.min(3650, Math.floor(Number(body.duration_days) || 1)))
        : exclusionType === 'permanent'
          ? null
          : 7;
    const reason = String(body.reason || '').trim().slice(0, 240);
    const scope = String(body.scope || 'venue').trim().toLowerCase() === 'network' ? 'network' : 'venue';
    const nowIso = new Date().toISOString();
    const expiresAt =
      action === 'set' && durationDays
        ? new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString()
        : null;

    let exclusionRecord = null;
    let memberRecord = null;

    if (playerId) {
      if (action === 'set') {
        const { data: inserted, error: insErr } = await supabase
          .from('commander_self_exclusions')
          .insert({
            venue_id: venueId,
            player_id: playerId,
            exclusion_type: exclusionType,
            exclusion_status: 'active',
            scope,
            duration_days: durationDays,
            expires_at: expiresAt,
            reason: reason || 'Player Requested Responsible Gaming Cooling-Off',
            acknowledged: true,
          })
          .select('id, player_id, venue_id, exclusion_type, exclusion_status, scope, duration_days, expires_at, created_at')
          .maybeSingle();

        if (insErr) {
          console.error('[compliance/self-exclusion] Insert exclusion error:', insErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Record Self-Exclusion' },
          });
        }
        exclusionRecord = inserted;
      } else {
        const { data: lifted, error: liftErr } = await supabase
          .from('commander_self_exclusions')
          .update({
            lifted_at: nowIso,
            lifted_by: staff.user_id || null,
            exclusion_status: 'lifted',
          })
          .eq('player_id', playerId)
          .eq('venue_id', venueId)
          .is('lifted_at', null)
          .select('id, player_id, exclusion_status, lifted_at');

        if (liftErr) {
          console.error('[compliance/self-exclusion] Lift exclusion error:', liftErr.message);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Clear Self-Exclusion' },
          });
        }
        exclusionRecord = lifted || [];
      }
    }

    if (memberId) {
      const { data: member, error: mErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, first_name, last_name, membership_status, membership_active, notes')
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (mErr) {
        console.error('[compliance/self-exclusion] Member fetch error:', mErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Member Record' },
        });
      }
      if (!member) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Member Not Found For This Venue' },
        });
      }

      const cleanBaseNotes = stripSelfExclusionNoteTag(member.notes);
      const nextNotes =
        action === 'set'
          ? [cleanBaseNotes, buildSelfExclusionNoteTag({ exclusionType, expiresAt })].filter(Boolean).join(' ')
          : cleanBaseNotes;

      const { data: updatedMember, error: updMemErr } = await supabase
        .from('commander_members')
        .update({
          membership_status: action === 'set' ? 'self_excluded' : 'active',
          notes: nextNotes,
          updated_at: nowIso,
        })
        .eq('id', memberId)
        .eq('venue_id', venueId)
        .select('id, venue_id, membership_status, notes, updated_at')
        .maybeSingle();

      if (updMemErr) {
        console.error('[compliance/self-exclusion] Member update error:', updMemErr.message);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Member Exclusion Status' },
        });
      }
      memberRecord = updatedMember;
    }

    // Resolve optional real staff_id for audit entry
    let resolvedStaffId = null;
    if (staff.id) {
      const { data: staffRow, error: sErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (sErr) console.warn('[compliance/self-exclusion] Staff lookup warning:', sErr.message);
      else if (staffRow?.id) resolvedStaffId = staffRow.id;
    }

    const { error: auditErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: venueId,
        action: action === 'set' ? 'self_exclusion_set' : 'self_exclusion_cleared',
        action_category: normalizeAuditCategory('compliance'),
        target_type: 'self_exclusion',
        target_id: playerId || memberId,
        target_name: exclusionType,
        actor_type: 'staff',
        actor_name: staff.display_name || staff.name || 'Floor Staff',
        staff_id: resolvedStaffId,
        status: 'success',
        metadata: {
          category_detail: 'compliance',
          action,
          player_id: playerId,
          member_id: memberId,
          exclusion_type: exclusionType,
          duration_days: durationDays,
          expires_at: expiresAt,
          scope,
          reason,
        },
      });
    if (auditErr) {
      console.warn('[compliance/self-exclusion] Audit insert warning:', auditErr.message);
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        action,
        exclusion: exclusionRecord,
        member: memberRecord,
        expires_at: expiresAt,
      },
      message:
        action === 'set'
          ? 'Player Self-Exclusion Window Activated'
          : 'Player Self-Exclusion Window Cleared',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[compliance/self-exclusion] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
