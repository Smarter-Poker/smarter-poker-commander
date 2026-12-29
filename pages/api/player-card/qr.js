// @ts-check
/**
 * Signed Player Card QR Minting API
 * GET /api/commander/player-card/qr
 *
 * Authenticates the Smarter.Poker player via Bearer JWT / session cookie
 * and mints a short-lived (5-minute window) HMAC-signed `CMDPLR1` QR payload
 * accepted across all Club Commander venue scanners (`lookupVenueMemberByScan`).
 */
import { guardUser } from '../../../src/lib/commander/auth';
import { mintPlayerCardQrToken } from '../../../src/lib/commander/playerCardQrToken';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const user = await guardUser(req, res);
    if (!user) return;

    const minted = mintPlayerCardQrToken(user.id);
    return res.status(200).json({
      success: true,
      data: minted,
    });
  } catch (/** @type {any} */ err) {
    try {
      reportApiError(err, req);
    } catch (/** @type {any} */ _loggingErr) {
      console.warn('[player-card/qr] reportApiError failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[player-card/qr] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Unable To Mint Player Card QR' },
      });
    }
  }
}
