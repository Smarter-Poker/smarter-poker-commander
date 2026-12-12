/**
 * QuickBooks Online and Xero connectors for posting the day's journal
 * (2026-12-11, round 3 lane 8).
 *
 * Every HTTP call goes through the `fetchImpl` given to createAccountingProviders
 * (default: the global fetch at call time), so tests drive both providers with
 * doubles and nothing here ever reaches the real APIs under test.
 *
 * A provider is "configured" only when its app keys, the token encryption key
 * and the public origin (for the redirect URI) are all present. Until then the
 * Exports page shows Needs App Keys and every route refuses with NOT_CONFIGURED.
 *
 * Endpoints (checked against the providers' documentation, 2026-12-11):
 *   Intuit  authorize  https://appcenter.intuit.com/connect/oauth2
 *           token      https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer
 *           revoke     https://developer.api.intuit.com/v2/oauth2/tokens/revoke
 *           API        https://quickbooks.api.intuit.com (sandbox: sandbox-quickbooks.api.intuit.com)
 *                      /v3/company/{realmId}/journalentry, /query, /companyinfo/{realmId}
 *   Xero    authorize  https://login.xero.com/identity/connect/authorize
 *           token      https://identity.xero.com/connect/token
 *           revoke     https://identity.xero.com/connect/revocation
 *           tenants    https://api.xero.com/connections
 *           API        https://api.xero.com/api.xro/2.0/ManualJournals, /Accounts
 *
 * Xero scopes: apps created on or after 2 March 2026 may only request the
 * granular scopes (the broad accounting.transactions is refused for them), so
 * the default asks for accounting.manualjournals + accounting.settings.read +
 * offline_access. XERO_SCOPES overrides it for an older app.
 *
 * No token ever appears in an error message: provider error bodies are reduced
 * to their human message, truncated.
 */

export const PROVIDER_IDS = Object.freeze(['quickbooks', 'xero']);
export const PROVIDER_LABELS = Object.freeze({ quickbooks: 'QuickBooks Online', xero: 'Xero' });
export const CALLBACK_PATH = '/api/commander/accounting/callback';
export const QBO_MINOR_VERSION = '75';
export const DEFAULT_XERO_SCOPES = 'offline_access accounting.manualjournals accounting.settings.read';

const INTUIT_AUTHORIZE = 'https://appcenter.intuit.com/connect/oauth2';
const INTUIT_TOKEN = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const INTUIT_REVOKE = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
const QBO_API = 'https://quickbooks.api.intuit.com';
const QBO_SANDBOX_API = 'https://sandbox-quickbooks.api.intuit.com';
const XERO_AUTHORIZE = 'https://login.xero.com/identity/connect/authorize';
const XERO_TOKEN = 'https://identity.xero.com/connect/token';
const XERO_REVOKE = 'https://identity.xero.com/connect/revocation';
const XERO_CONNECTIONS = 'https://api.xero.com/connections';
const XERO_API = 'https://api.xero.com/api.xro/2.0';

export class AccountingProviderError extends Error {
  /**
   * @param {string} code      machine code (PROVIDER_REJECTED, PROVIDER_UNREACHABLE, TOKEN_REVOKED, ...)
   * @param {string} message   Title Case, token-free
   * @param {object} [opts]
   * @param {number} [opts.status]     provider HTTP status
   * @param {boolean} [opts.ambiguous] true when the provider may have acted (network loss, 5xx, 429)
   */
  constructor(code, message, { status = null, ambiguous = false } = {}) {
    super(message);
    this.name = 'AccountingProviderError';
    this.code = code;
    this.status = status;
    this.ambiguous = ambiguous;
  }
}

function clean(value, max = 240) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function basicAuth(id, secret) {
  return `Basic ${Buffer.from(`${id}:${secret}`, 'utf8').toString('base64')}`;
}

function originFrom(env) {
  const raw = String(env.COMMANDER_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return '';
    return u.origin;
  } catch {
    return '';
  }
}

function toCents(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round((v + Number.EPSILON) * 100) : NaN;
}

function money(cents) {
  return Number((cents / 100).toFixed(2));
}

