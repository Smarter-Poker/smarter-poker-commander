/**
 * 1-Click Regulatory Audit Pack Export API
 * GET /api/commander/reports/regulatory-audit-pack?venue_id=X&startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&format=json|csv
 *
 * Aggregates audit logs, tax compliance events, and cash cage transactions
 * over the venue-timezone date range and signs the serialized package with a
 * top-level SHA-256 checksum.
 *
 * 2026-12-11: the audit rows carry the venue's hash chain from the moment
 * they are written (migration 20261211203040_commander_audit_hash_chain).
 * The pack exports each row's stored chain_seq / prev_hash / entry_hash and
 * reports the database's own walk of the venue's whole chain
 * (commander_verify_audit_chain), naming the first link that does not hold.
 * Rows written before the chain existed carry no link; they are sealed by the
 * venue's first link (audit_chain_genesis: their count and digest), which the
 * same function checks, and are exported marked as sealed history.
 * It used to build a chain at export time over whatever it read, which proved
 * only that the export agreed with itself. If the chain cannot be verified the
 * pack is refused rather than issued unverified.
 *
 * 2026-12-11 (round 3): every source is read 1,000 rows a page until it is
 * done (src/lib/commander/pagedRead.js), up to 250,000 rows a source. It used
 * to ask for 5,000 rows in one request, which PostgREST cut to 1,000, so a
 * busy month came back short without the INCOMPLETE flag ever showing. A pack
 * whose source passes 250,000 rows is still marked INCOMPLETE.
 */
import { createHash } from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { computeAuditEntryHash } from '../../../src/lib/commander/auditChain';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows, EXPORT_ROW_LIMIT } from '../../../src/lib/commander/pagedRead';
import {
  AUDIT_RETENTION_POLICY,
  isLawfulErasureTombstone,
  summarizeErasureTombstones,
  resolveWitnessSigningSecret,
  buildAuditChainWitness,
  computeAnchorChainDigest,
  readVenueAuditAnchors,
} from '../../../src/lib/commander/auditWitness';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

/** Rows read per source before the pack is marked incomplete. */
export const AUDIT_PACK_ROW_LIMIT = EXPORT_ROW_LIMIT;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/regulatory-audit-pack');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function firstParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val ? String(val).trim() : '';
}

/**
 * Formula-safe CSV cell escaping (RFC 4180 + spreadsheet injection guard).
 */
