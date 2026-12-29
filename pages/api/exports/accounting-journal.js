// @ts-check
/**
 * Balanced Double-Entry QuickBooks & Xero Daily General-Ledger Journal Export API (P8-03)
 * GET /api/commander/exports/accounting-journal?venue_id=X&date=YYYY-MM-DD&format=json|quickbooks_csv|xero_csv
 * GET /api/commander/exports/accounting-journal?venue_id=X&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&format=...
 *
 * Security Gates:
 *   - `Cache-Control: private, no-store`
 *   - `GET` only (`405`)
 *   - `applyRateLimit(req, res, LIMITS.read)`
 *   - `guardStaff` + `denyUnlessRole(res, staff, MANAGER_ROLES, 'Accounting Journal Export')`
 *   - `denyCrossVenue`
 *   - `requireServiceRoleKey('exports/accounting-journal')`
 *   - `readAllPages` across all financial ledgers (zero raw `.limit(1000)` truncation)
 *   - Formula-injection-safe CSV via `csvSafeCell` (`src/lib/commander/csvSafe.js`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';
import {
  buildBalancedAccountingJournal,
  formatQuickBooksJournalCsv,
  formatXeroJournalCsv,
} from '../../../src/lib/commander/accountingJournalBuilder';

export const SUPPORTED_JOURNAL_FORMATS = Object.freeze([
  'json',
  'quickbooks_csv',
  'quickbooks',
  'xero_csv',
  'xero',
]);

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
  const key = requireServiceRoleKey('exports/accounting-journal');
  return createClient(url, key);
}

/**
 * Execute `readAllPages` while degrading cleanly to empty rows if an optional table
 * is absent in a lightweight test mock.
 *
 * @param {() => any} buildQuery
 * @returns {Promise<{ rows: Array<Record<string, any>>, truncated: boolean }>}
 */
async function readLedgerPages(buildQuery) {
  try {
    const out = await readAllPages(buildQuery);
    return {
      rows: Array.isArray(out?.rows) ? out.rows : [],
      truncated: Boolean(out?.truncated),
    };
  } catch (err) {
    const code = String(/** @type {any} */ (err)?.code || '');
    if (code === '42P01' || code === 'PGRST205') {
      return { rows: [], truncated: false };
    }
    throw err;
  }
}

/**
 * @param {any} req
 * @param {any} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Is Allowed For Accounting Journal Export' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Accounting Journal Export')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Accounting Journal Export')) return;

    const rawFormat = String(req.query?.format || 'json').trim().toLowerCase();
    if (!SUPPORTED_JOURNAL_FORMATS.includes(rawFormat)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_FORMAT', message: 'Format Must Be Json, quickbooks_csv, Or xero_csv' },
      });
    }

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour) || '2026-12-29';

    const rawSingleDate = req.query?.date ? String(req.query.date).trim() : '';
    const resolvedSingleDate = rawSingleDate === 'today' ? todayKey : rawSingleDate;
    const startDate = req.query?.start_date
      ? String(req.query.start_date).trim()
      : (resolvedSingleDate || todayKey);
    const endDate = req.query?.end_date
      ? String(req.query.end_date).trim()
      : (resolvedSingleDate || startDate);

    if (!isDateKey(startDate) || !isDateKey(endDate) || startDate > endDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid YYYY-MM-DD Date Or start_date/end_date Range Required' },
      });
    }

    const startBounds = businessDayRange(startDate, timeZone, rolloverHour);
    const endBounds = businessDayRange(endDate, timeZone, rolloverHour);
    if (!startBounds || !endBounds) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Could Not Resolve Business Date Window' },
      });
    }

    const startIso = startBounds.start;
    const endIso = endBounds.end;

    const [
      venueRes,
      cashPages,
      sessionsPages,
      tokePages,
      awardsPages,
      escrowPages,
    ] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name')
        .eq('id', venueId)
        .maybeSingle(),
      readLedgerPages(() =>
        supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, player_name, type, amount, payment_method, notes, idempotency_key, session_id, tournament_id, voided_at, created_at')
          .eq('venue_id', venueId)
          .is('voided_at', null)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
      ),
      readLedgerPages(() =>
        supabase
          .from('commander_table_sessions')
          .select('id, venue_id, player_name, status, started_at, ended_at, duration_minutes, time_allocated_minutes, time_added_minutes, amount_paid, total_charge, created_at')
          .eq('venue_id', venueId)
          .gte('started_at', startIso)
          .lt('started_at', endIso)
      ),
      readLedgerPages(() =>
        supabase
          .from('commander_dealer_toke_settlements')
          .select('id, venue_id, business_date, settlement_type, dealer_id, staff_id, dealer_name, downs_dealt, gross_amount_cents, declared_tips_cents, payment_method, created_at')
          .eq('venue_id', venueId)
          .gte('business_date', startDate)
          .lte('business_date', endDate)
      ),
      readLedgerPages(() =>
        supabase
          .from('commander_promotion_awards')
          .select('id, venue_id, player_name, award_type, prize_value, prize_description, status, paid_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
      ),
      readLedgerPages(() =>
        supabase
          .from('commander_unclaimed_prize_escrow')
          .select('id, venue_id, tournament_id, entry_id, player_name, amount_dollars, status, escrowed_at, claimed_at, created_at')
          .eq('venue_id', venueId)
          .gte('created_at', startIso)
          .lt('created_at', endIso)
      ),
    ]);

    const venueName = venueRes?.data?.name || staff.venue_name || 'Poker Room';
    const journal = buildBalancedAccountingJournal({
      venueId,
      venueName,
      startDate,
      endDate,
      cashTransactions: cashPages.rows,
      timeSessions: sessionsPages.rows,
      tokeSettlements: tokePages.rows,
      promotionAwards: awardsPages.rows,
      unclaimedEscrow: escrowPages.rows,
    });

    const truncated = Boolean(
      cashPages.truncated
      || sessionsPages.truncated
      || tokePages.truncated
      || awardsPages.truncated
      || escrowPages.truncated
    );

    try {
      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'export_accounting_journal',
        actionCategory: 'export',
        targetType: 'accounting_journal',
        targetId: `${venueId}:${startDate}..${endDate}`,
        metadata: {
          format: rawFormat,
          start_date: startDate,
          end_date: endDate,
          line_count: journal.line_count,
          total_debits_cents: journal.total_debits_cents,
          total_credits_cents: journal.total_credits_cents,
          balanced: journal.balanced,
        },
        req,
      });
    } catch {
      // non-fatal audit log on non-TIN GL summary export
    }

    if (rawFormat === 'quickbooks_csv' || rawFormat === 'quickbooks') {
      const csv = formatQuickBooksJournalCsv(journal);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-quickbooks-gl-${venueId}-${startDate}-to-${endDate}.csv"`
      );
      return res.status(200).send(`\uFEFF${csv}`);
    }

    if (rawFormat === 'xero_csv' || rawFormat === 'xero') {
      const csv = formatXeroJournalCsv(journal);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="commander-xero-gl-${venueId}-${startDate}-to-${endDate}.csv"`
      );
      return res.status(200).send(`\uFEFF${csv}`);
    }

    return res.status(200).json({
      success: true,
      data: {
        ...journal,
        truncated,
        row_counts: {
          cash_transactions: cashPages.rows.length,
          time_sessions: sessionsPages.rows.length,
          toke_settlements: tokePages.rows.length,
          promotion_awards: awardsPages.rows.length,
          unclaimed_escrow: escrowPages.rows.length,
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Generate Accounting Journal Export' },
      });
    }
  }
}