function expiresAtFrom(nowMs, expiresIn) {
  const secs = Number(expiresIn);
  return new Date(nowMs + (Number.isFinite(secs) && secs > 0 ? secs : 1800) * 1000).toISOString();
}

/** The `authentication_event_id` claim of a Xero access token (a JWT), or null. */
export function xeroAuthEventId(accessToken) {
  try {
    const part = String(accessToken || '').split('.')[1];
    if (!part) return null;
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return claims && claims.authentication_event_id ? String(claims.authentication_event_id) : null;
  } catch {
    return null;
  }
}

function qboErrorText(body) {
  const err = body?.Fault?.Error?.[0] || body?.fault?.error?.[0];
  if (err) return clean([err.Message || err.message, err.Detail || err.detail].filter(Boolean).join(': '));
  if (body?.error_description) return clean(body.error_description);
  if (typeof body?.error === 'string') return clean(body.error);
  return '';
}

function xeroErrorText(body) {
  const ve = body?.Elements?.[0]?.ValidationErrors?.[0]?.Message;
  if (ve) return clean(ve);
  if (body?.Detail) return clean(body.Detail);
  if (body?.Message) return clean(body.Message);
  if (body?.error_description) return clean(body.error_description);
  if (typeof body?.error === 'string') return clean(body.error);
  if (body?.Title) return clean(body.Title);
  return '';
}

/**
 * Validate and price the lines before any provider sees them: every line has
 * exactly one positive side, a mapped provider account, and the debits equal
 * the credits to the cent.
 */
export function checkJournalLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new AccountingProviderError('EMPTY_JOURNAL', 'No Money Lines To Post');
  }
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    const d = toCents(line?.debit || 0);
    const c = toCents(line?.credit || 0);
    if (!Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0 || (d > 0) === (c > 0)) {
      throw new AccountingProviderError('BAD_LINE', 'Each Journal Line Needs One Debit Or One Credit');
    }
    debits += d;
    credits += c;
  }
  if (debits !== credits) {
    throw new AccountingProviderError('UNBALANCED', 'Debits Do Not Equal Credits');
  }
  return { debitCents: debits, creditCents: credits };
}

