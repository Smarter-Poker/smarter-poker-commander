/**
 * Currency Transaction Report (CTR) filing tracker.
 *
 * GET  /api/commander/reports/ctr-filings?venue_id=...&status=open|overdue|filed|all
 *      Lists the venue's CTR records (default: open, which includes overdue).
 *      A CTR is due 15 days after its business day (31 CFR 1010.306(a)(1)).
 * POST /api/commander/reports/ctr-filings
 *      { venue_id, id, bsa_id, notes? } records that the CTR was filed with
 *      FinCEN. A record is filed once; a filed record cannot be changed.
 *
 * Records are created by GET /api/commander/reports/title31 when a player's
 * cash in or cash out for the day is more than $10,000.
 *
 * Auth: manager session, own venue only. private, no-store.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { shapeCtrFiling } from './title31';
import {
  classifyCtrDeadline,
  ctrEscalationTag,
  validateCtrBatchFilings,
  buildFincenCtrCsv,
  buildFincenCtrXml,
} from '../../../src/lib/commander/fincenExport';
import { denyExportPermission, logExportAudit } from '../../../src/lib/commander/exportPermissions';

const STATUSES = ['open', 'overdue', 'filed', 'all'];
const EXPORT_FORMATS = ['json', 'fincen-csv', 'fincen-xml'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BSA_ID_RE = /^[A-Za-z0-9-]{1,40}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/ctr-filings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** Validate a filing body. Returns { value } or { error }. */
export function parseCtrFilingBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  const id = typeof b.id === 'string' ? b.id.trim() : '';
  if (!UUID_RE.test(id)) return { error: 'A CTR Record Is Required' };
  const bsaId = typeof b.bsa_id === 'string' ? b.bsa_id.trim() : '';
  if (!BSA_ID_RE.test(bsaId)) return { error: 'Enter The BSA ID FinCEN Gave The Filed Report' };
  const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
  if (notes.length > 1000) return { error: 'Notes Must Be 1,000 Characters Or Fewer' };
  return { value: { id, bsaId, notes } };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyExportPermission(res, staff, 'ctr_filings', 'CTR Filings')) return;

    const venueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'CTR Filings')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    if (req.method === 'GET') {
      const status = typeof req.query?.status === 'string' ? req.query.status : 'open';
      if (!STATUSES.includes(status)) return res.status(400).json({ success: false, error: 'Invalid Status' });
      const format = typeof req.query?.format === 'string' && req.query.format.trim()
        ? req.query.format.trim().toLowerCase()
        : 'json';
      if (!EXPORT_FORMATS.includes(format)) {
        return res.status(400).json({ success: false, error: 'Invalid Export Format' });
      }

      const { rows: rawRows, truncated } = await readAllPages(() => {
        let query = supabase
          .from('commander_ctr_filings')
          .select('id, business_date, player_key, player_name, total_cash_in, total_cash_out, due_date, filed_at, filed_by_name, bsa_id, notes')
          .eq('venue_id', venueId);
        if (status === 'open') query = query.is('filed_at', null);
        if (status === 'overdue') query = query.is('filed_at', null).lt('due_date', todayKey);
        if (status === 'filed') query = query.not('filed_at', 'is', null);
        return query;
      });
      const data = sortRows(rawRows || [], [['due_date', 'asc'], ['id', 'asc']]);

      const filings = data
        .map((r) => {
          const shaped = shapeCtrFiling(r, todayKey);
          if (!shaped) return null;
          const esc = classifyCtrDeadline(shaped.due_date, shaped.filed_at, todayKey);
          return {
            ...shaped,
            escalation_status: esc.escalation_status,
            days_until_due: esc.days_until_due,
            days_overdue: esc.days_overdue,
            due_today: esc.due_today,
          };
        })
        .filter(Boolean);

      const validation = validateCtrBatchFilings(filings);
      const warningCount = filings.filter((f) => f.escalation_status === 'warning_day_12').length;
      const overdueCount = filings.filter((f) => f.escalation_status === 'overdue_day_15' || f.status === 'overdue').length;

      if (format === 'fincen-csv' || format === 'fincen-xml') {
        if (!validation.valid) {
          return res.status(422).json({
            success: false,
            error: {
              code: 'CTR_BATCH_VALIDATION_FAILED',
              message: 'CTR Batch Failed FinCEN Validation Before Export',
              errors: validation.errors,
            },
            data: { validation },
          });
        }
        const [venueRes, settingsRes] = await Promise.all([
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
        if (venueRes?.error) throw venueRes.error;
        if (settingsRes?.error) throw settingsRes.error;
        const taxPayer = settingsRes?.data?.desk_customization?.tax_payer || {};
        const venueMeta = {
          ...(venueRes?.data || {}),
          payer_name: taxPayer.payer_name || venueRes?.data?.name || staff.venue_name || 'Gaming Institution',
          payer_ein: taxPayer.payer_ein || '',
          payer_address: taxPayer.payer_address || venueRes?.data?.address || '',
        };

        await logExportAudit(supabase, {
          venueId,
          staff,
          exportType: 'ctr_filings',
          format,
          dateFrom: filings[0]?.business_date || todayKey,
          dateTo: filings[filings.length - 1]?.business_date || todayKey,
          rowCount: filings.length,
          action: format === 'fincen-xml' ? 'export_fincen_ctr_xml' : 'export_fincen_ctr_csv',
          targetType: 'commander_ctr_filings',
          targetId: String(venueId),
          req,
        });

        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (format === 'fincen-xml') {
          const xml = buildFincenCtrXml(filings, venueMeta, { now: todayKey });
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="fincen-ctr-batch-${todayKey}.xml"`);
          return res.status(200).send(xml);
        }
        const csv = buildFincenCtrCsv(filings, venueMeta, { now: todayKey });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="fincen-ctr-batch-${todayKey}.csv"`);
        return res.status(200).send(csv);
      }

      return res.status(200).json({
        success: true,
        data: {
          business_today: todayKey,
          status,
          open_count: filings.filter((f) => f.status !== 'filed').length,
          warning_count: warningCount,
          overdue_count: overdueCount,
          rows_truncated: Boolean(truncated),
          validation,
          filings,
        },
      });
    }

    if (req.body?.action === 'escalate_overdue') {
      const { rows: rawOpenRows } = await readAllPages(() => supabase
        .from('commander_ctr_filings')
        .select('id, business_date, player_key, player_name, total_cash_in, total_cash_out, due_date, filed_at, filed_by_name, bsa_id, notes')
        .eq('venue_id', venueId)
        .is('filed_at', null));
      const openRows = sortRows(rawOpenRows || [], [['due_date', 'asc'], ['id', 'asc']]);

      const classified = openRows
        .map((r) => {
          const shaped = shapeCtrFiling(r, todayKey);
          if (!shaped) return null;
          const esc = classifyCtrDeadline(shaped.due_date, shaped.filed_at, todayKey);
          return { ...shaped, ...esc };
        })
        .filter(Boolean);

      const actionable = classified.filter(
        (f) => f.escalation_status === 'warning_day_12' || f.escalation_status === 'overdue_day_15'
      );

      let existingDescriptions = [];
      if (actionable.length > 0) {
        const { rows: existingIncidents } = await readAllPages(() => supabase
          .from('commander_incidents')
          .select('id, description')
          .eq('venue_id', venueId)
          .ilike('description', '%[CTR-ESCALATION:%'));
        existingDescriptions = (Array.isArray(existingIncidents) ? existingIncidents : [])
          .map((row) => String(row?.description || ''));
      }

      const pendingEscalations = [];
      let skippedExistingCount = 0;

      for (const filing of actionable) {
        const tag = ctrEscalationTag(filing.id, filing.escalation_status);
        const alreadyLogged = existingDescriptions.some((d) => d.includes(tag));
        if (alreadyLogged) {
          skippedExistingCount += 1;
          continue;
        }
        const isOverdue = filing.escalation_status === 'overdue_day_15';
        const summaryText = isOverdue
          ? `CTR Day 15 Overdue Alert: ${filing.player_name} (Business Day ${filing.business_date}, Due ${filing.due_date}, ${filing.days_overdue} Day(s) Overdue). Cash In $${filing.total_cash_in.toFixed(2)} / Cash Out $${filing.total_cash_out.toFixed(2)}. ${tag}`
          : `CTR Day 12 Warning Alert: ${filing.player_name} (Business Day ${filing.business_date}, Due ${filing.due_date}, ${filing.days_until_due} Day(s) Remaining). Cash In $${filing.total_cash_in.toFixed(2)} / Cash Out $${filing.total_cash_out.toFixed(2)}. ${tag}`;
        existingDescriptions.push(summaryText);
        pendingEscalations.push({
          filing,
          isOverdue,
          payload: {
            venue_id: Number(venueId),
            incident_type: 'other',
            severity: isOverdue ? 'critical' : 'high',
            incident_status: 'open',
            follow_up_required: true,
            reported_by: staff.id != null ? String(staff.id) : null,
            players_involved: filing.player_name ? [filing.player_name] : [],
            description: summaryText,
          },
        });
      }

      // Bounded parallel batches of 8 instead of serial N+1 round-trips
      const incidentsCreated = [];
      const BATCH_SIZE = 8;
      for (let i = 0; i < pendingEscalations.length; i += BATCH_SIZE) {
        const slice = pendingEscalations.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.all(slice.map(async (item) => {
          const { data: inserted, error: insertErr } = await supabase
            .from('commander_incidents')
            .insert(item.payload)
            .select('id, severity, description, created_at')
            .maybeSingle();
          if (insertErr) throw insertErr;
          return {
            incident_id: inserted?.id || null,
            filing_id: item.filing.id,
            escalation_status: item.filing.escalation_status,
            severity: item.isOverdue ? 'critical' : 'high',
          };
        }));
        incidentsCreated.push(...batchResults);
      }

      if (incidentsCreated.length > 0) {
        await recordStaffAction({
          staff,
          req,
          category: 'admin',
          action: 'ctr_deadline_escalated',
          targetType: 'commander_ctr_filings',
          targetId: String(venueId),
          targetName: `${incidentsCreated.length} CTR Escalation Alert(s)`,
          changes: { escalated_count: incidentsCreated.length, skipped_existing_count: skippedExistingCount },
          message: `Logged ${incidentsCreated.length} CTR Deadline Escalation Alert(s)`,
          detail: `Business Day ${todayKey}`,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          business_today: todayKey,
          warning_count: classified.filter((f) => f.escalation_status === 'warning_day_12').length,
          overdue_count: classified.filter((f) => f.escalation_status === 'overdue_day_15').length,
          escalated_count: incidentsCreated.length,
          skipped_existing_count: skippedExistingCount,
          incidents_created: incidentsCreated,
        },
      });
    }

    const parsed = parseCtrFilingBody(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { id, bsaId, notes } = parsed.value;
    const { data, error } = await supabase.rpc('commander_record_ctr_filing', {
      p_venue_id: Number(venueId),
      p_filing_id: id,
      p_bsa_id: bsaId,
      p_notes: notes || null,
      p_filed_by: staff.id != null ? String(staff.id) : null,
      p_filed_by_name: staff.display_name || staff.name || null,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.id) {
      return res.status(409).json({ success: false, error: 'This CTR Is Already Filed Or Is Not At This Venue' });
    }
    await recordStaffAction({
      staff,
      req,
      category: 'admin',
      action: 'ctr_filed',
      targetType: 'commander_ctr_filings',
      targetId: row.id,
      targetName: row.player_name,
      changes: { bsa_id: row.bsa_id, business_date: row.business_date },
      message: `CTR Filed: ${row.player_name}`,
      detail: `Business Day ${row.business_date}, BSA ID ${row.bsa_id}`,
    });
    return res.status(200).json({ success: true, data: { filing: shapeCtrFiling(row, todayKey) } });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /reports/ctr-filings]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'CTR Filings Unavailable' });
    }
  }
}
