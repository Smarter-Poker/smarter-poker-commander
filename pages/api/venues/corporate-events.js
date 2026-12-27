/**
 * Turnkey Corporate & 501(c)(3) Charity Poker Night Mode API (Phase 3 - Item #18)
 * GET  /api/commander/venues/corporate-events?venue_id=...
 * POST /api/commander/venues/corporate-events  (save event config, generate 501(c)(3) split receipt, or B2B invoice)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  sanitizeCorporateEventConfig,
  computeCharity501c3SplitReceipt,
  generateCorporateB2bInvoiceSummary,
} from '../../../src/lib/commander/corporateCharityMode';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('venues/corporate-events');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const isWrite = req.method === 'POST';
    if (!applyRateLimit(req, res, isWrite ? LIMITS.write : LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, isWrite ? MANAGER_ROLES : SUPERVISOR_ROLES, 'Corporate & Charity Event Mode')) {
      return;
    }

    const rawVenueId = (isWrite ? req.body?.venue_id : req.query?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Positive Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const [
        { data: venueRow, error: venueErr },
        { data: settingsRow, error: settingsErr },
      ] = await Promise.all([
        sb.from('poker_venues').select('id, name, city, state').eq('id', venueId).maybeSingle(),
        sb.from('commander_venue_settings').select('venue_id, corporate_event_mode').eq('venue_id', venueId).maybeSingle(),
      ]);

      if (venueErr) throw venueErr;
      if (settingsErr) console.warn('[corporate-events] settings warning:', settingsErr.message || settingsErr);

      const rawCfg = settingsRow?.corporate_event_mode && typeof settingsRow.corporate_event_mode === 'object'
        ? settingsRow.corporate_event_mode
        : {};
      const normalized = sanitizeCorporateEventConfig(rawCfg);
      const config = normalized.ok ? normalized.config : sanitizeCorporateEventConfig({}).config;

      const invoiceSummary = generateCorporateB2bInvoiceSummary({
        clientCompany: config.organization_name || 'Corporate Sponsor',
        eventName: config.event_name || 'Corporate Poker Night',
        tableCount: config.table_count,
        hoursBooked: config.hours_booked,
        flatTableHourRateCents: config.flat_table_hour_rate_cents,
        flatPackageFeeCents: config.flat_package_fee_cents,
        dealerStaffingFeeCents: config.dealer_staffing_fee_cents,
        avSponsorTakeoverFeeCents: config.av_sponsor_takeover_fee_cents,
        cateringHospitalityCents: config.catering_hospitality_cents,
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          venue_name: venueRow?.name || null,
          config,
          invoice_summary: invoiceSummary,
        },
      });
    }

    // POST: Generate 501(c)(3) split receipt OR save corporate/charity event config
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'save_config').trim().toLowerCase();

    if (action === 'generate_receipt') {
      const splitResult = computeCharity501c3SplitReceipt({
        grossPaymentCents: body.gross_payment_cents,
        prizePoolAllocationCents: body.prize_pool_allocation_cents,
        hospitalityFairMarketValueCents: body.hospitality_fmv_cents,
        donorName: body.donor_name,
        donorEmail: body.donor_email,
        charityName: body.charity_name,
        charityEin: body.charity_ein,
        eventName: body.event_name,
        eventDate: body.event_date,
        receiptNumber: body.receipt_number,
      });

      if (!splitResult.ok) {
        return res.status(400).json({ success: false, error: splitResult.error });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          receipt: splitResult.receipt,
        },
      });
    }

    const sanitized = sanitizeCorporateEventConfig(body.config ?? body);
    if (!sanitized.ok) {
      return res.status(400).json({ success: false, error: sanitized.error });
    }

    const { data: savedRow, error: saveErr } = await sb
      .from('commander_venue_settings')
      .upsert(
        {
          venue_id: venueId,
          corporate_event_mode: sanitized.config,
        },
        { onConflict: 'venue_id' },
      )
      .select('venue_id, corporate_event_mode')
      .maybeSingle();

    if (saveErr) throw saveErr;

    const invoiceSummary = generateCorporateB2bInvoiceSummary({
      clientCompany: sanitized.config.organization_name || 'Corporate Sponsor',
      eventName: sanitized.config.event_name,
      tableCount: sanitized.config.table_count,
      hoursBooked: sanitized.config.hours_booked,
      flatTableHourRateCents: sanitized.config.flat_table_hour_rate_cents,
      flatPackageFeeCents: sanitized.config.flat_package_fee_cents,
      dealerStaffingFeeCents: sanitized.config.dealer_staffing_fee_cents,
      avSponsorTakeoverFeeCents: sanitized.config.av_sponsor_takeover_fee_cents,
      cateringHospitalityCents: sanitized.config.catering_hospitality_cents,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        config: savedRow?.corporate_event_mode || sanitized.config,
        invoice_summary: invoiceSummary,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/venues/corporate-events] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
