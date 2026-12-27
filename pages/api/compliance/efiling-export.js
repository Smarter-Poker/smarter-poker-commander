/**
 * Direct FinCEN BSA E-Filing CTR Batch XML 2.0, IRS FIRE Pub. 1220 (750-Char),
 * & IRS Form 5754 Split-Winner Schedule Export API (Phase 3 - Item #4)
 *
 * GET /api/commander/compliance/efiling-export?venue_id=X&format=fincen_ctr_xml|irs_fire_1220|form_5754_csv
 *
 * Security:
 *  - Strictly `owner` / `manager` / `admin` gated (`guardStaff` + `denyUnlessRole` + `denyCrossVenue`)
 *  - Every regulatory file download writes an immutable staff audit record (`recordStaffAction`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { addDaysToKey, businessDateKey, businessDayRange, yearOfKey } from '../../../src/lib/commander/businessDate';
import { evaluateRolling24hCashThresholds } from '../reports/loss-prevention';
import {
  buildFincenCtrBatchXml,
  buildIrsFirePub1220W2gFile,
  buildIrsForm5754SplitSchedule,
} from '../../../src/lib/commander/regulatoryEfilingExport';

const EFILING_ROLES = Object.freeze(['owner', 'manager', 'admin']);
const VALID_FORMATS = new Set(['fincen_ctr_xml', 'irs_fire_1220', 'form_5754_csv']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/efiling-export');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, EFILING_ROLES, 'Regulatory E-Filing Export')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const format = String(req.query?.format || '').trim().toLowerCase();
    if (!VALID_FORMATS.has(format)) {
      return res.status(400).json({
        success: false,
        error: 'Format Must Be fincen_ctr_xml, irs_fire_1220, Or form_5754_csv',
      });
    }

    const supabase = getSupabase();
    const { data: venueRow, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, address, city, state, zip, phone, email, timezone')
      .eq('id', venueId)
      .maybeSingle();

    if (venueErr) {
      return res.status(500).json({ success: false, error: 'Could Not Load Venue Profile' });
    }

    const venue = venueRow || { id: venueId, name: `Venue #${venueId}`, city: 'Austin', state: 'TX' };
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    if (format === 'fincen_ctr_xml') {
      const lookbackDays = Math.min(90, Math.max(1, Number(req.query?.days) || 30));
      const startKey = addDaysToKey(todayKey, -(lookbackDays - 1));
      const startRange = businessDayRange(startKey, timeZone, rolloverHour);

      const { data: cashRows, error: cashErr } = await supabase
        .from('commander_cash_transactions')
        .select('id, venue_id, type, amount, payment_method, player_name, notes, voided_at, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', startRange ? startRange.start : new Date(Date.now() - lookbackDays * 86400000).toISOString())
        .order('created_at', { ascending: true })
        .limit(1000);

      if (cashErr) {
        return res.status(500).json({ success: false, error: 'Could Not Query Cash Transactions For CTR Export' });
      }

      const evaluated = evaluateRolling24hCashThresholds(cashRows || []);
      const ctrTriggers = evaluated.ctr_required || [];

      if (ctrTriggers.length === 0) {
        return res.status(404).json({
          success: false,
          code: 'NO_CTR_FILINGS_IN_WINDOW',
          error: `Zero $10,000+ FinCEN CTR Triggers Found In The Selected ${lookbackDays}-Day Window`,
        });
      }

      // Enrich member DOB/ID where member_id is available
      const memberIds = [...new Set(ctrTriggers.map((c) => c.member_id).filter((id) => UUID_RE.test(String(id || ''))))];
      let memberMap = new Map();
      if (memberIds.length > 0) {
        const { data: memRows, error: memRowsErr } = await supabase
          .from('commander_members')
          .select('id, first_name, last_name, date_of_birth, id_number, id_state')
          .eq('venue_id', venueId)
          .in('id', memberIds)
          .limit(500);
        if (memRowsErr) {
          console.warn('[efiling-export] member enrichment warning:', memRowsErr.message || memRowsErr);
        }
        memberMap = new Map((memRows || []).map((m) => [String(m.id), m]));
      }

      const filings = ctrTriggers.map((c) => {
        const mem = c.member_id ? memberMap.get(String(c.member_id)) : null;
        return {
          player_name: c.player_name,
          first_name: mem?.first_name || undefined,
          last_name: mem?.last_name || undefined,
          date_of_birth: mem?.date_of_birth || undefined,
          id_number: mem?.id_number || 'VERIFIED_AT_CAGE',
          id_state: mem?.id_state || venue.state || 'TX',
          cash_in_dollars: c.rolling_24h_cash_in || 0,
          cash_out_dollars: c.rolling_24h_cash_out || 0,
          transaction_date: c.window_end_at ? businessDateKey(new Date(c.window_end_at), timeZone, rolloverHour) : todayKey,
          filing_date: todayKey,
        };
      });

      const xml = buildFincenCtrBatchXml({ venue, filings });

      await recordStaffAction({
        staff,
        req,
        category: 'compliance',
        action: 'export_fincen_ctr_batch_xml',
        targetType: 'venue',
        targetId: String(venueId),
        targetName: venue.name,
        message: `Exported FinCEN CTR Batch XML 2.0 (${filings.length} CTR Activity Record(s))`,
      });

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="fincen-ctr-batch-venue-${venueId}-${todayKey}.xml"`);
      return res.status(200).send(xml);
    }

    if (format === 'irs_fire_1220') {
      const defaultYear = yearOfKey(todayKey) || 2026;
      const taxYear = Number(req.query?.tax_year) || defaultYear;
      if (!Number.isInteger(taxYear) || taxYear < 2020 || taxYear > 2100) {
        return res.status(400).json({ success: false, error: 'Valid Tax Year (2020-2100) Is Required' });
      }

      const yearStart = businessDayRange(`${taxYear}-01-01`, timeZone, 0)?.start;
      const nextYearStart = businessDayRange(`${taxYear + 1}-01-01`, timeZone, 0)?.start;

      const { data: taxRows, error: taxErr } = await supabase
        .from('commander_tax_events')
        .select('id, venue_id, player_id, event_type, event_date, gross_amount, buy_in, net_amount, withholding_amount, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', yearStart)
        .lt('created_at', nextYearStart)
        .order('created_at', { ascending: true })
        .limit(1000);

      if (taxErr) {
        return res.status(500).json({ success: false, error: 'Could Not Query W-2G Tax Events For IRS FIRE Export' });
      }

      if (!taxRows || taxRows.length === 0) {
        return res.status(404).json({
          success: false,
          code: 'NO_W2G_RECORDS_FOR_YEAR',
          error: `Zero W-2G Tax Events Found For Tax Year ${taxYear}`,
        });
      }

      const fireFile = buildIrsFirePub1220W2gFile({
        venue,
        taxYear,
        records: taxRows,
      });

      await recordStaffAction({
        staff,
        req,
        category: 'compliance',
        action: 'export_irs_fire_1220',
        targetType: 'venue',
        targetId: String(venueId),
        targetName: venue.name,
        message: `Exported IRS FIRE Pub. 1220 W-2G File For TY${taxYear} (${taxRows.length} Payee Record(s))`,
      });

      res.setHeader('Content-Type', 'text/plain; charset=us-ascii');
      res.setHeader('Content-Disposition', `attachment; filename="irs-fire-1220-w2g-venue-${venueId}-${taxYear}.txt"`);
      return res.status(200).send(fireFile);
    }

    // format === 'form_5754_csv'
    const tournamentId = req.query?.tournament_id ? String(req.query.tournament_id).trim() : '';
    const entryId = req.query?.entry_id ? String(req.query.entry_id).trim() : '';

    let splitQuery = supabase
      .from('commander_tournament_staking_splits')
      .select('id, venue_id, tournament_id, entry_id, seller_member_id, seller_player_id, seller_name, backer_member_id, backer_player_id, backer_name, backer_tin_last4, share_bps, status, payout_share_cents, withholding_cents, created_at')
      .eq('venue_id', venueId)
      .in('status', ['active', 'locked', 'settled'])
      .order('created_at', { ascending: true })
      .limit(500);

    if (tournamentId && UUID_RE.test(tournamentId)) {
      splitQuery = splitQuery.eq('tournament_id', tournamentId);
    }
    if (entryId && UUID_RE.test(entryId)) {
      splitQuery = splitQuery.eq('entry_id', entryId);
    }

    const { data: splitRows, error: splitErr } = await splitQuery;
    if (splitErr) {
      return res.status(500).json({ success: false, error: 'Could Not Query Tournament Staking Split Ledger' });
    }

    if (!splitRows || splitRows.length === 0) {
      return res.status(404).json({
        success: false,
        code: 'NO_FORM_5754_SPLITS_FOUND',
        error: 'No Active Or Settled Tournament Split-Payout Schedules Found For Form 5754 Export',
      });
    }

    const targetEntryId = splitRows[0].entry_id;
    const entrySplits = splitRows.filter((r) => String(r.entry_id) === String(targetEntryId));
    const grossPayoutCents = Number(req.query?.gross_payout_cents)
      || entrySplits.reduce((s, r) => s + (Number(r.payout_share_cents) || 0), 0)
      || 1000000;
    const buyInCents = Math.max(0, Number(req.query?.buy_in_cents) || 0);
    const withholdingCents = Math.max(
      0,
      Number(req.query?.withholding_cents)
        || entrySplits.reduce((s, r) => s + (Number(r.withholding_cents) || 0), 0)
    );

    const schedule = buildIrsForm5754SplitSchedule({
      tournament: {
        id: splitRows[0].tournament_id,
        name: req.query?.tournament_name || 'Tournament Split Payout',
        event_date: todayKey,
      },
      primaryWinner: {
        name: splitRows[0].seller_name,
        member_id: splitRows[0].seller_member_id,
        player_id: splitRows[0].seller_player_id,
        gross_payout_cents: grossPayoutCents,
        buy_in_cents: buyInCents,
        withholding_cents: withholdingCents,
      },
      splits: entrySplits,
    });

    await recordStaffAction({
      staff,
      req,
      category: 'compliance',
      action: 'export_irs_form_5754_csv',
      targetType: 'tournament_entry',
      targetId: String(targetEntryId),
      targetName: splitRows[0].seller_name,
      message: `Exported IRS Form 5754 Multi-Winner Split Schedule (${schedule.allocations.length} Recipient(s))`,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="irs-form-5754-venue-${venueId}-${todayKey}.csv"`);
    return res.status(200).send(`\uFEFF${schedule.csv}`);
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
