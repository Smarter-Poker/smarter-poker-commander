// @ts-check
/**
 * Shared audit-actor resolver for `commander_audit_logs` inserts.
 *
 * `commander_audit_logs.staff_id` has an FK to `commander_staff(id)` whereas
 * Path-2 venue owners authenticated via Supabase Auth may not have a row in
 * `commander_staff` (their `staff.id` is their `profiles.id` / `auth.users.id`).
 * Inserting their owner UUID directly into `staff_id` fails FK constraint 23503
 * and silently drops audit rows.
 *
 * This helper resolves `{ staffId, userId, actorType }`:
 *  - Paired device / system actor -> `{ staffId: null, userId: null, actorType: 'api' }`
 *  - Real `commander_staff` row   -> `{ staffId: row.id, userId: linkedUserId, actorType: 'staff' }`
 *  - Owner / profile without row  -> `{ staffId: null, userId: ownerId, actorType: 'staff' }`
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveAuditActor(supabase, actor, opts = {}) {
  const fallbackActorType = opts.actorType || (actor?.isDevice || actor?.isTvDevice ? 'api' : 'staff');
  if (!actor || actor.isDevice || actor.isTvDevice) {
    return { staffId: null, userId: null, actorType: 'api' };
  }

  const rawId = typeof actor === 'string' ? actor : actor.id;
  const linkedUser =
    typeof actor === 'object'
      ? (actor.user_id || actor.linked_user_id || null)
      : null;
  let userId = linkedUser && UUID_RE.test(String(linkedUser)) ? String(linkedUser) : null;

  if (!rawId || !UUID_RE.test(String(rawId))) {
    return { staffId: null, userId, actorType: fallbackActorType };
  }

  const candidateId = String(rawId);
  if (!supabase || typeof supabase.from !== 'function') {
    return { staffId: null, userId: userId || candidateId, actorType: fallbackActorType };
  }

  try {
    const query = supabase.from('commander_staff').select('id').eq('id', candidateId);
    const result = typeof query?.maybeSingle === 'function'
      ? await query.maybeSingle()
      : await query.single();
    if (result?.error) {
      return { staffId: null, userId: userId || candidateId, actorType: fallbackActorType };
    }
    if (result?.data?.id) {
      return { staffId: result.data.id, userId, actorType: fallbackActorType };
    }
    return { staffId: null, userId: userId || candidateId, actorType: fallbackActorType };
  } catch {
    return { staffId: null, userId: userId || candidateId, actorType: fallbackActorType };
  }
}

export default resolveAuditActor;
