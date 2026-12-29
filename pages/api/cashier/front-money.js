// @ts-check
/**
 * Front-Money / Wire Sub-Ledgers & Multi-Currency FX Cage API (P5-12)
 * GET  /api/commander/cashier/front-money
 * POST /api/commander/cashier/front-money
 *
 * Security:
 *   - `guardStaff` + `CASHIER_ROLES` + `denyCrossVenue` + `applyRateLimit` + idempotency key
 *   - Manages `commander_front_money_accounts` + append-only `commander_front_money_ledger`
 *   - Enforces `balance_usd >= 0` (rejects overdraft with 409 `INSUFFICIENT_FRONT_MONEY`)
 *   - Requires dual custody (`refuseWithoutDualCustody`) for >= $10,000 USD equivalent
 *   - Flags `counts_toward_title31` for BSA/Title 31 CTR aggregation
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { refuseWithoutDualCustody, resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { logAction } from '../../../src/lib/commander/audit';
import {
  validateFxRate,
  convertToUsd,
  aggregateTitle31Usd,
  TITLE31_CTR_THRESHOLD_USD,
} from '../../../src/lib/commander/fxRates';

export const FRONT_MONEY_CREDIT_TYPES = Object.freeze(['wire_deposit', 'cash_deposit', 'fx_deposit']);
export const FRONT_MONEY_DEBIT_TYPES = Object.freeze(['draw_buyin', 'draw_tournament', 'wire_return', 'cash_return']);
export const FRONT_MONEY_ALL_TYPES = Object.freeze([...FRONT_MONEY_CREDIT_TYPES, ...FRONT_MONEY_DEBIT_TYPES]);

const TITLE31_CASH_TYPES = new Set(['cash_deposit', 'fx_deposit', 'cash_return']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/front-money');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Front-Money & FX Cage')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Front-Money & FX Cage')) return;

      const memberId = req.query?.member_id ? String(req.query.member_id).trim() : null;
      const accountId = req.query?.account_id ? String(req.query.account_id).trim() : null;

      let accQuery = supabase
        .from('commander_front_money_accounts')
        .select('id, venue_id, member_id, balance_usd, status, created_at, updated_at')
        .eq('venue_id', venueId)
        .order('updated_at', { ascending: false })
        .limit(100);
      if (memberId) accQuery = accQuery.eq('member_id', memberId);
      if (accountId) accQuery = accQuery.eq('id', accountId);

      const { data: accounts, error: accErr } = await accQuery;
      if (accErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Front-Money Accounts' },
        });
      }

      let ledgerQuery = supabase
        .from('commander_front_money_ledger')
        .select('id, account_id, venue_id, member_id, entry_type, source_currency, source_amount, fx_rate_to_usd, usd_amount, balance_after_usd, counts_toward_title31, reference_number, idempotency_key, processed_by, approved_by, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (accountId) ledgerQuery = ledgerQuery.eq('account_id', accountId);
      else if (memberId) ledgerQuery = ledgerQuery.eq('member_id', memberId);

      const { data: ledger, error: ledReadErr } = await ledgerQuery;
      if (ledReadErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Load Front-Money Ledger' },
        });
      }
      const ledgerRows = Array.isArray(ledger) ? ledger : [];
      const title31Summary = aggregateTitle31Usd(ledgerRows);

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          accounts: Array.isArray(accounts) ? accounts : [],
          ledger: ledgerRows,
          title31_summary: title31Summary,
        },
      });
    }

    // POST: Append-only front-money credit or debit
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid venue_id Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Front-Money & FX Cage')) return;

    const memberId = String(body.member_id || '').trim();
    if (!memberId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Verified member_id Is Required For Front-Money Accounts' },
      });
    }

    const entryType = String(body.entry_type || '').trim().toLowerCase();
    if (!FRONT_MONEY_ALL_TYPES.includes(entryType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `entry_type Must Be One Of: ${FRONT_MONEY_ALL_TYPES.join(', ')}`,
        },
      });
    }

    const idempotencyKey = String(req.headers['x-idempotency-key'] || body.idempotency_key || '').trim();
    if (!idempotencyKey || idempotencyKey.length < 8) {
      return res.status(400).json({
        success: false,
        error: { code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Idempotency Key Is Required' },
      });
    }

    // Check idempotent replay first
    const { data: existingEntry, error: existingErr } = await supabase
      .from('commander_front_money_ledger')
      .select('*')
      .eq('venue_id', venueId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Verify Front-Money Idempotency' },
      });
    }

    if (existingEntry) {
      return res.status(200).json({
        success: true,
        idempotent_replay: true,
        data: existingEntry,
      });
    }

    const currency = String(body.source_currency ?? body.currency ?? 'USD').trim().toUpperCase();
    const nativeAmount = Number(body.source_amount ?? body.native_amount ?? body.amount);
    if (!Number.isFinite(nativeAmount) || nativeAmount <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Amount Must Be A Positive Number' },
      });
    }

    const fxCheck = validateFxRate(currency, body.fx_rate_to_usd ?? body.fx_rate);
    if (!fxCheck.ok) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_FX_RATE',
        error: { code: 'INVALID_FX_RATE', message: fxCheck.error },
      });
    }

    const amountUsd = convertToUsd(nativeAmount, fxCheck.currency, fxCheck.rate);
    const isCredit = FRONT_MONEY_CREDIT_TYPES.includes(entryType);
    const countsTowardTitle31 = body.counts_toward_title31 !== undefined
      ? Boolean(body.counts_toward_title31)
      : TITLE31_CASH_TYPES.has(entryType);

    // Dual custody mandatory at or above $10,000 USD equivalent
    let dualCustodyStaffId = null;
    if (amountUsd >= TITLE31_CTR_THRESHOLD_USD) {
      const resolvedActor = await resolveApprovingStaff(req, staff);
      if (resolvedActor.error) {
        return res.status(resolvedActor.error.status).json({
          success: false,
          error: { code: 'INVALID_OVERRIDE', message: resolvedActor.error.message },
        });
      }
      const actorStaff = resolvedActor.staff || staff;
      const approvalMeta = {};
      const refused = await refuseWithoutDualCustody(supabase, res, {
        venueId,
        amount: amountUsd,
        actorStaff,
        terminalStaff: staff,
        req,
        forceDualCustody: true,
        what: `Front-Money ${entryType} ($${amountUsd.toLocaleString()} USD)`,
        approvalOut: approvalMeta,
      });
      if (refused) return;
      dualCustodyStaffId = approvalMeta.approverId || approvalMeta.staff_id || null;
    }

    // Load or create front-money account by (venue_id, member_id)
    let { data: account, error: accReadErr } = await supabase
      .from('commander_front_money_accounts')
      .select('id, venue_id, member_id, balance_usd, status')
      .eq('venue_id', venueId)
      .eq('member_id', memberId)
      .maybeSingle();

    if (accReadErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Front-Money Account' },
      });
    }

    const nowIso = new Date().toISOString();
    if (!account) {
      if (!isCredit) {
        return res.status(409).json({
          success: false,
          code: 'INSUFFICIENT_FRONT_MONEY',
          error: {
            code: 'INSUFFICIENT_FRONT_MONEY',
            message: 'Insufficient Front-Money Balance (Account Balance Is $0.00)',
          },
          details: { available_usd: 0, requested_usd: amountUsd },
        });
      }
      const { data: createdAcc, error: accInsErr } = await supabase
        .from('commander_front_money_accounts')
        .insert({
          venue_id: venueId,
          member_id: memberId,
          balance_usd: 0,
          status: 'active',
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('id, venue_id, member_id, balance_usd, status')
        .maybeSingle();

      if (accInsErr || !createdAcc) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Could Not Create Front-Money Account' },
        });
      }
      account = createdAcc;
    }

    const currentBalance = round2(account.balance_usd);
    const nextBalance = isCredit
      ? round2(currentBalance + amountUsd)
      : round2(currentBalance - amountUsd);

    if (nextBalance < 0) {
      return res.status(409).json({
        success: false,
        code: 'INSUFFICIENT_FRONT_MONEY',
        error: {
          code: 'INSUFFICIENT_FRONT_MONEY',
          message: `Insufficient Front-Money Balance: Available $${currentBalance.toFixed(2)}, Requested $${amountUsd.toFixed(2)}`,
        },
        details: { available_usd: currentBalance, requested_usd: amountUsd },
      });
    }

    // Optimistic balance update guarding against negative balance race
    const { data: updatedAcc, error: updAccErr } = await supabase
      .from('commander_front_money_accounts')
      .update({ balance_usd: nextBalance, updated_at: nowIso })
      .eq('id', account.id)
      .eq('balance_usd', account.balance_usd)
      .select('id, venue_id, member_id, balance_usd, status')
      .maybeSingle();

    if (updAccErr || !updatedAcc) {
      return res.status(409).json({
        success: false,
        code: 'CONCURRENT_BALANCE_UPDATE',
        error: { code: 'CONCURRENT_BALANCE_UPDATE', message: 'Front-Money Balance Changed Concurrently; Refresh And Retry' },
      });
    }

    const { data: ledgerRow, error: ledErr } = await supabase
      .from('commander_front_money_ledger')
      .insert({
        account_id: account.id,
        venue_id: venueId,
        member_id: memberId,
        entry_type: entryType,
        source_currency: fxCheck.currency,
        source_amount: round2(nativeAmount),
        fx_rate_to_usd: fxCheck.rate,
        usd_amount: amountUsd,
        balance_after_usd: nextBalance,
        counts_toward_title31: countsTowardTitle31,
        reference_number: (body.reference_number ?? body.reference_code)
          ? String(body.reference_number ?? body.reference_code).trim().slice(0, 120)
          : null,
        idempotency_key: idempotencyKey,
        processed_by: staff.id ? String(staff.id) : null,
        approved_by: dualCustodyStaffId,
        created_at: nowIso,
      })
      .select('*')
      .maybeSingle();

    if (ledErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Record Front-Money Ledger Entry' },
      });
    }

    try {
      await logAction(
        { action: `front_money_${entryType}`, category: 'cashier' },
        {
          venueId,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'front_money_account',
          targetId: String(account.id),
          metadata: {
            member_id: memberId,
            source_currency: fxCheck.currency,
            source_amount: round2(nativeAmount),
            fx_rate_to_usd: fxCheck.rate,
            usd_amount: amountUsd,
            balance_after_usd: nextBalance,
            counts_toward_title31: countsTowardTitle31,
            approved_by: dualCustodyStaffId,
          },
        },
      );
    } catch {
      // non-fatal
    }

    return res.status(201).json({
      success: true,
      data: {
        account: updatedAcc,
        entry: ledgerRow,
        title31_flagged: countsTowardTitle31 && amountUsd >= TITLE31_CTR_THRESHOLD_USD,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Front-Money Operation Failed' },
    });
  }
}
