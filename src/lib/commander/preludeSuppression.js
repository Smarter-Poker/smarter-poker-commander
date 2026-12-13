const reasons = new Set(['opt_out','unknown_recipient','carrier_disconnect']);

/** The original provider request/event owns this durable safety transition. */
export async function recordPreludeSuppression(db, phone, reason, messageId = null, options = {}) {
  if (typeof phone !== 'string' || !/^\+[1-9]\d{9,14}$/.test(phone) || !reasons.has(reason)) {
    return { success:false };
  }
  try {
    const payload = {p_phone:phone,p_reason:reason,p_message:messageId};
    if (db && typeof db.rpc === 'function') {
      const {data,error} = await db.rpc('commander_record_prelude_suppression',payload);
      return {success:!error && data?.success === true};
    }
    const env = options.env || process.env;
    const base = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !key) return {success:false};
    const response = await (options.fetchImpl || globalThis.fetch)(String(base).replace(/\/+$/, '') + '/rest/v1/rpc/commander_record_prelude_suppression', {
      method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(5000),
    });
    if (!response.ok) return {success:false};
    const data = await response.json();
    return {success:data?.success === true};
  } catch { return {success:false}; }
}
