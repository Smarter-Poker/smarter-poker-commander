// @ts-check
/**
 * Structured critical error logging & best-effort audit trail recording when a
 * financial balance rollback RPC fails. Ensures reconciliation alerts catch
 * orphaned comp or prepaid-time deductions and callers never silently discard
 * `{ error }` from a rollback RPC.
 */
export async function recordFinancialRollbackFailure(supabase, {
  route,
  action,
  venueId = null,
  staffId = null,
  actorName = null,
  memberId = null,
  sessionId = null,
  amount = null,
  minutes = null,
  idempotencyKey = null,
  error,
}) {
  const errCode = error?.code || null;
  const errMsg = error?.message || (typeof error === 'string' ? error : 'Rollback RPC Failed');
  const details = {
    route,
    action,
    venue_id: venueId,
    staff_id: staffId,
    member_id: memberId,
    session_id: sessionId,
    ...(amount !== null && amount !== undefined ? { amount } : {}),
    ...(minutes !== null && minutes !== undefined ? { minutes } : {}),
    ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    error_code: errCode,
    error_message: errMsg,
  };

  console.error(`[CRITICAL][${route}] Financial rollback failed — reconciliation required:`, details);

  if (!supabase || typeof supabase.from !== 'function') return false;
  try {
    const { error: auditErr } = await supabase
      .from('commander_audit_logs')
      .insert({
        venue_id: venueId,
        staff_id: staffId || null,
        actor_type: staffId ? 'staff' : 'system',
        actor_name: actorName || null,
        action,
        action_category: 'comp',
        target_type: 'commander_members',
        target_id: memberId ? String(memberId) : (sessionId ? String(sessionId) : null),
        target_name: sessionId ? `Session ${String(sessionId).slice(0, 8)}` : null,
        status: 'failure',
        error_message: String(errMsg).slice(0, 500),
        metadata: details,
      });
    if (auditErr) {
      console.error(`[CRITICAL][${route}] Failed to write rollback audit log:`, auditErr.message || auditErr);
      return false;
    }
    return true;
  } catch (auditThrown) {
    console.error(`[CRITICAL][${route}] Rollback audit log threw:`, auditThrown?.message || auditThrown);
    return false;
  }
}
