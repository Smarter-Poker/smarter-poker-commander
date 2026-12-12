/**
 * GET /api/commander/accounting/status?venue_id=
 * For each accounting provider (QuickBooks Online, Xero): are the app keys
 * set, is this venue connected and to which organisation, are the accounts
 * mapped, and how did the last journal post go. Never returns a token, and
 * names missing settings by env name only (never a value).
 */
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES, isManagerRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  accountingProviders, commanderAccountList, getAccountingSupabase, isConnected, POSTS_TABLE,
  CONNECTIONS_TABLE, sendError, suggestedPostDate, venueIdFrom,
} from '../../../src/lib/commander/accountingServer';
import { PROVIDER_IDS } from '../../../src/lib/commander/accountingProviders';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  const staff = await guardStaff(req, res);
  if (!staff) return;
  // Journal figures: the same audience as Close Day and the cashier ledger.
  if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Accounting')) return;
  const venueId = venueIdFrom(req.query?.venue_id, staff);
  if (!venueId) return sendError(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  try {
    const supabase = getAccountingSupabase();
    const providers = accountingProviders();
    const [connRes, postsRes, postDate] = await Promise.all([
      supabase
        .from(CONNECTIONS_TABLE)
        .select('provider, org_name, external_org_id, access_token_enc, account_map, connected_at, disconnected_at')
        .eq('venue_id', venueId)
        .limit(10),
      supabase
        .from(POSTS_TABLE)
        .select('id, provider, business_date, status, provider_ref, line_count, total_debits, created_at, posted_at, error')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(40),
      suggestedPostDate(supabase, venueId),
    ]);
    if (connRes.error) throw connRes.error;
    if (postsRes.error) throw postsRes.error;

    const conns = Array.isArray(connRes.data) ? connRes.data : [];
    const posts = Array.isArray(postsRes.data) ? postsRes.data : [];
    const list = PROVIDER_IDS.map((id) => {
      const impl = providers[id];
      const row = conns.find((c) => c.provider === id) || null;
      const connected = isConnected(row);
      const last = posts.find((p) => p.provider === id) || null;
      const forDate = posts.find((p) => p.provider === id && p.business_date === postDate && p.status === 'posted') || null;
      const map = row?.account_map && typeof row.account_map === 'object' ? row.account_map : {};
      return {
        provider: id,
        label: impl.label,
        configured: impl.isConfigured(),
        missing_env: impl.missingEnv(),
        connected,
        org_name: connected ? row.org_name || null : null,
        connected_at: connected ? row.connected_at || null : null,
        mapped_keys: Object.keys(map).filter((k) => map[k] && (map[k].id || map[k].code)),
        post_date_posted: Boolean(forDate),
        last_post: last ? {
          business_date: last.business_date,
          status: last.status,
          provider_ref: last.provider_ref || null,
          line_count: last.line_count ?? null,
          total_debits: last.total_debits ?? null,
          created_at: last.created_at || null,
          posted_at: last.posted_at || null,
          error: last.error || null,
        } : null,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        post_date: postDate,
        can_manage: isManagerRole(staff),
        can_disconnect: staff.role === 'owner',
        commander_accounts: commanderAccountList(),
        providers: list,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* reporting is best effort */ }
    console.warn('[accounting/status] failed:', err?.code || err?.message || 'error');
    return sendError(res, 500, 'SERVER_ERROR', 'Could Not Load Accounting Status');
  }
}
