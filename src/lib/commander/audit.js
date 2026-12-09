/**
 * Audit logging (shim over the vendored commander-shared module).
 *
 * 2026-12-09 (security wave 5): the vendored module builds its client with
 * `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`, so with the
 * service key missing every audit write ran as the public anon role. The
 * writers here refuse first: with no service key they log the refusal and
 * return null, which is what the vendored writer returns for any failed write
 * (audit stays best effort and never fails the action it records). The key is
 * read at call time, never at import. Upstream fix:
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch.
 */
import {
  logAudit as sharedLogAudit,
  logAction as sharedLogAction,
} from '@smarter-poker/commander-shared/lib/commander/audit';
import { requireServiceRoleKey } from './serviceRoleKey';

export * from '@smarter-poker/commander-shared/lib/commander/audit';

function serviceKeyPresent(label) {
  try {
    requireServiceRoleKey(label);
    return true;
  } catch {
    return false;
  }
}

export async function logAudit(params) {
  if (!serviceKeyPresent('audit')) return null;
  return sharedLogAudit(params);
}

export async function logAction(auditAction, params) {
  if (!serviceKeyPresent('audit')) return null;
  return sharedLogAction(auditAction, params);
}
