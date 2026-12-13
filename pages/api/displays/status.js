/**
 * Display Status API
 * GET /api/commander/displays/status?venue_id=VENUE_ID
 *
 * Returns the online status of all registered tablet displays for a venue.
 * Used by the admin table-tablets page to show green/gray online indicators.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { readDeviceCredentialVersion, DEVICE_CREDENTIAL_TTL_MS } from '../../../src/lib/commander/deviceCredential';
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
          let query = getSupabase()
              .from('commander_table_displays')
              .select('device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, is_online, last_heartbeat, clock_tournament_id, reported_screen, reported_tournament_id, reported_at, config')
              .eq('venue_id', resolvedVenueId)
              .order('last_heartbeat', { ascending: false });
          // Limit the registry to the current issuance version and unexpired credentials.
          // Older deployments used a generic display heartbeat, which could also be a preview.
          if (tabletsOnly) {
              const current = await readDeviceCredentialVersion(getSupabase(), resolvedVenueId);
              if (current.error) throw current.error;
              query = query.eq('device_type', 'tablet')
                  .like('device_id', `paired-${resolvedVenueId}-table-%-v${current.version}-%`)
                  .gte('last_heartbeat', new Date(Date.now() - DEVICE_CREDENTIAL_TTL_MS).toISOString());
          }
          const { data, error } = await query.limit(tabletsOnly ? 1000 : 100);

          if (error) {
              console.warn('Display status query error:', error.message || error);
              return res.status(500).json({ success: false, error: 'Failed To Fetch Display Status' });
          }

          // Mark devices as offline if heartbeat is stale (>2 min)
          const TWO_MINUTES = 2 * 60 * 1000;
          const nonInternal = (data || []).filter((d) => !isInternalPairingRow(d));
          const rows = tabletsOnly ? nonInternal.filter(d => {
              const issuedAt = Number(d.device_id.split('-').at(-1));
              return issuedAt > 0 && Date.now() - issuedAt < DEVICE_CREDENTIAL_TTL_MS;
          }) : nonInternal;
          const enriched = rows.map(d => {
              const { config: rawCfg, ...rest } = d;
              const telemetry = rawCfg && typeof rawCfg === 'object' ? rawCfg.telemetry : null;
              const appVersion = telemetry?.build_sha || telemetry?.app_version || null;
              return {
                  ...rest,
                  app_version: appVersion ? String(appVersion).slice(0, 64) : null,
                  ...(tabletsOnly ? { pairing_label: d.device_id.split('-').at(-2).slice(-8).toUpperCase() } : {}),
                  is_online: Boolean(d.is_online && d.last_heartbeat && (Date.now() - new Date(d.last_heartbeat).getTime()) < TWO_MINUTES),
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
