/**
 * The offline queue entry points that screens load on demand (2026-12-11).
 * Importing this narrow module instead of offlineQueue.js keeps webpack's
 * unused-export removal working for the pages that import the queue directly (a
 * dynamic import of offlineQueue.js itself kept all of its exports in every
 * chunk that carries it).
 */
import { generateCashierUuid } from '../../components/commander/cashier/cashierPageBasics';
import { offlineWriteContext } from './offlineContext';
import { enqueueIdbMutation, listIdbMutations } from './offlineQueue';

export { enqueueIdbMutation, resolveOfflineActionUrl } from './offlineQueue';

const REFUSED_STATUSES = new Set(['banned', 'suspended', 'self_excluded']);

/**
 * The one way a member check-in is saved while the internet is down (the card
 * scanner on any page, and Check In on the Members page). A member with a
 * check-in already waiting is not queued again, so a scan followed by a press
 * is one visit. The server counts `operationId` once
 * (pages/api/members/checkin.js) and applies the door rules when it is sent.
 */
export async function queueOfflineCheckin(member, operationId) {
  const context = offlineWriteContext();
  if (!context) return { ok: false, error: 'Sign In Again To Save Check-Ins Offline' };
  if (!member?.id) return { ok: false, error: 'Member Not Found' };
  if (member.is_banned || member.is_suspended || member.self_excluded || member.is_self_excluded
    || REFUSED_STATUSES.has(String(member.membership_status || '').toLowerCase())) {
    return { ok: false, error: 'Check-In Refused: This Member Is Restricted' };
  }
  const waiting = (await listIdbMutations()).some((item) => item.action_type === 'member_checkin'
    && item.staff_context === context && String(item.body?.member_id) === String(member.id));
  if (waiting) return { ok: true, alreadyQueued: true };
  const id = operationId || generateCashierUuid();
  const last = String(member.last_name || '').trim();
  const saved = await enqueueIdbMutation({
    id,
    idempotency_key: id,
    action_type: 'member_checkin',
    body: { member_id: member.id, operation_id: id },
    // First name and initial: enough for staff to know the row.
    label: `Check In ${[String(member.first_name || '').trim(), last && `${last[0].toUpperCase()}.`].filter(Boolean).join(' ') || 'Member'}`,
  });
  return saved ? { ok: true } : { ok: false, error: 'This Check-In Could Not Be Saved Offline' };
}
