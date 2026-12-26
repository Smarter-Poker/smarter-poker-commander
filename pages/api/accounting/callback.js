/**
 * GET /api/commander/accounting/callback
 * Where Intuit and Xero send the browser back after sign-in. This is the
 * redirect URI registered with both apps:
 *   ${COMMANDER_PUBLIC_ORIGIN}/api/commander/accounting/callback
 *
 * The browser arrives without the staff session header, so the signed state
 * is the authority: it must verify (HMAC, 10 minute expiry), and the staff it
 * names must STILL be an active owner or manager of that venue. Then the code
 * is exchanged, the tokens are stored encrypted, and the browser goes back to
 * /commander/exports?accounting=<provider>-connected (or -failed).
 * Nothing about the tokens or the code is logged or shown.
 */
import crypto from 'node:crypto';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { logAction } from '../../../src/lib/commander/audit';
import { MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { verifyOAuthState } from '../../../src/lib/commander/accountingTokens';
import {
  accountingProviders, CONNECTIONS_TABLE, getAccountingSupabase, isConnected, isProviderId, readConnection, sealTokens, sendError,
} from '../../../src/lib/commander/accountingServer';

const EXPORTS_PATH = '/commander/exports';
const ACCOUNTING_OAUTH_NONCE_COOKIE = 'commander_accounting_oauth_nonce';
const ACCOUNTING_OAUTH_NONCE_COOKIE_ALIAS = 'commander_acct_oauth_nonce';

function clearNonceCookie(res) {
  const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${ACCOUNTING_OAUTH_NONCE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api; Max-Age=0${secureFlag}`,
    `${ACCOUNTING_OAUTH_NONCE_COOKIE_ALIAS}=; Path=/api/commander/accounting; Max-Age=0; HttpOnly; SameSite=Lax${secureFlag}`,
  ]);
}

function readCookieValue(req, name) {
  const raw = String(req?.headers?.cookie || '');
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return '';
}

function readNonceCookie(req) {
  const primary = readCookieValue(req, ACCOUNTING_OAUTH_NONCE_COOKIE);
  if (primary) return primary;
  const alias = readCookieValue(req, ACCOUNTING_OAUTH_NONCE_COOKIE_ALIAS);
  return alias || null;
}

function verifyStateNonceCookie(cookieNonce, stateNonce) {
  if (typeof cookieNonce !== 'string' || !cookieNonce || typeof stateNonce !== 'string' || !stateNonce) {
    return false;
  }
  const a = Buffer.from(cookieNonce, 'utf8');
  const b = Buffer.from(stateNonce, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function back(res, outcome, reason) {
  clearNonceCookie(res);
  const q = new URLSearchParams({ accounting: outcome });
  if (reason) q.set('reason', reason);
  res.setHeader('Location', `${EXPORTS_PATH}?${q.toString()}`);
  return res.status(302).end();
}

/** Resolve the staff member's access level for connecting/overwriting venue books. */
export async function resolveStaffConnectAccess(supabase, venueId, staffId) {
  const { data: rows, error } = await supabase
    .from('commander_staff')
    .select('id, venue_id, role, is_active')
    .eq('id', staffId)
    .eq('venue_id', venueId)
    .eq('is_active', true)
    .limit(1);
  if (error) throw error;
  const row = Array.isArray(rows) ? rows[0] : null;
  if (row) {
    const role = String(row.role || '').toLowerCase();
    return {
      allowed: MANAGER_ROLES.includes(role),
      isOwner: role === 'owner',
    };
  }
  // An owner signed in by platform account (no staff row): their live subscription.
  const { data: subs, error: subErr } = await supabase
    .from('commander_subscriptions')
    .select('id')
    .eq('owner_id', staffId)
    .eq('venue_id', venueId)
    .in('status', ['active', 'trialing'])
    .limit(1);
  if (subErr) throw subErr;
  const hasOwnerSub = Array.isArray(subs) && subs.length > 0;
  return { allowed: hasOwnerSub, isOwner: hasOwnerSub };
}

/** The staff named in the state may still connect this venue's books. */
export async function staffMayConnect(supabase, venueId, staffId) {
  const access = await resolveStaffConnectAccess(supabase, venueId, staffId);
  return access.allowed;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, LIMITS.auth)) return;

  const query = req.query || {};
  const verdict = verifyOAuthState(typeof query.state === 'string' ? query.state : '');
  const cookieNonce = readNonceCookie(req);
  clearNonceCookie(res);
  if (!verdict.ok || !isProviderId(verdict.provider)) return back(res, 'connect-failed', verdict.code || 'STATE_TAMPERED');
  const requiresCookieBinding =
    verdict.cookieBound
    || String(verdict.nonce || '').startsWith('cb_')
    || cookieNonce !== null;
  if (requiresCookieBinding) {
    if (!verifyStateNonceCookie(cookieNonce, verdict.nonce)) {
      return back(res, 'connect-failed', 'STATE_NONCE_MISMATCH');
    }
  }
  const provider = verdict.provider;
  const venueId = parseInt(verdict.venueId, 10);
  if (!Number.isInteger(venueId)) return back(res, `${provider}-failed`, 'STATE_TAMPERED');
  // The owner pressed Cancel / Deny at the provider.
  if (query.error) return back(res, `${provider}-failed`, 'DENIED');
  if (typeof query.code !== 'string' || !query.code) return back(res, `${provider}-failed`, 'NO_CODE');

  const impl = accountingProviders()[provider];
  if (!impl.isConfigured()) return back(res, `${provider}-failed`, 'NOT_CONFIGURED');

  try {
    const supabase = getAccountingSupabase();
    const access = await resolveStaffConnectAccess(supabase, venueId, verdict.staffId);
    if (!access.allowed) {
      return back(res, `${provider}-failed`, 'NOT_ALLOWED');
    }
    const previous = await readConnection(supabase, venueId, provider);
    if (isConnected(previous) && !access.isOwner) {
      return back(res, `${provider}-failed`, 'OWNER_REQUIRED');
    }
    const got = await impl.exchangeCode(query.code, query);
    // Reconnecting the same organisation keeps the account mapping; another
    // organisation has another chart of accounts, so its mapping starts empty.
    const keepMap = previous && previous.external_org_id === got.external_org_id && previous.account_map
      ? previous.account_map
      : {};
    const now = new Date().toISOString();
    const { error } = await supabase
      .from(CONNECTIONS_TABLE)
      .upsert({
        venue_id: venueId,
        provider,
        external_org_id: got.external_org_id,
        org_name: got.org_name,
        ...sealTokens(venueId, provider, got),
        token_expires_at: got.token_expires_at,
        account_map: keepMap,
        connected_by: verdict.staffId,
        connected_at: now,
        disconnected_at: null,
      }, { onConflict: 'venue_id,provider' });
    if (error) throw error;
    try {
      await logAction({ action: 'accounting_connect', category: 'export' }, {
        venueId,
        staffId: verdict.staffId,
        targetType: CONNECTIONS_TABLE,
        targetId: `${venueId}:${provider}`,
        targetName: got.org_name,
        metadata: { provider, org_name: got.org_name },
        req,
      });
    } catch { /* audit is best effort */ }
    return back(res, `${provider}-connected`);
  } catch (err) {
    console.warn('[accounting/callback] connect failed:', provider, err?.code || 'error');
    return back(res, `${provider}-failed`, err?.code === 'NO_ORGANIZATION' ? 'NO_ORGANIZATION' : 'EXCHANGE_FAILED');
  }
}
