/**
 * One-Click Daily Regulatory & Audit Packet Bundle API
 * GET /api/commander/exports/regulatory-packet?date=YYYY-MM-DD&format=json|zip
 *
 * Packages End-of-Day Cash Summary, Title 31 (CTR >= $10k / MTL >= $3k),
 * W-2G reportable tournament payouts, cage vault/marker snapshot, and
 * SHA-256 tamper-evident audit manifest into either JSON or a downloadable
 * standard `.zip` archive with PII masked by default.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { createServerTimer, redactRecordPii } from '../../../src/lib/commander/concurrencyAndSchema';
import { buildZipArchive } from '../../../src/lib/commander/zipBuilder';
import { buildComplianceSummary } from '../../../src/lib/commander/complianceGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/regulatory-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    const supabase = getSupabase();
    const timeZone = await fetchVenueTimeZone(supabase, venueId).catch(() => 'America/Chicago');
    const requestedDate = typeof req.query?.date === 'string' && isDateKey(req.query.date)
      ? req.query.date
      : businessDateKey(new Date(), timeZone);
    const format = String(req.query?.format || 'json').trim().toLowerCase();
    const range = businessDayRange(requestedDate, timeZone);

    const [cashRes, auditRes, settingsRes, incidentRes, tournamentsRes] = await timer.time('db', () =>
      Promise.all([
        supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, payment_method, player_name, table_number, notes, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .order('created_at', { ascending: true })
          .limit(2000),
        supabase
          .from('commander_audit_logs')
          .select('id, action, action_category, target_type, target_id, actor_type, staff_id, metadata, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .order('created_at', { ascending: true })
          .limit(1000),
        supabase
          .from('commander_venue_settings')
          .select('venue_id, desk_customization')
          .eq('venue_id', venueId)
          .maybeSingle(),
        supabase
          .from('commander_incidents')
          .select('id, incident_type, severity, incident_status, description, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)
          .limit(200),
        supabase
          .from('commander_tournaments')
          .select('id, name, buyin_amount')
          .eq('venue_id', venueId)
          .limit(500),
      ])
    );

    if (cashRes.error || auditRes.error || settingsRes.error || incidentRes.error || tournamentsRes.error) {
      console.error('[regulatory-packet] Core compliance query failed:', {
        cash: cashRes.error?.message,
        audit: auditRes.error?.message,
        settings: settingsRes.error?.message,
        incidents: incidentRes.error?.message,
        tournaments: tournamentsRes.error?.message,
      });
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Regulatory Compliance Records' },
      });
    }

    const venueTournaments = Array.isArray(tournamentsRes.data) ? tournamentsRes.data : [];
    const tournamentMap = new Map(venueTournaments.map((t) => [t.id, t]));
    let tournamentPayoutRows = [];

    if (venueTournaments.length > 0) {
      const tournamentIds = venueTournaments.map((t) => t.id);
      const { data: paidEntries, error: payoutsErr } = await timer.time('db_w2g', () =>
        supabase
          .from('commander_tournament_entries')
          .select('id, tournament_id, player_id, player_name, finish_position, payout_position, payout_amount, total_invested, paid_at, eliminated_at, payout_status')
          .in('tournament_id', tournamentIds)
          .gt('payout_amount', 0)
          .limit(2000)
      );

      if (payoutsErr) {
        console.error('[regulatory-packet] Tournament payouts query failed:', payoutsErr.message || payoutsErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament Payout Records' },
        });
      }

      const rangeStartMs = Date.parse(range.start);
      const rangeEndMs = Date.parse(range.end);
      tournamentPayoutRows = (paidEntries || [])
        .filter((row) => {
          if (String(row?.payout_status || '').toLowerCase() === 'voided') return false;
          const eventTs = Date.parse(row?.paid_at || row?.eliminated_at || '');
          return Number.isFinite(eventTs) && eventTs >= rangeStartMs && eventTs < rangeEndMs;
        })
        .map((row) => {
          const tourney = tournamentMap.get(row.tournament_id);
          return redactRecordPii({
            ...row,
            tournament_name: tourney?.name || null,
            buy_in: row.total_invested ?? tourney?.buyin_amount ?? 0,
            finish_position: row.finish_position ?? row.payout_position ?? null,
          });
        });
    }

    const cashRows = (cashRes.data || []).map((r) => redactRecordPii(r));
    const activeCash = cashRows.filter((r) => !r.voided_at && r.type !== 'void');
    const totalBuyIns = activeCash
      .filter((r) => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(r.type))
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const totalCashOuts = activeCash
      .filter((r) => r.type === 'cash_out')
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);

    // Aggregate per-player daily cash totals for Title 31 MTL (>= $3,000) and CTR (>= $10,000)
    const byPlayer = new Map();
    for (const tx of activeCash) {
      if (String(tx.payment_method || 'cash').toLowerCase() !== 'cash') continue;
      const key = String(tx.player_name || 'Walk-In').trim();
      byPlayer.set(key, (byPlayer.get(key) || 0) + (Number(tx.amount) || 0));
    }
    const title31Flags = [];
    for (const [player, total] of byPlayer.entries()) {
      if (total >= 3000) {
        title31Flags.push({
          player_name: player,
          total_cash_usd: Math.round(total * 100) / 100,
          filing_level: total >= 10000 ? 'CTR_REQUIRED' : 'MTL_LOG',
        });
      }
    }

    const tcConfig = settingsRes.data?.desk_customization?.tc_config || {};
    const vaultSnapshot = tcConfig.vault_state || null;
    const markers = Array.isArray(tcConfig.player_markers)
      ? tcConfig.player_markers.map((m) => redactRecordPii(m))
      : [];
    const auditRows = auditRes.data || [];
    const incidents = incidentRes.data || [];

    const complianceThresholds = buildComplianceSummary({
      venueId,
      businessDate: requestedDate,
      cashTransactions: activeCash,
      tournamentPayouts: tournamentPayoutRows,
    });

    const eodSummary = {
      venue_id: venueId,
      business_date: requestedDate,
      time_zone: timeZone,
      generated_at: new Date().toISOString(),
      generated_by: staff.display_name || staff.name || 'Manager',
      pii_masked: true,
      totals: {
        transaction_count: activeCash.length,
        void_count: cashRows.length - activeCash.length,
        total_buy_ins_usd: Math.round(totalBuyIns * 100) / 100,
        total_cash_outs_usd: Math.round(totalCashOuts * 100) / 100,
        net_drop_usd: Math.round((totalBuyIns - totalCashOuts) * 100) / 100,
        title31_mtl_count: title31Flags.filter((f) => f.filing_level === 'MTL_LOG').length,
        title31_ctr_count: title31Flags.filter((f) => f.filing_level === 'CTR_REQUIRED').length,
        w2g_flagged_count: complianceThresholds.w2g.w2g_flagged_count,
        audit_events_count: auditRows.length,
        incidents_count: incidents.length,
      },
    };

    const files = [
      { name: '01-eod-summary.json', content: JSON.stringify(eodSummary, null, 2) },
      { name: '02-cash-transactions.json', content: JSON.stringify(cashRows, null, 2) },
      { name: '03-title31-mtl-ctr.json', content: JSON.stringify(title31Flags, null, 2) },
      { name: '04-cage-vault-markers.json', content: JSON.stringify({ vault_state: vaultSnapshot, markers }, null, 2) },
      { name: '05-audit-trail.json', content: JSON.stringify(auditRows, null, 2) },
      { name: '06-incidents.json', content: JSON.stringify(incidents, null, 2) },
      { name: '07-tournament-payouts-w2g.json', content: JSON.stringify(tournamentPayoutRows, null, 2) },
      { name: 'compliance-thresholds.json', content: JSON.stringify(complianceThresholds, null, 2) },
    ];

    const manifestHashes = files.map((f) => ({
      file: f.name,
      bytes: Buffer.byteLength(f.content, 'utf8'),
      sha256: sha256Hex(f.content),
    }));
    const packetDigest = sha256Hex(JSON.stringify(manifestHashes));
    const manifest = {
      schema: 'commander-regulatory-packet-v1',
      venue_id: venueId,
      business_date: requestedDate,
      generated_at: eodSummary.generated_at,
      packet_sha256: packetDigest,
      files: manifestHashes,
    };

    if (format === 'zip') {
      const zipBuffer = buildZipArchive([
        { name: '00-SHA256-MANIFEST.json', content: JSON.stringify(manifest, null, 2) },
        ...files,
      ]);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-regulatory-packet-${requestedDate}.zip"`
      );
      res.setHeader('X-Packet-SHA256', packetDigest);
      timer.flush();
      return res.status(200).send(zipBuffer);
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        manifest,
        eod_summary: eodSummary,
        title31_flags: title31Flags,
        compliance_thresholds: complianceThresholds,
        audit_events_count: auditRows.length,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
