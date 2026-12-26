/**
 * Safe Client API Error Sanitizer (`M-03`)
 *
 * Prevents leaking raw Postgres / PostgREST / stack-trace internals (`relation "..."`,
 * `column "..." does not exist`, `violates foreign key constraint`, `PGRST*`, file paths)
 * to client responses while preserving intentional domain messages raised by Commander
 * business-rule RPCs (`ERRCODE 22023` / `P0001`).
 */
const INTERNAL_DB_LEAK_RE =
  /\b(PGRST\d+|relation\s+"[^"]+"|column\s+"[^"]+"|violates\s+(?:foreign\s+key|check|unique|not-null)\s+constraint|syntax\s+error\s+at\s+or\s+near|permission\s+denied\s+for\s+(?:table|function|schema)|duplicate\s+key\s+value\s+violates|null\s+value\s+in\s+column|invalid\s+input\s+syntax\s+for\s+type|at\s+\/[A-Za-z0-9_./-]+:\d+)\b/i;

export function safeClientErrorMessage(errOrMessage, fallback = 'Operation Could Not Be Completed') {
  const raw =
    typeof errOrMessage === 'string'
      ? errOrMessage.trim()
      : typeof errOrMessage?.message === 'string'
        ? errOrMessage.message.trim()
        : '';
  if (!raw) return fallback;
  if (INTERNAL_DB_LEAK_RE.test(raw)) return fallback;
  if (raw.length > 240) return fallback;
  return raw;
}

export default { safeClientErrorMessage };
