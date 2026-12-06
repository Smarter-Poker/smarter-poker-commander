/**
 * Write guard: a database write whose result nobody reads cannot fail loudly.
 *
 * supabase-js never throws on a rejected write; it returns `{ error }`. A bare
 * `await supabase.from(t).update(...)` therefore discards the only signal that
 * the row was not saved. A 2026-12-06 audit found 87 such statements; three of
 * them (session checkout, promotion auto-expiry, kiosk entry count) were
 * hiding real rejections.
 *
 * Every best-effort write is wrapped: `noteWrite(await query, 'label')`.
 * A failure is logged and recorded in commander_system_log (action
 * `write_failed`) so the telemetry API and the operations digest can surface
 * it. The law test tests/unit/noUnreadWriteResult.law.test.js forbids a bare
 * awaited write.
 */
import { createClient } from '../supabaseServerClient';

let _client = null;
function recorder() {
  if (_client) return _client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  _client = createClient(url, key);
  return _client;
}

function venueIdOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Inspect a completed Supabase write. Returns the result unchanged so call
 * sites can keep using it. Never throws.
 *
 * @param {{ error?: object } | null | undefined} result
 * @param {string} label   stable identifier, e.g. 'sessions/checkout:commander_seats.update'
 * @param {{ venueId?: number | string }} [context]
 */
export function noteWrite(result, label, context = {}) {
  const error = result && typeof result === 'object' ? result.error : null;
  if (!error) return result;

  const summary = {
    label: String(label || 'unknown'),
    code: error.code || null,
    message: String(error.message || error).slice(0, 500),
  };
  console.error('[write-failed]', summary.label, summary.code || '', summary.message);

  try {
    const client = recorder();
    // The recorder's own failure is only logged: it must never recurse.
    if (client && !summary.label.includes('commander_system_log')) {
      Promise.resolve(
        client.from('commander_system_log').insert({
          venue_id: venueIdOf(context.venueId),
          action: 'write_failed',
          details: summary,
          performed_by_name: 'system',
        })
      ).then(
        (r) => { if (r?.error) console.error('[write-failed] recorder rejected:', r.error.message || r.error); },
        (e) => console.error('[write-failed] recorder threw:', e?.message || e)
      );
    }
  } catch (e) {
    console.error('[write-failed] recorder unavailable:', e?.message || e);
  }
  return result;
}

export default noteWrite;
