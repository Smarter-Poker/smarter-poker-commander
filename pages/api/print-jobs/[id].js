/**
 * Print Job Actions API
 * POST /api/commander/print-jobs/[id]
 *   body { action: 'claim' | 'printed' | 'void' | 'review' | 'requeue' | 'reprint' }
 *
 * claim   -> queued  -> printing   (station took it, stops a second station
 *                                   grabbing the same job)
 * printed -> printing -> printed   (paper is out, floor can collect it)
 * void    -> queued   -> voided    (cancel before a station claims it)
 * requeue -> printing -> queued    (claim owner confirms nothing was sent)
 * reprint -> creates a NEW queued job copying this one's receipts
 */
import { createHash } from 'node:crypto';
import { canPrintRecordedBustPayout } from '../../../src/lib/commander/tournamentPayoutReceipt.server';
import { attachAutoBreakTickets } from '../../../src/lib/commander/autoBreakTickets.server';
import { buildThermalReceiptsForJob } from '../../../src/lib/commander/receiptTemplates';
import { getPrintJobRole, getRecoverablePrintCopy, isExpiredPrintClaim, makePrintDeliveryReview } from '../../../src/lib/commander/printDeliveryReview';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, PRINT_STATION_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const config = { api: { bodyParser: { sizeLimit: '2mb' } } };

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('print-jobs/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST' && req.method !== 'GET') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    // 2026-12-10 route audit (CMD-F): reading a job's receipts and claiming,
    // voiding or reprinting it are Print Station actions, so they answer the
    // roles that page is open to.
    if (denyUnlessRole(res, staff, PRINT_STATION_ROLES, 'The Print Queue')) return;

    const { id } = req.query;

    // GET returns one job WITH its receipts. The station's list views pull
    // summaries (?fields=summary) because the payload is the widest column in
    // the table and no list renders it, so this is where the receipts for the
    // one job being printed come from.
    if (req.method === 'GET') {
      const { data: one, error: oneErr } = await getSupabase()
        .from('commander_print_jobs')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (oneErr) {
        console.error('[print-jobs/[id]] get print job error:', oneErr.message || oneErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Print Job' }
        });
      }
      if (!one) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Print Job Not Found' }
        });
      }
      if (staff.venue_id && Number(staff.venue_id) !== Number(one.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'Print Job Belongs To A Different Venue' }
        });
      }
      await attachAutoBreakTickets(getSupabase(), one);
      if (one.payload?.print_delivery_review) {
        const { rows: children } = await readAllPages(() => getSupabase().from('commander_print_jobs')
          .select('id,status,error,payload').eq('reprint_of', one.id).eq('venue_id', one.venue_id)
          .eq('source', 'print_recovery'), { maxRows: one.payload.print_delivery_review.copies.length });
        one.recovery_jobs = children.map((child) => ({
          index: child.payload?.recovery_copy_index,
          id: child.id,
          status: child.status,
          needsReview: child.status === 'printing' && Boolean(child.error),
          found: child.payload?.copy_found === true,
        }));
      }
      return res.status(200).json({ success: true, data: { job: one } });
    }

    const action = req.body?.action;
    const VALID = ['claim', 'printed', 'void', 'void_stale_payout', 'review', 'recover_copy', 'requeue', 'reprint'];
    if (!VALID.includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: `action Must Be One Of: ${VALID.join(', ')}` }
      });
    }

    const { data: job, error: jobErr } = await getSupabase()
      .from('commander_print_jobs')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (jobErr) {
      console.error('[print-jobs/[id]] load print job error:', jobErr.message || jobErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Print Job' }
      });
    }

    if (!job) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Print Job Not Found' }
      });
    }
    if (staff.venue_id && Number(staff.venue_id) !== Number(job.venue_id)) {
      return res.status(403).json({
        success: false,
        error: { code: 'WRONG_VENUE', message: 'Print Job Belongs To A Different Venue' }
      });
    }

    if (['claim', 'reprint'].includes(action)) {
      const mayPrint = await canPrintRecordedBustPayout(getSupabase(), job);
      if (!mayPrint) {
        if (action === 'claim' && job.status === 'queued') {
          const { error: voidError } = await getSupabase().from('commander_print_jobs')
            .update({ status: 'voided', error: 'This Payout Due Slip Is No Longer Current.' })
            .eq('id', job.id).eq('status', 'queued');
          if (voidError) throw voidError;
        }
        return res.status(409).json({ success: false, error: 'This Payout Due Slip Is No Longer Current.' });
      }
    }

    const review = job.payload?.print_delivery_review;
    if (action === 'recover_copy') {
      const index = req.body?.copy_index;
      const found = req.body?.copy_found === true && review?.copies?.[index]?.state === 'unknown';
      if (!found && !await canPrintRecordedBustPayout(getSupabase(), job)) {
        return res.status(409).json({ success: false, error: 'This Payout Due Slip Is No Longer Current.' });
      }
      const receipt = getRecoverablePrintCopy(review, index, found || req.body?.confirmed_missing);
      if (!receipt || job.status !== 'printing') {
        return res.status(409).json({ success: false, error: 'This Copy Cannot Be Recovered.' });
      }
      // A stable child key makes repeated requests, including across stations, safe.
      const hex = createHash('sha256').update(`print-recovery:${job.id}:${index}`).digest('hex');
      const childId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      const { error: saveError } = await getSupabase().from('commander_print_jobs').insert({
        id: childId,
        venue_id: job.venue_id,
        tournament_id: job.tournament_id,
        table_number: job.table_number,
        job_type: job.job_type,
        status: found ? 'printed' : 'queued',
        ...(found ? { printed_at: new Date().toISOString(), printed_by: staff.id || null } : {}),
        source: 'print_recovery',
        title: `Recovery Copy, ${job.title || 'Receipt'}`.slice(0, 150),
        receipt_count: 1,
        payload: {
          receipts: [receipt],
          print_role: review.role,
          recovery_copy_index: index,
          copy_found: found,
          ...(job.payload?.tournament_bust_payout ? { tournament_bust_payout: job.payload.tournament_bust_payout } : {}),
          ...(job.payload?.mystery_bounty_voucher ? { mystery_bounty_voucher: job.payload.mystery_bounty_voucher } : {}),
        },
        created_by: staff.id || null,
        reprint_of: job.id,
      });
      if (saveError && saveError.code !== '23505') throw saveError;
      const { data: child, error: childError } = await getSupabase().from('commander_print_jobs')
        .select('*').eq('id', childId).eq('venue_id', job.venue_id).eq('reprint_of', job.id).maybeSingle();
      if (childError) throw childError;
      if (!child) return res.status(409).json({ success: false, error: 'Recovery Job Unavailable.' });
      if (found && !child.payload?.copy_found) {
        return res.status(409).json({ success: false, error: 'A Recovery Job Already Exists For This Copy.' });
      }
      return res.status(200).json({ success: true, data: { job: child } });
    }

    const claimed = job.status === 'printing';
    const claimMatches = claimed && req.body?.claimed_at === job.claimed_at;
    if (((claimed || job.source === 'print_recovery') && action === 'void') ||
        ((action === 'printed' || action === 'review') &&
          (claimed || req.body?.claimed_at != null) && !claimMatches) ||
        (action === 'requeue' && (!claimMatches || review || job.error ||
          isExpiredPrintClaim(job) || req.body?.no_copies_sent !== true))) {
      return res.status(409).json({ success: false, error: 'Check The Current Print Claim And Review Any Missing Copies.' });
    }

    if (action === 'void_stale_payout' && (
      !review || !claimMatches || !job.payload?.tournament_bust_payout ||
      await canPrintRecordedBustPayout(getSupabase(), job)
    )) {
      return res.status(409).json({ success: false, error: 'This Payout Due Slip Is Still Current Or Its Review Has Changed.' });
    }

    if (action === 'reprint') {
      if (!['printed', 'voided'].includes(job.status)) {
        return res.status(409).json({ success: false, error: 'Resolve The Original Print Job Before Reprinting.' });
      }
      const receipts = Array.isArray(job.payload?.receipts) ? job.payload.receipts : [];
      if (receipts.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'NOTHING_TO_REPRINT', message: 'This Job Has No Receipts To Reprint' }
        });
      }
      const { data: copy, error: copyErr } = await getSupabase()
        .from('commander_print_jobs')
        .insert({
          venue_id: job.venue_id,
          tournament_id: job.tournament_id,
          job_type: job.job_type,
          status: 'queued',
          title: job.title ? `Reprint, ${job.title}` : 'Reprint',
          payload: {
            ...job.payload,
            print_delivery_review: undefined,
            ...(job.payload?.mystery_bounty_voucher ? {
              cloudprnt_claim: undefined,
              receipts: receipts.map((receipt) => ({ ...receipt, isReprint: true })),
            } : {}),
          },
          receipt_count: receipts.length,
          source: 'reprint',
          table_number: job.table_number,
          created_by: staff.id || null,
          reprint_of: job.id
        })
        .select()
        .maybeSingle();
      if (copyErr) throw copyErr;

      return res.status(201).json({
        success: true,
        data: {
          job: copy,
          message: `${receipts.length} Receipt(s) Queued For Reprint.`,
        }
      });
    }

    if (review && action === 'printed') {
      const { rows: children } = await readAllPages(() => getSupabase().from('commander_print_jobs')
        .select('id,payload').eq('reprint_of', job.id).eq('venue_id', job.venue_id)
        .eq('source', 'print_recovery').eq('status', 'printed'), { maxRows: review.copies.length });
      const resolved = new Set(children.map((child) => child.payload?.recovery_copy_index));
      if (review.copies.some((copy, index) => copy.state !== 'sent' && !resolved.has(index))) {
        return res.status(409).json({ success: false, error: 'Resolve Each Missing Copy Before Closing This Review.' });
      }
    }

    // Conditional transitions so two print stations cannot both claim a job.
    let updates = {};
    let expectedStatuses = null;
    if (action === 'claim') {
      updates = { status: 'printing', claimed_at: new Date().toISOString(), error: null };
      // A station took over a requeued voucher. The previous printer's
      // delayed fetch or acknowledgement must not apply to this claim.
      if (job.payload?.mystery_bounty_voucher && job.payload.cloudprnt_claim) {
        updates.payload = { ...job.payload, cloudprnt_claim: undefined };
      }
      expectedStatuses = ['queued'];
    } else if (action === 'printed') {
      updates = { status: 'printed', printed_at: new Date().toISOString(), printed_by: staff.id || null };
      expectedStatuses = ['queued', 'printing'];
    } else if (action === 'void_stale_payout') {
      updates = { status: 'voided', error: 'This Payout Due Slip Is No Longer Current.' };
      expectedStatuses = ['printing'];
    } else if (action === 'void') {
      updates = { status: 'voided' };
      expectedStatuses = ['queued', 'printing'];
    } else if (action === 'review') {
      if (review && job.status === 'printing') return res.status(200).json({ success: true, data: { job } });
      const allUnknown = req.body?.claim_expired === true;
      if (allUnknown && !isExpiredPrintClaim(job)) {
        return res.status(409).json({ success: false, error: 'The Print Claim Is Still Active.' });
      }
      const isReprint = job.source === 'reprint';
      const [{ data: venue, error: venueError }, { data: settings, error: settingsError }] = await Promise.all([
        getSupabase().from('poker_venues').select('name').eq('id', job.venue_id).maybeSingle(),
        getSupabase().from('commander_venue_settings').select('club_logo_url').eq('venue_id', job.venue_id).maybeSingle(),
      ]);
      if (venueError || settingsError) throw venueError || settingsError;
      const receipts = Array.isArray(job.payload?.receipts) ? job.payload.receipts : [];
      const brandedJob = { ...job, payload: { ...job.payload, receipts: receipts.map((receipt) => ({
        ...receipt,
        venue_name: receipt.venue_name || receipt.venueName || venue?.name,
        venue_logo_url: receipt.venue_logo_url || receipt.venueLogoUrl || settings?.club_logo_url,
      })) } };
      const copies = buildThermalReceiptsForJob(brandedJob, { isReprint, disableDualCopy: true }).map((copy) => ({
        ...copy,
        isReprint: isReprint || Boolean(copy.isReprint),
      }));
      const snapshot = allUnknown
        ? makePrintDeliveryReview(copies, 0, true, getPrintJobRole(job), true)
        : copies.length === req.body?.copy_count
          ? makePrintDeliveryReview(copies, req.body?.sent, req.body?.uncertain, getPrintJobRole(job))
          : null;
      updates = {
        error: snapshot || req.body?.copy_count === undefined
          ? 'Printer Delivery Needs Review. Check For Copies Before Reprinting.'
          : 'Printer Delivery Needs Review. This Batch Could Not Be Saved For Copy Recovery.',
      };
      if (snapshot) updates.payload = { ...job.payload, print_delivery_review: snapshot };
      expectedStatuses = ['printing'];
    } else if (action === 'requeue') {
      updates = { status: 'queued', claimed_at: null, error: req.body?.error ? String(req.body.error).slice(0, 300) : null };
      expectedStatuses = ['printing'];
    }

    let update = getSupabase().from('commander_print_jobs')
      .update(updates).eq('id', id).eq('status', job.status).in('status', expectedStatuses);
    if (job.status === 'printing') {
      update = job.claimed_at ? update.eq('claimed_at', job.claimed_at) : update.is('claimed_at', null);
      if (!review) update = update.is('payload->print_delivery_review', null);
      update = job.error ? update.eq('error', job.error) : update.is('error', null);
    }
    const { data: updated, error } = await update.select().maybeSingle();

    if (error) throw error;
    if (!updated) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'STATE_CONFLICT',
          message: `Job Is Already ${String(job.status).replace(/^./, c => c.toUpperCase())} And Cannot Be Changed By This Action`
        }
      });
    }

    // Restore or pay may have changed the entry during the queue claim.
    // The station can send the slip only after receiving a successful claim.
    if (action === 'claim' && updated.payload?.tournament_bust_payout &&
        !await canPrintRecordedBustPayout(getSupabase(), updated)) {
      const { error: voidError } = await getSupabase().from('commander_print_jobs')
        .update({ status: 'voided', error: 'This Payout Due Slip Is No Longer Current.' })
        .eq('id', updated.id).eq('status', 'printing').eq('claimed_at', updated.claimed_at);
      if (voidError) throw voidError;
      return res.status(409).json({ success: false, error: 'This Payout Due Slip Is No Longer Current.' });
    }

    return res.status(200).json({ success: true, data: { job: updated } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[print-jobs/[id]] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Update The Print Job' }
      });
    }
  }
}
