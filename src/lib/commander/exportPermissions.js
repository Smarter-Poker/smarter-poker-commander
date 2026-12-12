/**
 * Role-Scoped Export Permissions & Chained Download Audit Log (Round 4 — Item #10)
 *
 * Central policy matrix mapping every Commander export/report type to the
 * staff roles authorized to generate or download it, plus a chained audit
 * writer that logs every export into `commander_audit_logs` (which the DB
 * trigger `commander_audit_logs_zchain` links into the venue's SHA-256 hash chain).
 */
import { logAudit } from './audit';
import { normalizeAuditCategory } from './auditCategory';

const OPERATIONAL_EXPORT_ROLES = Object.freeze([
  'floor',
  'supervisor',
  'dualrate',
  'manager',
  'gm',
  'owner',
  'admin',
]);

const FINANCIAL_EXPORT_ROLES = Object.freeze([
  'manager',
  'cage',
  'gm',
  'owner',
  'admin',
]);

const COMPLIANCE_EXPORT_ROLES = Object.freeze([
  'manager',
  'gm',
  'owner',
  'admin',
]);

const RESTRICTED_DEFAULT_ROLES = Object.freeze([
  'owner',
  'gm',
  'admin',
]);

/**
 * Explicit role matrix per export type.
 * Lower roles (dealer, brush, cashier, staff, security) are blocked from all
 * exports; floor/supervisor are restricted to operational exports only and
 * cannot download financial, tax, Title 31, or regulatory audit packs.
 */
export const EXPORT_ROLE_POLICY = Object.freeze({
  // Operational / Floor tier
  waitlist: OPERATIONAL_EXPORT_ROLES,
  waitlist_history: OPERATIONAL_EXPORT_ROLES,
  table_utilization: OPERATIONAL_EXPORT_ROLES,
  hendon_mob: OPERATIONAL_EXPORT_ROLES,
  tournaments: OPERATIONAL_EXPORT_ROLES,
  analytics: OPERATIONAL_EXPORT_ROLES,
  promotions: OPERATIONAL_EXPORT_ROLES,

  // Financial / Cage / Managerial tier
  daily_summary: FINANCIAL_EXPORT_ROLES,
  revenue: FINANCIAL_EXPORT_ROLES,
  cash_transactions: FINANCIAL_EXPORT_ROLES,
  cashier_ledger: FINANCIAL_EXPORT_ROLES,
  title31: FINANCIAL_EXPORT_ROLES,
  ctr_filings: FINANCIAL_EXPORT_ROLES,
  staff_activity: FINANCIAL_EXPORT_ROLES,
  players: FINANCIAL_EXPORT_ROLES,
  members: FINANCIAL_EXPORT_ROLES,
  member_roster: FINANCIAL_EXPORT_ROLES,
  sessions: FINANCIAL_EXPORT_ROLES,
  comps: FINANCIAL_EXPORT_ROLES,
  accounting_journal: FINANCIAL_EXPORT_ROLES,
  full_backup: FINANCIAL_EXPORT_ROLES,

  // Sensitive Tax & Regulatory Audit tier (blocks floor, supervisor, cashier, cage, dealer, brush, staff)
  board_packet: COMPLIANCE_EXPORT_ROLES,
  tax_compliance: COMPLIANCE_EXPORT_ROLES,
  w2g: COMPLIANCE_EXPORT_ROLES,
  tax_w2g: COMPLIANCE_EXPORT_ROLES,
  tax_packet: COMPLIANCE_EXPORT_ROLES,
  regulatory_audit_pack: COMPLIANCE_EXPORT_ROLES,
  regulatory_packet: COMPLIANCE_EXPORT_ROLES,
  audit_logs: COMPLIANCE_EXPORT_ROLES,
  audit_witness: COMPLIANCE_EXPORT_ROLES,
});

