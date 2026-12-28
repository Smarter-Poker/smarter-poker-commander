// @ts-check
/**
 * Role-Scoped Export Permissions & Chained Download Audit Log (Round 4 — Item #10)
 *
 * Central policy matrix mapping every Commander export/report type to the
 * staff roles authorized to generate or download it, plus a chained audit
 * writer that logs every export into `commander_audit_logs` via the safe
 * `log_audit_event` RPC (with strictly sanitized INET IP fallback so non-INET
 * strings can never cause silent audit drops).
 *
 * Kept free of top-level server/Node imports so client pages (e.g. /commander/exports)
 * can import the exact same single-source-of-truth role matrix without bundling
 * server credentials or Supabase clients.
 */
import { normalizeAuditCategory } from './auditCategory';

export const OPERATIONAL_EXPORT_ROLES = Object.freeze([
  'floor',
  'supervisor',
  'dualrate',
  'manager',
  'gm',
  'owner',
  'admin',
]);

export const FINANCIAL_EXPORT_ROLES = Object.freeze([
  'manager',
  'cage',
  'gm',
  'owner',
  'admin',
]);

export const COMPLIANCE_EXPORT_ROLES = Object.freeze([
  'manager',
  'gm',
  'owner',
  'admin',
]);

export const RESTRICTED_DEFAULT_ROLES = Object.freeze([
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
  gpi_poy: OPERATIONAL_EXPORT_ROLES,
  tournaments: OPERATIONAL_EXPORT_ROLES,
  promotions: OPERATIONAL_EXPORT_ROLES,

  // Financial / Cage / Managerial tier
  daily_summary: FINANCIAL_EXPORT_ROLES,
  revenue: FINANCIAL_EXPORT_ROLES,
  cash_transactions: FINANCIAL_EXPORT_ROLES,
  cashier_ledger: FINANCIAL_EXPORT_ROLES,
  staff_activity: FINANCIAL_EXPORT_ROLES,
  players: FINANCIAL_EXPORT_ROLES,
  members: FINANCIAL_EXPORT_ROLES,
  member_roster: FINANCIAL_EXPORT_ROLES,
  sessions: FINANCIAL_EXPORT_ROLES,
  comps: FINANCIAL_EXPORT_ROLES,
  accounting_journal: FINANCIAL_EXPORT_ROLES,
  full_backup: FINANCIAL_EXPORT_ROLES,

  // Sensitive Analytics, Title 31, Board Packet, Tax & Regulatory Audit tier (blocks floor, supervisor, dualrate, cashier, cage, dealer, brush, staff)
  analytics: COMPLIANCE_EXPORT_ROLES,
  title31: COMPLIANCE_EXPORT_ROLES,
  ctr_filings: COMPLIANCE_EXPORT_ROLES,
  board_packet: COMPLIANCE_EXPORT_ROLES,
  tax_compliance: COMPLIANCE_EXPORT_ROLES,
  w2g: COMPLIANCE_EXPORT_ROLES,
  tax_w2g: COMPLIANCE_EXPORT_ROLES,
  tax_events: COMPLIANCE_EXPORT_ROLES,
  tax_packet: COMPLIANCE_EXPORT_ROLES,
  regulatory_audit_pack: COMPLIANCE_EXPORT_ROLES,
  regulatory_packet: COMPLIANCE_EXPORT_ROLES,
  audit_logs: COMPLIANCE_EXPORT_ROLES,
  audit_witness: COMPLIANCE_EXPORT_ROLES,
  system_health_ops: COMPLIANCE_EXPORT_ROLES,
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

const IPV4_RE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_HEX_RE = /^[0-9a-f]{1,4}$/i;

function isValidIpv6(ip) {
  if (!ip || ip.length > 45 || !ip.includes(':')) return false;
  // Handle IPv4-mapped IPv6 like ::ffff:192.0.2.1
  let normalized = ip;
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!IPV4_RE.test(tail)) return false;
    normalized = `${normalized.slice(0, lastColon)}:0:0`;
  }
  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return false;
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    if (left.length + right.length >= 8) return false;
    return [...left, ...right].every((g) => IPV6_HEX_RE.test(g));
  }
  const groups = normalized.split(':');
  return groups.length === 8 && groups.every((g) => IPV6_HEX_RE.test(g));
}

/**
 * Strictly sanitize a raw IP header / socket address for Postgres `inet` columns.
 * Extracts the first entry from comma-separated x-forwarded-for, strips IPv4/IPv6
 * `:port` suffixes and zone IDs, and returns a valid IPv4/IPv6 string or `null`.
 */
