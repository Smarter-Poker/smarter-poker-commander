// @ts-check
/**
 * 1-Click IRS W-2G Pending-TIN & Filing Batch Export Queue API
 *
 * GET  /api/promotions/w2g-queue?venue_id=...&year=YYYY|all&status=all|pending_tin|ready_to_file|ungenerated|filed&format=json|csv
 * POST /api/promotions/w2g-queue
 *   { venue_id, action: 'mark_generated' | 'update_tin_status', ids: [...], tin_status?: 'on_file' | 'refused' }
 *
 * Paginates commander_tax_events via readAllPages, summarizes pending_tin_count,
 * ungenerated_count, filed_count, total_gross_amount, and total_withholding,
 * supports formula-injection-safe CSV batch export, and enforces commander_tax_events
 * TIN-status compliance on batch updates with full audit logging.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnless } from '../../../src/lib/commander/promotionRoles';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { logAction } from '../../../src/lib/commander/audit';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';
import { csvSafeCell as escapeCsvCell } from '../../../src/lib/commander/csvSafe';
import { businessDateKey, yearOfKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  BACKUP_WITHHOLDING_RATE,
  backupWithholdingAmount,
  backupWithholdingRequired,
  normalizeTinStatus,
} from '../../../src/lib/commander/w2gRules';

export const W2G_QUEUE_MAX_ROWS = 50000;
const PROFILE_CHUNK = 100;
const MAX_BATCH_IDS = 100;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/w2g-queue');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function firstParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val !== undefined && val !== null ? String(val).trim() : '';
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function extractNotePlayerName(notes) {
  if (!notes) return '';
  const m = String(notes).match(/\[Player:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

function eventTypeLabel(eventType) {
  switch (String(eventType || '').toLowerCase()) {
    case 'high_hand': return 'High Hand Promotion';
    case 'bad_beat_jackpot': return 'Bad Beat Jackpot';
    case 'promotion': return 'Poker Room Promotion';
    case 'cash_jackpot': return 'Cash Game Jackpot';
    case 'tournament_win': return 'Poker Tournament';
    default: return 'Gambling Winnings';
  }
}

/**
 * Pure summary & queue builder for commander_tax_events rows.
 */
export function summarizeW2gQueue(events = []) {
  const safe = Array.isArray(events) ? events.filter(Boolean) : [];
  let pendingTinCount = 0;
  let tinOnFileCount = 0;
  let tinRefusedCount = 0;
  let readyToFileCount = 0;
  let ungeneratedCount = 0;
  let filedCount = 0;
  let totalGross = 0;
  let totalNet = 0;
  let totalWithholding = 0;

  for (const row of safe) {
    const tin = normalizeTinStatus(row.tin_status);
    const filed = Boolean(row.w2g_generated);
    const gross = roundMoney(Math.max(0, Number(row.gross_amount) || 0));
    const buyIn = roundMoney(Math.max(0, Number(row.buy_in) || 0));
    const net = row.net_amount !== null && row.net_amount !== undefined
      ? roundMoney(Number(row.net_amount) || 0)
      : roundMoney(gross - buyIn);
    const withheld = roundMoney(Math.max(0, Number(row.withholding_amount) || 0));

    if (!tin) pendingTinCount += 1;
    else if (tin === 'on_file') tinOnFileCount += 1;
    else if (tin === 'refused') tinRefusedCount += 1;

    if (filed) {
      filedCount += 1;
    } else {
      ungeneratedCount += 1;
      if (tin) readyToFileCount += 1;
    }

    totalGross = roundMoney(totalGross + gross);
    totalNet = roundMoney(totalNet + net);
    totalWithholding = roundMoney(totalWithholding + withheld);
  }

  return {
    total_count: safe.length,
    pending_tin_count: pendingTinCount,
    tin_on_file_count: tinOnFileCount,
    tin_refused_count: tinRefusedCount,
    ready_to_file_count: readyToFileCount,
    ungenerated_count: ungeneratedCount,
    filed_count: filedCount,
    total_gross_amount: totalGross,
    total_net_amount: totalNet,
    total_withholding: totalWithholding,
  };
}

