/**
 * Sister-Venue Operator Coalition Security Alerts API
 * GET  /api/commander/responsible-gaming/coalition-alerts?venue_id=...
 * POST /api/commander/responsible-gaming/coalition-alerts
 *   - action: 'toggle_opt_in' { opted_in?, operator_group_id?, operator_group_label? }
 *   - action: 'broadcast_alert' { category, severity, summary }
 *
 * Security & Privacy Guarantees:
 * - Opt-in ONLY: alerts are shared exclusively across venues sharing the exact
 *   same `operator_group_id` with `opted_in === true`.
 * - Zero Raw PII Leakage: strips emails, phone numbers, SSNs, and long numeric IDs
 *   before persistence and never stores member PII fields on coalition alert records.
 * - Full Audit Trail: writes immutable audit rows to `commander_audit_logs`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

export const VALID_COALITION_CATEGORIES = [
  'trespass',
  'angle_shooting',
  'counterfeit_chips',
  'collusion',
  'other',
];

export const VALID_COALITION_SEVERITIES = ['low', 'medium', 'high', 'critical'];

const MAX_STORED_ALERTS = 50;
const MAX_SUMMARY_LENGTH = 400;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('responsible-gaming/coalition-alerts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizeCategory(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VALID_COALITION_CATEGORIES.includes(clean) ? clean : '';
}

export function normalizeSeverity(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return VALID_COALITION_SEVERITIES.includes(clean) ? clean : '';
}

function sanitizeGroupId(raw, venueId) {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return clean || `operator-group-${String(venueId)}`;
}

/**
 * Strip potential raw PII (emails, phone numbers, SSNs, long numeric IDs)
 * before storing or sharing an operator coalition alert summary.
 */