export function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const raw = String(val);
  let safe = raw;
  if (/^\s*[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function buildRegulatoryCsv({ packChecksum, chainHeadHash, chainValid, chainBreak = null, windowChain = null, erasureTombstones = null, chainWitness = null, venue, period, summary, auditChain, taxEvents }) {
  const lines = [];
  lines.push(`# Regulatory Audit Pack Checksum (SHA-256): ${packChecksum}`);
  lines.push(`# Tamper-Evident Audit Chain Head Hash: ${chainHeadHash}`);
  lines.push(`# Audit Chain Integrity Verified: ${chainValid ? 'TRUE' : 'FALSE'}`);
  if (chainBreak) {
    lines.push(`# Audit Chain Break: Link ${chainBreak.sequence ?? '?'} (${chainBreak.audit_log_id || 'Unknown Row'}): ${chainBreak.reason}`);
  }
  if (windowChain && windowChain.sealed_history_rows > 0) {
    lines.push(`# Rows Written Before The Chain (Sealed By Link 1): ${windowChain.sealed_history_rows}`);
  }
  if (windowChain && windowChain.first_sequence !== null) {
    lines.push(`# Audit Chain Links In This Window: ${windowChain.first_sequence} To ${windowChain.last_sequence} (Anchor ${windowChain.anchor_hash})`);
  }
  lines.push(`# Audit Retention Policy: ${AUDIT_RETENTION_POLICY.retention_years} Years Append-Only (${AUDIT_RETENTION_POLICY.erasure_mechanism})`);
  if (erasureTombstones && erasureTombstones.count > 0) {
    lines.push(`# Lawful Erasure Tombstones In Window: ${erasureTombstones.count}`);
  }
  if (chainWitness && chainWitness.merkle_root) {
    lines.push(`# Daily Chain Witness Merkle Root (SHA-256): ${chainWitness.merkle_root} (Signed: ${chainWitness.signed ? 'TRUE' : 'FALSE'})`);
  }
  lines.push(`# Venue: ${String(venue?.name || 'Venue').replace(/[\r\n]+/g, ' ')}`);
  lines.push(`# Reporting Window: ${period.start_date} To ${period.end_date} (${period.timezone})`);
  if (summary.audit_logs_truncated || summary.tax_events_truncated || summary.cash_transactions_truncated) {
    lines.push(`# INCOMPLETE: At Least One Source Passed The ${AUDIT_PACK_ROW_LIMIT}-Row Limit. Export A Shorter Window For A Complete Pack.`);
  }
  lines.push('');

  lines.push('Regulatory Summary');
  lines.push([
    'Audit Entries',
    'Tax Events',
    'W-2G Generated',
    'W-2G Pending',
    'Tax Gross USD',
    'Tax Net USD',
    'Withholding USD',
    'Cash Transactions',
    'Cash Volume USD',
    'Voided Transactions',
  ].map(escapeCsvCell).join(','));
  lines.push([
    summary.audit_log_count,
    summary.tax_event_count,
    summary.w2g_filed_count,
    summary.w2g_pending_count,
    summary.total_tax_gross_usd.toFixed(2),
    summary.total_tax_net_usd.toFixed(2),
    summary.total_withholding_usd.toFixed(2),
    summary.cash_transaction_count,
    summary.cash_total_volume_usd.toFixed(2),
    summary.voided_transaction_count,
  ].map(escapeCsvCell).join(','));
  lines.push('');

  lines.push('Tamper-Evident Audit Chain');
  lines.push([
    'Sequence',
    'Created At',
    'Action Category',
    'Action',
    'Actor',
    'Target Type',
    'Target ID',
    'Status',
    'Previous Hash',
    'Entry Hash',
  ].map(escapeCsvCell).join(','));
  auditChain.forEach((entry, idx) => {
    lines.push([
      entry.chain_seq ?? idx + 1,
      entry.created_at || '',
      entry.action_category || '',
      entry.action || '',
      entry.actor_name || entry.actor_type || 'System',
      entry.target_type || '',
      entry.target_id || '',
      entry.status || '',
      entry.previous_hash || '',
      entry.entry_hash || '',
    ].map(escapeCsvCell).join(','));
  });
  lines.push('');

  lines.push('IRS W-2G & Tax Compliance Events');
  lines.push([
    'Event Date',
    'Event Type',
    'Gross Amount USD',
    'Buy-In USD',
    'Net Amount USD',
    'Withholding Required',
    'Withholding Amount USD',
    'W-2G Generated',
    'Player Acknowledged',
    'Notes',
  ].map(escapeCsvCell).join(','));
  taxEvents.forEach((evt) => {
    lines.push([
      evt.event_date || '',
      evt.event_type || '',
      roundMoney(evt.gross_amount).toFixed(2),
      roundMoney(evt.buy_in).toFixed(2),
      roundMoney(evt.net_amount ?? (Number(evt.gross_amount || 0) - Number(evt.buy_in || 0))).toFixed(2),
      evt.withholding_required ? 'Yes' : 'No',
      roundMoney(evt.withholding_amount).toFixed(2),
      evt.w2g_generated ? 'Yes' : 'No',
      evt.player_acknowledged ? 'Yes' : 'No',
      evt.notes || '',
    ].map(escapeCsvCell).join(','));
  });

  return lines.join('\r\n');
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'regulatory_audit_pack', 'Regulatory Audit Pack Export')) return;

    const venueId = firstParam(req.query.venue_id) || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Regulatory Audit Pack')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    const rawStart = firstParam(req.query.startDate);
    const rawEnd = firstParam(req.query.endDate);
    const format = firstParam(req.query.format).toLowerCase() === 'csv' ? 'csv' : 'json';

    const startKey = isDateKey(rawStart) ? rawStart : addDaysToKey(todayKey, -29);
    const endKey = isDateKey(rawEnd) ? rawEnd : todayKey;

    if (startKey > endKey) {
      return res.status(400).json({ success: false, error: 'Start Date Must Be On Or Before End Date' });
    }

    const startBounds = businessDayRange(startKey, timeZone, rolloverHour);
    const endBounds = businessDayRange(endKey, timeZone, rolloverHour);
    if (!startBounds || !endBounds) {
      return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    }

    const startIso = startBounds.start;
    const endIso = endBounds.end;

    // Each source is read in pages of 1,000 by id until it is done; a failed
    // page fails that source rather than returning part of it.
    const pagedSource = (label, buildQuery) => readAllPages(buildQuery, { maxRows: AUDIT_PACK_ROW_LIMIT })
      .then((out) => ({ ...out, error: null }))
      .catch((error) => ({ rows: [], truncated: false, error: error || new Error(`${label} read failed`) }));

    const [
      { data: venueRow, error: venueErr },
      auditRead,
      taxRead,
      cashRead,
      anchorRead,
    ] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip, timezone')
        .eq('id', venueId)
        .maybeSingle(),
      pagedSource('audit logs', () => supabase
        .from('commander_audit_logs')
        .select('id, chain_seq, prev_hash, entry_hash, action, action_category, actor_name, actor_type, staff_id, user_id, target_type, target_id, target_name, status, changes, metadata, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)
        .lt('created_at', endIso)),
      pagedSource('tax events', () => supabase
        .from('commander_tax_events')
        .select('id, entry_id, tournament_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, w2g_generated, withholding_required, withholding_amount, withholding_rate, player_acknowledged, notes, created_at')
        .eq('venue_id', venueId)
        .gte('event_date', startKey)
        .lte('event_date', endKey)),
      pagedSource('cash transactions', () => supabase
        .from('commander_cash_transactions')
        .select('id, type, amount, chip_count, payment_method, player_name, table_number, seat_number, processed_by, voided_by, voided_at, void_reason, notes, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startIso)
        .lt('created_at', endIso)),
      readVenueAuditAnchors(supabase, venueId)
        .then((out) => ({ ...out, error: null }))
        .catch((error) => ({ rows: [], truncated: false, error })),
    ]);
    const auditErr = auditRead.error;
    const taxErr = taxRead.error;
    const cashErr = cashRead.error;
    if (anchorRead.error) {
      console.warn('[reports/regulatory-audit-pack] audit anchors read warning:', anchorRead.error?.message || anchorRead.error);
    }

    if (venueErr) {
      console.error('[reports/regulatory-audit-pack] venue lookup error:', venueErr.message || venueErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (auditErr) {
      console.error('[reports/regulatory-audit-pack] audit logs query error:', auditErr.message || auditErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (taxErr) {
      console.error('[reports/regulatory-audit-pack] tax events query error:', taxErr.message || taxErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }
    if (cashErr) {
      console.error('[reports/regulatory-audit-pack] cash transactions query error:', cashErr.message || cashErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    // Pages come back in id order; present the chain in link order (rows
    // written before the chain first), tax events by date and cash by time.
    const safeAuditLogs = sortRows(auditRead.rows, [['chain_seq', 'asc'], ['created_at', 'asc'], ['id', 'asc']]);
    const safeTaxEvents = sortRows(taxRead.rows, [['event_date', 'asc'], ['created_at', 'asc'], ['id', 'asc']]);
    const safeCashTxns = sortRows(cashRead.rows, [['created_at', 'asc'], ['id', 'asc']]);

    // The database walks the venue's whole chain; a pack is never issued on a
    // chain it could not check.
    const { data: verifyRows, error: verifyErr } = await supabase
      .rpc('commander_verify_audit_chain', { p_venue_id: venueId });
    const verification = Array.isArray(verifyRows) ? verifyRows[0] : verifyRows;
    if (verifyErr || !verification || typeof verification.valid !== 'boolean') {
      console.error('[reports/regulatory-audit-pack] chain verification failed:', verifyErr?.message || verifyErr || 'no result');
      return res.status(503).json({ success: false, error: 'Audit Chain Could Not Be Verified. Try Again Shortly.' });
    }
    // A row without a link predates the chain; its integrity is the venue seal
    // the database just checked (historical_sealed), never assumed here.
    const auditChain = safeAuditLogs.map((row) => {
      const tombstone = isLawfulErasureTombstone(row);
      return {
        ...row,
        previous_hash: row.prev_hash,
        chain_status: row.chain_seq === null || row.chain_seq === undefined ? 'sealed-history' : 'linked',
        ...(tombstone ? { lawful_erasure_tombstone: true, erasure_classification: 'lawful_erasure_tombstone' } : {}),
      };
    });
    const erasureTombstones = summarizeErasureTombstones(auditChain);
    const signingSecret = resolveWitnessSigningSecret();
    let chainWitness;
    if (anchorRead.error) {
      chainWitness = {
        venue_id: Number(venueId),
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
      chainWitness = buildAuditChainWitness({ venueId, anchors: anchorRead.rows || [], signingSecret });
    } else {
      chainWitness = {
        ...computeAnchorChainDigest(venueId, anchorRead.rows || []),
        signed: false,
        signature: null,
        signature_status: 'signing_secret_unconfigured',
        verification_warning: 'Audit Chain Witness Is Unsigned Because The Server Signing Secret Is Not Configured.',
      };
    }
    const linked = auditChain.filter((row) => row.chain_status === 'linked');
    const chainResult = {
      entries: auditChain,
      head_hash: verification.head_hash || 'GENESIS',
      count: auditChain.length,
    };
    const chainBreak = verification.valid ? null : {
      sequence: verification.broken_seq ?? null,
      audit_log_id: verification.broken_id ?? null,
      reason: verification.reason || 'Chain Did Not Verify',
    };
    const windowChain = {
      first_sequence: linked.length ? linked[0].chain_seq : null,
      last_sequence: linked.length ? linked[linked.length - 1].chain_seq : null,
      anchor_hash: linked.length ? linked[0].prev_hash : null,
      sealed_history_rows: auditChain.length - linked.length,
      venue_sealed_history_rows: Number(verification.historical_rows) || 0,
    };

    const w2gFiledCount = safeTaxEvents.filter((e) => Boolean(e.w2g_generated)).length;
    const totalTaxGross = roundMoney(safeTaxEvents.reduce((s, e) => s + Math.max(0, Number(e.gross_amount) || 0), 0));
    const totalTaxNet = roundMoney(
      safeTaxEvents.reduce((s, e) => {
        const net = e.net_amount !== null && e.net_amount !== undefined
          ? Number(e.net_amount) || 0
          : (Number(e.gross_amount) || 0) - (Number(e.buy_in) || 0);
        return s + net;
      }, 0)
    );
    const totalWithholding = roundMoney(
      safeTaxEvents.reduce((s, e) => s + (e.withholding_required ? Math.max(0, Number(e.withholding_amount) || 0) : 0), 0)
    );
    const voidedCashCount = safeCashTxns.filter((t) => Boolean(t.voided_at) || String(t.type || '').toLowerCase() === 'void').length;
    const cashVolume = roundMoney(
      safeCashTxns
        .filter((t) => !t.voided_at && String(t.type || '').toLowerCase() !== 'void')
        .reduce((s, t) => s + Math.abs(Number(t.amount) || 0), 0)
    );

    const summary = {
      audit_log_count: chainResult.count,
      tax_event_count: safeTaxEvents.length,
      w2g_filed_count: w2gFiledCount,
      w2g_pending_count: Math.max(0, safeTaxEvents.length - w2gFiledCount),
      total_tax_gross_usd: totalTaxGross,
      total_tax_net_usd: totalTaxNet,
      total_withholding_usd: totalWithholding,
      cash_transaction_count: safeCashTxns.length,
      cash_total_volume_usd: cashVolume,
      voided_transaction_count: voidedCashCount,
      // Each source is read in pages to a 250,000-row ceiling. A pack with a
      // source past it does not hold the whole window and says so, instead of
      // passing as complete.
      audit_logs_truncated: auditRead.truncated,
      tax_events_truncated: taxRead.truncated,
      cash_transactions_truncated: cashRead.truncated,
      row_limit_per_source: AUDIT_PACK_ROW_LIMIT,
    };

    const venueInfo = {
      id: venueId,
      name: venueRow?.name || staff.venue_name || 'Venue',
      address: [venueRow?.address, venueRow?.city, venueRow?.state, venueRow?.zip].filter(Boolean).join(', '),
      timezone: timeZone,
    };

    const period = {
      start_date: startKey,
      end_date: endKey,
      window_start: startIso,
      window_end: endIso,
      timezone: timeZone,
    };

    const packageCore = {
      schema_version: '1.0',
      generated_at: new Date().toISOString(),
      venue: venueInfo,
      period,
      summary,
      retention_policy: AUDIT_RETENTION_POLICY,
      erasure_tombstones: erasureTombstones,
      chain_witness: chainWitness,
      chain_head_hash: chainResult.head_hash,
      chain_valid: verification.valid,
      chain_checked_count: Number(verification.checked) || 0,
      chain_head_sequence: verification.head_seq ?? null,
      chain_break: chainBreak,
      chain_window: windowChain,
      chain_source: 'stored-at-write',
      audit_chain: chainResult.entries,
      tax_events: safeTaxEvents,
      cash_transactions: safeCashTxns,
    };

    // Deterministic SHA-256 checksum over the entire serialized regulatory package
    const packChecksum = createHash('sha256')
      .update(computeAuditEntryHash(packageCore, chainResult.head_hash), 'utf8')
      .digest('hex');

    await logExportAudit(supabase, {
      venueId,
      staff,
      exportType: 'regulatory_audit_pack',
      format,
      dateFrom: startKey,
      dateTo: endKey,
      rowCount: chainResult.count + safeTaxEvents.length + safeCashTxns.length,
      action: 'export_regulatory_audit_pack',
      targetType: 'regulatory_audit_pack',
      targetId: `${startKey}_to_${endKey}`,
      metadata: {
        pack_checksum_sha256: packChecksum,
        chain_valid: verification.valid,
        tombstone_count: erasureTombstones.count,
        witness_merkle_root: chainWitness.merkle_root,
      },
      req,
    });

    res.setHeader('X-Audit-Pack-SHA256', packChecksum);
    res.setHeader('X-Audit-Chain-Head', chainResult.head_hash);
    res.setHeader('X-Audit-Chain-Valid', verification.valid ? 'true' : 'false');
    if (chainBreak) res.setHeader('X-Audit-Chain-Break', `Link ${chainBreak.sequence ?? '?'}: ${chainBreak.reason}`);
    res.setHeader('Access-Control-Expose-Headers', 'X-Audit-Pack-SHA256, X-Audit-Chain-Head, X-Audit-Chain-Valid, X-Audit-Chain-Break, X-Audit-Pack-Truncated');
    res.setHeader('X-Audit-Pack-Truncated', (summary.audit_logs_truncated || summary.tax_events_truncated || summary.cash_transactions_truncated) ? 'true' : 'false');

    if (format === 'csv') {
      const csv = buildRegulatoryCsv({
        packChecksum,
        chainHeadHash: chainResult.head_hash,
        chainValid: verification.valid,
        chainBreak,
        windowChain,
        erasureTombstones,
        chainWitness,
        venue: venueInfo,
        period,
        summary,
        auditChain: chainResult.entries,
        taxEvents: safeTaxEvents,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="regulatory-audit-pack-${startKey}-to-${endKey}.csv"`);
      return res.status(200).send(csv);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...packageCore,
        pack_checksum_sha256: packChecksum,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] reports/regulatory-audit-pack:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
