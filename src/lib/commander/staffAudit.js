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

/** The activity-log row for a staff action (pure, for tests). */
export function buildStaffActivityRow({ staff, message, detail, tableNumber, category, action, targetType, targetId }) {
  const n = tableNumber !== undefined && tableNumber !== null && tableNumber !== '' ? parseInt(tableNumber, 10) : null;
  return {
    venue_id: Number(staff?.venue_id),
    event_type: STAFF_ACTION_EVENT,
    message: String(message || 'Staff Action').slice(0, 500),
    detail: detail ? String(detail).slice(0, 500) : '',
    actor_id: staff?.id || null,
    actor_name: staff?.display_name || staff?.name || null,
    table_number: Number.isFinite(n) ? n : null,
    metadata: {
      category: category || null,
      action: action || null,
      target_type: targetType || null,
      target_id: targetId != null ? String(targetId) : null,
    },
  };
}

export async function recordStaffAction({
  staff,
  req,
  category,
  action,
  targetType,
  targetId,
  targetName,
  changes,
  metadata,
  message,
  detail,
  tableNumber,
}) {
  if (!staff?.venue_id) return;
  const mergedMeta = {
    ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}),
    ...(targetName ? { target_name: targetName } : {}),
  };
  try {
    await logAudit({
      venueId: staff.venue_id,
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
    console.warn('[staffAudit] audit log warning:', err?.message || err);
  }
  try {
    const row = buildStaffActivityRow({ staff, message, detail, tableNumber, category, action, targetType, targetId });
    const { error } = await sb().from('commander_activity_log').insert(row);
    if (error) console.warn('[staffAudit] activity log warning:', error.message || error);
  } catch (err) {
    console.warn('[staffAudit] activity log warning:', err?.message || err);
  }
}
