/**
 * System Information API
 * GET /api/commander/system-info - Get system health, version, displays, print queue & recent log
 *
 * Wave 5E hardening:
 *  - Enforces guardStaff (supports PIN terminals + multi-club owners using x-staff-session venue_id)
 *  - Reports live package.json version, commit SHA, real DB/API/Display/Print/Twilio checks
 */
import { readSnapshotRows } from '../../src/lib/commander/cageReport';
import pkg from '../../package.json';
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { logAudit } from '../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { isTwilioConfigured } from '../../src/lib/commander/twilio';
import { isInternalPairingRow } from '../../src/lib/commander/tvPairing';
import {
  readDeviceRevocationState,
  isDeviceCredentialRevoked,
  parseHeartbeatDeviceId,
  DEVICE_CREDENTIAL_TTL_MS,
} from '../../src/lib/commander/deviceCredential';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('system-info');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const APP_VERSION = pkg?.version || '1.0.0';
const DISPLAY_HEARTBEAT_MS = 2 * 60 * 1000;

export default async function handler(req, res) {
  const reqStart = Date.now();
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // SECURITY P0: Use guardStaff so PIN-only tablets work AND multi-venue owners
    // are strictly scoped to their signed session's venue_id.
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'System Info')) return;

    const venueId = staff.venue_id;
    const supabase = getSupabase();

    // POST action: Owner-only "Seal Production Epoch" (asserts live financial invariants & stamps production_sealed_at)
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const action = String(req.body?.action || '').trim().toLowerCase();
      if (action !== 'seal_production_epoch') {
        return res.status(400).json({ success: false, error: 'Unsupported System Info Action' });
      }
      if (String(staff.role || '').toLowerCase() !== 'owner') {
        return res.status(403).json({ success: false, error: 'Only The Club Owner Can Seal The Production Epoch' });
      }
      const { data: inv, error: invErr } = await supabase.rpc('commander_verify_venue_ledger_invariants', {
        p_venue: venueId,
      });
      if (invErr) {
        return res.status(503).json({ success: false, error: 'Could Not Verify Financial Ledger Invariants' });
      }
      if (!inv || inv.healthy !== true) {
        return res.status(409).json({
          success: false,
          code: 'LEDGER_INVARIANT_VIOLATION',
          error: 'Cannot Seal Production Epoch While Ledger Invariant Violations Exist',
          data: { ledger_invariants: inv || null },
        });
      }
      const sealedAt = new Date().toISOString();
      const sealedBy = String(staff.display_name || staff.name || 'Owner').trim().slice(0, 120);
      const { error: sealErr } = await supabase
        .from('commander_venue_settings')
        .upsert(
          {
            venue_id: venueId,
            production_sealed_at: sealedAt,
            production_sealed_by: sealedBy,
          },
          { onConflict: 'venue_id' }
        );
      if (sealErr) {
        return res.status(500).json({ success: false, error: 'Failed To Persist Production Seal' });
      }
      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        action: 'production_epoch_sealed',
        actionCategory: 'compliance',
        targetType: 'venue',
        targetId: String(venueId),
        metadata: { sealed_at: sealedAt, sealed_by: sealedBy, ledger_invariants: inv },
        req,
      }).catch(() => {});
      return res.status(200).json({
        success: true,
        data: {
          production_sealed_at: sealedAt,
          production_sealed_by: sealedBy,
          ledger_invariants: inv,
        },
      });
    }

    try {
      const healthChecks = {};

      // 1. Database connectivity + live latency
      const dbStart = Date.now();
      const { data: venue, error: dbErr } = await supabase
        .from('poker_venues')
        .select('id, name, timezone, state, commander_activated_at, registration_completed_at')
        .eq('id', venueId)
        .maybeSingle();

      healthChecks.database = {
        status: dbErr ? 'error' : 'healthy',
        latency_ms: Date.now() - dbStart,
        error: dbErr?.message || null,
      };

      // 2. Resource counts + displays + print queue + recent system log in parallel
      const [
        tablesRes,
        staffRes,
        gamesRes,
        membersRes,
        rawDisplays,
        pendingRes,
        lastPrintRes,
        printJobsRes,
        waitlistRes,
        callsRes,
        recentLogRes,
        revocationState,
      ] = await Promise.all([
        supabase.from('commander_tables').select('id', { count: 'exact', head: true }).eq('venue_id', venueId),
        supabase.from('commander_staff').select('id', { count: 'exact', head: true }).eq('venue_id', venueId).eq('is_active', true),
        supabase.from('commander_games').select('id', { count: 'exact', head: true }).eq('venue_id', venueId).in('status', ['waiting', 'running']),
        supabase.from('commander_members').select('id', { count: 'exact', head: true }).eq('venue_id', venueId),
        readSnapshotRows(() => supabase
          .from('commander_table_displays')
          .select('id, device_id, device_name, device_type, is_online, last_heartbeat, config, table_id, commander_tables ( table_number, table_name )')
          .eq('venue_id', venueId)
          .order('last_heartbeat', { ascending: false })),
        supabase.from('commander_print_jobs').select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId).in('status', ['queued', 'printing']),
        supabase.from('commander_print_jobs').select('printed_at, created_at')
          .eq('venue_id', venueId).eq('status', 'printed')
          .order('printed_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).limit(1),
        supabase
          .from('commander_print_jobs')
          .select('id, status, created_at, printed_at')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .limit(50),
        supabase.from('commander_waitlist').select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId).in('status', ['waiting', 'called']),
        supabase.from('commander_floor_calls').select('id', { count: 'exact', head: true })
          .eq('venue_id', venueId).in('status', ['pending', 'acknowledged', 'en_route']),
        supabase
          .from('commander_system_log')
          // Named columns (2026-12-10, security leftovers): a column added to
          // the log later is not sent to the page by default.
          .select('id, action, performed_by_name, created_at')
          .eq('venue_id', venueId)
          // Sponsor screen time rows (one per TV every ten minutes) are report data, not room activity.
          .neq('action', 'sponsor_airtime')
          .order('created_at', { ascending: false })
          .limit(20),
        readDeviceRevocationState(supabase, venueId),
      ]);

      // Display fleet health (2-minute heartbeat threshold)
      const nowMs = Date.now();

      // Match the registered fleet in /api/displays/status. Pairing beacons and
      // expired or revoked tablet credentials are not offline room hardware.
      const registeredDisplays = rawDisplays.filter((d) => {
        if (isInternalPairingRow(d)) return false;
        const heartbeat = parseHeartbeatDeviceId(d.device_id);
        if (!heartbeat) return true;
        if (heartbeat.issued_at <= 0 || nowMs - heartbeat.issued_at >= DEVICE_CREDENTIAL_TTL_MS) return false;
        if (revocationState.error) return true;
        return !isDeviceCredentialRevoked({
          kind: 'tablet',
          venue_id: String(venueId),
          table_number: heartbeat.table_number,
          version: heartbeat.version,
          issued_at: heartbeat.issued_at,
          pairing_id: heartbeat.pairing_id,
        }, revocationState, nowMs).revoked;
      });

      const displays = registeredDisplays.map((d) => {
        const hb = d.last_heartbeat ? new Date(d.last_heartbeat).getTime() : 0;
        const isOnline = Boolean(
          d.is_online && Number.isFinite(hb) && hb > 0 && nowMs - hb < DISPLAY_HEARTBEAT_MS
        );
        const tblNum = d.commander_tables?.table_number ?? null;
        return {
          id: d.id,
          device_name: d.device_name || `Display ${tblNum || d.id}`,
          device_type: d.device_type || 'display',
          table_number: tblNum,
          online: isOnline,
          last_heartbeat: d.last_heartbeat || null,
        };
      });
      const onlineDisplays = displays.filter((d) => d.online).length;
      const offlineDisplays = displays.length - onlineDisplays;

      healthChecks.displays = {
        status: offlineDisplays ? 'warning' : 'healthy',
        latency_ms: 0,
        detail: `${onlineDisplays}/${displays.length} Online`,
      };

      // Print station queue health (real commander_print_jobs statuses: queued, printing, printed, voided)
      const rawPrints = Array.isArray(printJobsRes.data) ? printJobsRes.data : [];
      const pendingPrints = pendingRes.error ? null : pendingRes.count;
      const failedPrints = rawPrints.filter((j) => j.status === 'voided').length;
      const lastCompletedPrint = lastPrintRes.data?.[0];
      const printUnavailable = pendingPrints == null || lastPrintRes.error || printJobsRes.error;

      healthChecks.print_queue = {
        status: printUnavailable || failedPrints > 0 ? 'warning' : 'healthy',
        latency_ms: 0,
        detail: printUnavailable ? 'Print Queue Unavailable' : `${pendingPrints} Queued, ${failedPrints} Voided`,
      };

      for (const [key, result, label] of [
        ['waitlist', waitlistRes, 'Waiting Or Called'],
        ['floor_calls', callsRes, 'Open Floor Calls'],
      ]) {
        const unavailable = result.error || !Number.isInteger(result.count);
        healthChecks[key] = {
          status: unavailable ? 'warning' : 'healthy',
          detail: unavailable ? 'Unavailable' : `${result.count} ${label}`,
        };
      }

      // Twilio SMS configuration status (direct Twilio or World Hub signed relay)
      const twilioConfigured = isTwilioConfigured();
      healthChecks.sms_provider = {
        status: twilioConfigured ? 'healthy' : 'warning',
        latency_ms: 0,
        detail: twilioConfigured ? 'Twilio Configured' : 'Twilio Not Configured',
      };

      // Real API handler elapsed latency
      healthChecks.api = {
        status: 'healthy',
        latency_ms: Math.max(1, Date.now() - reqStart),
      };

      // Live Penny-Exact Financial Ledger Invariants & Production Seal metadata
      let ledgerInvariants = null;
      let productionSeal = { sealed_at: null, sealed_by: null };
      try {
        const [invRes, sealRes] = await Promise.all([
          typeof supabase.rpc === 'function'
            ? supabase.rpc('commander_verify_venue_ledger_invariants', { p_venue: venueId })
            : Promise.resolve({ data: null, error: null }),
          supabase
            .from('commander_venue_settings')
            .select('production_sealed_at, production_sealed_by')
            .eq('venue_id', venueId)
            .maybeSingle(),
        ]);
        if (!invRes?.error && invRes?.data) {
          ledgerInvariants = invRes.data;
          healthChecks.ledger_invariants = {
            status: invRes.data.healthy ? 'healthy' : 'error',
            detail: invRes.data.healthy
              ? 'Zero Negative Balances Or Orphaned Payouts'
              : 'Ledger Invariant Alert — Review Required',
          };
        }
        if (!sealRes?.error && sealRes?.data) {
          productionSeal = {
            sealed_at: sealRes.data.production_sealed_at || null,
            sealed_by: sealRes.data.production_sealed_by || null,
          };
        }
      } catch {
        // Non-fatal in test mocks lacking RPC
      }

      const commitSha =
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.GIT_COMMIT_SHA ||
        process.env.NEXT_PUBLIC_COMMIT_SHA ||
        null;

      const buildDate =
        process.env.VERCEL_GIT_COMMIT_DATE ||
        process.env.BUILD_DATE ||
        new Date().toISOString();

      return res.status(200).json({
        success: true,
        data: {
          version: APP_VERSION,
          commit_sha: commitSha ? String(commitSha).slice(0, 12) : 'Local Build',
          build_date: buildDate,
          environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
          platform: 'Club Commander Cloud',
          venue: venue
            ? {
                id: venue.id,
                name: venue.name,
                timezone: venue.timezone || null,
                state: venue.state || null,
                created_at: venue.commander_activated_at || venue.registration_completed_at || null,
              }
            : null,
          health: healthChecks,
          counts: {
            tables: tablesRes.count || 0,
            active_staff: staffRes.count || 0,
            active_games: gamesRes.count || 0,
            total_members: membersRes.count || 0,
          },
          displays: {
            total: displays.length,
            online: onlineDisplays,
            offline: offlineDisplays,
            devices: displays,
          },
          print_queue: {
            pending: pendingPrints,
            failed: failedPrints,
            last_printed_at: lastCompletedPrint?.printed_at || lastCompletedPrint?.created_at || null,
          },
          recent_log: recentLogRes.data || [],
          ledger_invariants: ledgerInvariants,
          production_seal: productionSeal,
          server_time: new Date().toISOString(),
          uptime_note: 'Cloud-Hosted - 99.9% Uptime SLA',
        },
      });
    } catch (err) {
      console.warn('System info error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