/**
 * Pure formula-injection-safe IRS W-2G filing batch CSV builder.
 */
export function buildW2gQueueCsv(events = [], venue = {}) {
  const payerName = String(venue?.name || 'Poker Room');
  const payerEin = String(venue?.payer_ein || '');
  const header = [
    'Event ID',
    'Event Date',
    'Event Type',
    'Winner Name',
    'Payer Name',
    'Payer EIN',
    'Gross Amount',
    'Buy-In',
    'Net Reportable',
    'TIN Status',
    'Backup Withholding Required',
    'Federal Withholding',
    'W-2G Filing Status',
    'Notes',
  ];

  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of Array.isArray(events) ? events : []) {
    const gross = roundMoney(Math.max(0, Number(row.gross_amount) || 0));
    const buyIn = roundMoney(Math.max(0, Number(row.buy_in) || 0));
    const net = row.net_amount !== null && row.net_amount !== undefined
      ? roundMoney(Number(row.net_amount) || 0)
      : roundMoney(gross - buyIn);
    const withholding = roundMoney(Math.max(0, Number(row.withholding_amount) || 0));
    const tinStatus = normalizeTinStatus(row.tin_status);
    const tinLabel = tinStatus === 'on_file'
      ? 'On File'
      : tinStatus === 'refused'
        ? 'Refused'
        : 'Pending TIN';

    const cells = [
      row.id || '',
      row.event_date || '',
      eventTypeLabel(row.event_type),
      row.player_name || 'Unknown Player',
      payerName,
      payerEin,
      gross.toFixed(2),
      buyIn.toFixed(2),
      net.toFixed(2),
      tinLabel,
      row.withholding_required ? 'Yes' : 'No',
      withholding.toFixed(2),
      row.w2g_generated ? 'Filed' : 'Ungenerated',
      row.notes || '',
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }

  return lines.join('\n');
}

function filterQueueRows(rows, statusFilter) {
  switch (statusFilter) {
    case 'pending_tin':
      return rows.filter((r) => !normalizeTinStatus(r.tin_status));
    case 'ready_to_file':
      return rows.filter((r) => Boolean(normalizeTinStatus(r.tin_status)) && !r.w2g_generated);
    case 'ungenerated':
      return rows.filter((r) => !r.w2g_generated);
    case 'filed':
      return rows.filter((r) => Boolean(r.w2g_generated));
    default:
      return rows;
  }
}

