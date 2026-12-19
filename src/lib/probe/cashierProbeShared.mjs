/** Small pieces every part of the cashier probe uses (cashierProbe.mjs, 2026-12-18). */
export const PROBE_VOID_REASON = 'Cashier Probe Undo';

export const toCents = (v) => Math.round((Number(v) || 0) * 100);
export const instant = (v) => (v ? new Date(v).getTime() : null);

export function errorCode(body) {
  if (!body || typeof body !== 'object') return null;
  if (typeof body.code === 'string') return body.code;
  if (body.error && typeof body.error === 'object' && typeof body.error.code === 'string') return body.error.code;
  return null;
}

function errorText(body) {
  if (!body || typeof body !== 'object') return '';
  const e = body.error;
  if (typeof e === 'string') return e;
  if (e && typeof e.message === 'string') return e.message;
  return typeof body.message === 'string' ? body.message : '';
}

export function describe(res) {
  const code = errorCode(res?.body);
  const text = errorText(res?.body);
  return `HTTP ${res?.status ?? 'none'}${code ? ` ${code}` : ''}${text ? ` - ${text}` : ''}`.slice(0, 240);
}

/** A failed step for a route that did not answer as it should. */
export const refusedStep = (res, code) => ({ ok: false, detail: describe(res), code: errorCode(res?.body) || code });
export const answeredOk = (res, status = 200) => res?.status === status && res?.body?.success === true;
/** Pass with `detail`, or fail listing every problem. */
export const verdict = (problems, code, detail) => (problems.length
  ? { ok: false, detail: problems.join('; '), code } : { detail });

export async function single(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'read failed');
  return data || null;
}
