/**
 * ID Retention Purge & ID Document Access Audit API
 * GET  /api/compliance/id-retention-purge - Return retention policy, eligible expired member count, and last 50 ID access/audit entries
 * POST /api/compliance/id-retention-purge - Owner/Manager PIN-verified batch purge (up to 100) of expired inactive member ID images
 *
 * Strictly MANAGER_ROLES (`owner`, `manager`, `admin`) + same-venue scoping (`denyCrossVenue`).
 * Storage objects are deleted BEFORE DB columns are cleared (fail-closed per member) while
 * keeping membership and financial history 100% intact.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin } from '../../../src/lib/commander/auth';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { isEnterableStaffPin } from '../../../src/lib/commander/staffPinRules';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeIdSecurityConfig } from '../../../src/lib/commander/idSecurityConfig';
import {
  isMemberIdObjectPathForVenue,
  removeMemberIdImages,
} from '../../../src/lib/commander/memberIdStorage';

const ID_AUDIT_ACTIONS = Object.freeze([
  'id_image_viewed',
  'id_images_uploaded',
  'id_images_updated',
  'id_images_deleted',
  'id_retention_purge',
  'member_id_images_saved',
  'member_id_images_removed',
  'expired_id_override',
  'id_capture_exception',
  'members_csv_exported',
]);
const PURGE_BATCH_LIMIT = 100;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/id-retention-purge');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isMemberEligibleForRetentionPurge(member, cutoffIso, nowIso) {
  if (!member || typeof member !== 'object') return false;
  const hasStoredId = Boolean(member.id_front_storage_path || member.id_back_storage_path);
  if (!hasStoredId) return false;

  const capturedAt = member.id_images_captured_at ? String(member.id_images_captured_at) : '';
  if (!capturedAt || capturedAt >= cutoffIso) return false;

  const status = String(member.membership_status || '').trim().toLowerCase();
  const expiresAt = member.membership_expires ? String(member.membership_expires) : '';

  const isExpiredByDate = Boolean(expiresAt && expiresAt < nowIso);
  const isInactive = member.membership_active === false || status !== 'active' || isExpiredByDate;
  if (!isInactive) return false;

  if (expiresAt && expiresAt >= cutoffIso) {
    return false;
  }
  return true;
}

async function fetchEligibleMembers(sb, venueId, cutoffIso, nowIso) {
  const { data: candidates, error } = await sb
    .from('commander_members')
    .select('id, venue_id, first_name, last_name, membership_status, membership_active, membership_expires, id_front_storage_path, id_back_storage_path, id_images_captured_at')
    .eq('venue_id', venueId)
    .lt('id_images_captured_at', cutoffIso)
    .order('id_images_captured_at', { ascending: true })
    .limit(500);

  if (error) {
    return { eligible: [], error };
  }
  const eligible = (Array.isArray(candidates) ? candidates : []).filter((m) =>
    isMemberEligibleForRetentionPurge(m, cutoffIso, nowIso)
  );
  return { eligible, error: null };
}

async function fetchIdAccessAuditLogs(sb, venueId) {
  const { data: auditRows, error: auditErr } = await sb
    .from('commander_audit_logs')
    .select('id, venue_id, staff_id, actor_type, action, action_category, target_type, target_id, changes, metadata, created_at')
    .eq('venue_id', venueId)
    .in('action', ID_AUDIT_ACTIONS)
    .order('created_at', { ascending: false })
    .limit(50);

  if (auditErr) {
    console.warn('[compliance/id-retention-purge] audit logs lookup warning:', auditErr.message || auditErr);
  }

  let rows = Array.isArray(auditRows) ? auditRows : [];

  if (rows.length === 0) {
    const { data: actRows, error: actErr } = await sb
      .from('commander_activity_log')
      .select('id, venue_id, event_type, message, detail, actor_id, actor_name, metadata, created_at')
      .eq('venue_id', venueId)
      .eq('event_type', 'staff_action')
      .order('created_at', { ascending: false })
      .limit(150);

    if (actErr) {
      console.warn('[compliance/id-retention-purge] activity log fallback warning:', actErr.message || actErr);
    } else if (Array.isArray(actRows)) {
      const actionSet = new Set(ID_AUDIT_ACTIONS);
      rows = actRows
        .filter((r) => actionSet.has(String(r?.metadata?.action || '')))
        .slice(0, 50)
        .map((r) => ({
          id: r.id,
          venue_id: r.venue_id,
          staff_id: r.actor_id || null,
          actor_name: r.actor_name || null,
          action: r.metadata?.action || 'staff_action',
          action_category: r.metadata?.category || 'compliance',
          target_type: r.metadata?.target_type || null,
          target_id: r.metadata?.target_id || null,
          message: r.message || '',
          detail: r.detail || '',
          metadata: r.metadata || {},
          created_at: r.created_at,
        }));
    }
  }

  const staffIds = [...new Set(rows.map((r) => r.staff_id).filter(Boolean).map(String))];
  const staffNameById = new Map();
  if (staffIds.length > 0) {
    const { data: staffRows, error: staffErr } = await sb
      .from('commander_staff')
      .select('id, display_name, role')
      .eq('venue_id', venueId)
      .in('id', staffIds)
      .limit(100);
    if (staffErr) {
      console.warn('[compliance/id-retention-purge] staff name enrichment warning:', staffErr.message || staffErr);
    } else {
      for (const s of Array.isArray(staffRows) ? staffRows : []) {
        if (s?.id) staffNameById.set(String(s.id), s.display_name || s.role || 'Staff');
      }
    }
  }

  return rows.map((r) => {
    const meta = r.metadata && typeof r.metadata === 'object' ? r.metadata : {};
    const changes = r.changes && typeof r.changes === 'object' ? r.changes : {};
    return {
      id: r.id,
      action: r.action,
      target_type: r.target_type || null,
      target_id: r.target_id || null,
      target_name: meta.target_name || null,
      staff_id: r.staff_id || null,
      actor_name: r.actor_name || (r.staff_id ? staffNameById.get(String(r.staff_id)) || null : null),
      verifier_id: meta.verifier_id || changes.verifier_id || null,
      verifier_name: meta.verifier_name || changes.verifier_name || null,
      side: meta.side || changes.side || null,
      detail: r.detail || r.message || null,
      changes: r.changes || null,
      created_at: r.created_at || null,
    };
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'ID Retention & Access Audit')) return;

    const rawVenueId = req.method === 'POST' ? req.body?.venue_id : req.query?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const sb = getSupabase();

    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[compliance/id-retention-purge] settings lookup error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Could Not Load Retention Policy' });
    }

    const idSecurity = normalizeIdSecurityConfig(settingsRow?.desk_customization?.id_security);
    const retentionDays = idSecurity.id_retention_days;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cutoffIso = retentionDays !== null ? new Date(nowMs - retentionDays * 86400000).toISOString() : null;

    if (req.method === 'GET') {
      let eligibleCount = 0;
      if (cutoffIso) {
        const { eligible, error: eligErr } = await fetchEligibleMembers(sb, venueId, cutoffIso, nowIso);
        if (eligErr) {
          console.warn('[compliance/id-retention-purge] eligible count error:', eligErr.message || eligErr);
          return res.status(500).json({ success: false, error: 'Could Not Evaluate Retention Eligibility' });
        }
        eligibleCount = eligible.length;
      }

      const auditLogs = await fetchIdAccessAuditLogs(sb, venueId);
      return res.status(200).json({
        success: true,
        data: {
          id_retention_days: retentionDays,
          cutoff_iso: cutoffIso,
          eligible_count: eligibleCount,
          audit_logs: auditLogs,
        },
      });
    }

    // POST — execute PIN-verified batch retention purge
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cleanPin = String(body.pin ?? body.owner_pin ?? body.staff_pin ?? '').trim();
    if (!isEnterableStaffPin(cleanPin)) {
      return res.status(400).json({
        success: false,
        code: 'PIN_REQUIRED',
        error: 'Enter A Valid Owner Or Manager PIN To Run ID Retention Purge',
      });
    }

    const pinGate = await openPinGate(sb, {
      staff,
      venueId,
      tag: 'compliance/id-retention-purge',
    });
    if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);

    const pinStaff = await verifyPin(venueId, cleanPin);
    if (!pinStaff || pinStaff.is_active === false || String(pinStaff.venue_id) !== String(venueId)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(401).json({
        success: false,
        code: 'INVALID_PIN',
        error: 'Invalid Owner Or Manager PIN',
      });
    }
    if (!hasRole(pinStaff, MANAGER_ROLES)) {
      const down = await pinGate.fail();
      if (down) return sendPinRefusal(res, down);
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN_PIN_ROLE',
        error: 'Owner Or Manager PIN Is Required To Purge Member ID Images',
      });
    }

    if (retentionDays === null || retentionDays < 30 || !cutoffIso) {
      return res.status(400).json({
        success: false,
        code: 'RETENTION_NOT_CONFIGURED',
        error: 'Configure An ID Retention Period Of At Least 30 Days Before Running Purge',
      });
    }

    const { eligible, error: eligErr } = await fetchEligibleMembers(sb, venueId, cutoffIso, nowIso);
    if (eligErr) {
      console.warn('[compliance/id-retention-purge] eligible query error:', eligErr.message || eligErr);
      return res.status(500).json({ success: false, error: 'Could Not Load Eligible Members For Purge' });
    }

    const batch = eligible.slice(0, PURGE_BATCH_LIMIT);
    let purgedCount = 0;
    let failedCount = 0;

    for (const member of batch) {
      const pathsToRemove = [member.id_front_storage_path, member.id_back_storage_path].filter((p) =>
        isMemberIdObjectPathForVenue(p, venueId, member.id)
      );

      if (pathsToRemove.length > 0) {
        const rmRes = await removeMemberIdImages(sb, pathsToRemove);
        if (rmRes.error) {
          console.warn('[compliance/id-retention-purge] storage delete failed for member:', member.id, rmRes.error.message || rmRes.error);
          failedCount += 1;
          continue;
        }
      }

      const { error: updateErr } = await sb
        .from('commander_members')
        .update({
          id_front_storage_path: null,
          id_back_storage_path: null,
          id_images_captured_at: null,
          updated_at: nowIso,
        })
        .eq('id', member.id)
        .eq('venue_id', venueId);

      if (updateErr) {
        console.warn('[compliance/id-retention-purge] db clear failed for member:', member.id, updateErr.message || updateErr);
        failedCount += 1;
        continue;
      }
      purgedCount += 1;
    }

    const remainingEligible = Math.max(0, eligible.length - purgedCount);
    const verifierName = pinStaff.display_name || pinStaff.name || 'Manager';

    await recordStaffAction({
      staff,
      req,
      category: 'compliance',
      action: 'id_retention_purge',
      targetType: 'venue',
      targetId: venueId,
      targetName: 'Member ID Retention Purge',
      changes: {
        id_retention_days: retentionDays,
        purged_count: purgedCount,
        failed_count: failedCount,
        remaining_eligible: remainingEligible,
        verifier_id: pinStaff.id,
        verifier_name: verifierName,
      },
      metadata: {
        id_retention_days: retentionDays,
        purged_count: purgedCount,
        failed_count: failedCount,
        remaining_eligible: remainingEligible,
        verifier_id: pinStaff.id,
        verifier_name: verifierName,
      },
      message: `ID Retention Purge Completed (${purgedCount} Purged)`,
      detail: `Purged ${purgedCount} expired member ID image set(s) (${failedCount} failed, ${remainingEligible} remaining; ${retentionDays}-day policy verified by ${verifierName})`,
    });

    return res.status(200).json({
      success: true,
      data: {
        id_retention_days: retentionDays,
        cutoff_iso: cutoffIso,
        purged_count: purgedCount,
        failed_count: failedCount,
        remaining_eligible: remainingEligible,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] compliance/id-retention-purge:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
