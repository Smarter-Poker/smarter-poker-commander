/**
 * Freeroll Podium Star CloudPRNT / Print Station Slip API
 * POST /api/commander/freerolls/[id]/print-slip
 *
 * Queues a silent 80mm thermal seat & starting-stack slip into `commander_print_jobs`
 * for the venue's Star CloudPRNT printer or floor Print Station.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { mayQueuePrintJob } from '../../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../../src/lib/commander/staffAudit';
import { QUALIFICATION_COLUMNS } from '../../../../src/lib/commander/rewardPointsRetirement';
import { enqueueFreerollCloudPrntSlip } from '../../../../src/lib/commander/freerollCloudPrnt';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/[id]/print-slip');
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
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;

    const roleLower = String(guard?.role || '').toLowerCase();
    if (!mayQueuePrintJob(guard, 'custom') && roleLower !== 'gm') {
      return sendError(res, 403, 'FORBIDDEN', 'Queueing Podium Receipts Is Not Available For Your Role');
    }

    const freerollId = req.query.id;
    if (!freerollId) {
      return sendError(res, 400, 'MISSING_ID', 'Freeroll ID Required');
    }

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

    const qualificationId = req.body?.qualification_id;
    if (!qualificationId || typeof qualificationId !== 'string' || !UUID_RE.test(qualificationId)) {
      return sendError(res, 400, 'INVALID_ID', 'Valid qualification_id UUID Required');
    }

    const { data: qualification, error: qErr } = await supabase
      .from('commander_freeroll_qualifications')
      .select(QUALIFICATION_COLUMNS)
      .eq('id', qualificationId)
      .eq('freeroll_id', freerollId)
      .maybeSingle();

    if (qErr) throw qErr;
    if (!qualification) {
      return sendError(res, 404, 'NOT_FOUND', 'Qualification Not Found');
    }

    let venueName = String(guard?.venue_name || freeroll?.venue_name || '').trim();
    if (!venueName && freeroll.venue_id) {
      try {
        const { data: venueRow, error: venueErr } = await supabase
          .from('poker_venues')
          .select('name')
          .eq('id', freeroll.venue_id)
          .maybeSingle();
        if (venueErr) {
          console.warn('[freerolls/print-slip] optional venue name lookup failed:', venueErr?.message || venueErr);
        }
        if (venueRow?.name) venueName = String(venueRow.name).trim();
      } catch {
        /* optional venue name lookup */
      }
    }

    const printJob = await enqueueFreerollCloudPrntSlip(supabase, {
      freeroll,
      qualification,
      venueName,
      tableNumber: req.body?.table_number,
      seatNumber: req.body?.seat_number,
      totalChips: req.body?.total_chips,
      baseChips: req.body?.base_chips,
      bonusChips: req.body?.bonus_chips,
      addonChips: req.body?.addon_chips,
      addonFee: req.body?.addon_fee,
      staffId: guard?.id || null,
      staffName: guard?.display_name || guard?.role || 'Staff',
    });

    if (!printJob) {
      return sendError(res, 500, 'DB_ERROR', 'Failed To Queue Freeroll Podium Slip');
    }

    try {
      await recordStaffAction({
        staff: guard,
        req,
        category: 'promotion',
        action: 'freeroll_print_podium_slip',
        targetType: 'commander_freeroll_qualifications',
        targetId: qualification.id,
        targetName: qualification.player_name || qualification.player_id || 'Qualifier',
        message: `Queued Freeroll Podium Slip For ${qualification.player_name || 'Qualifier'}`,
        tableNumber: printJob.table_number ?? qualification.seat_draw_table ?? null,
        metadata: {
          freeroll_id: freerollId,
          print_job_id: printJob.id || null,
          table_number: printJob.table_number ?? null,
        },
      });
    } catch {
      /* best-effort staff audit */
    }

    return res.status(200).json({
      success: true,
      data: { print_job: printJob },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/print-slip] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
