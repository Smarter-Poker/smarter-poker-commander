/**
 * Read-Only Production Canary & Endpoint Latency SLO Verification API (Phase 3 - Item #21)
 * GET /api/commander/system/canary-slo?venue_id=...
 *
 * Strictly READ-ONLY operational SLO probe (`p95 < 120 ms` target):
 *   - Accepts either an authenticated Supervisor/Manager staff session OR a
 *     verified `X-Probe-Ticket` / `CRON_SECRET` internal canary credential.
 *   - Times 5 live database read paths (venue settings, active tables, open
 *     waitlist, running tournaments, and financial ledger invariant read).
 *   - Performs ZERO writes (no INSERT, UPDATE, UPSERT, or DELETE) to any table.
 */
import { performance } from 'node:perf_hooks';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { authorizeInternalProbe } from '../../../src/lib/probe/internalJobAuth';
import {
  DEFAULT_COMMANDER_SLOS,
  recordEndpointLatency,
  evaluateCanarySloReport,
  listAllEndpointSloSnapshots,
} from '../../../src/lib/commander/sloTelemetryAndCanary';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system/canary-slo');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function timeReadProbe(id, label, fn) {
  const start = performance.now();
  try {
    const result = await fn();
    const latencyMs = Math.max(0.1, Math.round((performance.now() - start) * 100) / 100);
    recordEndpointLatency(`canary:${id}`, latencyMs);
    if (result?.error) {
      return {
        id,
        label,
        ok: false,
        latency_ms: latencyMs,
        row_count: null,
        detail: 'Database Read Probe Returned An Error',
      };
    }
    return {
      id,
      label,
      ok: result?.healthy !== false,
      latency_ms: latencyMs,
      row_count: result?.rowCount ?? null,
      detail: result?.detail || `${latencyMs} ms`,
    };
  } catch {
    const latencyMs = Math.max(0.1, Math.round((performance.now() - start) * 100) / 100);
    recordEndpointLatency(`canary:${id}`, latencyMs);
    return {
      id,
      label,
      ok: false,
      latency_ms: latencyMs,
      row_count: null,
      detail: 'Read Probe Exception',
    };
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const hasProbeTicketHeader = Boolean(req.headers?.['x-probe-ticket']);
    const internalProbe = hasProbeTicketHeader
      ? authorizeInternalProbe(req)
      : { ok: false };

    let venueId = null;
    if (internalProbe.ok) {
      const requested = Number(req.query?.venue_id ?? process.env.CASHIER_PROBE_VENUE_ID ?? 1);
      venueId = Number.isInteger(requested) && requested > 0 ? requested : 1;
    } else {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Production Canary SLO Verification')) return;
      const requested = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(requested) || requested <= 0) {
        return res.status(400).json({ success: false, error: 'Valid Positive Venue ID Is Required' });
      }
      if (denyCrossVenue(res, staff, { venue_id: requested }, 'Venue')) return;
      venueId = requested;
    }

    const sb = getSupabase();

    // Run 5 strictly read-only live probes sequentially or in parallel without mutating a single row
    const probes = await Promise.all([
      timeReadProbe('venue_settings', 'Venue Settings Read', async () => {
        const { data, error } = await sb
          .from('commander_venue_settings')
          .select('venue_id, default_player_locale')
          .eq('venue_id', venueId)
          .maybeSingle();
        return {
          error,
          rowCount: data ? 1 : 0,
          detail: data ? 'Settings Loaded' : 'Default Settings Active',
        };
      }),
      timeReadProbe('active_tables', 'Active Cash & Tournament Tables Read', async () => {
        const { data, error } = await sb
          .from('commander_tables')
          .select('id, table_number, status, mode')
          .eq('venue_id', venueId)
          .limit(500);
        const count = Array.isArray(data) ? data.length : 0;
        return {
          error,
          rowCount: count,
          detail: `${count} Configured Table(s) Read`,
        };
      }),
      timeReadProbe('open_waitlist', 'Live Open Waitlist Queue Read', async () => {
        const { data, error } = await sb
          .from('commander_waitlist')
          .select('id, game_type, stakes, status, position')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called'])
          .limit(500);
        const count = Array.isArray(data) ? data.length : 0;
        return {
          error,
          rowCount: count,
          detail: `${count} Active Waitlist Row(s) Read`,
        };
      }),
      timeReadProbe('running_tournaments', 'Running & Registering Tournaments Read', async () => {
        const { data, error } = await sb
          .from('commander_tournaments')
          .select('id, name, status, current_entries')
          .eq('venue_id', venueId)
          .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
          .limit(500);
        const count = Array.isArray(data) ? data.length : 0;
        return {
          error,
          rowCount: count,
          detail: `${count} Live Tournament(s) Read`,
        };
      }),
      timeReadProbe('ledger_invariants', 'Financial Ledger Invariant Read', async () => {
        if (typeof sb.rpc === 'function') {
          const { data, error } = await sb.rpc('commander_verify_venue_ledger_invariants', {
            p_venue: venueId,
          });
          if (!error && data && typeof data === 'object') {
            return {
              error: null,
              healthy: data.healthy !== false,
              rowCount: 1,
              detail: data.healthy === false ? 'Ledger Invariant Alert' : 'Penny-Exact Invariants Healthy',
            };
          }
        }
        const { data, error } = await sb
          .from('commander_cash_transactions')
          .select('id, type, amount')
          .eq('venue_id', venueId)
          .limit(500);
        const count = Array.isArray(data) ? data.length : 0;
        return {
          error,
          healthy: !error,
          rowCount: count,
          detail: `${count} Ledger Row(s) Read`,
        };
      }),
    ]);

    const report = evaluateCanarySloReport({
      venueId,
      probes,
      sloTargets: DEFAULT_COMMANDER_SLOS,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...report,
        endpoint_telemetry: listAllEndpointSloSnapshots(),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/system/canary-slo] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