/** Normalize an export type identifier to a policy lookup key. */
export function normalizeExportType(exportType) {
  return String(exportType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/** Allowed roles for an export type (fails closed to owner/gm/admin for unknown types). */
export function requiredRolesForExport(exportType) {
  const key = normalizeExportType(exportType);
  return EXPORT_ROLE_POLICY[key] || RESTRICTED_DEFAULT_ROLES;
}

/**
 * Pure check of whether `staff` may run or download `exportType`.
 * Returns `{ allowed, requiredRoles, role, exportType }`.
 */
export function assertExportPermission(staff, exportType) {
  const key = normalizeExportType(exportType);
  const requiredRoles = [...requiredRolesForExport(key)];
  const role = staff && typeof staff === 'object'
    ? String(staff.role || '').trim().toLowerCase()
    : '';
  const allowed = Boolean(role) && requiredRoles.includes(role);
  return {
    allowed,
    requiredRoles,
    role: role || null,
    exportType: key,
  };
}

/**
 * Convenience route guard: writes HTTP 403 and returns `true` when blocked,
 * or returns `false` when permitted.
 */
export function denyExportPermission(res, staff, exportType, label = 'This Export') {
  const check = assertExportPermission(staff, exportType);
  if (check.allowed) return false;
  res.status(403).json({
    success: false,
    error: {
      code: 'EXPORT_FORBIDDEN',
      message: `${label} Is Not Permitted For Your Role`,
      export_type: check.exportType,
      role: check.role,
      required_roles: check.requiredRoles,
    },
  });
  return true;
}

function extractRequestMeta(req) {
  const ip = req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim()
    || req?.socket?.remoteAddress
    || null;
  const userAgent = req?.headers?.['user-agent'] || null;
  const requestId = req?.headers?.['x-request-id'] || null;
  return { ip, userAgent, requestId };
}

/**
 * Record an export download/generation event in `commander_audit_logs`.
 * The table's `before insert` trigger (`commander_audit_logs_zchain`) links
 * every row into the venue's tamper-evident SHA-256 hash chain.
 *
 * Writes directly via the passed Supabase service-role client when `.insert` is
 * available, falling back to `logAudit` if the passed mock client does not
 * implement `.insert`. Never throws to break an authorized download, while
 * always logging structured warnings on write errors.
 */
export async function logExportAudit(
  supabase,
  {
    venueId,
    staff,
    exportType,
    format = 'csv',
    dateFrom = null,
    dateTo = null,
    rowCount = 0,
    action = 'export_download',
    targetType = 'export',
    targetId = null,
    metadata = {},
    req = null,
  } = {}
) {
  const parsedVenueId = Number(venueId ?? staff?.venue_id);
  const safeVenueId = Number.isInteger(parsedVenueId) && parsedVenueId > 0 ? parsedVenueId : null;
  const staffId = staff?.id != null ? String(staff.id) : null;
  // Never fall back to staff.id for user_id (auditActorAndWaitlistPosition.law).
  const userId = staff?.user_id || staff?.linked_user_id || null;
  const actorName = staff?.display_name || staff?.name || staff?.role || 'Staff';
  const actorRole = staff?.role ? String(staff.role).toLowerCase() : null;
  const normalizedType = normalizeExportType(exportType || 'unknown');
  const safeFormat = String(format || 'json').trim().toLowerCase().slice(0, 32);
  const safeRowCount = Number.isFinite(Number(rowCount)) ? Math.max(0, Math.trunc(Number(rowCount))) : 0;
  const { ip, userAgent, requestId } = extractRequestMeta(req);

  const meta = {
    export_type: normalizedType,
    format: safeFormat,
    date_from: dateFrom ? String(dateFrom) : null,
    date_to: dateTo ? String(dateTo) : null,
    row_count: safeRowCount,
    actor_role: actorRole,
    ...metadata,
  };

  const row = {
    venue_id: safeVenueId,
    staff_id: staffId,
    user_id: userId,
    actor_type: 'staff',
    actor_name: actorName,
    action: String(action || 'export_download').slice(0, 80),
    action_category: normalizeAuditCategory('export'),
    target_type: String(targetType || 'export').slice(0, 64),
    target_id: targetId != null ? String(targetId).slice(0, 120) : normalizedType,
    target_name: `${normalizedType}:${safeFormat}`,
    status: 'success',
    ip_address: ip,
    user_agent: userAgent,
    request_id: requestId,
    metadata: meta,
  };

  try {
    const query = supabase && typeof supabase.from === 'function'
      ? supabase.from('commander_audit_logs')
      : null;

    if (query && typeof query.insert === 'function') {
      const { error } = await query.insert(row);
      if (error) {
        console.warn('[exportPermissions] Audit insert warning:', error.message || error);
        return { ok: false, error: error.message || 'Audit Insert Failed', row };
      }
      return { ok: true, row };
    }

    // Fallback when caller provides a read-only mock client without .insert().
    await logAudit({
      venueId: safeVenueId,
      userId,
      staffId,
      actorType: 'staff',
      action: row.action,
      actionCategory: 'export',
      targetType: row.target_type,
      targetId: row.target_id,
      targetName: row.target_name,
      metadata: meta,
      req,
    });
    return { ok: true, via: 'logAudit', row };
  } catch (err) {
    console.warn('[exportPermissions] Audit log warning:', err?.message || err);
    return { ok: false, error: err?.message || 'Audit Log Error', row };
  }
}

export default {
  EXPORT_ROLE_POLICY,
  normalizeExportType,
  requiredRolesForExport,
  assertExportPermission,
  denyExportPermission,
  logExportAudit,
};
