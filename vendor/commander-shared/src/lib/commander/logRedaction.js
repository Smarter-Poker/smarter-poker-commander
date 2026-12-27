/**
 * Log redaction for server error handlers & diagnostics.
 *
 * Strips JWTs, Bearer tokens, Supabase/Stripe/GitHub secret keys, HMAC staff
 * session signatures (`sig`), staff/admin PINs, passwords, SSNs/TINs, and
 * secret query parameters before text ever reaches stdout/stderr logs.
 */

const REDACT_RULES = [
  // Compact JWS / JWT (header.payload.signature)
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]'],
  // Authorization Bearer tokens
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  // Supabase secret keys, Stripe secret/webhook keys, GitHub PATs
  [/\b(?:sb_secret|sbp|sk_live|sk_test|rk_live|rk_test|whsec)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_KEY]'],
  // SSN / TIN patterns in error messages
  [/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED_TIN]'],
  // JSON-encoded PINs, passwords, tokens, secrets, TINs, and HMAC staff session sigs
  [
    /("(?:pin|pin_code|p_pin|duress_pin|staff_pin|admin_pin|new_pin|current_pin|tin|ssn|tax_id|password|secret|token|access_token|refresh_token|service_role_key|sig|x-staff-session|authorization)"\s*:\s*)"[^"]*"/gi,
    '$1"[REDACTED]"',
  ],
  // Numeric JSON PINs (e.g. {"pin": 1234})
  [
    /("(?:pin|pin_code|p_pin|duress_pin|staff_pin|admin_pin|new_pin|current_pin)"\s*:\s*)\d{3,12}\b/gi,
    '$1"[REDACTED]"',
  ],
  // Key=value or key: value forms in error strings and query params
  [
    /\b(pin|pin_code|p_pin|duress_pin|staff_pin|admin_pin|tin|ssn|password|secret|access_token|refresh_token|service_role_key|x-staff-session|sig)(\s*[:=]\s*)[^\s&;,}'"]+/gi,
    '$1$2[REDACTED]',
  ],
  // Short query params (?token=..., ?k=..., ?pin=...)
  [/([?&](?:token|key|secret|pin|k)=)[^&\s]+/gi, '$1[REDACTED]'],
];

/** Redact sensitive credentials, tokens, TINs, and PINs from a log string. */
export function redactSensitiveText(input) {
  let text = typeof input === 'string' ? input : String(input ?? '');
  for (const [pattern, replacement] of REDACT_RULES) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** Safe log summary for an unknown thrown error (never logs headers/body/secrets). */
export function redactErrorForLog(error) {
  const name = error instanceof Error && error.name ? String(error.name) : 'Error';
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unknown Error';
  return {
    name,
    message: redactSensitiveText(rawMessage || 'Unknown Error'),
  };
}

export default { redactSensitiveText, redactErrorForLog };
