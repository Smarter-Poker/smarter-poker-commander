/**
 * Cross-Device Staged Member Import Approval Jobs (Wave 3)
 * GET   /api/commander/members/import-jobs
 * POST  /api/commander/members/import-jobs   { file_name, file_sha256, ... }  -> stage dry-run for owner review
 * PATCH /api/commander/members/import-jobs   { job_id, action: 'approve'|'reject'|'cancel', approver_pin?, reason? }
 *
 * Stored atomically in commander_venue_settings.desk_customization.member_import_jobs
 * via fn_commander_desk_patch. Never stores player PII (only aggregate counts,
 * file SHA-256, and approval metadata). Jobs expire after 24 hours.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';
import {
  resolveApprovingStaff,
  refuseWithoutDualCustody,
} from '../../../src/lib/commander/dualCustody';
import { logAudit } from '../../../src/lib/commander/audit';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('members/import-jobs'));
  }
  return _supabase;
}

export const MAX_STAGED_JOBS = 12;
export const STAGED_JOB_TTL_MS = 24 * 60 * 60 * 1000;
const SHA256_RE = /^[a-f0-9]{16,128}$/i;
const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

function cleanText(raw, maxLen = 120) {
  return String(raw || '').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function nonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function nonNegDollars(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

export function pruneStagedJobs(list, nowMs = Date.now()) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((job) => {
      if (!job || typeof job !== 'object' || !job.job_id) return false;
      const ts = Date.parse(job.staged_at || '');
      if (!Number.isFinite(ts)) return false;
      return (nowMs - ts) <= STAGED_JOB_TTL_MS;
    })
    .slice(0, MAX_STAGED_JOBS);
}

function readJobsAndSafety(desk) {
  const d = desk && typeof desk === 'object' ? desk : {};
  const jobs = pruneStagedJobs(d.member_import_jobs);
  const safety = d.member_import?.safety && typeof d.member_import.safety === 'object'
    ? d.member_import.safety
    : {};
  return {
    jobs,
    ownerOnlyOpeningBalances: safety.owner_only_opening_balances === true,
  };
}

export default async function handler(req, res) {
  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const input = (req.method === 'GET' ? req.query : req.body) || {};
    const staff = await guardManager(req, res, input.venue_id || null);
    if (!staff) return;
    res.setHeader('Cache-Control', 'private, no-store');
    if (input.venue_id && denyCrossVenue(res, staff, { venue_id: input.venue_id }, 'Venue')) return;
    const venueId = staff.venue_id ?? input.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });

    const sb = getSupabase();
    const { data: row, error: readErr } = await sb
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) {
      console.warn('[members/import-jobs] read failed:', readErr.message || readErr);
      return res.status(503).json({ success: false, error: 'Staged Import Jobs Are Unavailable Right Now' });
    }

    const { jobs, ownerOnlyOpeningBalances } = readJobsAndSafety(row?.desk_customization);

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          jobs,
          owner_only_opening_balances: ownerOnlyOpeningBalances,
          can_approve_owner_only: String(staff.role || '').toLowerCase() === 'owner',
        },
      });
    }

    const actorName = cleanText(staff.display_name || staff.name || 'Manager', 80);
    const actorId = staff.id ? String(staff.id) : null;
    const actorRole = String(staff.role || '').toLowerCase();

    if (req.method === 'POST') {
      const fileSha = String(input.file_sha256 || '').trim().toLowerCase();
      if (!SHA256_RE.test(fileSha)) {
        return res.status(400).json({ success: false, error: 'Valid File SHA-256 Digest Is Required To Stage An Import' });
      }
      const mode = input.mode === 'update' ? 'update' : 'skip';
      const job = {
        job_id: `impjob_${crypto.randomBytes(10).toString('hex')}`,
        venue_id: venueId,
        file_name: cleanText(input.file_name || 'Member Roster', 120),
        file_sha256: fileSha,
        header_signature: cleanText(input.header_signature || '', 400),
        mode,
        total_rows: nonNegInt(input.total_rows),
        valid_rows: nonNegInt(input.valid_rows),
        would_import: nonNegInt(input.would_import),
        would_update: nonNegInt(input.would_update),
        opening_comp_dollars: nonNegDollars(input.opening_comp_dollars),
        opening_time_minutes: nonNegInt(input.opening_time_minutes),
        screening_flag_count: nonNegInt(input.screening_flag_count),
        expired_id_count: nonNegInt(input.expired_id_count),
        underage_count: nonNegInt(input.underage_count),
        missing_sync_count: nonNegInt(input.missing_sync_count),
        status: 'pending_approval',
        staged_by_id: actorId,
        staged_by_name: actorName,
        staged_by_role: actorRole,
        staged_at: new Date().toISOString(),
        approved_by_id: null,
        approved_by_name: null,
        approved_by_role: null,
        approved_at: null,
        rejection_reason: null,
      };
      const nextJobs = [job, ...jobs.filter((j) => j.file_sha256 !== fileSha || j.status !== 'pending_approval')].slice(0, MAX_STAGED_JOBS);
      const written = await patchDeskKeyIfUnchanged(sb, {
        venueId,
        readRow: row,
        path: 'member_import_jobs',
        value: nextJobs,
        updatedBy: actorId,
      });
      if (written.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (written.error) {
        console.warn('[members/import-jobs] stage save failed:', written.error.message || written.error);
        return res.status(500).json({ success: false, error: 'Could Not Stage Import Job' });
      }

      try {
        const { error: notifyErr } = await sb.from('commander_notifications').insert({
          venue_id: venueId,
          notification_type: 'custom',
          channel: 'in_app',
          title: 'Member Import Waiting For Owner Approval',
          message: `${actorName} Staged "${job.file_name}" (${job.valid_rows} Rows, $${job.opening_comp_dollars.toFixed(2)} Opening Comps, ${job.opening_time_minutes} Opening Minutes).`,
          status: 'sent',
          sent_at: new Date().toISOString(),
          metadata: {
            alert_kind: 'member_import_approval_requested',
            job_id: job.job_id,
            file_sha256: job.file_sha256,
            opening_comp_dollars: job.opening_comp_dollars,
            opening_time_minutes: job.opening_time_minutes,
          },
        });
        if (notifyErr) {
          console.warn('[members/import-jobs] notification insert warning:', notifyErr.message || notifyErr);
        }
      } catch (notifyErr) {
        console.warn('[members/import-jobs] notification insert warning:', notifyErr?.message || notifyErr);
      }

      try {
        await logAudit({
          venueId,
          staffId: actorId,
          actorType: 'staff',
          action: 'member_import_job_staged',
          actionCategory: normalizeAuditCategory('members'),
          targetType: 'venue',
          targetId: String(venueId),
          metadata: {
            job_id: job.job_id,
            file_sha256: job.file_sha256,
            valid_rows: job.valid_rows,
            opening_comp_dollars: job.opening_comp_dollars,
            opening_time_minutes: job.opening_time_minutes,
          },
          req,
        });
      } catch { /* non-fatal */ }

      return res.status(200).json({ success: true, data: { job, jobs: nextJobs } });
    }

    // PATCH: approve, reject, or cancel a staged job
    const jobId = String(input.job_id || '').trim();
    const action = String(input.action || '').trim().toLowerCase();
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      return res.status(400).json({ success: false, error: 'Valid Staged Job ID Is Required' });
    }
    if (!['approve', 'reject', 'cancel'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Unsupported Staged Job Action' });
    }

    const targetIdx = jobs.findIndex((j) => j.job_id === jobId);
    if (targetIdx < 0) {
      return res.status(404).json({ success: false, error: 'Staged Import Job Was Not Found Or Expired' });
    }
    const target = jobs[targetIdx];

    if (action === 'approve') {
      if (target.status !== 'pending_approval') {
        return res.status(409).json({ success: false, error: 'Staged Import Job Is No Longer Pending Approval' });
      }
      const needsOpeningApproval = target.opening_comp_dollars > 0 || target.opening_time_minutes > 0;
      const approvalOut = {};
      const resolved = await resolveApprovingStaff(req, staff);
      if (resolved.error) {
        return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
      }
      // FA-01: The approving caller is actorStaff; the original stager is terminalStaff/processedBy
      // so distinct-person cross-device approval records the ACTUAL approver's identity & role.
      if (
        await refuseWithoutDualCustody(sb, res, {
          venueId,
          amount: target.opening_comp_dollars,
          actorStaff: resolved.staff,
          terminalStaff: {
            id: target.staged_by_id || resolved.staff.id,
            role: target.staged_by_role || resolved.staff.role,
            display_name: target.staged_by_name || resolved.staff.display_name,
          },
          processedBy: target.staged_by_id || null,
          req,
          what: 'Approving Staged Member Import',
          forceDualCustody: true,
          approvalOut,
        })
      ) {
        return;
      }
      const approverRole = String(approvalOut.approver_role || resolved.staff?.role || actorRole || '').toLowerCase();
      if (ownerOnlyOpeningBalances && needsOpeningApproval && approverRole !== 'owner') {
        return res.status(403).json({
          success: false,
          code: 'OWNER_APPROVAL_REQUIRED',
          error: 'Only An Owner Can Approve Staged Opening Balances For This Club',
        });
      }
      const updatedJob = {
        ...target,
        status: 'approved',
        approved_by_id: approvalOut.approver_id ? String(approvalOut.approver_id) : (resolved.staff?.id ? String(resolved.staff.id) : actorId),
        approved_by_name: cleanText(approvalOut.approver_name || resolved.staff?.display_name || actorName, 80),
        approved_by_role: approverRole || 'owner',
        approved_at: new Date().toISOString(),
        rejection_reason: null,
      };
      const nextJobs = jobs.slice();
      nextJobs[targetIdx] = updatedJob;
      const written = await patchDeskKeyIfUnchanged(sb, {
        venueId,
        readRow: row,
        path: 'member_import_jobs',
        value: nextJobs,
        updatedBy: actorId,
      });
      if (written.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (written.error) {
        return res.status(500).json({ success: false, error: 'Could Not Save Approval' });
      }
      try {
        await logAudit({
          venueId,
          staffId: updatedJob.approved_by_id,
          actorType: 'staff',
          action: 'member_import_job_approved',
          actionCategory: normalizeAuditCategory('members'),
          targetType: 'venue',
          targetId: String(venueId),
          metadata: {
            job_id: updatedJob.job_id,
            file_sha256: updatedJob.file_sha256,
            approver_role: updatedJob.approved_by_role,
          },
          req,
        });
      } catch { /* non-fatal */ }
      return res.status(200).json({ success: true, data: { job: updatedJob, jobs: nextJobs } });
    }

    if (action === 'reject') {
      if (target.status !== 'pending_approval') {
        return res.status(409).json({ success: false, error: 'Only Pending Staged Import Jobs Can Be Rejected' });
      }
      const needsOpeningApproval = target.opening_comp_dollars > 0 || target.opening_time_minutes > 0;
      if (ownerOnlyOpeningBalances && needsOpeningApproval && actorRole !== 'owner') {
        return res.status(403).json({
          success: false,
          code: 'OWNER_APPROVAL_REQUIRED',
          error: 'Only An Owner Can Reject Staged Opening Balances For This Club',
        });
      }
      const updatedJob = {
        ...target,
        status: 'rejected',
        rejection_reason: cleanText(input.reason || (actorRole === 'owner' ? 'Rejected By Owner' : 'Rejected By Manager'), 200),
      };
      const nextJobs = jobs.slice();
      nextJobs[targetIdx] = updatedJob;
      const written = await patchDeskKeyIfUnchanged(sb, {
        venueId,
        readRow: row,
        path: 'member_import_jobs',
        value: nextJobs,
        updatedBy: actorId,
      });
      if (written.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      if (written.error) return res.status(500).json({ success: false, error: 'Could Not Reject Staged Job' });
      try {
        await logAudit({
          venueId,
          staffId: actorId,
          actorType: 'staff',
          action: 'member_import_job_rejected',
          actionCategory: normalizeAuditCategory('members'),
          targetType: 'venue',
          targetId: String(venueId),
          metadata: { job_id: updatedJob.job_id, reason: updatedJob.rejection_reason },
          req,
        });
      } catch { /* non-fatal */ }
      return res.status(200).json({ success: true, data: { job: updatedJob, jobs: nextJobs } });
    }

    // cancel: owner can cancel any job; stager can cancel their own pending job
    const isStager = Boolean(actorId && target.staged_by_id && String(target.staged_by_id) === String(actorId));
    if (actorRole !== 'owner' && !(isStager && target.status === 'pending_approval')) {
      return res.status(403).json({
        success: false,
        error: 'Only The Owner Or Original Stager Of A Pending Job Can Cancel It',
      });
    }
    const nextJobs = jobs.filter((j) => j.job_id !== jobId);
    const written = await patchDeskKeyIfUnchanged(sb, {
      venueId,
      readRow: row,
      path: 'member_import_jobs',
      value: nextJobs,
      updatedBy: actorId,
    });
    if (written.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (written.error) return res.status(500).json({ success: false, error: 'Could Not Cancel Staged Job' });
    try {
      await logAudit({
        venueId,
        staffId: actorId,
        actorType: 'staff',
        action: 'member_import_job_cancelled',
        actionCategory: normalizeAuditCategory('members'),
        targetType: 'venue',
        targetId: String(venueId),
        metadata: { job_id: jobId },
        req,
      });
    } catch { /* non-fatal */ }
    return res.status(200).json({ success: true, data: { cancelled: jobId, jobs: nextJobs } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[members/import-jobs] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
