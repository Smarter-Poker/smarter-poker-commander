/**
 * Export Jobs API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 6
 * GET  /api/commander/exports - List export jobs (omits large base64 file_url blobs)
 * POST /api/commander/exports - Create & process export job
 *
 * 2026-12-11: the finished file is written to the private Storage bucket
 * `commander-exports` at <venue_id>/<job_id>.<ext> (src/lib/commander/
 * exportStorage.js) and the job keeps only that path in storage_path;
 * file_url stays null. Sources are read 1,000 rows a page until done, up to
 * 250,000 rows (EXPORT_ROW_LIMIT); a job that stops there is marked
 * row_limit_reached and the Exports page says so. It used to read one request
 * of 10,000 rows, which PostgREST cut to 1,000 without saying.
 */
import { PLAYER_STATS_COLUMNS } from '../../../src/lib/commander/rewardPointsRetirement';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { withRateLimit } from '../../../src/lib/commander/rateLimit';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { escapeCsvCell } from '../../../src/lib/commander/reportExport';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows, EXPORT_ROW_LIMIT } from '../../../src/lib/commander/pagedRead';
import { uploadExportFile, purgeExpiredExportObjects } from '../../../src/lib/commander/exportStorage';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('exports/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Explicit projection omits `file_url` so GET lists never dump multi-MB base64 blobs.
export const EXPORT_LIST_COLUMNS = [
  'id',
  'venue_id',
  'requested_by',
  'export_type',
  'date_from',
  'date_to',
  'filters',
  'format',
  'status',
  'row_count',
  'file_size',
  'progress',
  'row_limit_reached',
  'error_message',
  'started_at',
  'completed_at',
  'expires_at',
  'created_at',
].join(', ');

// Per-table authoritative timestamp/order columns (never assume `created_at` exists everywhere).
export const EXPORT_ORDER_COLUMNS = Object.freeze({
  players: 'updated_at',
  sessions: 'check_in_at',
  tournaments: 'scheduled_start',
  analytics: 'date',
  comps: 'created_at',
  audit_logs: 'created_at',
  promotions: 'created_at',
  cashier_ledger: 'created_at',
  member_roster: 'created_at',
  waitlist_history: 'created_at',
  tax_w2g: 'event_date',
});

/**
 * Instants for an export's From / To business days: From's start through the
 * last millisecond of To, rollover hour included (r3 sweep 2026-12-11).
 */
export function exportDateBounds(dateFrom, dateTo, timeZone, rolloverHour = 0) {
  const fromTs = isDateKey(dateFrom) ? businessDayRange(dateFrom, timeZone, rolloverHour).start : dateFrom;
  const toTs = isDateKey(dateTo)
    ? new Date(new Date(businessDayRange(dateTo, timeZone, rolloverHour).end).getTime() - 1).toISOString()
    : dateTo;
  return { fromTs, toTs };
}

export const VALID_EXPORT_TYPES = Object.freeze(Object.keys(EXPORT_ORDER_COLUMNS));
const VALID_FORMATS = ['csv', 'json'];

function decorateExportRow(row) {
  if (!row) return row;
  // Neither the old base64 payload nor the Storage object path leaves the server.
  const { file_url: _omitted, storage_path: _storagePath, ...safe } = row;
  return {
    ...safe,
    download_url: safe.status === 'completed' ? `/api/commander/exports/${safe.id}/download` : null,
  };
}

// Auth: MANAGER (PIN terminal manager, linked manager, or owner session)
async function handler(req, res) {
  const staff = await guardManager(req, res);
  if (!staff) return;

  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method === 'GET') {
    return listExports(req, res, staff);
  }

  if (req.method === 'POST') {
    return createExport(req, res, staff);
  }

  res.setHeader('Allow', ['GET', 'POST']);
  return res.status(405).json({ success: false, error: 'Method Not Allowed' });
}

