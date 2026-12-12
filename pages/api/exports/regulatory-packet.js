/**
 * One-Click Daily Regulatory & Audit Packet Bundle API
 * GET /api/commander/exports/regulatory-packet?date=YYYY-MM-DD&format=json|zip
 *
 * Packages End-of-Day Cash Summary, Title 31 (CTR > $10k cash in or out / MTL >= $3k),
 * W-2G reportable tournament payouts, cage vault/marker snapshot, and
 * SHA-256 tamper-evident audit manifest into either JSON or a downloadable
 * standard `.zip` archive with PII masked by default.
 *
 * 2026-12-11 (r3 sweep):
 *  - The business day honours the venue's rollover hour, the same window as
 *    Close Day and GET /reports/title31 (it was local midnight to midnight, so
 *    a 4 AM-rollover room's packet counted a different day's cash).
 *  - Cash and audit rows are read 1,000 a page until done (pagedRead). One
 *    request of 2,000 was cut to 1,000 by PostgREST without saying, and
 *    Title 31 was then judged on part of the day.
 *  - Tournament payouts are read for the day itself (paid in the window, or
 *    unpaid-stamped and eliminated in it) across every tournament of the
 *    room. It used to take 500 unordered tournaments and 2,000 unordered paid
 *    entries of all time, so a mature room could miss today's W-2G.
 *  - Each W-2G row carries the winner's recorded taxpayer-ID answer from
 *    commander_tax_events; backup withholding is stated only when refused.
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readAllPages, sortRows, EXPORT_ROW_LIMIT } from '../../../src/lib/commander/pagedRead';
import { createServerTimer, redactRecordPii } from '../../../src/lib/commander/concurrencyAndSchema';
import { buildZipArchive } from '../../../src/lib/commander/zipBuilder';
import { buildComplianceSummary, evaluateTitle31DailyCash } from '../../../src/lib/commander/complianceGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  AUDIT_RETENTION_POLICY,
  summarizeErasureTombstones,
  resolveWitnessSigningSecret,
  buildAuditChainWitness,
  computeAnchorChainDigest,
  readVenueAuditAnchors,
} from '../../../src/lib/commander/auditWitness';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/regulatory-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** `ids` in groups of `size`, for `.in()` filters that must stay well under URL limits. */
export function chunkIds(ids, size = 100) {
  const list = Array.isArray(ids) ? ids : [];
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Every tournament entry of the room paid during [start, end), or never
 * stamped paid and eliminated during it, deduplicated by id.
 */
export async function readDayPayoutEntries(supabase, tournamentIds, range) {
  const cols = 'id, tournament_id, player_id, player_name, finish_position, payout_position, payout_amount, total_invested, paid_at, eliminated_at, payout_status';
  const byId = new Map();
  for (const chunk of chunkIds(tournamentIds)) {
    const [paid, unstamped] = await Promise.all([
      readAllPages(() => supabase.from('commander_tournament_entries').select(cols)
        .in('tournament_id', chunk).gt('payout_amount', 0)
        .gte('paid_at', range.start).lt('paid_at', range.end)),
      readAllPages(() => supabase.from('commander_tournament_entries').select(cols)
        .in('tournament_id', chunk).gt('payout_amount', 0).is('paid_at', null)
        .gte('eliminated_at', range.start).lt('eliminated_at', range.end)),
    ]);
    for (const row of [...paid.rows, ...unstamped.rows]) if (row?.id) byId.set(String(row.id), row);
  }
  return [...byId.values()];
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

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'regulatory_packet', 'Regulatory Compliance Packet Export')) return;

    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const requestedDate = typeof req.query?.date === 'string' && isDateKey(req.query.date)
      ? req.query.date
      : businessDateKey(new Date(), timeZone, rolloverHour);
    const format = String(req.query?.format || 'json').trim().toLowerCase();
    const range = businessDayRange(requestedDate, timeZone, rolloverHour);

    // A paged read that fails is an error result, like a single read was.
    const paged = (buildQuery) => readAllPages(buildQuery, { maxRows: EXPORT_ROW_LIMIT })
      .then((r) => ({ data: r.rows, truncated: r.truncated, error: null }))
      .catch((error) => ({ data: null, truncated: false, error: error || new Error('read failed') }));

    const [cashRes, auditRes, settingsRes, incidentRes, tournamentsRes, anchorRes] = await timer.time('db', () =>
      Promise.all([
        paged(() => supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, payment_method, player_name, table_number, notes, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)),
        paged(() => supabase
          .from('commander_audit_logs')
          .select('id, chain_seq, prev_hash, entry_hash, action, action_category, target_type, target_id, actor_type, staff_id, metadata, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', range.start)
          .lt('created_at', range.end)),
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
        paged(() => supabase
          .from('commander_tournaments')
          .select('id, name, buyin_amount')
          .eq('venue_id', venueId)),
        readVenueAuditAnchors(supabase, venueId)
          .then((r) => ({ data: r.rows, error: null }))
          .catch((error) => ({ data: [], error })),
      ])
    );
    if (anchorRes.error) {
      console.warn('[regulatory-packet] Audit anchors read warning:', anchorRes.error?.message || anchorRes.error);
    }
    if (cashRes.data) sortRows(cashRes.data, [['created_at', 'asc'], ['id', 'asc']]);
    if (auditRes.data) sortRows(auditRes.data, [['created_at', 'asc'], ['id', 'asc']]);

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
      let paidEntries = [];
      let tinByEntry = new Map();
      try {
        paidEntries = await timer.time('db_w2g', () => readDayPayoutEntries(supabase, tournamentIds, range));
        const entryIds = paidEntries.map((e) => e.id).filter(Boolean);
        for (const chunk of chunkIds(entryIds)) {
          const { rows } = await readAllPages(() => supabase
            .from('commander_tax_events')
            .select('id, entry_id, tin_status')
            .eq('venue_id', venueId)
            .in('entry_id', chunk));
          for (const evt of rows) if (evt?.entry_id) tinByEntry.set(String(evt.entry_id), evt.tin_status || null);
        }
      } catch (payoutsErr) {
        console.error('[regulatory-packet] Tournament payouts query failed:', payoutsErr?.message || payoutsErr);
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
            tin_status: tinByEntry.get(String(row.id)) || null,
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

    // Title 31 per player per business day, cash in and cash out judged
    // separately: CTR over $10,000 on a side, MTL at $3,000 (complianceGuard).
    const title31Day = evaluateTitle31DailyCash(activeCash);
    const title31Flags = [...title31Day.ctr_entries, ...title31Day.mtl_entries].map((entry) => ({
      player_name: entry.player_name,
      cash_in_usd: entry.cash_in_usd,
      cash_out_usd: entry.cash_out_usd,
      total_cash_usd: Math.max(entry.cash_in_usd, entry.cash_out_usd),
      filing_level: entry.filing_level,
    }));

    const tcConfig = settingsRes.data?.desk_customization?.tc_config || {};
    const vaultSnapshot = tcConfig.vault_state || null;
    const markers = Array.isArray(tcConfig.player_markers)
      ? tcConfig.player_markers.map((m) => redactRecordPii(m))
      : [];
    const auditRows = auditRes.data || [];
    const incidents = incidentRes.data || [];
    const erasureTombstones = summarizeErasureTombstones(auditRows);
    const signingSecret = resolveWitnessSigningSecret();
    let chainWitness;
    if (anchorRes.error) {
      chainWitness = {
        venue_id: venueId,
        status: 'error',
        anchor_count: 0,
        all_verified: false,
        signed: false,
        signature: null,
        signature_status: 'anchor_read_error',
        error: 'Failed To Load Daily Audit Chain Anchors',
        verification_warning: 'Daily Audit Chain Witness Could Not Be Verified Because Anchor Records Could Not Be Read.',
      };
    } else if (signingSecret) {
      chainWitness = buildAuditChainWitness({ venueId, anchors: anchorRes.data || [], signingSecret });
    } else {
      chainWitness = {
        ...computeAnchorChainDigest(venueId, anchorRes.data || []),
        signed: false,
        signature: null,
        signature_status: 'signing_secret_unconfigured',
        verification_warning: 'Audit Chain Witness Is Unsigned Because The Server Signing Secret Is Not Configured.',
      };
    }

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
      business_day_rollover_hour: rolloverHour,
      business_day_start: range.start,
      business_day_end: range.end,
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
      rows_truncated: Boolean(cashRes.truncated || auditRes.truncated),
    };

    const files = [
      { name: '01-eod-summary.json', content: JSON.stringify(eodSummary, null, 2) },
      { name: '02-cash-transactions.json', content: JSON.stringify(cashRows, null, 2) },
      { name: '03-title31-mtl-ctr.json', content: JSON.stringify(title31Flags, null, 2) },
      { name: '04-cage-vault-markers.json', content: JSON.stringify({ vault_state: vaultSnapshot, markers }, null, 2) },
      { name: '05-audit-trail.json', content: JSON.stringify(auditRows, null, 2) },
      { name: '06-incidents.json', content: JSON.stringify(incidents, null, 2) },
      { name: '07-tournament-payouts-w2g.json', content: JSON.stringify(tournamentPayoutRows, null, 2) },
      { name: '08-audit-retention-and-witness.json', content: JSON.stringify({ retention_policy: AUDIT_RETENTION_POLICY, erasure_tombstones: erasureTombstones, chain_witness: chainWitness }, null, 2) },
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

    await logExportAudit(supabase, {
      venueId,
      staff,
      exportType: 'regulatory_packet',
      format: format === 'zip' ? 'zip' : 'json',
      dateFrom: requestedDate,
      dateTo: requestedDate,
      rowCount: cashRows.length + auditRows.length + tournamentPayoutRows.length,
      action: 'export_regulatory_packet',
      targetType: 'regulatory_packet',
      targetId: requestedDate,
      metadata: {
        packet_sha256: packetDigest,
        tombstone_count: erasureTombstones.count,
        witness_merkle_root: chainWitness.merkle_root,
      },
      req,
    });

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
      res.setHeader('X-Packet-Business-Date', requestedDate);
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
        retention_policy: AUDIT_RETENTION_POLICY,
        erasure_tombstones: erasureTombstones,
        chain_witness: chainWitness,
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
