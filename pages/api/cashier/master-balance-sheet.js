// @ts-check
/**
 * Master End-of-Day Cage Balance Sheet API (P7-03)
 * GET /api/commander/cashier/master-balance-sheet?venue_id=&business_date=YYYY-MM-DD
 *
 * Enforces:
 *   - guardStaff + denyUnlessRole(['owner', 'manager', 'cashier'])
 *   - denyCrossVenue + applyRateLimit + Cache-Control: private, no-store
 *   - Aggregates live commander_cash_transactions, commander_front_money_ledger,
 *     commander_chip_runner_tickets, commander_shift_blind_counts, and
 *     commander_venue_settings opening bank for the business date.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { classifyCashTxType, openingBankForDay, roundMoney } from '../../../src/lib/commander/cageReport';
import { computeMasterCageBalanceSheet } from '../../../src/lib/commander/masterCageBalanceSheet';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

export const MASTER_BALANCE_SHEET_ROLES = Object.freeze(['owner', 'manager', 'cashier']);

const FRONT_MONEY_DEPOSIT_TYPES = new Set(['wire_deposit', 'cash_deposit', 'fx_deposit']);
const FRONT_MONEY_WITHDRAWAL_TYPES = new Set(['draw_buyin', 'draw_tournament', 'wire_return', 'cash_return']);
const ACTIVE_RUNNER_FILL_STATUSES = new Set(['picked_up', 'cage_filled', 'delivered']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/master-balance-sheet');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null, truncated: r.truncated }),
    (error) => ({ data: null, error, truncated: false }),
  );
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MASTER_BALANCE_SHEET_ROLES, 'Master Cage Balance Sheet')) return;

    const rawVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Master Cage Balance Sheet')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);

    let businessDate = req.query?.business_date ? String(req.query.business_date).trim() : null;
    if (businessDate) {
      if (!isDateKey(businessDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
        });
      }
    } else {
      businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    }

    const dayRange = businessDayRange(businessDate, timeZone, rolloverHour);
    if (!dayRange) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'Business Date Must Use YYYY-MM-DD Format' },
      });
    }

    const [settingsRes, txRes, frontMoneyRes, runnerRes, blindCountRes] = await Promise.all([
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      pagedQuery(() =>
        supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, type, amount, payment_method, notes, voided_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', dayRange.start)
          .lt('created_at', dayRange.end),
      ),
      pagedQuery(() =>
        supabase
          .from('commander_front_money_ledger')
          .select('id, venue_id, entry_type, usd_amount, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', dayRange.start)
          .lt('created_at', dayRange.end),
      ),
      pagedQuery(() =>
        supabase
          .from('commander_chip_runner_tickets')
          .select('id, venue_id, amount_dollars, status, cash_transaction_id, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', dayRange.start)
          .lt('created_at', dayRange.end),
      ),
      supabase
        .from('commander_shift_blind_counts')
        .select('id, venue_id, business_date, blind_cash_cents, blind_chips_cents, blind_total_cents, status, attestation_hash, outgoing_staff_name, incoming_staff_name, created_at')
        .eq('venue_id', venueId)
        .eq('business_date', businessDate)
        .in('status', ['attested', 'flagged'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (settingsRes?.error || txRes?.error || frontMoneyRes?.error || runnerRes?.error || blindCountRes?.error) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Aggregate Master Cage Balance Sheet' },
      });
    }

    const openingVault = roundMoney(openingBankForDay(settingsRes?.data, businessDate) ?? 0);

    let buyIns = 0;
    let cashouts = 0;
    let txTableFills = 0;
    let tableCredits = 0;
    const txRows = Array.isArray(txRes?.data) ? txRes.data : [];
    for (const tx of txRows) {
      if (!tx || tx.voided_at) continue;
      const kind = classifyCashTxType(tx);
      const amt = Number(tx.amount) || 0;
      if (kind === 'buy_in' || kind === 'add_on' || kind === 'time_purchase' || kind === 'membership') {
        buyIns += amt;
      } else if (kind === 'cash_out' || kind === 'promo_payout') {
        cashouts += amt;
      } else if (kind === 'chip_fill') {
        txTableFills += amt;
      } else if (kind === 'table_credit') {
        tableCredits += amt;
      }
    }

    let frontMoneyDeposits = 0;
    let frontMoneyWithdrawals = 0;
    const fmRows = Array.isArray(frontMoneyRes?.data) ? frontMoneyRes.data : [];
    for (const row of fmRows) {
      if (!row) continue;
      const entryType = String(row.entry_type || '').trim().toLowerCase();
      const amt = Math.abs(Number(row.usd_amount) || 0);
      if (FRONT_MONEY_DEPOSIT_TYPES.has(entryType)) {
        frontMoneyDeposits += amt;
      } else if (FRONT_MONEY_WITHDRAWAL_TYPES.has(entryType)) {
        frontMoneyWithdrawals += amt;
      }
    }

    // Include active chip-runner custody tickets not already linked to a cash_transaction
    let runnerOnlyFills = 0;
    const runnerRows = Array.isArray(runnerRes?.data) ? runnerRes.data : [];
    for (const ticket of runnerRows) {
      if (!ticket || ticket.cash_transaction_id) continue;
      const st = String(ticket.status || '').trim().toLowerCase();
      if (ACTIVE_RUNNER_FILL_STATUSES.has(st)) {
        runnerOnlyFills += Math.abs(Number(ticket.amount_dollars) || 0);
      }
    }
    const activeTableFills = roundMoney(txTableFills + runnerOnlyFills);

    const latestBlindCount = blindCountRes?.data || null;
    const hasClosingCount = Boolean(latestBlindCount);
    const closingVaultCount = hasClosingCount
      ? roundMoney((Number(latestBlindCount.blind_total_cents) || 0) / 100)
      : 0;

    const sheet = computeMasterCageBalanceSheet({
      openingVault,
      buyIns: roundMoney(buyIns),
      cashouts: roundMoney(cashouts),
      frontMoneyDeposits: roundMoney(frontMoneyDeposits),
      frontMoneyWithdrawals: roundMoney(frontMoneyWithdrawals),
      activeTableFills,
      tableCredits: roundMoney(tableCredits),
      closingVaultCount,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        business_date: businessDate,
        has_closing_count: hasClosingCount,
        latest_blind_count: latestBlindCount
          ? {
              id: latestBlindCount.id,
              status: latestBlindCount.status,
              outgoing_staff_name: latestBlindCount.outgoing_staff_name || null,
              incoming_staff_name: latestBlindCount.incoming_staff_name || null,
              attestation_hash: latestBlindCount.attestation_hash || null,
              created_at: latestBlindCount.created_at || null,
            }
          : null,
        counts: {
          transactions: txRows.length,
          front_money_entries: fmRows.length,
          chip_runner_tickets: runnerRows.length,
        },
        ...sheet,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Could Not Compute Master Cage Balance Sheet' },
      });
    }
  }
}
