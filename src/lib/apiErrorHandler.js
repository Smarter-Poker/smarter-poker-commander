/**
 * Local API diagnostics and error responses with mandatory secret redaction.
 *
 * Overrides the vendored apiErrorHandler shim so every route's error logs
 * strip JWTs, Bearer tokens, staff session HMAC signatures, PINs, and service
 * role keys even if an upstream error message includes them.
 */
import { redactErrorForLog, redactSensitiveText } from './commander/logRedaction';

function routeOf(req) {
  if (typeof req?.url !== 'string') return 'unknown';
  return redactSensitiveText(req.url.split('?')[0]);
}

/** Logs only the redacted error summary and route, never headers, body or secrets. */
export function reportApiError(error, req) {
  try {
    const safe = redactErrorForLog(error);
    console.error('[API Error]', {
      route: routeOf(req),
      method: req?.method || 'unknown',
      name: safe.name,
      message: safe.message,
    });
  } catch { /* A broken console must not change the API response. */ }
}

/** Preserves handler results, safe production errors and already-sent responses. */
export function withApiErrorHandler(handler) {
  return async (req, res) => {
    try {
      return await handler(req, res);
    } catch (error) {
      reportApiError(error, req);
      if (!res.headersSent) {
        const safe = redactErrorForLog(error);
        return res.status(500).json({
          success: false,
          error: process.env.NODE_ENV === 'production'
            ? 'Internal Server Error'
            : safe.message || 'Internal Server Error',
        });
      }
      return undefined;
    }
  };
}

export default { reportApiError, withApiErrorHandler };
