// @ts-check
/**
 * End-of-Shift Signed Scan Reconciliation Report API
 * GET /api/commander/reports/scan-reconciliation?from=<iso>&to=<iso>&format=json|csv
 *
 * Aggregates a shift window's QR/hardware scans across member check-ins,
 * tournament registrations, cashier receipts, custody handoffs, high-hand/BBJ
 * payouts, and blocked/anomaly security alerts, then signs a deterministic
 * SHA-256 + HMAC-SHA256 digest with key-ID (`kid`) metadata.
 */
import { CASHIER_FAILURE_EVENT } from '../../../src/lib/commander/cashierFailureLog';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  signScanReconciliationDigest,
  buildReceiptQrSvgDataUrl,
} from '../../../src/lib/commander/receiptVerification';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { logAudit } from '../../../src/lib/commander/audit';

const SCAN_RECONCILIATION_ROLES = Object.freeze([...MANAGER_ROLES, 'gm', 'cashier']);
export const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/scan-reconciliation');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const CATEGORY_MATCHERS = Object.freeze([
  { key: 'member_checkins', label: 'Member Check-Ins & Desk Scans', match: (t) => /^(qr_scan|id_scan|kiosk_lobby_checkin|waitlist_qr_|world_hub_profile_qr_link|freeroll_qr_checkin|league_qr_scan)/.test(t) },
  { key: 'tournament_reg', label: 'Tournament Reg, PKO & Bounties', match: (t) => /^(td_qr_|td_rush_checkin|td_pko_qr_|satellite_voucher_qr_|bounty_envelope_qr_|bag_unbag_verify)/.test(t) },
  { key: 'cashier_receipts', label: 'Cashier, Comps & Receipt Verifications', match: (t) => /^(cashier_qr_|cashier_preorder_|receipt_qr_verify|payout_qr_scan|comp_quick_redeem|comp_fb_table_scan|player_box_qr_custody)/.test(t) },
  { key: 'custody_handoffs', label: '2-Scan Fill / Credit / Drop Custody', match: (t) => /^(custody_scan_handoff|runner_qr_deliver|staff_badge_override)/.test(t) },
  { key: 'floor_tables', label: 'Table Seating, Moves & Dealer Push', match: (t) => /^(tablet_qr_|dealer_qr_|dealer_rotation_qr_|floor_qr_spotlight|open_game_qr_|table_move_plaque_scan)/.test(t) },
  { key: 'promos_print', label: 'High-Hand / BBJ & Follow-Me Print', match: (t) => /^(high_hand_qr_|bbj_table_share_qr_|promo_voucher_claim|print_station_)/.test(t) },
  { key: 'security_blocks', label: 'Blocked Scans & Anomalies', match: (t) => /^(qr_scan_blocked|qr_card_revoked|card_sharing_anomaly|velocity_anomaly_lock|incident_qr_scan|rg_qr_scan)/.test(t) },
]);

function categorizeEventType(eventType) {
  const norm = String(eventType || '').trim().toLowerCase();
  for (const cat of CATEGORY_MATCHERS) {
    if (cat.match(norm)) return cat.key;
  }
  return 'other_scans';
}