export function createAccountingProviders({ env = process.env, fetchImpl = null, now = () => Date.now() } = {}) {
  const doFetch = (...args) => {
    const f = fetchImpl || globalThis.fetch;
    if (typeof f !== 'function') throw new AccountingProviderError('PROVIDER_UNREACHABLE', 'No Network Client');
    return f(...args);
  };

  const redirectUri = () => {
    const origin = originFrom(env);
    return origin ? `${origin}${CALLBACK_PATH}` : '';
  };

  const tokenKeyPresent = () => {
    const raw = String(env.ACCOUNTING_TOKEN_KEY || '').trim();
    if (!raw) return false;
    try { return Buffer.from(raw, 'base64').length === 32; } catch { return false; }
  };

  /**
   * One HTTP exchange. Network loss is ambiguous (the provider may have acted);
   * 5xx and 429 are ambiguous; any other non-2xx is a definite rejection.
   */
  async function request(url, init, describe, errorText) {
    let res;
    try {
      res = await doFetch(url, init);
    } catch {
      throw new AccountingProviderError('PROVIDER_UNREACHABLE', `${describe}: Provider Did Not Answer`, { ambiguous: true });
    }
    let body = null;
    const text = await res.text().catch(() => '');
    if (text) {
      try { body = JSON.parse(text); } catch { body = null; }
    }
    if (!res.ok) {
      const detail = errorText(body);
      const ambiguous = res.status >= 500 || res.status === 429 || res.status === 408;
      const code = res.status === 401 || res.status === 403 ? 'PROVIDER_UNAUTHORIZED' : 'PROVIDER_REJECTED';
      throw new AccountingProviderError(code, `${describe} Failed (${res.status})${detail ? `: ${detail}` : ''}`, { status: res.status, ambiguous });
    }
    return body || {};
  }

  async function tokenRequest(url, form, clientId, clientSecret, errorText, describe) {
    const body = await request(url, {
      method: 'POST',
      headers: {
        Authorization: basicAuth(clientId, clientSecret),
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form).toString(),
    }, describe, errorText).catch((err) => {
      // A refused refresh token means the connection has to be made again.
      if (err.status === 400 || err.status === 401) {
        throw new AccountingProviderError('TOKEN_REVOKED', `${describe} Refused. Connect Again.`, { status: err.status });
      }
      throw err;
    });
    if (!body.access_token) throw new AccountingProviderError('PROVIDER_REJECTED', `${describe}: No Access Token Returned`);
    return body;
  }

  // ── QuickBooks Online ────────────────────────────────────────────────────
  const qboId = () => String(env.QBO_CLIENT_ID || '').trim();
  const qboSecret = () => String(env.QBO_CLIENT_SECRET || '').trim();
  const qboBase = () => (String(env.QBO_ENVIRONMENT || '').trim().toLowerCase() === 'sandbox' ? QBO_SANDBOX_API : QBO_API);

  const qboApi = (conn, path, init = {}, describe = 'QuickBooks Request') => request(
    `${qboBase()}/v3/company/${encodeURIComponent(conn.external_org_id)}${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${conn.access_token}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    },
    describe,
    qboErrorText,
  );

  const quickbooks = {
    id: 'quickbooks',
    label: PROVIDER_LABELS.quickbooks,
    requiredEnv: ['QBO_CLIENT_ID', 'QBO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN'],
    missingEnv() {
      const missing = [];
      if (!qboId()) missing.push('QBO_CLIENT_ID');
      if (!qboSecret()) missing.push('QBO_CLIENT_SECRET');
      if (!tokenKeyPresent()) missing.push('ACCOUNTING_TOKEN_KEY');
      if (!originFrom(env)) missing.push('COMMANDER_PUBLIC_ORIGIN');
      return missing;
    },
    isConfigured() { return this.missingEnv().length === 0; },
    redirectUri,
    /** Accounts are referenced by Intuit's account Id. */
    accountRefField: 'id',
    authorizeUrl(state) {
      const q = new URLSearchParams({
        client_id: qboId(),
        response_type: 'code',
        scope: 'com.intuit.quickbooks.accounting',
        redirect_uri: redirectUri(),
        state,
      });
      return `${INTUIT_AUTHORIZE}?${q.toString()}`;
    },
    async exchangeCode(code, query = {}) {
      const realmId = String(query.realmId || '').trim();
      if (!/^[0-9]{1,32}$/.test(realmId)) throw new AccountingProviderError('NO_ORGANIZATION', 'QuickBooks Did Not Name A Company');
      const tok = await tokenRequest(INTUIT_TOKEN, {
        grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri(),
      }, qboId(), qboSecret(), qboErrorText, 'QuickBooks Sign-In');
      const conn = { access_token: tok.access_token, external_org_id: realmId };
      let orgName = null;
      try {
        const info = await qboApi(conn, `/companyinfo/${encodeURIComponent(realmId)}?minorversion=${QBO_MINOR_VERSION}`, { method: 'GET' }, 'QuickBooks Company Lookup');
        orgName = info?.CompanyInfo?.CompanyName || null;
      } catch {
        orgName = null; // The connection still stands; the card shows the company id.
      }
      return {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || null,
        token_expires_at: expiresAtFrom(now(), tok.expires_in),
        external_org_id: realmId,
        org_name: orgName ? clean(orgName, 120) : `QuickBooks Company ${realmId}`,
      };
    },
    async refresh(conn) {
      if (!conn?.refresh_token) throw new AccountingProviderError('TOKEN_REVOKED', 'QuickBooks Connection Expired. Connect Again.');
      const tok = await tokenRequest(INTUIT_TOKEN, {
        grant_type: 'refresh_token', refresh_token: conn.refresh_token,
      }, qboId(), qboSecret(), qboErrorText, 'QuickBooks Token Refresh');
      return {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || conn.refresh_token,
        token_expires_at: expiresAtFrom(now(), tok.expires_in),
      };
    },
    async listAccounts(conn) {
      const query = encodeURIComponent('select * from Account where Active = true maxresults 1000');
      const body = await qboApi(conn, `/query?query=${query}&minorversion=${QBO_MINOR_VERSION}`, { method: 'GET' }, 'QuickBooks Accounts');
      const list = Array.isArray(body?.QueryResponse?.Account) ? body.QueryResponse.Account : [];
      return list
        .filter((a) => a && a.Id)
        .map((a) => ({
          id: String(a.Id),
          code: a.AcctNum ? String(a.AcctNum) : '',
          name: String(a.FullyQualifiedName || a.Name || a.Id),
          type: String(a.AccountType || ''),
        }))
        .sort((x, y) => x.name.localeCompare(y.name));
    },
    /** lines: [{ debit, credit, memo, provider_account: { id, code, name } }] */
    async postJournal(conn, lines, { dateKey, venueName, docNumber, idempotencyKey } = {}) {
      checkJournalLines(lines);
      const payload = {
        TxnDate: dateKey,
        DocNumber: String(docNumber || '').slice(0, 21) || undefined,
        PrivateNote: clean(`Club Commander Close Day Journal - ${venueName || 'Poker Room'} (${dateKey})`, 4000),
        Line: lines.map((line, i) => {
          const debit = toCents(line.debit || 0);
          const credit = toCents(line.credit || 0);
          return {
            Id: String(i),
            Description: clean(line.memo || '', 4000),
            Amount: money(debit > 0 ? debit : credit),
            DetailType: 'JournalEntryLineDetail',
            JournalEntryLineDetail: {
              PostingType: debit > 0 ? 'Debit' : 'Credit',
              AccountRef: { value: String(line.provider_account.id), name: line.provider_account.name || undefined },
            },
          };
        }),
      };
      const q = new URLSearchParams({ minorversion: QBO_MINOR_VERSION });
      if (idempotencyKey) q.set('requestid', String(idempotencyKey).slice(0, 50));
      const body = await qboApi(conn, `/journalentry?${q.toString()}`, { method: 'POST', body: JSON.stringify(payload) }, 'QuickBooks Journal Entry');
      const ref = body?.JournalEntry?.Id;
      if (!ref) throw new AccountingProviderError('PROVIDER_REJECTED', 'QuickBooks Did Not Return A Journal Entry Id', { ambiguous: true });
      return { provider_ref: String(ref) };
    },
    async revoke(conn) {
      const token = conn?.refresh_token || conn?.access_token;
      if (!token) return false;
      await request(INTUIT_REVOKE, {
        method: 'POST',
        headers: { Authorization: basicAuth(qboId(), qboSecret()), Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }, 'QuickBooks Revoke', qboErrorText);
      return true;
    },
  };

  // ── Xero ─────────────────────────────────────────────────────────────────
  const xeroId = () => String(env.XERO_CLIENT_ID || '').trim();
  const xeroSecret = () => String(env.XERO_CLIENT_SECRET || '').trim();
  const xeroScopes = () => String(env.XERO_SCOPES || '').trim() || DEFAULT_XERO_SCOPES;

  const xeroApi = (conn, path, init = {}, describe = 'Xero Request') => request(
    `${XERO_API}${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${conn.access_token}`,
        'xero-tenant-id': String(conn.external_org_id),
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    },
    describe,
    xeroErrorText,
  );

  const xero = {
    id: 'xero',
    label: PROVIDER_LABELS.xero,
    requiredEnv: ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET', 'ACCOUNTING_TOKEN_KEY', 'COMMANDER_PUBLIC_ORIGIN'],
    missingEnv() {
      const missing = [];
      if (!xeroId()) missing.push('XERO_CLIENT_ID');
      if (!xeroSecret()) missing.push('XERO_CLIENT_SECRET');
      if (!tokenKeyPresent()) missing.push('ACCOUNTING_TOKEN_KEY');
      if (!originFrom(env)) missing.push('COMMANDER_PUBLIC_ORIGIN');
      return missing;
    },
    isConfigured() { return this.missingEnv().length === 0; },
    redirectUri,
    /** Manual journal lines name the account by its Code. */
    accountRefField: 'code',
    authorizeUrl(state) {
      const q = new URLSearchParams({
        response_type: 'code',
        client_id: xeroId(),
        redirect_uri: redirectUri(),
        scope: xeroScopes(),
        state,
      });
      return `${XERO_AUTHORIZE}?${q.toString()}`;
    },
    async exchangeCode(code) {
      const tok = await tokenRequest(XERO_TOKEN, {
        grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri(),
      }, xeroId(), xeroSecret(), xeroErrorText, 'Xero Sign-In');
      const list = await request(XERO_CONNECTIONS, {
        method: 'GET',
        headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json' },
      }, 'Xero Organisation Lookup', xeroErrorText);
      const orgs = (Array.isArray(list) ? list : []).filter((c) => c && c.tenantId && (!c.tenantType || c.tenantType === 'ORGANISATION'));
      // The organisation just authorised shares the token's auth event id;
      // otherwise the most recently connected organisation.
      const eventId = xeroAuthEventId(tok.access_token);
      const chosen = (eventId && orgs.find((c) => String(c.authEventId) === eventId))
        || [...orgs].sort((a, b) => String(b.createdDateUtc || '').localeCompare(String(a.createdDateUtc || '')))[0];
      if (!chosen) throw new AccountingProviderError('NO_ORGANIZATION', 'Xero Did Not Name An Organisation');
      return {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || null,
        token_expires_at: expiresAtFrom(now(), tok.expires_in),
        external_org_id: String(chosen.tenantId),
        org_name: clean(chosen.tenantName || 'Xero Organisation', 120),
      };
    },
    async refresh(conn) {
      if (!conn?.refresh_token) throw new AccountingProviderError('TOKEN_REVOKED', 'Xero Connection Expired. Connect Again.');
      const tok = await tokenRequest(XERO_TOKEN, {
        grant_type: 'refresh_token', refresh_token: conn.refresh_token,
      }, xeroId(), xeroSecret(), xeroErrorText, 'Xero Token Refresh');
      return {
        access_token: tok.access_token,
        refresh_token: tok.refresh_token || conn.refresh_token,
        token_expires_at: expiresAtFrom(now(), tok.expires_in),
      };
    },
    async listAccounts(conn) {
      const body = await xeroApi(conn, '/Accounts', { method: 'GET' }, 'Xero Accounts');
      const list = Array.isArray(body?.Accounts) ? body.Accounts : [];
      return list
        // A manual journal names its account by Code: an account without one cannot take a line.
        .filter((a) => a && a.Code && (!a.Status || a.Status === 'ACTIVE'))
        .map((a) => ({
          id: String(a.AccountID || a.Code),
          code: String(a.Code),
          name: String(a.Name || a.Code),
          type: String(a.Type || ''),
        }))
        .sort((x, y) => x.code.localeCompare(y.code, undefined, { numeric: true }));
    },
    async postJournal(conn, lines, { dateKey, venueName, idempotencyKey } = {}) {
      checkJournalLines(lines);
      const payload = {
        ManualJournals: [{
          Narration: clean(`Club Commander Close Day Journal - ${venueName || 'Poker Room'} (${dateKey})`, 4000),
          Date: dateKey,
          Status: 'POSTED',
          LineAmountTypes: 'NoTax',
          JournalLines: lines.map((line) => {
            const signed = toCents(line.debit || 0) - toCents(line.credit || 0);
            return {
              LineAmount: money(signed),
              AccountCode: String(line.provider_account.code),
              Description: clean(line.memo || '', 4000),
            };
          }),
        }],
      };
      const headers = idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey).slice(0, 128) } : {};
      const body = await xeroApi(conn, '/ManualJournals', { method: 'POST', headers, body: JSON.stringify(payload) }, 'Xero Manual Journal');
      const ref = body?.ManualJournals?.[0]?.ManualJournalID;
      if (!ref) throw new AccountingProviderError('PROVIDER_REJECTED', 'Xero Did Not Return A Manual Journal Id', { ambiguous: true });
      return { provider_ref: String(ref) };
    },
    async revoke(conn) {
      const token = conn?.refresh_token;
      if (!token) return false;
      await request(XERO_REVOKE, {
        method: 'POST',
        headers: { Authorization: basicAuth(xeroId(), xeroSecret()), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      }, 'Xero Revoke', xeroErrorText);
      return true;
    },
  };

  return { quickbooks, xero };
}

export function getAccountingProvider(id, deps) {
  if (!PROVIDER_IDS.includes(id)) return null;
  return createAccountingProviders(deps)[id];
}

export default { PROVIDER_IDS, PROVIDER_LABELS, createAccountingProviders, getAccountingProvider, checkJournalLines };
