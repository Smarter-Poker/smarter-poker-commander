// @ts-check
/**
 * Record a staff change in both places a manager looks for it:
 *   - the audit trail (commander_audit_logs, through logAudit), shown in
 *     Reports > Staff Activity and the audit exports;
 *   - the room Activity Log (commander_activity_log), shown on /commander/activity
 *     as a "Staff Action" event.
 *
 * Found 2026-12-07 (wave-2 QA D-7): incidents, shift handoffs, schedule shifts,
 * dealer roster changes, room presets, logo uploads and claim links changed the
 * room with no record of who did it. Never throws: a failed record is logged and
 * the change itself is not undone.
 */
import { createClient } from '../supabaseServerClient';
import { logAudit } from './audit';
import { requireServiceRoleKey } from './serviceRoleKey';

/** @type {any} */
let _sb = null;
function sb() {
  if (!_sb) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staffAudit');
    _sb = createClient(url, key);
  }
  return _sb;
}

export const STAFF_ACTION_EVENT = 'staff_action';
const SAFE_COMPLIANCE_ACTIVITY_META_KEYS = Object.freeze([
  'target_name',
  'side',
  'verifier_id',
  'verifier_name',
]);

/**
 * The activity-log row for a staff action (pure, for tests).
 * @param {Record<string, any>} [params]
 */
export function buildStaffActivityRow({
  staff = null,
  message = '',
  detail = '',
  tableNumber = null,
  category = null,
  action = null,
  targetType = null,
  targetId = null,
  targetName = null,
  metadata = null,
} = {}) {
  const n = tableNumber !== undefined && tableNumber !== null && tableNumber !== '' ? parseInt(String(tableNumber), 10) : null;
  const srcMeta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  /** @type {Record<string, any>} */
  const activityMeta = {
    category: category || null,
    action: action || null,
    target_type: targetType || null,
    target_id: targetId != null ? String(targetId) : null,
  };
  for (const key of SAFE_COMPLIANCE_ACTIVITY_META_KEYS) {
    const val = srcMeta[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      activityMeta[key] = typeof val === 'string' ? val.slice(0, 200) : String(val).slice(0, 200);
    }
  }
  if (!activityMeta.target_name && targetName) {
    activityMeta.target_name = String(targetName).slice(0, 200);
  }
  return {
    venue_id: Number(staff?.venue_id),
    event_type: STAFF_ACTION_EVENT,
    message: String(message || 'Staff Action').slice(0, 500),
    detail: detail ? String(detail).slice(0, 500) : '',
    actor_id: staff?.id || null,
    actor_name: staff?.display_name || staff?.name || null,
    table_number: n !== null && Number.isFinite(n) ? n : null,
    metadata: activityMeta,
  };
}

/**
 * @param {Record<string, any>} [params]
 */
export async function recordStaffAction({
  staff = null,
  req = null,
  category = null,
  action = null,
  targetType = null,
  targetId = null,
  targetName = null,
  changes = null,
  metadata = null,
  message = '',
  detail = '',
  tableNumber = null,
} = {}) {
  if (!staff?.venue_id) return;
  const actorName = staff?.display_name || staff?.name || null;
  const userId = staff?.user_id || staff?.linked_user_id || null;
  const mergedMeta = {
    ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}),
    ...(targetName ? { target_name: targetName } : {}),
    ...(actorName ? { actor_name: actorName } : {}),
  };
  try {
    await logAudit({
      venueId: staff.venue_id,
      userId,
      staffId: staff.id || null,
      action,
      actionCategory: category,
      targetType,
      targetId,
      targetName,
      changes: changes || null,
      metadata: mergedMeta,
      req,
    });
  } catch (err) {
    console.warn('[staffAudit] audit log warning:', /** @type {any} */ (err)?.message || err);
  }
  try {
    const row = buildStaffActivityRow({
      staff,
      message,
      detail,
      tableNumber,
      category,
      action,
      targetType,
      targetId,
      targetName,
      metadata: mergedMeta,
    });
    const { error } = await sb().from('commander_activity_log').insert(row);
    if (error) console.warn('[staffAudit] activity log warning:', error.message || error);
  } catch (err) {
    console.warn('[staffAudit] activity log warning:', /** @type {any} */ (err)?.message || err);
  }
}
