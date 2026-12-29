// @ts-check
/**
 * Freeroll Dealer Add-On Toke Pool Distribution Report API
 * GET /api/commander/freerolls/[id]/toke-report?format=json|csv|html
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { csvSafeCell } from '../../../../src/lib/commander/csvSafe';
import {
  buildDealerTokeDistribution,
  buildDealerTokeReportCsv,
  buildDealerTokeReportHtml,
  formatDateYmd,
} from '../../../../src/lib/commander/freerollCompliancePack';

export { csvSafeCell };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_FORMATS = new Set(['json', 'csv', 'html']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/toke-report');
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
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Viewing Freeroll Dealer Toke Report')) return;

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

    const eventDate = formatDateYmd(freeroll.scheduled_date || freeroll.created_at || new Date());

    const [qualsPages, rotPages, venueRes] = await Promise.all([
      readAllPages(() =>
        supabase
          .from('commander_freeroll_qualifications')
          .select('id, freeroll_id, player_id, player_name, dealer_addon_paid, dealer_addon_amount')
          .eq('freeroll_id', freerollId)
          .eq('dealer_addon_paid', true),
      ),
      readAllPages(() =>
        supabase
          .from('commander_dealer_rotations')
          .select('id, venue_id, dealer_id, dealer_name, table_number, rotation_date, started_at, ended_at, duration_minutes, tips_reported')
          .eq('venue_id', freeroll.venue_id)
          .eq('rotation_date', eventDate),
      ),
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', freeroll.venue_id)
        .maybeSingle(),
    ]);

    if (venueRes.error) {
      console.warn('[freerolls/toke-report] venue lookup error:', venueRes.error.message);
    }

    const distribution = buildDealerTokeDistribution({
      freeroll,
      qualifications: qualsPages.rows || [],
      rotations: rotPages.rows || [],
    });

    if (format === 'csv') {
      const csv = buildDealerTokeReportCsv(distribution);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="freeroll-toke-report-${freerollId}.csv"`);
      return res.status(200).send(csv);
    }

    if (format === 'html') {
      const html = buildDealerTokeReportHtml(distribution, { venue: venueRes.data || {} });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...distribution,
        event_date: eventDate,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/toke-report] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
