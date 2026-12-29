/**
 * Freeroll Regulatory Closeout Dossier, IRS IRIS Batch CSV & W-2G / 1099-MISC API
 * GET /api/commander/freerolls/[id]/closeout-packet?format=json|html|iris_csv|tax_form_html&winner_index=0
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { normalizeFreerollSettings } from '../../../../src/lib/commander/freerollTemplates';
import { csvSafeCell } from '../../../../src/lib/commander/csvSafe';
import {
  buildIrsTaxFormHtml,
  buildIrsIrisBatchCsv,
  buildRegulatoryCloseoutDossierHtml,
  classifyIrsReportableWinners,
} from '../../../../src/lib/commander/freerollCompliancePack';

export { csvSafeCell };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_FORMATS = new Set(['json', 'html', 'iris_csv', 'tax_form_html']);
const CLOSEOUT_TAX_ROLES = ['owner', 'manager', 'admin', 'gm', 'cashier'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/closeout-packet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'GET allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;
    if (denyUnlessRole(res, guard, CLOSEOUT_TAX_ROLES, 'Viewing Freeroll Regulatory Closeout And Tax Exports')) return;

    const freerollId = req.query?.id;
    if (!freerollId || typeof freerollId !== 'string' || !UUID_RE.test(freerollId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid Freeroll UUID Required');
    }

    const rawFormat = String(req.query?.format || 'json').trim().toLowerCase();
    const format = ALLOWED_FORMATS.has(rawFormat) ? rawFormat : 'json';

    const supabase = getSupabase();

    const { data: freeroll, error: frErr } = await supabase
      .from('commander_freerolls')
      .select('*')
      .eq('id', freerollId)
      .maybeSingle();
    if (frErr) throw frErr;
    if (!freeroll) {
      return sendError(res, 404, 'NOT_FOUND', 'Freeroll Not Found');
    }
    if (denyCrossVenue(res, guard, freeroll, 'Freeroll')) return;

    const settings = normalizeFreerollSettings(freeroll.settings);
    const linkedTournamentId =
      typeof settings.linked_tournament_id === 'string' && UUID_RE.test(settings.linked_tournament_id)
        ? settings.linked_tournament_id
        : null;

    let taxQuery;
    if (linkedTournamentId) {
      taxQuery = supabase
        .from('commander_tax_events')
        .select('id, venue_id, player_id, tournament_id, event_type, event_date, gross_amount, net_amount, withholding_amount, withholding_required, tin_status, w2g_generated, notes, created_at')
        .eq('venue_id', freeroll.venue_id)
        .eq('tournament_id', linkedTournamentId)
        .order('created_at', { ascending: false })
        .limit(200);
    } else {
      taxQuery = supabase
        .from('commander_tax_events')
        .select('id, venue_id, player_id, tournament_id, event_type, event_date, gross_amount, net_amount, withholding_amount, withholding_required, tin_status, w2g_generated, notes, created_at')
        .eq('venue_id', freeroll.venue_id)
        .eq('event_type', 'promotion');
      if (typeof taxQuery.is === 'function') {
        taxQuery = taxQuery.is('tournament_id', null);
      }
      taxQuery = taxQuery.order('created_at', { ascending: false }).limit(200);
    }

    const [venueRes, snapRes, auditRes, disputeRes, taxRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, address, city, state, zip, phone, email, timezone')
        .eq('id', freeroll.venue_id)
        .maybeSingle(),
      supabase
        .from('commander_freeroll_snapshots')
        .select('id, freeroll_id, venue_id, qualified_count, alternate_count, total_tracked, reason, frozen_by, frozen_by_name, created_at')
        .eq('freeroll_id', freerollId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('commander_audit_logs')
        .select('id, venue_id, staff_id, actor_name, action, action_category, target_type, target_id, target_name, changes, metadata, created_at')
        .eq('venue_id', freeroll.venue_id)
        .eq('target_id', freerollId)
        .order('created_at', { ascending: false })
        .limit(200),
      supabase
        .from('commander_freeroll_hour_disputes')
        .select('id, venue_id, freeroll_id, player_id, player_name, session_date, table_number, claimed_minutes, player_notes, status, approved_minutes, reviewed_by, reviewed_at, reviewer_notes, created_at')
        .eq('freeroll_id', freerollId)
        .order('created_at', { ascending: false })
        .limit(200),
      taxQuery,
    ]);

    if (venueRes.error) {
      console.warn('[freerolls/closeout-packet] venue lookup error:', venueRes.error.message);
    }
    if (snapRes.error) throw snapRes.error;
    if (auditRes.error) {
      console.warn('[freerolls/closeout-packet] audit log lookup error:', auditRes.error.message);
    }
    if (disputeRes.error) throw disputeRes.error;
    if (taxRes.error) {
      console.warn('[freerolls/closeout-packet] tax events lookup error:', taxRes.error.message);
    }

    const venue = venueRes.data || {};
    const snapshot = snapRes.data || null;
    const auditLogs = auditRes.data || [];
    const disputes = disputeRes.data || [];
    const rawTaxEvents = taxRes.data || [];
    const taxEvents = linkedTournamentId
      ? rawTaxEvents
      : rawTaxEvents.filter((t) => {
          if (!t) return false;
          if (String(t.event_type || '').toLowerCase() !== 'promotion') return false;
          if (t.tournament_id) return false;
          const notesLower = String(t.notes || '').toLowerCase();
          const idMatch = freeroll.id && notesLower.includes(String(freeroll.id).toLowerCase());
          const nameClean = String(freeroll.name || '').trim().toLowerCase();
          const nameMatch = nameClean.length >= 3 && notesLower.includes(nameClean);
          return Boolean(idMatch || nameMatch);
        });
    const winners = Array.isArray(freeroll.completed_winners) ? freeroll.completed_winners : [];
    const chopAgreement = freeroll.chop_agreement || null;
    const reportableWinners = classifyIrsReportableWinners({ freeroll, winners });

    if (format === 'html') {
      const html = buildRegulatoryCloseoutDossierHtml({
        freeroll,
        venue,
        snapshot,
        auditLogs,
        disputes,
        winners,
        chopAgreement,
        taxEvents,
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    }

    if (format === 'iris_csv') {
      const csv = buildIrsIrisBatchCsv({
        freeroll,
        venue,
        winners,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="freeroll-iris-${freerollId}.csv"`);
      return res.status(200).send(csv);
    }

    if (format === 'tax_form_html') {
      const idx = Math.max(0, parseInt(String(req.query?.winner_index ?? '0'), 10) || 0);
      const winner = winners[idx] || winners[0] || null;
      if (!winner) {
        return sendError(res, 404, 'NO_WINNER', 'No Winner Record Found At Requested Index');
      }
      const gross = Number(winner?.gross_amount ?? winner?.payout_amount ?? winner?.payout ?? winner?.amount ?? 0) || 0;
      const requestedForm = String(req.query?.form_type || '').trim().toUpperCase();
      const formType =
        requestedForm === 'W-2G' || requestedForm === '1099-MISC'
          ? requestedForm
          : gross >= 5000
            ? 'W-2G'
            : '1099-MISC';
      const html = buildIrsTaxFormHtml({
        freeroll,
        venue,
        winner,
        formType,
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    }

    return res.status(200).json({
      success: true,
      data: {
        freeroll,
        venue,
        snapshot,
        audit_logs: auditLogs,
        disputes,
        winners,
        chop_agreement: chopAgreement,
        tax_events: taxEvents,
        reportable_winners: reportableWinners,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/closeout-packet] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
