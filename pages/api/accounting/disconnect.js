/**
 * POST /api/commander/accounting/disconnect   { provider, venue_id }
 * Owner only. Asks the provider to revoke the refresh token (best effort: a
 * provider that does not answer does not keep the tokens here), then clears
 * both stored tokens and records disconnected_at. The account mapping is kept
 * so reconnecting the same organisation does not need it again. Posting
 * history (commander_accounting_posts) is kept.
 */
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import {
  accountingProviders, CONNECTIONS_TABLE, getAccountingSupabase, isConnected, isProviderId, openConnection,
  readConnection, sendError, venueIdFrom,
} from '../../../src/lib/commander/accountingServer';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  const staff = await guardManager(req, res);
  if (!staff) return;
  if (staff.role !== 'owner') return sendError(res, 403, 'FORBIDDEN', 'Only The Owner Can Disconnect Accounting');
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const provider = String(body.provider || '');
  if (!isProviderId(provider)) return sendError(res, 400, 'UNKNOWN_PROVIDER', 'Unknown Accounting Provider');
  const venueId = venueIdFrom(body.venue_id, staff);
  if (!venueId) return sendError(res, 400, 'MISSING_FIELDS', 'Venue ID Required');
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

  const impl = accountingProviders()[provider];
  try {
    const supabase = getAccountingSupabase();
    const row = await readConnection(supabase, venueId, provider);
    if (!isConnected(row)) return sendError(res, 409, 'NOT_CONNECTED', `${impl.label} Is Not Connected`);

    let revoked = false;
    if (impl.isConfigured()) {
      try {
        revoked = await impl.revoke(openConnection(row));
      } catch (err) {
        console.warn('[accounting/disconnect] revoke did not complete:', provider, err?.code || 'error');
      }
    }
    const { error } = await supabase
      .from(CONNECTIONS_TABLE)
      .update({ access_token_enc: null, refresh_token_enc: null, token_expires_at: null, disconnected_at: new Date().toISOString() })
      .eq('venue_id', venueId)
      .eq('provider', provider);
    if (error) throw error;
    try {
      await logAction({ action: 'accounting_disconnect', category: 'export' }, {
        venueId, staffId: staff.id, targetType: CONNECTIONS_TABLE, targetId: `${venueId}:${provider}`,
        targetName: row.org_name || impl.label,
        metadata: { provider, org_name: row.org_name || null, revoked },
        req,
      });
    } catch { /* audit is best effort */ }
    return res.status(200).json({ success: true, data: { provider, connected: false, revoked } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* reporting is best effort */ }
    console.warn('[accounting/disconnect] failed:', provider, err?.code || 'error');
    return sendError(res, 500, 'SERVER_ERROR', 'Could Not Disconnect');
  }
}