async function handleGet(req, res, staff, venueId) {
  const supabase = getSupabase();
  const rawYear = firstParam(req.query.year);
  const statusFilter = firstParam(req.query.status).toLowerCase() || 'all';
  const format = firstParam(req.query.format).toLowerCase() === 'csv' ? 'csv' : 'json';

  if (format === 'csv') {
    if (denyExportPermission(res, staff, 'w2g', 'IRS W-2G Queue CSV Export')) return;
  }

  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
  const currentYear = yearOfKey(businessDateKey(new Date(), timeZone, rolloverHour)) || new Date().getFullYear();

  let targetYear = null;
  if (rawYear.toLowerCase() !== 'all') {
    const parsed = rawYear ? parseInt(rawYear, 10) : currentYear;
    if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_YEAR', message: 'Year Must Be A Valid Four-Digit Year Or All' },
      });
    }
    targetYear = parsed;
  }

  const [eventsRead, venueRes, settingsRes] = await Promise.all([
    readAllPages(() => {
      let q = supabase
        .from('commander_tax_events')
        .select(`
          id, venue_id, player_id, tournament_id, entry_id, event_type, event_date,
          gross_amount, buy_in, net_amount,
          withholding_required, withholding_amount, withholding_rate,
          tin_status, tin_status_at, tin_status_by,
          w2g_generated, w2g_document_url,
          player_acknowledged, acknowledged_at,
          notes, created_at
        `)
        .eq('venue_id', venueId);
      if (targetYear !== null) {
        q = q.gte('event_date', `${targetYear}-01-01`).lte('event_date', `${targetYear}-12-31`);
      }
      return q;
    }, { maxRows: W2G_QUEUE_MAX_ROWS })
      .then((r) => ({ data: sortRows(r.rows, [['event_date', 'desc'], ['created_at', 'desc']]), truncated: r.truncated, error: null }))
      .catch((error) => ({ data: null, truncated: false, error })),
    supabase
      .from('poker_venues')
      .select('id, name, address, city, state, zip')
      .eq('id', venueId)
      .maybeSingle(),
    supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle(),
  ]);

  if (eventsRead.error) throw eventsRead.error;
  if (venueRes.error) throw venueRes.error;
  if (settingsRes.error) throw settingsRes.error;

  const allEvents = Array.isArray(eventsRead.data) ? eventsRead.data : [];
  const playerIds = [...new Set(allEvents.map((e) => e.player_id).filter(Boolean))];
  const profileMap = {};
  for (let i = 0; i < playerIds.length; i += PROFILE_CHUNK) {
    const chunk = playerIds.slice(i, i + PROFILE_CHUNK);
    const { data: profiles, error: profilesErr } = await supabase
      .from('profiles')
      .select('id, display_name, full_name')
      .in('id', chunk);
    if (profilesErr) throw profilesErr;
    for (const p of profiles || []) {
      profileMap[p.id] = p.full_name || p.display_name || 'Unknown Player';
    }
  }

  const enriched = allEvents.map((row) => ({
    ...row,
    player_name: profileMap[row.player_id] || extractNotePlayerName(row.notes) || 'Unknown Player',
    event_type_label: eventTypeLabel(row.event_type),
  }));

  const summary = summarizeW2gQueue(enriched);
  const filtered = filterQueueRows(enriched, statusFilter);

  const savedTaxConfig = settingsRes.data?.desk_customization?.tax_payer || {};
  const venueInfo = {
    id: venueId,
    name: savedTaxConfig.payer_name || venueRes.data?.name || 'Poker Room',
    payer_ein: savedTaxConfig.payer_ein || '',
  };

  if (format === 'csv') {
    const csv = buildW2gQueueCsv(filtered, venueInfo);
    const yearSlug = targetYear !== null ? String(targetYear) : 'all';
    try {
      await logExportAudit(supabase, {
        venueId,
        staff,
        exportType: 'w2g',
        format: 'csv',
        dateFrom: targetYear !== null ? `${targetYear}-01-01` : null,
        dateTo: targetYear !== null ? `${targetYear}-12-31` : null,
        rowCount: filtered.length,
        action: 'w2g_queue_export_csv',
        targetType: 'commander_tax_events',
        targetId: yearSlug,
        metadata: {
          year: targetYear ?? 'all',
          status_filter: statusFilter,
          row_count: filtered.length,
        },
        req,
      });
    } catch { /* export audit is best effort */ }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="w2g-filing-queue-${yearSlug}.csv"`);
    return res.status(200).send(csv);
  }

  return res.status(200).json({
    success: true,
    data: {
      year: targetYear ?? 'all',
      status_filter: statusFilter,
      venue: venueInfo,
      summary: {
        ...summary,
        truncated: Boolean(eventsRead.truncated),
      },
      events: filtered,
    },
  });
}

async function handlePost(req, res, staff, venueId) {
  const supabase = getSupabase();
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const rawIds = Array.isArray(body.ids)
    ? body.ids
    : (body.tax_event_id ? [body.tax_event_id] : []);
  const ids = [...new Set(rawIds.map((v) => String(v || '').trim()).filter(Boolean))];

  if (ids.length === 0) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Select At Least One W-2G Tax Event' },
    });
  }
  if (ids.length > MAX_BATCH_IDS) {
    return res.status(400).json({
      success: false,
      error: { code: 'BATCH_TOO_LARGE', message: 'At Most 100 Tax Events May Be Updated Per Request' },
    });
  }

  const rawAction = String(body.action || '').trim().toLowerCase();
  const hasTinInput = body.tin_status !== undefined && body.tin_status !== null && body.tin_status !== '';
  const action = rawAction || (hasTinInput ? 'update_tin_status' : (body.w2g_generated === true ? 'mark_generated' : ''));

  if (!['update_tin_status', 'mark_generated'].includes(action)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be Update TIN Status Or Mark Generated' },
    });
  }

  let nextTinStatus = null;
  if (action === 'update_tin_status') {
    nextTinStatus = normalizeTinStatus(body.tin_status);
    if (!nextTinStatus) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_TIN_STATUS', message: 'TIN Status Must Be On File Or Refused' },
      });
    }
  }

  // Always scope initial lookup strictly to venueId so cross-venue UUIDs
  // return the exact same 404 NOT_FOUND as nonexistent UUIDs (zero existence oracle).
  const { data: rows, error: fetchErr } = await supabase
    .from('commander_tax_events')
    .select('id, venue_id, event_type, gross_amount, buy_in, net_amount, tin_status, w2g_generated, w2g_document_url')
    .eq('venue_id', venueId)
    .in('id', ids);

  if (fetchErr) throw fetchErr;
  const foundRows = Array.isArray(rows) ? rows : [];
  if (foundRows.length === 0) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Tax Events Not Found', missing_ids: ids },
    });
  }
  if (foundRows.length !== ids.length) {
    const foundIdSet = new Set(foundRows.map((r) => String(r.id)));
    const missingIds = ids.filter((id) => !foundIdSet.has(String(id)));
    return res.status(404).json({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'One Or More Tax Events Were Not Found',
        missing_ids: missingIds,
      },
    });
  }

  for (const row of foundRows) {
    if (denyCrossVenue(res, staff, row, 'Tax Event')) return;
  }

  if (action === 'update_tin_status') {
    const alreadyFiled = foundRows.filter((r) => Boolean(r.w2g_generated));
    if (alreadyFiled.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'W2G_ALREADY_GENERATED',
          message: 'Cannot Change Taxpayer ID Status After Form W-2G Has Been Generated',
          filed_ids: alreadyFiled.map((r) => r.id),
        },
      });
    }
  }

  if (action === 'mark_generated') {
    const missingTin = foundRows.filter((r) => !normalizeTinStatus(r.tin_status));
    if (missingTin.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TIN_STATUS_REQUIRED',
          message: 'Record Taxpayer ID Status Before Marking Selected W-2G Forms Generated',
          missing_tin_ids: missingTin.map((r) => r.id),
        },
      });
    }
  }

  const nowIso = new Date().toISOString();
  const updatedRows = [];
  const conflictedIds = [];

  for (const row of foundRows) {
    const gross = roundMoney(Math.max(0, Number(row.gross_amount) || 0));
    const buyIn = roundMoney(Math.max(0, Number(row.buy_in) || 0));
    const net = row.net_amount !== null && row.net_amount !== undefined
      ? roundMoney(Number(row.net_amount) || 0)
      : roundMoney(gross - buyIn);

    let patch;
    let updateQuery;
    if (action === 'update_tin_status') {
      const withholdReq = backupWithholdingRequired(nextTinStatus);
      const withholdAmt = withholdReq
        ? backupWithholdingAmount(row.event_type || 'tournament_win', gross, net)
        : 0;
      patch = {
        tin_status: nextTinStatus,
        tin_status_at: nowIso,
        tin_status_by: staff.id || null,
        withholding_required: withholdReq,
        withholding_rate: withholdReq ? BACKUP_WITHHOLDING_RATE : null,
        withholding_amount: withholdAmt,
      };
      // Conditional CAS: refuse if w2g_generated became true or tin_status changed concurrently.
      updateQuery = supabase
        .from('commander_tax_events')
        .update(patch)
        .eq('id', row.id)
        .eq('venue_id', venueId);
      updateQuery = row.w2g_generated === false
        ? updateQuery.eq('w2g_generated', false)
        : updateQuery.is('w2g_generated', null);
      updateQuery = row.tin_status == null
        ? updateQuery.is('tin_status', null)
        : updateQuery.eq('tin_status', row.tin_status);
    } else {
      const withholdReq = backupWithholdingRequired(row.tin_status);
      const withholdAmt = withholdReq
        ? backupWithholdingAmount(row.event_type || 'tournament_win', gross, net)
        : 0;
      patch = {
        w2g_generated: true,
        w2g_document_url: row.w2g_document_url || `w2g://${row.id}`,
        withholding_required: withholdReq,
        withholding_rate: withholdReq ? BACKUP_WITHHOLDING_RATE : null,
        withholding_amount: withholdAmt,
      };
      // Conditional CAS: refuse if tin_status changed or w2g_generated transitioned concurrently.
      updateQuery = supabase
        .from('commander_tax_events')
        .update(patch)
        .eq('id', row.id)
        .eq('venue_id', venueId)
        .eq('tin_status', row.tin_status);
      if (row.w2g_generated === false) {
        updateQuery = updateQuery.eq('w2g_generated', false);
      } else if (row.w2g_generated == null) {
        updateQuery = updateQuery.is('w2g_generated', null);
      } else {
        updateQuery = updateQuery.eq('w2g_generated', true);
      }
    }

    const { data: saved, error: updErr } = await updateQuery
      .select('id, venue_id, event_type, event_date, gross_amount, net_amount, tin_status, tin_status_at, withholding_required, withholding_amount, w2g_generated, w2g_document_url')
      .maybeSingle();

    if (updErr) throw updErr;
    if (saved) {
      updatedRows.push(saved);
    } else {
      conflictedIds.push(row.id);
    }
  }

  if (conflictedIds.length > 0) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'CONCURRENT_STATE_CONFLICT',
        message: 'One Or More Tax Events Changed Concurrently - Refresh And Try Again',
        conflicted_ids: conflictedIds,
        updated_count: updatedRows.length,
      },
    });
  }

  try {
    await logAction(
      {
        action: action === 'update_tin_status' ? 'w2g_queue_tin_status_updated' : 'w2g_queue_marked_generated',
        category: 'admin',
      },
      {
        venueId,
        staffId: staff.id || null,
        targetType: 'commander_tax_events',
        targetId: updatedRows.length === 1 ? String(updatedRows[0].id) : `batch:${updatedRows.length}`,
        targetName: action === 'update_tin_status'
          ? `W-2G TIN Status (${nextTinStatus})`
          : `W-2G Batch Generated (${updatedRows.length})`,
        metadata: {
          action,
          updated_count: updatedRows.length,
          ids: updatedRows.map((r) => r.id),
          ...(nextTinStatus ? { tin_status: nextTinStatus } : {}),
        },
        req,
      }
    );
  } catch { /* audit is best effort */ }

  return res.status(200).json({
    success: true,
    data: {
      action,
      updated_count: updatedRows.length,
      events: updatedRows,
      message: action === 'update_tin_status'
        ? `Updated TIN Status For ${updatedRows.length} Tax Event${updatedRows.length === 1 ? '' : 's'}`
        : `Marked ${updatedRows.length} W-2G Form${updatedRows.length === 1 ? '' : 's'} Generated`,
    },
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (req.method === 'POST') {
      if (denyUnless(res, staff, 'report.tax.write')) return;
    } else if (denyUnless(res, staff, 'report.tax')) {
      return;
    }

    const venueId = (req.method === 'GET' ? firstParam(req.query.venue_id) : firstParam(req.body?.venue_id))
      || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'W-2G Filing Queue')) return;

    if (req.method === 'GET') {
      return await handleGet(req, res, staff, venueId);
    }
    return await handlePost(req, res, staff, venueId);
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] promotions/w2g-queue:', err?.code || 'error');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Process W-2G Filing Queue' },
      });
    }
  }
}