/** @param {unknown} val @returns {string} */
export function escapeCsvCell(val) {
  return csvSafeCell(val);
}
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
    if (denyUnlessRole(res, staff, SCAN_RECONCILIATION_ROLES, 'Scan Reconciliation Report')) return;

    const requestedVenueId = req.query?.venue_id;
    const venueId = staff?.venue_id ?? requestedVenueId;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (requestedVenueId && denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;

    const nowMs = Date.now();
    const parsedTo = req.query?.to ? Date.parse(String(req.query.to)) : nowMs;
    const toMs = Number.isFinite(parsedTo) ? parsedTo : nowMs;
    const defaultFromMs = toMs - 12 * 60 * 60 * 1000;
    const parsedFrom = req.query?.from ? Date.parse(String(req.query.from)) : defaultFromMs;
    const fromMs = Number.isFinite(parsedFrom) && parsedFrom < toMs ? parsedFrom : defaultFromMs;

    const fromIso = new Date(fromMs).toISOString();
    const toIso = new Date(toMs).toISOString();
    const sb = getSupabase();

    const [activityRead, securityRead] = await Promise.all([
      readAllPages(
        () =>
          sb
            .from('commander_activity_log')
            .select('id, event_type, detail, actor_name, table_number, metadata, created_at')
            .eq('venue_id', venueId)
            .neq('event_type', CASHIER_FAILURE_EVENT)
            .gte('created_at', fromIso)
            .lte('created_at', toIso),
        { maxRows: 25000 }
      ),
      readAllPages(
        () =>
          sb
            .from('commander_floor_calls')
            .select('id, table_number, priority, status, description, called_by, created_at')
            .eq('venue_id', venueId)
            .eq('reason', 'security')
            .gte('created_at', fromIso)
            .lte('created_at', toIso),
        { maxRows: 5000 }
      ),
    ]);

    const activityRows = Array.isArray(activityRead.rows) ? activityRead.rows : [];
    const securityRows = Array.isArray(securityRead.rows) ? securityRead.rows : [];

    /** @type {Record<string, { key: string, label: string, count: number }>} */
    const buckets = {};
    for (const cat of CATEGORY_MATCHERS) {
      buckets[cat.key] = { key: cat.key, label: cat.label, count: 0 };
    }
    buckets.other_scans = { key: 'other_scans', label: 'Other Room Activity', count: 0 };

    /** @type {Record<string, number>} */
    const stationCounts = {};
    for (const row of activityRows) {
      const catKey = categorizeEventType(row.event_type);
      buckets[catKey].count += 1;
      const station = String(row?.metadata?.station_id || (row?.table_number ? `Table ${row.table_number}` : 'Front Desk')).trim();
      stationCounts[station] = (stationCounts[station] || 0) + 1;
    }

    const categories = Object.values(buckets);
    const summaryPayload = {
      venue_id: venueId,
      shift_from: fromIso,
      shift_to: toIso,
      generated_at: new Date(nowMs).toISOString(),
      signed_by: {
        staff_id: staff?.id || null,
        name: staff?.display_name || staff?.name || 'Authorized Staff',
        role: staff?.role || 'staff',
      },
      total_events: activityRows.length,
      security_alerts_count: securityRows.length,
      categories,
      stations: Object.entries(stationCounts)
        .map(([station, count]) => ({ station, count }))
        .sort((a, b) => b.count - a.count),
    };

    const canonical = JSON.stringify(summaryPayload);
    const witness = signScanReconciliationDigest(canonical);
    const qrPayload = JSON.stringify({
      type: 'commander_scan_reconciliation_v1',
      venue_id: venueId,
      from: fromIso,
      to: toIso,
      total: activityRows.length,
      alerts: securityRows.length,
      kid: witness.kid,
      sha256: witness.sha256.slice(0, 24),
      sig: witness.signature.slice(0, 32),
    });
    const witness_qr_data_url = buildReceiptQrSvgDataUrl(qrPayload);

    if (String(req.query?.format || '').toLowerCase() === 'csv') {
      await logAudit({
        venueId: Number(venueId) || null,
        staffId: staff?.id || null,
        userId: staff?.user_id || staff?.linked_user_id || null,
        actorType: 'staff',
        action: 'export_scan_reconciliation_csv',
        actionCategory: 'export',
        targetType: 'commander_activity_log',
        targetId: `${fromIso}..${toIso}`,
        changes: {
          total_events: activityRows.length,
          security_alerts_count: securityRows.length,
          witness_sha256: witness.sha256,
        },
        req,
      });
      const lines = [
        ['Section', 'Category / Event', 'Count / Detail', 'Station / Actor', 'Timestamp'].map(escapeCsvCell).join(','),
        ['WITNESS', 'SHA-256 Digest', witness.sha256, `kid=${witness.kid}`, summaryPayload.generated_at].map(escapeCsvCell).join(','),
        ['WITNESS', 'HMAC-SHA256 Signature', witness.signature, summaryPayload.signed_by.name, `${fromIso}..${toIso}`].map(escapeCsvCell).join(','),
        ...categories.map((c) => ['SUMMARY', c.label, c.count, '', ''].map(escapeCsvCell).join(',')),
        ...securityRows.map((s) => ['SECURITY_ALERT', s.priority || 'high', s.description || '', s.called_by || '', s.created_at || ''].map(escapeCsvCell).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="scan-reconciliation-${venueId}-${fromIso.slice(0, 10)}.csv"`);
      return res.status(200).send(`\uFEFF${lines.join('\n')}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...summaryPayload,
        witness: {
          ...witness,
          qr_data_url: witness_qr_data_url,
        },
        recent_security_alerts: securityRows.slice(0, 25),
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[reports/scan-reconciliation] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