export function sanitizeIpAddress(raw) {
  if (raw === null || raw === undefined) return null;
  let candidate = String(raw).split(',')[0].trim();
  if (!candidate) return null;

  // Strip surrounding quotes if present (e.g. Forwarded header values)
  candidate = candidate.replace(/^["']+|["']+$/g, '').trim();

  // Strip bracketed IPv6 with optional :port -> [2001:db8::1]:443
  const bracketMatch = candidate.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketMatch) {
    candidate = bracketMatch[1].trim();
  } else {
    // Strip IPv4 with :port -> 203.0.113.5:54321
    const ipv4PortMatch = candidate.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
    if (ipv4PortMatch) {
      candidate = ipv4PortMatch[1];
    }
  }

  // Strip IPv6 scope/zone identifier (e.g. fe80::1%en0)
  const pctIdx = candidate.indexOf('%');
  if (pctIdx !== -1) candidate = candidate.slice(0, pctIdx);

  if (IPV4_RE.test(candidate)) return candidate;
  if (isValidIpv6(candidate)) return candidate;
  return null;
}

function extractRequestMeta(req) {
  const rawIp = req?.headers?.['x-forwarded-for']
    || req?.socket?.remoteAddress
    || req?.connection?.remoteAddress
    || null;
  const ip = sanitizeIpAddress(rawIp);
  const userAgent = req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 500) : null;
  const requestId = req?.headers?.['x-request-id'] ? String(req.headers['x-request-id']).slice(0, 120) : null;
  return { ip, userAgent, requestId };
}

/**
 * Record an export download/generation event in `commander_audit_logs`.
 * Routes through `supabase.rpc('log_audit_event', ...)` first (which safely
 * resolves staff/user FK constraints, handles INET casting, and triggers the
 * venue's SHA-256 hash chain), falling back to a schema-safe direct insert with
 * strictly validated `ip_address` (IPv4/IPv6 or null) if the RPC is unavailable.
 * Logs a structured `console.error` if both paths fail.
 *
 * @param {any} supabase
 * @param {Record<string, any>} [opts]
 */
export async function logExportAudit(
  supabase,
  {
    venueId = null,
    staff = null,
    exportType = 'unknown',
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

  let rpcError = null;
  if (supabase && typeof supabase.rpc === 'function' && safeVenueId !== null) {
    try {
      const rpcRes = await supabase.rpc('log_audit_event', {
        p_venue_id: safeVenueId,
        p_user_id: userId,
        p_staff_id: staffId,
        p_actor_type: 'staff',
        p_action: row.action,
        p_action_category: row.action_category,
        p_target_type: row.target_type,
        p_target_id: row.target_id,
        p_changes: {},
        p_metadata: {
          ...meta,
          actor_name: actorName,
          target_name: row.target_name,
          ...(ip ? { ip_address: ip } : {}),
          ...(userAgent ? { user_agent: userAgent } : {}),
          ...(requestId ? { request_id: requestId } : {}),
        },
      });
      if (!rpcRes?.error) {
        return { ok: true, via: 'rpc', id: rpcRes?.data ?? null, row };
      }
      rpcError = rpcRes.error?.message || String(rpcRes.error);
    } catch (err) {
      rpcError = err?.message || String(err);
    }
  }

  let insertError = null;
  try {
    const query = supabase && typeof supabase.from === 'function'
      ? supabase.from('commander_audit_logs')
      : null;

    if (query && typeof query.insert === 'function') {
      const { error } = await query.insert(row);
      if (!error) {
        return { ok: true, via: 'insert', row };
      }
      insertError = error.message || String(error);
    } else {
      const { logAudit } = await import('./audit');
      const fallbackId = await logAudit({
        venueId: safeVenueId,
        userId,
        staffId,
        actorType: 'staff',
        action: row.action,
        actionCategory: 'export',
        targetType: row.target_type,
        targetId: row.target_id,
        targetName: row.target_name,
        changes: {},
        metadata: meta,
        req,
      });
      if (fallbackId !== null) {
        return { ok: true, via: 'logAudit', id: fallbackId, row };
      }
      insertError = 'logAudit returned null';
    }
  } catch (err) {
    insertError = err?.message || String(err);
  }

  console.error('[exportPermissions] Export audit write failed across RPC and fallback insert:', {
    venue_id: safeVenueId,
    action: row.action,
    export_type: normalizedType,
    format: safeFormat,
    rpc_error: rpcError,
    insert_error: insertError,
  });
  return { ok: false, error: insertError || rpcError || 'Audit Log Failed', row };
}

export default {
  OPERATIONAL_EXPORT_ROLES,
  FINANCIAL_EXPORT_ROLES,
  COMPLIANCE_EXPORT_ROLES,
  RESTRICTED_DEFAULT_ROLES,
  EXPORT_ROLE_POLICY,
  normalizeExportType,
  requiredRolesForExport,
  assertExportPermission,
  denyExportPermission,
  sanitizeIpAddress,
  logExportAudit,
};
