/**
 * GET /api/commander/accounting/connect?provider=quickbooks|xero&venue_id=
 * Owner or manager. Answers with the provider's sign-in address carrying a
 * signed, 10 minute state (venue, provider, staff, nonce). The page fetches
 * this with the staff session header and then sends the browser there; with
 * `redirect=1` the route answers the 302 itself.
 */
import crypto from 'node:crypto';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { signOAuthState } from '../../../src/lib/commander/accountingTokens';
import {
  accountingProviders,
  getAccountingSupabase,
  isConnected,
  isProviderId,
  readConnection,
  sendError,
  venueIdFrom,
} from '../../../src/lib/commander/accountingServer';

export const ACCOUNTING_OAUTH_NONCE_COOKIE = 'commander_accounting_oauth_nonce';
export const ACCOUNTING_OAUTH_NONCE_COOKIE_ALIAS = 'commander_acct_oauth_nonce';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, LIMITS.auth)) return;
  const staff = await guardManager(req, res);
  if (!staff) return;
  if (staff?.override === true) {
    return sendError(res, 403, 'OVERRIDE_NOT_PERMITTED', 'Temporary Override Sessions Cannot Connect Accounting Integrations');
  }
  const provider = String(req.query?.provider || '');
  if (!isProviderId(provider)) return sendError(res, 400, 'UNKNOWN_PROVIDER', 'Unknown Accounting Provider');
  const venueId = venueIdFrom(req.query?.venue_id, staff);
  if (!venueId) return sendError(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  const impl = accountingProviders()[provider];
  if (!impl.isConfigured()) {
    return sendError(res, 503, 'NOT_CONFIGURED', `${impl.label} Needs App Keys`, { missing_env: impl.missingEnv() });
  }

  try {
    const supabase = getAccountingSupabase();
    const existing = await readConnection(supabase, venueId, provider);
    if (isConnected(existing) && String(staff.role || '').toLowerCase() !== 'owner') {
      return sendError(res, 403, 'FORBIDDEN', 'Only The Venue Owner May Overwrite An Active Accounting Connection');
    }

    const nonce = `cb_${crypto.randomBytes(16).toString('base64url')}`;
    const state = signOAuthState({ venueId, provider, staffId: staff.id, nonce, cookieBound: true });
    const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader('Set-Cookie', [
      `${ACCOUNTING_OAUTH_NONCE_COOKIE}=${nonce}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=600${secureFlag}`,
      `${ACCOUNTING_OAUTH_NONCE_COOKIE_ALIAS}=${encodeURIComponent(nonce)}; Path=/api/commander/accounting; Max-Age=600; HttpOnly; SameSite=Lax${secureFlag}`,
    ]);
    const url = impl.authorizeUrl(state);
    if (String(req.query?.redirect || '') === '1') {
      res.setHeader('Location', url);
      return res.status(302).end();
    }
    return res.status(200).json({ success: true, data: { provider, authorize_url: url } });
  } catch (err) {
    console.warn('[accounting/connect] failed:', provider, err?.code || 'error');
    return sendError(res, 500, 'SERVER_ERROR', 'Could Not Start The Connection');
  }
}
