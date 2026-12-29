// @ts-check
/**
 * Venue-Wide Scanner & Station Health Dashboard API
 * GET /api/commander/reports/scanner-health?hours=24
 *
 * Aggregates per-station scanner telemetry from `commander_activity_log`,
 * registered display/kiosk terminals from `commander_displays`, and recent
 * security blocks so managers see every station's scanner latency, slow-HID
 * S740 battery warnings (>55ms/key), reject rates, and stale/offline terminals.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { CASHIER_FAILURE_EVENT, summarizeCashierFailures } from '../../../src/lib/commander/cashierFailureLog';
import { SCAN_TELEMETRY_EVENT_TYPES } from '../../../src/lib/commander/scanFeedback';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/scanner-health');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const SLOW_HID_KEY_MS_THRESHOLD = 55;
/**
 * The activity log also holds dealer pushes, floor calls, transfers and more.
 * Until 2026-12-18 every row counted as a "scan" at the Front Desk, so a desk
 * whose scanner had been dead all day still showed Healthy with hundreds of
 * scans. Only rows a scan wrote are scans.
 */
const SCAN_EVENTS = new Set(SCAN_TELEMETRY_EVENT_TYPES);
export function isScanEvent(eventType) {
  return SCAN_EVENTS.has(String(eventType || ''));
}
const STALE_STATION_MS = 4 * 60 * 60 * 1000;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Scanner Health Dashboard')) return;

    const requestedVenueId = req.query?.venue_id;
    const venueId = staff?.venue_id ?? requestedVenueId;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (requestedVenueId && denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;

    const rawHours = Number(req.query?.hours || 24);
    const hours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, Math.round(rawHours))) : 24;
    const nowMs = Date.now();
    const sinceIso = new Date(nowMs - hours * 60 * 60 * 1000).toISOString();
    const sb = getSupabase();

    const [activityPages, displaysPages, cashierPagesOutcome] = await Promise.all([
      readAllPages(() =>
        sb
          .from('commander_activity_log')
          .select('id, event_type, table_number, metadata, created_at')
          .eq('venue_id', venueId)
          .neq('event_type', CASHIER_FAILURE_EVENT)
          .gte('created_at', sinceIso)
      ),
      readAllPages(() =>
        sb
          .from('commander_table_displays')
          .select('id, device_name, device_type, display_mode, is_online, last_heartbeat, table_id')
          .eq('venue_id', venueId)
      ).then((out) => ({ rows: out.rows, error: null }), (error) => ({ rows: [], error })),
      readAllPages(() =>
        sb
          .from('commander_activity_log')
          .select('id, event_type, message, detail, metadata, created_at')
          .eq('venue_id', venueId)
          .eq('event_type', CASHIER_FAILURE_EVENT)
          .gte('created_at', sinceIso)
      ).then((out) => ({ rows: out.rows, truncated: out.truncated, error: null }), (error) => ({ rows: null, truncated: false, error })),
    ]);

    if (displaysPages.error) {
      console.warn('[reports/scanner-health] display query warning:', displaysPages.error.message || displaysPages.error);
    }
    const sortedActivity = sortRows([...(activityPages?.rows || [])], [['created_at', 'desc']]);
    const rows = sortedActivity.filter((r) => isScanEvent(r?.event_type));
    if (cashierPagesOutcome.error) {
      console.warn('[reports/scanner-health] cashier failures unavailable:', cashierPagesOutcome.error.message || cashierPagesOutcome.error);
    }
    const sortedCashierFailures = cashierPagesOutcome.rows
      ? sortRows([...cashierPagesOutcome.rows], [['created_at', 'desc']])
      : null;
    // Unreadable is null and says so on the panel; it is never shown as zero failures.
    const cashier = cashierPagesOutcome.error || !sortedCashierFailures ? null : {
      ...summarizeCashierFailures(sortedCashierFailures),
      truncated: Boolean(cashierPagesOutcome.truncated),
    };
    const displays = Array.isArray(displaysPages.rows) ? displaysPages.rows : [];

    const stationMap = new Map();
    const ensureStation = (id, label) => {
      const key = String(id || 'front_desk').trim().toLowerCase();
      if (!stationMap.has(key)) {
        stationMap.set(key, {
          station_id: key,
          label: label || id || 'Front Desk',
          total_scans: 0,
          blocked_scans: 0,
          latency_samples: [],
          sources: new Set(),
          last_scan_at: null,
        });
      }
      return stationMap.get(key);
    };

    for (const r of rows) {
      const meta = r?.metadata && typeof r.metadata === 'object' ? r.metadata : {};
      const stId = meta.station_id || (r.table_number ? `table_${r.table_number}` : 'front_desk');
      const stLabel = meta.station_label || (r.table_number ? `Table ${r.table_number}` : stId);
      const entry = ensureStation(stId, stLabel);
      entry.total_scans += 1;
      if (/blocked|revoked|anomaly|velocity_lock/i.test(String(r.event_type || ''))) {
        entry.blocked_scans += 1;
      }
      const avgMs = Number(meta.avg_interkey_ms ?? meta.avgInterKeyMs ?? meta.avg_inter_key_ms);
      if (Number.isFinite(avgMs) && avgMs > 0) {
        entry.latency_samples.push(avgMs);
      }
      if (meta.source) entry.sources.add(String(meta.source));
      if (!entry.last_scan_at || String(r.created_at) > entry.last_scan_at) {
        entry.last_scan_at = r.created_at;
      }
    }

    const stations = Array.from(stationMap.values()).map((st) => {
      const avgLatencyMs = st.latency_samples.length > 0
        ? Math.round(st.latency_samples.reduce((a, b) => a + b, 0) / st.latency_samples.length)
        : null;
      const rejectRatePct = st.total_scans > 0
        ? Math.round((st.blocked_scans / st.total_scans) * 1000) / 10
        : 0;
      const lastMs = st.last_scan_at ? Date.parse(st.last_scan_at) : 0;
      const isStale = !lastMs || nowMs - lastMs > STALE_STATION_MS;
      const slowHidWarning = avgLatencyMs !== null && avgLatencyMs > SLOW_HID_KEY_MS_THRESHOLD;
      const highRejectWarning = st.total_scans >= 5 && rejectRatePct >= 20;
      const health = slowHidWarning || highRejectWarning
        ? 'degraded'
        : (isStale ? 'stale' : 'healthy');
      const warnings = [];
      if (slowHidWarning) warnings.push(`Slow HID (${avgLatencyMs}ms/key — Check S740 Battery / Bluetooth)`);
      if (highRejectWarning) warnings.push(`High Block/Reject Rate (${rejectRatePct}%)`);
      if (isStale) warnings.push('No Recent Scans (>4h)');

      return {
        station_id: st.station_id,
        label: st.label,
        total_scans: st.total_scans,
        blocked_scans: st.blocked_scans,
        reject_rate_pct: rejectRatePct,
        avg_inter_key_ms: avgLatencyMs,
        sources: Array.from(st.sources),
        last_scan_at: st.last_scan_at,
        health,
        warnings,
      };
    }).sort((a, b) => b.total_scans - a.total_scans);

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        window_hours: hours,
        generated_at: new Date(nowMs).toISOString(),
        totals: {
          stations: stations.length,
          healthy: stations.filter((s) => s.health === 'healthy').length,
          degraded: stations.filter((s) => s.health === 'degraded').length,
          stale: stations.filter((s) => s.health === 'stale').length,
          total_scans: rows.length,
          displays_registered: displays.length,
        },
        stations,
        displays,
        cashier,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[reports/scanner-health] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
