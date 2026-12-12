/**
 * /api/commander/accounting/accounts?provider=&venue_id=   (owner or manager)
 *   GET  the provider's chart of accounts, Commander's accounts, the saved
 *        mapping, and which Commander accounts the post date's journal uses.
 *   PUT  { provider, venue_id, account_map: { <commander key>: <provider account id> } }
 *        saves the mapping. Every Commander account the post date's journal
 *        books to must be mapped. Each chosen id is checked against the
 *        provider's live chart; the stored name and code come from the
 *        provider, never from the browser.
 */
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { DEFAULT_ACCOUNTS } from '../../../src/lib/commander/accountingExport';
import {
  accountingProviders, buildDayJournal, commanderAccountList, CONNECTIONS_TABLE, freshConnection,
  getAccountingSupabase, isConnected, isProviderId, readConnection, sendError, suggestedPostDate, venueIdFrom,
} from '../../../src/lib/commander/accountingServer';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  const staff = await guardManager(req, res);
  if (!staff) return;
  const src = req.method === 'GET' ? (req.query || {}) : (req.body || {});
  const provider = String(src.provider || '');
  if (!isProviderId(provider)) return sendError(res, 400, 'UNKNOWN_PROVIDER', 'Unknown Accounting Provider');
  const venueId = venueIdFrom(src.venue_id, staff);
  if (!venueId) return sendError(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  const impl = accountingProviders()[provider];
  if (!impl.isConfigured()) return sendError(res, 503, 'NOT_CONFIGURED', `${impl.label} Needs App Keys`, { missing_env: impl.missingEnv() });

  try {
    const supabase = getAccountingSupabase();
    const row = await readConnection(supabase, venueId, provider);
    if (!isConnected(row)) return sendError(res, 409, 'NOT_CONNECTED', `Connect ${impl.label} First`);

    let conn;
    try {
      conn = await freshConnection(supabase, impl, row);
    } catch (err) {
      if (err?.code === 'TOKEN_REVOKED' || err?.code === 'TOKEN_UNREADABLE') {
        return sendError(res, 409, 'RECONNECT_REQUIRED', `${impl.label} Connection Expired. Connect Again.`);
      }
      throw err;
    }
    let providerAccounts;
    try {
      providerAccounts = await impl.listAccounts(conn);
    } catch (err) {
      return sendError(res, 502, 'PROVIDER_FAILED', err?.message || `${impl.label} Did Not Answer`);
    }

    const postDate = await suggestedPostDate(supabase, venueId);
    const journal = await buildDayJournal(supabase, venueId, postDate);
    const neededKeys = [...new Set(journal.lines.map((l) => l.account_key))];

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          provider,
          post_date: postDate,
          needed_keys: neededKeys,
          commander_accounts: commanderAccountList(),
          provider_accounts: providerAccounts,
          account_map: row.account_map && typeof row.account_map === 'object' ? row.account_map : {},
        },
      });
    }

    const wanted = src.account_map && typeof src.account_map === 'object' && !Array.isArray(src.account_map) ? src.account_map : null;
    if (!wanted) return sendError(res, 400, 'MISSING_FIELDS', 'Account Map Required');
    const byId = new Map(providerAccounts.map((a) => [a.id, a]));
    const next = {};
    for (const [key, choice] of Object.entries(wanted)) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_ACCOUNTS, key)) {
        return sendError(res, 400, 'UNKNOWN_ACCOUNT', 'Unknown Commander Account');
      }
      const id = typeof choice === 'object' && choice ? String(choice.id || '') : String(choice || '');
      if (!id) continue;
      const acct = byId.get(id);
      if (!acct) return sendError(res, 400, 'UNKNOWN_PROVIDER_ACCOUNT', `${DEFAULT_ACCOUNTS[key].name}: That Account Is Not In ${impl.label}`);
      next[key] = { id: acct.id, code: acct.code, name: acct.name };
    }
    const missing = neededKeys.filter((k) => !next[k] || !next[k][impl.accountRefField]);
    if (missing.length > 0) {
      return sendError(res, 422, 'UNMAPPED_ACCOUNTS', `Map Every Account The ${postDate} Journal Uses`, {
        missing: missing.map((k) => DEFAULT_ACCOUNTS[k]?.name || k),
      });
    }
    const { error } = await supabase
      .from(CONNECTIONS_TABLE)
      .update({ account_map: next })
      .eq('venue_id', venueId)
      .eq('provider', provider);
    if (error) throw error;
    return res.status(200).json({ success: true, data: { provider, account_map: next } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* reporting is best effort */ }
    console.warn('[accounting/accounts] failed:', provider, err?.code || 'error');
    return sendError(res, 500, 'SERVER_ERROR', 'Could Not Load Or Save The Account Map');
  }
}
