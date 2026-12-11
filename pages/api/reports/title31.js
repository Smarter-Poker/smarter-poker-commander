/**
 * Title 31 Currency Reports for one business day.
 * GET /api/commander/reports/title31?venue_id=...&date=YYYY-MM-DD|today
 *
 * Reads the venue's cash ledger for the business (gaming) day and returns,
 * per player, the FinCEN Title 31 flags from complianceGuard:
 *   - CTR: cash in or cash out of more than $10,000 (31 CFR 1021.311, 1021.313)
 *   - MTL: a side at or above $3,000 (house Multiple Transaction Log)
 *   - Structuring Review: a side of $8,000 to $10,000 built from 2+ transactions
 * Each CTR player is recorded once in commander_ctr_filings (idempotent per
 * venue, day and player) so the 15-day filing deadline is tracked until a
 * manager records the BSA ID (POST /api/commander/reports/ctr-filings).
 *
 * Auth: manager session, own venue only. Cash names are PII: private, no-store.
 * A failed ledger read is a 500, never a day of zeros.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readSnapshotRows } from '../../../src/lib/commander/cageReport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  evaluateTitle31DailyCash,
  ctrDueDate,
  TITLE31_MTL_THRESHOLD,
  TITLE31_CTR_THRESHOLD,
  TITLE31_STRUCTURING_MIN,
  TITLE31_CTR_DUE_DAYS,
} from '../../../src/lib/commander/complianceGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/title31');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** The business date asked for, or null when it cannot be read. */
export function resolveTitle31BusinessDate(raw, timeZone, rolloverHour, now = new Date()) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (raw === undefined || text === '' || text === 'today') return businessDateKey(now, timeZone, rolloverHour);
  if (isDateKey(text)) return text;
  return null;
}

/** Public shape of one CTR tracking row. */
export function shapeCtrFiling(row, todayKey) {
  if (!row || !row.id) return null;
  const due = row.due_date || ctrDueDate(row.business_date);
  const filed = Boolean(row.filed_at);
  return {
    id: row.id,
    business_date: row.business_date,
    player_key: row.player_key,
    player_name: row.player_name,
    total_cash_in: Number(row.total_cash_in) || 0,
    total_cash_out: Number(row.total_cash_out) || 0,
    due_date: due,
    filed_at: row.filed_at || null,
    filed_by_name: row.filed_by_name || null,
    bsa_id: row.bsa_id || null,
    notes: row.notes || null,
    status: filed ? 'filed' : (todayKey && due && due < todayKey ? 'overdue' : 'open'),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const venueId = req.query?.venue_id || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Currency Reports')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const businessDate = resolveTitle31BusinessDate(req.query?.date, timeZone, rolloverHour);
    if (!businessDate) return res.status(400).json({ success: false, error: 'Invalid Business Date' });
    const bounds = businessDayRange(businessDate, timeZone, rolloverHour);
    if (!bounds) return res.status(400).json({ success: false, error: 'Invalid Business Date Range' });
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);

    // Throws on a failed page: the whole report fails rather than undercount.
    const rows = await readSnapshotRows(() => supabase
      .from('commander_cash_transactions')
      .select('id, player_name, type, amount, payment_method, notes, voided_at, created_at')
      .eq('venue_id', venueId)
      .is('voided_at', null)
      .gte('created_at', bounds.start)
      .lt('created_at', bounds.end));

    const day = evaluateTitle31DailyCash(rows);
    const flagged = day.players.filter((p) => p.ctr || p.mtl || p.structuring_review);

    // Record every CTR player for the day (idempotent). A failure here does not
    // hide the flags: the response says tracking is unavailable.
    let ctrTracking = { ok: true, filings: [] };
    const candidates = day.ctr_entries.map((p) => ({
      player_key: p.player_key,
      player_name: p.player_name,
      total_cash_in: p.cash_in_usd,
      total_cash_out: p.cash_out_usd,
    }));
    try {
      const { data, error } = await supabase.rpc('commander_record_ctr_candidates', {
        p_venue_id: Number(venueId),
        p_business_date: businessDate,
        p_candidates: candidates,
      });
      if (error) throw error;
      ctrTracking.filings = (Array.isArray(data) ? data : []).map((r) => shapeCtrFiling(r, todayKey)).filter(Boolean);
    } catch (err) {
      console.warn('[API Error /reports/title31] CTR tracking:', err?.message || err);
      ctrTracking = { ok: false, filings: [], error: 'CTR Tracking Unavailable' };
    }
    const filingByKey = new Map(ctrTracking.filings.map((f) => [f.player_key, f]));

    const players = flagged.map((p) => {
      const filing = p.ctr ? filingByKey.get(p.player_key) || null : null;
      return {
        player_key: p.player_key,
        player_name: p.player_name,
        cash_in: p.cash_in_usd,
        cash_out: p.cash_out_usd,
        cash_in_count: p.cash_in_count,
        cash_out_count: p.cash_out_count,
        transaction_count: p.transaction_count,
        first_transaction_at: p.first_transaction_at,
        last_transaction_at: p.last_transaction_at,
        ctr: p.ctr,
        ctr_cash_in: p.ctr_cash_in,
        ctr_cash_out: p.ctr_cash_out,
        mtl: p.mtl,
        structuring_review: p.structuring_review,
        ctr_due_date: p.ctr ? ctrDueDate(businessDate) : null,
        ctr_filing: filing,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        business_date: businessDate,
        business_today: todayKey,
        timezone: timeZone,
        thresholds: {
          ctr_more_than: TITLE31_CTR_THRESHOLD,
          mtl_at_least: TITLE31_MTL_THRESHOLD,
          structuring_review_at_least: TITLE31_STRUCTURING_MIN,
          ctr_due_days: TITLE31_CTR_DUE_DAYS,
        },
        players_evaluated: day.players_evaluated,
        ctr_count: day.ctr_count,
        mtl_count: players.filter((p) => p.mtl).length,
        structuring_count: day.structuring_alert_count,
        players,
        ctr_tracking: ctrTracking,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /reports/title31]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Currency Reports Unavailable' });
    }
  }
}