async function listExports(req, res, staff) {
  try {
    const { venue_id, status, limit: rawLimit = '25' } = req.query;
    const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 25, 1), 100);

    if (venue_id && denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;
    const targetVenueId = venue_id || staff.venue_id;

    let query = getSupabase()
      .from('commander_export_jobs')
      .select(EXPORT_LIST_COLUMNS)
      .eq('venue_id', targetVenueId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (status) {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) throw error;

    const exportsList = (Array.isArray(data) ? data : []).map(decorateExportRow);
    // The venue's business today, so the page's date presets count from the
    // same day the export window uses (r3 sweep 2026-12-11).
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), targetVenueId);
    const businessToday = businessDateKey(new Date(), timeZone, rolloverHour);

    return res.status(200).json({
      success: true,
      data: { exports: exportsList, business_today: businessToday },
      exports: exportsList,
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('List exports error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// 2026-12-10 route audit (CMD-J): `filters` was stored as whatever JSON the
// request carried (any depth, any size). No screen sends filters and the
// export processor does not read them, so they are bounded to a small flat
// object of labels: at most 20 keys of 64 characters, each value a string of
// at most 200 characters, a finite number, a boolean or null, 2,000 bytes in
// all. Anything else is refused.
export const MAX_EXPORT_FILTER_KEYS = 20;
export const MAX_EXPORT_FILTER_BYTES = 2000;
export function exportFiltersError(filters) {
  if (filters === undefined || filters === null) return null;
  if (typeof filters !== 'object' || Array.isArray(filters)) return 'Filters Must Be An Object';
  const keys = Object.keys(filters);
  if (keys.length > MAX_EXPORT_FILTER_KEYS) return `Filters May Have At Most ${MAX_EXPORT_FILTER_KEYS} Keys`;
  for (const key of keys) {
    if (key.length > 64) return 'Filter Names Must Be At Most 64 Characters';
    const v = filters[key];
    const ok = v === null
      || typeof v === 'boolean'
      || (typeof v === 'number' && Number.isFinite(v))
      || (typeof v === 'string' && v.length <= 200);
    if (!ok) return 'Each Filter Must Be Short Text, A Number, True, False Or Empty';
  }
  if (Buffer.byteLength(JSON.stringify(filters), 'utf8') > MAX_EXPORT_FILTER_BYTES) return 'Filters Are Too Large';
  return null;
}

async function createExport(req, res, staff) {
  try {
    const {
      venue_id,
      export_type,
      date_from,
      date_to,
      filters = {},
      format = 'csv',
    } = req.body || {};

    if (!venue_id || !export_type) {
      return res.status(400).json({ success: false, error: 'Venue ID And Export Type Required' });
    }
    const filtersError = exportFiltersError(filters);
    if (filtersError) {
      return res.status(400).json({ success: false, error: filtersError });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    if (!VALID_EXPORT_TYPES.includes(export_type)) {
      return res.status(400).json({ success: false, error: 'Unsupported Export Type' });
    }

    const normalizedFormat = String(format || 'csv').toLowerCase();
    if (!VALID_FORMATS.includes(normalizedFormat)) {
      return res.status(400).json({ success: false, error: 'Format Must Be CSV Or JSON' });
    }

    if (date_from && !isDateKey(date_from)) {
      return res.status(400).json({ success: false, error: 'Invalid From Date Format' });
    }
    if (date_to && !isDateKey(date_to)) {
      return res.status(400).json({ success: false, error: 'Invalid To Date Format' });
    }
    if (date_from && date_to && date_from > date_to) {
      return res.status(400).json({ success: false, error: 'From Date Must Be On Or Before To Date' });
    }

    const actorUserId = staff.user_id || staff.linked_user_id || staff.id || null;

    const { data: exportJob, error } = await getSupabase()
      .from('commander_export_jobs')
      .insert({
        venue_id,
        requested_by: actorUserId,
        export_type,
        date_from: date_from || null,
        date_to: date_to || null,
        filters: filters || {},
        format: normalizedFormat,
        status: 'pending',
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .select(EXPORT_LIST_COLUMNS)
      .maybeSingle();

    if (error) throw error;
    if (!exportJob) {
      return res.status(500).json({ success: false, error: 'Failed To Create Export Job' });
    }

    await logAction(AuditActions.EXPORT_REQUEST, {
      venueId: venue_id,
      // requested_by takes any actor id; the audit row's user_id is a profile.
      userId: staff.user_id || staff.linked_user_id || null,
      staffId: staff.id,
      actorType: 'staff',
      targetType: 'export',
      targetId: exportJob.id,
      metadata: { export_type, format: normalizedFormat },
      req,
    });

    await processExport(exportJob.id);

    // Best effort: remove this room's expired export files now as well as on
    // the hourly purge run. A failure here never fails the new export.
    try {
      await purgeExpiredExportObjects(getSupabase(), { venueId: venue_id, limit: 25 });
    } catch (purgeErr) {
      console.warn('[exports] expired file purge skipped:', purgeErr?.message || purgeErr);
    }

    const { data: updatedJob, error: updatedJobErr } = await getSupabase()
      .from('commander_export_jobs')
      .select(EXPORT_LIST_COLUMNS)
      .eq('id', exportJob.id)
      .maybeSingle();
    if (updatedJobErr) console.error('[exports] updatedJob lookup failed:', updatedJobErr.message || updatedJobErr);

    const safeJob = decorateExportRow(updatedJob || exportJob);

    if (safeJob.status === 'failed') {
      return res.status(500).json({
        success: false,
        data: { export: safeJob },
        export: safeJob,
        error: 'Export Processing Failed',
      });
    }

    return res.status(201).json({
      success: true,
      data: { export: safeJob },
      export: safeJob,
      message: 'Export Job Created',
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create export error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function processExport(exportId) {
  const sb = getSupabase();
  try {
    noteWrite(await sb
      .from('commander_export_jobs')
      .update({ status: 'processing', started_at: new Date().toISOString() })
      .eq('id', exportId), 'exports/index:commander_export_jobs.update');

    const { data: job, error: jobErr } = await sb
      .from('commander_export_jobs')
      .select('*')
      .eq('id', exportId)
      .maybeSingle();
    if (jobErr) throw jobErr;

    if (!job) return;

    // From / To are venue business days, rollover hour included: the same
    // window Close Day and the reports use (r3 sweep 2026-12-11; was midnight).
    const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(sb, job.venue_id);
    const { fromTs, toTs } = exportDateBounds(job.date_from, job.date_to, tz, rolloverHour);

    const orderColumn = EXPORT_ORDER_COLUMNS[job.export_type];
    if (!orderColumn) {
      throw new Error(`Unsupported Export Type: ${job.export_type}`);
    }

    // A fresh filtered query for each page (a Supabase builder runs once).
    const buildSourceQuery = () => {
    let query;
    switch (job.export_type) {
      case 'players':
        query = sb
          .from('commander_player_stats')
          .select(`${PLAYER_STATS_COLUMNS}, profiles:player_id(display_name, email)`)
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('updated_at', fromTs);
        if (job.date_to) query = query.lte('updated_at', toTs);
        break;

      case 'sessions':
        query = sb
          .from('commander_player_sessions')
          .select('*, profiles:player_id(display_name)')
          .eq('venue_id', job.venue_id)
          .eq('status', 'completed');
        if (job.date_from) query = query.gte('check_in_at', fromTs);
        if (job.date_to) query = query.lte('check_in_at', toTs);
        break;

      case 'tournaments':
        query = sb
          .from('commander_tournaments')
          .select('*, commander_tournament_entries(*)')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('scheduled_start', fromTs);
        if (job.date_to) query = query.lte('scheduled_start', toTs);
        break;

      case 'analytics':
        query = sb
          .from('commander_analytics_daily')
          .select('*')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('date', job.date_from);
        if (job.date_to) query = query.lte('date', job.date_to);
        break;

      case 'comps':
        query = sb
          .from('commander_member_comp_log')
          .select('*, commander_members:member_id(first_name, last_name)')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'audit_logs':
        query = sb
          .from('commander_audit_logs')
          .select('*')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'promotions':
        query = sb
          .from('commander_promotions')
          .select('*')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'cashier_ledger':
        query = sb
          .from('commander_cash_transactions')
          .select('*')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'member_roster':
        query = sb
          .from('commander_members')
          .select('id, member_number, first_name, last_name, email, phone, membership_tier, membership_status, membership_expires, total_visits, last_visit, time_balance_minutes, comp_balance, created_at')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'waitlist_history':
        query = sb
          .from('commander_waitlist_history')
          .select('*')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('created_at', fromTs);
        if (job.date_to) query = query.lte('created_at', toTs);
        break;

      case 'tax_w2g':
        query = sb
          .from('commander_tax_events')
          .select('id, venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_required, withholding_amount, withholding_rate, w2g_generated, player_acknowledged, acknowledged_at, notes, created_at')
          .eq('venue_id', job.venue_id);
        if (job.date_from) query = query.gte('event_date', job.date_from);
        if (job.date_to) query = query.lte('event_date', job.date_to);
        break;

      default:
        throw new Error(`Unsupported Export Type: ${job.export_type}`);
    }
    return query;
    };

    const primary = await readAllPages(buildSourceQuery, { maxRows: EXPORT_ROW_LIMIT });
    let data = sortRows(primary.rows, [[orderColumn, 'desc'], ['id', 'desc']]);
    let rowLimitReached = primary.truncated;

    // Sessions are check-in sessions AND seat-time (time billing) sessions;
    // the export used to hold only check-ins (QA 2026-12-07).
    if (job.export_type === 'sessions') {
      const buildTableSessionQuery = () => {
        let tsQuery = sb
          .from('commander_table_sessions')
          .select('id, player_name, member_id, member_number, membership_tier, table_number, seat_number, status, started_at, ended_at, duration_minutes, rate_per_hour, total_charge, amount_paid, time_allocated_minutes, time_added_minutes, total_paused_minutes')
          .eq('venue_id', job.venue_id)
          .in('status', ['ended', 'expired', 'removed']);
        if (job.date_from) tsQuery = tsQuery.gte('started_at', fromTs);
        if (job.date_to) tsQuery = tsQuery.lte('started_at', toTs);
        return tsQuery;
      };
      const tableSessions = await readAllPages(buildTableSessionQuery, { maxRows: EXPORT_ROW_LIMIT });
      data = mergeSessionExportRows(data, tableSessions.rows);
      rowLimitReached = rowLimitReached || tableSessions.truncated;
      if (data.length > EXPORT_ROW_LIMIT) {
        data = data.slice(0, EXPORT_ROW_LIMIT);
        rowLimitReached = true;
      }
    }

    const isJson = job.format === 'json';
    const fileContent = isJson ? JSON.stringify(data, null, 2) : convertToCSV(data);
    const fileBytes = Buffer.byteLength(fileContent, 'utf8');
    // An empty export has nothing to store; the download route answers it
    // with an empty file.
    const storagePath = fileBytes > 0
      ? await uploadExportFile(sb, { venueId: job.venue_id, jobId: job.id, format: job.format, content: fileContent })
      : null;

    noteWrite(await sb
      .from('commander_export_jobs')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        file_url: null,
        storage_path: storagePath,
        row_limit_reached: rowLimitReached,
        file_size: fileBytes,
        row_count: data.length,
        progress: 100,
        error_message: null,
      })
      .eq('id', exportId), 'exports/index:commander_export_jobs.update');
  } catch (error) {
    try { reportApiError(error); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Process export error:', error);
    noteWrite(await sb
      .from('commander_export_jobs')
      .update({
        status: 'failed',
        error_message: error?.message || 'Export Processing Failed',
      })
      .eq('id', exportId), 'exports/index:commander_export_jobs.update');
  }
}

/** One sessions export: check-in sessions and time-billing sessions, newest first. */
export function mergeSessionExportRows(checkIns, timeBilling) {
  const a = (checkIns || []).map((r) => ({ session_source: 'check_in', session_start: r.check_in_at || null, ...r }));
  const b = (timeBilling || []).map((r) => ({ session_source: 'time_billing', session_start: r.started_at || null, ...r }));
  return [...a, ...b].sort((x, y) => String(y.session_start || '').localeCompare(String(x.session_start || '')));
}

export function convertToCSV(data) {
  if (!Array.isArray(data) || data.length === 0) return '';

  const flatData = data.map(row => flattenObject(row));
  const allKeys = [...new Set(flatData.flatMap(row => Object.keys(row || {})))];
  const header = allKeys.map(escapeCsvCell).join(',');

  const rows = flatData.map(row => allKeys.map(key => escapeCsvCell(row[key])).join(','));

  return [header, ...rows].join('\n');
}

function flattenObject(obj, prefix = '') {
  const result = {};
  if (!obj || typeof obj !== 'object') return result;
  for (const key of Object.keys(obj)) {
    const newKey = prefix ? `${prefix}_${key}` : key;
    const val = obj[key];
    if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      Object.assign(result, flattenObject(val, newKey));
    } else if (Array.isArray(val)) {
      result[newKey] = JSON.stringify(val);
    } else {
      result[newKey] = val;
    }
  }
  return result;
}

export default withRateLimit(handler, 'export');