export function sanitizeCoalitionSummary(raw) {
  const trimmed = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[Redacted Email]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[Redacted ID]')
    .replace(/(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[Redacted Phone]')
    .replace(/\b\d{9,19}\b/g, '[Redacted Number]')
    .slice(0, MAX_SUMMARY_LENGTH);
}

function extractCoalitionConfig(deskCustomization, venueId, venueName) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  const raw = tcConfig.coalition && typeof tcConfig.coalition === 'object' ? tcConfig.coalition : {};
  return {
    opted_in: Boolean(raw.opted_in),
    operator_group_id: sanitizeGroupId(raw.operator_group_id, venueId),
    operator_group_label: String(raw.operator_group_label || '').trim().slice(0, 80)
      || `${venueName || 'Venue'} Operator Coalition`,
    updated_at: raw.updated_at || null,
    alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
  };
}

function sanitizePublicAlert(rawAlert, fallbackGroupId) {
  if (!rawAlert || typeof rawAlert !== 'object') return null;
  const summary = sanitizeCoalitionSummary(rawAlert.summary);
  if (!summary) return null;
  return {
    id: String(rawAlert.id || ''),
    category: normalizeCategory(rawAlert.category) || 'other',
    severity: normalizeSeverity(rawAlert.severity) || 'medium',
    summary,
    origin_venue_id: rawAlert.origin_venue_id ?? null,
    origin_venue_name: String(rawAlert.origin_venue_name || 'Sister Venue').slice(0, 80),
    operator_group_id: String(rawAlert.operator_group_id || fallbackGroupId),
    created_at: rawAlert.created_at || new Date().toISOString(),
    created_by_role: String(rawAlert.created_by_role || 'staff').slice(0, 32),
    status: rawAlert.status === 'resolved' ? 'resolved' : 'active',
  };
}

async function resolveVenueName(supabase, venueId) {
  try {
    const { data, error } = await supabase
      .from('poker_venues')
      .select('name')
      .eq('id', venueId)
      .maybeSingle();
    if (error) {
      console.warn('[Coalition Alerts] Venue name lookup warning:', error.message || error);
      return '';
    }
    return data?.name ? String(data.name).trim() : '';
  } catch {
    return '';
  }
}

async function loadGroupAlerts(supabase, venueId, coalitionConfig) {
  if (!coalitionConfig.opted_in) {
    return { alerts: [], sister_venue_count: 0 };
  }

  const groupId = coalitionConfig.operator_group_id;
  const seenIds = new Set();
  const merged = [];
  const optedInVenueIds = new Set([String(venueId)]);

  const pushAlert = (rawAlert) => {
    const clean = sanitizePublicAlert(rawAlert, groupId);
    if (!clean || !clean.id || clean.status !== 'active') return;
    if (clean.operator_group_id !== groupId) return;
    if (seenIds.has(clean.id)) return;
    seenIds.add(clean.id);
    merged.push(clean);
  };

  coalitionConfig.alerts.forEach(pushAlert);

  try {
    const { data: settingsRows, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization')
      .limit(200);
    if (settingsErr) {
      console.warn('[Coalition Alerts] Sister venue query warning:', settingsErr.message || settingsErr);
    }

    const candidates = (Array.isArray(settingsRows) ? settingsRows : []).filter((row) => {
      if (!row || String(row.venue_id) === String(venueId)) return false;
      const other = row.desk_customization?.tc_config?.coalition;
      if (!other || typeof other !== 'object' || other.opted_in !== true) return false;
      return sanitizeGroupId(other.operator_group_id, row.venue_id) === groupId;
    });
    // Route audit 2026-12-10 (CMD-G): the group id is text a room sets for
    // itself (the default is `operator-group-<venue id>`), so naming another
    // room's id put this room in that room's coalition: it read the other
    // room's alerts and its own alerts showed there. A sister venue is now a
    // room run by the same operator (an owner in common).
    const sisters = await sameOperatorVenueIds(supabase, venueId, candidates.map((row) => row.venue_id));
    candidates.forEach((row) => {
      if (!sisters.has(String(row.venue_id))) return;
      const other = row.desk_customization.tc_config.coalition;
      optedInVenueIds.add(String(row.venue_id));
      (Array.isArray(other.alerts) ? other.alerts : []).forEach(pushAlert);
    });
  } catch (err) {
    console.warn('[Coalition Alerts] Sister venue merge warning:', err?.message || err);
  }

  merged.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return {
    alerts: merged.slice(0, MAX_STORED_ALERTS),
    sister_venue_count: optedInVenueIds.size,
  };
}

/**
 * The candidate venues that share an owner with `venueId`: an owner staff
 * row (user_id or linked_user_id) or an active subscription owner. Any read
 * error answers "none": a coalition that cannot be checked shares nothing.
 */
export async function sameOperatorVenueIds(supabase, venueId, candidateIds) {
  const ids = Array.from(new Set((candidateIds || []).map(String)));
  if (ids.length === 0) return new Set();
  const all = [String(venueId), ...ids];
  const [staffRes, subRes] = await Promise.all([
    supabase.from('commander_staff').select('venue_id, user_id, linked_user_id').in('venue_id', all).eq('role', 'owner').eq('is_active', true),
    supabase.from('commander_subscriptions').select('venue_id, owner_id').in('venue_id', all).in('status', ['active', 'trialing']),
  ]);
  if (staffRes.error || subRes.error) return new Set();
  const owners = new Map();
  const add = (v, u) => {
    if (!u) return;
    const key = String(v);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(String(u));
  };
  for (const r of staffRes.data || []) { add(r.venue_id, r.user_id); add(r.venue_id, r.linked_user_id); }
  for (const r of subRes.data || []) add(r.venue_id, r.owner_id);
  const mine = owners.get(String(venueId)) || new Set();
  const out = new Set();
  for (const id of ids) {
    const theirs = owners.get(id);
    if (theirs && [...theirs].some((u) => mine.has(u))) out.add(id);
  }
  return out;
}

async function writeCoalitionAudit(supabase, { venueId, staff, action, targetId, metadata }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.warn('[Coalition Alerts] Staff lookup warning:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action,
      action_category: normalizeAuditCategory('security'),
      target_type: 'coalition_alert',
      target_id: targetId ? String(targetId) : String(venueId),
      metadata: {
        category_detail: 'security',
        ...metadata,
        staff_role: staff?.role || 'staff',
        pii_redacted: true,
      },
    });
    if (error) {
      console.warn('[Coalition Alerts] Audit log insert warning:', error.message || error);
    }
  } catch (err) {
    console.warn('[Coalition Alerts] Audit log exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = req.method === 'GET'
      ? await guardStaff(req, res)
      : await guardWriteStaff(req, res);
    if (!staff) return;
    // Route audit 2026-12-10 (CMD-G): the coalition card is on the
    // Responsible Gaming page (owner and manager). Any staff session could
    // read the alerts, opt the room in or out, and broadcast to sister rooms.
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Sister-Venue Coalition Alerts')) return;

    const venueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Sister-Venue Coalition Alerts')) return;

    const supabase = getSupabase();

    const [{ data: settingsRow, error: fetchErr }, venueName] = await Promise.all([
      supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle(),
      resolveVenueName(supabase, venueId),
    ]);

    if (fetchErr) {
      console.warn('[Coalition Alerts] Settings lookup error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Coalition Settings' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const coalition = extractCoalitionConfig(currentDesk, venueId, venueName);

    if (req.method === 'GET') {
      const { alerts, sister_venue_count } = await loadGroupAlerts(supabase, venueId, coalition);
      return res.status(200).json({
        success: true,
        data: {
          opted_in: coalition.opted_in,
          operator_group_id: coalition.operator_group_id,
          operator_group_label: coalition.operator_group_label,
          sister_venue_count,
          alerts,
        },
      });
    }

    // POST - toggle_opt_in or broadcast_alert
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim();
    const nowIso = new Date().toISOString();

    if (action === 'toggle_opt_in') {
      const nextOptedIn = typeof body.opted_in === 'boolean' ? body.opted_in : !coalition.opted_in;
      const nextGroupId = body.operator_group_id !== undefined
        ? sanitizeGroupId(body.operator_group_id, venueId)
        : coalition.operator_group_id;
      const nextGroupLabel = body.operator_group_label !== undefined && String(body.operator_group_label).trim()
        ? String(body.operator_group_label).trim().slice(0, 80)
        : coalition.operator_group_label;

      const updatedCoalition = {
        ...coalition,
        opted_in: nextOptedIn,
        operator_group_id: nextGroupId,
        operator_group_label: nextGroupLabel,
        updated_at: nowIso,
      };

      // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
      // version read (the new value was computed from it; 409 when another save
      // landed in between). The rest of desk_customization is not rewritten.
      const deskSave = await patchDeskKeyIfUnchanged(supabase, {
        venueId: venueId,
        readRow: settingsRow || null,
        path: ['tc_config', 'coalition'],
        value: updatedCoalition,
        updatedBy: staff.id || null,
      });
      if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      const upsertErr = deskSave.error || null;

      if (upsertErr) {
        console.warn('[Coalition Alerts] Opt-in upsert error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Update Coalition Opt-In' });
      }

      await writeCoalitionAudit(supabase, {
        venueId,
        staff,
        action: nextOptedIn ? 'coalition_opt_in_enabled' : 'coalition_opt_in_disabled',
        targetId: nextGroupId,
        metadata: {
          opted_in: nextOptedIn,
          operator_group_id: nextGroupId,
          operator_group_label: nextGroupLabel,
        },
      });

      const { alerts, sister_venue_count } = await loadGroupAlerts(supabase, venueId, updatedCoalition);
      return res.status(200).json({
        success: true,
        data: {
          opted_in: nextOptedIn,
          operator_group_id: nextGroupId,
          operator_group_label: nextGroupLabel,
          sister_venue_count,
          alerts,
        },
      });
    }

    if (action === 'broadcast_alert') {
      if (!coalition.opted_in) {
        return res.status(400).json({
          success: false,
          error: 'Enable Sister-Venue Coalition Opt-In Before Broadcasting Alerts',
        });
      }

      const category = normalizeCategory(body.category);
      const severity = normalizeSeverity(body.severity);
      const summary = sanitizeCoalitionSummary(body.summary);

      if (!category) {
        return res.status(400).json({ success: false, error: 'Valid Alert Category Required' });
      }
      if (!severity) {
        return res.status(400).json({ success: false, error: 'Valid Alert Severity Required' });
      }
      if (!summary || summary.length < 5) {
        return res.status(400).json({
          success: false,
          error: 'Non-Empty Alert Summary Required (At Least 5 Characters)',
        });
      }

      const alertRecord = {
        id: crypto.randomUUID(),
        category,
        severity,
        summary,
        origin_venue_id: venueId,
        origin_venue_name: venueName || staff.venue_name || 'Origin Venue',
        operator_group_id: coalition.operator_group_id,
        created_at: nowIso,
        created_by_role: String(staff.role || 'staff').slice(0, 32),
        status: 'active',
      };

      const nextAlerts = [alertRecord, ...coalition.alerts].slice(0, MAX_STORED_ALERTS);
      const updatedCoalition = {
        ...coalition,
        alerts: nextAlerts,
        updated_at: nowIso,
      };

      // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
      // version read (the new value was computed from it; 409 when another save
      // landed in between). The rest of desk_customization is not rewritten.
      const deskSave = await patchDeskKeyIfUnchanged(supabase, {
        venueId: venueId,
        readRow: settingsRow || null,
        path: ['tc_config', 'coalition'],
        value: updatedCoalition,
        updatedBy: staff.id || null,
      });
      if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      const upsertErr = deskSave.error || null;

      if (upsertErr) {
        console.warn('[Coalition Alerts] Broadcast upsert error:', upsertErr);
        return res.status(500).json({ success: false, error: 'Failed To Broadcast Coalition Alert' });
      }

      await writeCoalitionAudit(supabase, {
        venueId,
        staff,
        action: 'coalition_alert_broadcast',
        targetId: alertRecord.id,
        metadata: {
          alert_id: alertRecord.id,
          category,
          severity,
          operator_group_id: coalition.operator_group_id,
        },
      });

      const { alerts, sister_venue_count } = await loadGroupAlerts(supabase, venueId, updatedCoalition);
      return res.status(201).json({
        success: true,
        data: {
          alert: alertRecord,
          opted_in: true,
          operator_group_id: coalition.operator_group_id,
          operator_group_label: coalition.operator_group_label,
          sister_venue_count,
          alerts,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported Action. Use Toggle Opt-In Or Broadcast Alert',
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Coalition Alerts:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
