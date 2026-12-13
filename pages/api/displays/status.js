/**
 * Display Status API
 * GET /api/commander/displays/status?venue_id=VENUE_ID
 *
 * Returns the online status of all registered tablet displays for a venue.
 * Used by the admin table-tablets page to show green/gray online indicators.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import {
    readDeviceRevocationState,
    isDeviceCredentialRevoked,
    parseHeartbeatDeviceId,
    DEVICE_CREDENTIAL_TTL_MS,
} from '../../../src/lib/commander/deviceCredential';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('displays/status');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const staff = await guardStaff(req, res);
      if (!staff) return;

      const requestedVenueId = req.query.venue_id;
      const resolvedVenueId = requestedVenueId || (staff && staff !== true ? staff.venue_id : null);

      if (!resolvedVenueId) {
          return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }

      if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Display Status')) return;

      try {
          const tabletsOnly = req.query.kind === 'paired_tablets';
          const now = Date.now();
          const revocationState = await readDeviceRevocationState(getSupabase(), resolvedVenueId, now);
          if (tabletsOnly && revocationState.error) throw revocationState.error;

          let query = getSupabase()
              .from('commander_table_displays')
              .select('device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, is_online, last_heartbeat, clock_tournament_id, reported_screen, reported_tournament_id, reported_at, config')
              .eq('venue_id', resolvedVenueId)
              .order('last_heartbeat', { ascending: false });
          // Limit the registry to the current issuance version and unexpired credentials.
          // Older deployments used a generic display heartbeat, which could also be a preview.
          if (tabletsOnly) {
              query = query.eq('device_type', 'tablet')
                  .like('device_id', `paired-${resolvedVenueId}-table-%-v${revocationState.version}-%`)
                  .gte('last_heartbeat', new Date(now - DEVICE_CREDENTIAL_TTL_MS).toISOString());
          }
          const { data, error } = await query.limit(tabletsOnly ? 1000 : 100);

          if (error) {
              console.warn('Display status query error:', error.message || error);
              return res.status(500).json({ success: false, error: 'Failed To Fetch Display Status' });
          }

          // Mark devices as offline if heartbeat is stale (>2 min)
          const TWO_MINUTES = 2 * 60 * 1000;
          const hasRevocationState = !revocationState.error;
          const nonInternal = (data || []).filter((d) => !isInternalPairingRow(d));
          const rows = [];
          for (const d of nonInternal) {
              const hb = parseHeartbeatDeviceId(d?.device_id);
              if (tabletsOnly) {
                  if (!hb) continue;
                  if (hb.issued_at <= 0 || now - hb.issued_at >= DEVICE_CREDENTIAL_TTL_MS) continue;
                  const credLike = {
                      kind: 'tablet',
                      venue_id: String(resolvedVenueId),
                      table_number: hb.table_number,
                      version: hb.version,
                      issued_at: hb.issued_at,
                      pairing_id: hb.pairing_id,
                  };
                  if (isDeviceCredentialRevoked(credLike, revocationState, now).revoked) continue;
                  rows.push({ row: d, hb });
              } else {
                  if (hb) {
                      if (hb.issued_at <= 0 || now - hb.issued_at >= DEVICE_CREDENTIAL_TTL_MS) continue;
                      if (hasRevocationState) {
                          const credLike = {
                              kind: 'tablet',
                              venue_id: String(resolvedVenueId),
                              table_number: hb.table_number,
                              version: hb.version,
                              issued_at: hb.issued_at,
                              pairing_id: hb.pairing_id,
                          };
                          if (isDeviceCredentialRevoked(credLike, revocationState, now).revoked) continue;
                      }
                  }
                  rows.push({ row: d, hb });
              }
          }
          const enriched = rows.map(({ row: d, hb }) => {
              const { config: rawCfg, ...rest } = d;
              const telemetry = rawCfg && typeof rawCfg === 'object' ? rawCfg.telemetry : null;
              const appVersion = telemetry?.build_sha || telemetry?.app_version || null;
              const cfgTableNum = rawCfg && typeof rawCfg === 'object' && rawCfg.table_number != null ? rawCfg.table_number : undefined;
              return {
                  ...rest,
                  ...(cfgTableNum !== undefined && rest.table_number == null ? { table_number: cfgTableNum } : {}),
                  app_version: appVersion ? String(appVersion).slice(0, 64) : null,
                  ...(tabletsOnly && hb ? { pairing_label: hb.pairing_id.slice(-8).toUpperCase() } : {}),
                  is_online: Boolean(d.is_online && d.last_heartbeat && (now - new Date(d.last_heartbeat).getTime()) < TWO_MINUTES),
              };
          });

          return res.status(200).json({ success: true, data: enriched });
      } catch (err) {
          console.warn('Display status error:', err?.message || err);
          return res.status(500).json({ success: false, error: 'Failed To Fetch Display Status' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
