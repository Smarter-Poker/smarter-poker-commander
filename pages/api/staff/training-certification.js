/**
 * Role-Based Staff Flight-Simulator & Pre-Activation PIN Certification API (P2-19)
 *
 * GET  /api/commander/staff/training-certification?staff_id=<uuid>
 *   Returns drill progress and 5 role scenarios from `commander_staff_training_drills`.
 *
 * POST /api/commander/staff/training-certification
 *   - Default (`action: 'submit_drill'`): evaluates & records a completed role drill
 *     in `commander_staff_training_drills`; once 5 distinct scenarios for the staff
 *     member's role pass (`passed = true`, `score >= 85`), updates `commander_staff`
 *     `{ training_only: false, training_certified_at: now }`!
 *   - `action: 'set_training_only'` (Manager/Owner only): sets `training_only` on a
 *     venue staff member to place new hires into pre-activation training mode.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, invalidateCommanderStaffCache } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import {
  MIN_PASSING_SCORE,
  REQUIRED_DRILL_COUNT,
  evaluateTrainingDrillSubmission,
  resolveTrainingRole,
  summarizeTrainingProgress,
} from '../../../src/lib/commander/trainingCertificationGate';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const STAFF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staff/training-certification');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const callerStaff = await guardStaff(req, res);
    if (!callerStaff) return;

    const venueId = Number(callerStaff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue Context Is Required' },
      });
    }

    const reqVenue = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    if (reqVenue !== undefined && reqVenue !== '' && denyCrossVenue(res, callerStaff, { venue_id: reqVenue }, 'Training Certification')) {
      return;
    }

    const rawTargetId = (req.method === 'GET' ? req.query?.staff_id : req.body?.staff_id) || callerStaff.id;
    const targetStaffId = String(rawTargetId || '').trim();
    if (!STAFF_UUID_RE.test(targetStaffId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Staff UUID Is Required' },
      });
    }

    const isSelf = String(callerStaff.id || '').toLowerCase() === targetStaffId.toLowerCase();
    if (!isSelf && !hasRole(callerStaff, SUPERVISOR_ROLES)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Only Supervisors May View Or Certify Another Staff Member' },
      });
    }

    const sb = getSupabase();
    const { data: staffRow, error: staffErr } = await sb
      .from('commander_staff')
      .select('id, venue_id, display_name, role, is_active, training_only, training_certified_at')
      .eq('id', targetStaffId)
      .maybeSingle();

    if (staffErr) {
      console.error('[staff/training-certification] staff lookup failed:', staffErr.message || staffErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Staff Member Record' },
      });
    }
    if (!staffRow) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Staff Member Not Found' },
      });
    }
    if (denyCrossVenue(res, callerStaff, staffRow, 'Staff Training Certification')) return;

    if (req.method === 'GET') {
      const { data: drillRows, error: drillsErr } = await sb
        .from('commander_staff_training_drills')
        .select('id, venue_id, staff_id, role, scenario_code, passed, score, details, completed_at')
        .eq('venue_id', venueId)
        .eq('staff_id', targetStaffId)
        .order('completed_at', { ascending: false })
        .limit(100);

      if (drillsErr) {
        console.error('[staff/training-certification] drills query failed:', drillsErr.message || drillsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Flight-Simulator Drill Progress' },
        });
      }

      const requestedRole = req.query?.role || staffRow.role;
      const summary = summarizeTrainingProgress({
        role: requestedRole,
        drills: drillRows || [],
        trainingOnly: staffRow.training_only === true,
        trainingCertifiedAt: staffRow.training_certified_at || null,
      });

      return res.status(200).json({
        success: true,
        data: {
          staff: {
            id: staffRow.id,
            display_name: staffRow.display_name || 'Staff Member',
            role: staffRow.role,
            training_only: Boolean(staffRow.training_only),
            training_certified_at: staffRow.training_certified_at || null,
          },
          ...summary,
          drills: Array.isArray(drillRows) ? drillRows : [],
        },
      });
    }

    // POST
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'submit_drill').trim().toLowerCase();

    if (action === 'set_training_only') {
      if (!hasRole(callerStaff, MANAGER_ROLES)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only Managers Or Owners May Toggle Training-Only PIN Mode' },
        });
      }
      const nextTrainingOnly = Boolean(body.training_only);
      const { data: updatedStaff, error: toggleErr } = await sb
        .from('commander_staff')
        .update({
          training_only: nextTrainingOnly,
          ...(!nextTrainingOnly && !staffRow.training_certified_at
            ? { training_certified_at: new Date().toISOString() }
            : {}),
        })
        .eq('id', targetStaffId)
        .eq('venue_id', venueId)
        .select('id, display_name, role, training_only, training_certified_at')
        .maybeSingle();

      if (toggleErr || !updatedStaff) {
        console.error('[staff/training-certification] toggle training_only failed:', toggleErr?.message || toggleErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Staff Training Mode' },
        });
      }

      invalidateCommanderStaffCache({ staffId: targetStaffId, venueId });
      return res.status(200).json({
        success: true,
        data: { staff: updatedStaff },
      });
    }

    // Evaluate & record completed Flight-Simulator drill
    const targetRole = body.role ? resolveTrainingRole(body.role) : resolveTrainingRole(staffRow.role);
    const evaluated = evaluateTrainingDrillSubmission({
      role: targetRole,
      scenarioCode: body.scenario_code,
      selectedChoice: body.selected_choice,
      score: body.score,
    });

    if (!evaluated.ok) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: evaluated.error },
      });
    }

    const nowIso = new Date().toISOString();
    const { data: insertedDrill, error: insertErr } = await sb
      .from('commander_staff_training_drills')
      .insert({
        venue_id: venueId,
        staff_id: targetStaffId,
        role: evaluated.track,
        scenario_code: evaluated.scenario.code,
        passed: evaluated.passed,
        score: evaluated.score,
        details: {
          scenario_title: evaluated.scenario.title,
          selected_choice: body.selected_choice ?? null,
          recorded_by_staff_id: STAFF_UUID_RE.test(String(callerStaff.id || '')) ? callerStaff.id : null,
        },
        completed_at: nowIso,
      })
      .select('id, venue_id, staff_id, role, scenario_code, passed, score, completed_at')
      .maybeSingle();

    if (insertErr || !insertedDrill) {
      console.error('[staff/training-certification] insert drill failed:', insertErr?.message || insertErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Record Training Drill' },
      });
    }

    const { data: allDrills, error: allDrillsErr } = await sb
      .from('commander_staff_training_drills')
      .select('id, role, scenario_code, passed, score, completed_at')
      .eq('venue_id', venueId)
      .eq('staff_id', targetStaffId)
      .order('completed_at', { ascending: false })
      .limit(100);

    if (allDrillsErr) {
      console.error('[staff/training-certification] reload drills failed:', allDrillsErr.message || allDrillsErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Drill Saved But Certification Check Failed' },
      });
    }

    // Count distinct passed scenarios (score >= 85) for the staff member's primary role track
    const primaryTrack = resolveTrainingRole(staffRow.role);
    const initialSummary = summarizeTrainingProgress({
      role: primaryTrack,
      drills: allDrills || [],
      trainingOnly: staffRow.training_only === true,
      trainingCertifiedAt: staffRow.training_certified_at || null,
    });

    let trainingOnlyNow = Boolean(staffRow.training_only);
    let certifiedAtNow = staffRow.training_certified_at || null;
    let newlyActivated = false;

    if (
      initialSummary.passed_count >= REQUIRED_DRILL_COUNT
      && (staffRow.training_only === true || !staffRow.training_certified_at)
    ) {
      const { data: activatedRow, error: activateErr } = await sb
        .from('commander_staff')
        .update({
          training_only: false,
          training_certified_at: nowIso,
        })
        .eq('id', targetStaffId)
        .eq('venue_id', venueId)
        .select('id, training_only, training_certified_at')
        .maybeSingle();

      if (activateErr) {
        console.error('[staff/training-certification] staff activation failed:', activateErr.message || activateErr);
      } else if (activatedRow) {
        trainingOnlyNow = Boolean(activatedRow.training_only);
        certifiedAtNow = activatedRow.training_certified_at || nowIso;
        newlyActivated = staffRow.training_only === true && !trainingOnlyNow;
        invalidateCommanderStaffCache({ staffId: targetStaffId, venueId });
      }
    }

    const finalSummary = summarizeTrainingProgress({
      role: evaluated.track,
      drills: allDrills || [],
      trainingOnly: trainingOnlyNow,
      trainingCertifiedAt: certifiedAtNow,
    });

    return res.status(200).json({
      success: true,
      data: {
        drill: insertedDrill,
        passed: evaluated.passed,
        score: evaluated.score,
        min_passing_score: MIN_PASSING_SCORE,
        newly_certified: newlyActivated,
        ...finalSummary,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[staff/training-certification] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
