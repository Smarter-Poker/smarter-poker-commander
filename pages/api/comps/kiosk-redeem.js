/**
 * Kiosk Self-Service Comp Redemption API
 * GET  /api/commander/comps/kiosk-redeem?venue_id=...
 *   Returns venue self-service redemption menu & time_billing_rate.
 * POST /api/commander/comps/kiosk-redeem
 *   Body: { member_id, amount, redemption_type, idempotency_key }
 *   Enforces staff kiosk auth, venue scope, self-exclusion/ban check,
 *   sufficient balance, deterministic idempotency_key, atomic comp debit via
 *   commander_txn_award_comp, and queues an 80mm thermal voucher in
 *   commander_print_jobs (job_type: 'custom', receipt_kind: 'comp_voucher').
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { cashTimeMinutes } from '../../../src/lib/commander/compRules';
import { savedKioskRedemptionTimeMinutes } from '../../../src/lib/commander/compRedemptionReceipt';
import { checkCompRedemptionEligibility } from '../../../src/lib/commander/compRedemptionGuard';
import { enqueuePrintJob } from '../../../src/lib/commander/printQueue';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import { canDo } from '../../../src/lib/commander/promotionRoles';
import { lookupVenueMemberByScan } from '../../../src/lib/commander/memberQrLookup';
import { emitBlockedScanSecurityAlert } from '../../../src/lib/commander/blockedScanAlert';

const MAX_KIOSK_REDEEM_AMOUNT = 10000;

export const KIOSK_REDEMPTION_MENU = Object.freeze([
  {
    key: 'food_beverage',
    label: 'Food & Beverage',
    description: 'Kitchen, Bar, Or Tableside Dining Voucher',
  },
  {
    key: 'cash_time',
    label: 'Cash Time',
    description: 'Convert Comp Dollars Into Prepaid Table Time',
  },
  {
    key: 'merchandise',
    label: 'Merchandise',
    description: 'Pro Shop And Club Apparel Voucher',
  },
  {
    key: 'tournament_credit',
    label: 'Tournament Voucher',
    description: 'Apply Comp Credit Toward A Tournament Entry',
  },
]);

const KIOSK_MENU_BY_KEY = Object.freeze(
  KIOSK_REDEMPTION_MENU.reduce((acc, item) => {
    acc[item.key] = item;
    return acc;
  }, {})
);

export function deterministicKioskVoucherCode(venueId, idempotencyKey) {
  const venueSuffix = String(venueId || '0000').replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase().padStart(2, '0');
  const hash = crypto
    .createHash('sha256')
    .update(`${venueId}:${idempotencyKey}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `KV-${venueSuffix}-${hash}`;
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/kiosk-redeem');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - kiosk devices present signed staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      const requestedVenueId = req.query?.venue_id;
      const venueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
        ? staff.venue_id
        : requestedVenueId;
      if (requestedVenueId && staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null) {
        if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;
      }
      if (!venueId) {
        return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }

      const { data: settings, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('time_billing_rate')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (settingsErr) throw settingsErr;

      const hourlyRate = Number(settings?.time_billing_rate) || 0;
      const menu = KIOSK_REDEMPTION_MENU.map((item) => ({
        ...item,
        enabled: item.key === 'cash_time' ? hourlyRate > 0 : true,
      }));

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          time_billing_rate: hourlyRate,
          menu,
        },
      });
    }

    // Rate limit per kiosk IP
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
    const rl = checkMemoryRateLimit(`kiosk-comp:${ip}`, 15, 60000);
    if (!rl.allowed) {
      return res.status(429).json({ success: false, error: 'Too Many Requests' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      member_id,
      amount,
      redemption_type,
      idempotency_key,
      notes,
      skip_print_queue,
      qr_code,
      scan_input,
      venue_id: bodyVenueId,
      table_number,
      seat_number,
    } = body;

    if (!member_id || typeof member_id !== 'string' || !member_id.trim()) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }
    const cleanMemberId = member_id.trim();

    const menuOption = KIOSK_MENU_BY_KEY[redemption_type];
    if (!menuOption) {
      return res.status(400).json({ success: false, error: 'Valid Redemption Option Is Required' });
    }

    const parsedAmount = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > MAX_KIOSK_REDEEM_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: `Redemption Amount Must Be Between $0.01 And $${MAX_KIOSK_REDEEM_AMOUNT.toLocaleString()}`,
      });
    }

    const idemKey = typeof idempotency_key === 'string' && idempotency_key.trim()
      ? idempotency_key.trim().slice(0, 200)
      : null;
    if (!idemKey) {
      return res.status(400).json({ success: false, error: 'Idempotency Key Is Required' });
    }

    const requestedVenueId = bodyVenueId ?? req.query?.venue_id;
    if (requestedVenueId && staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null) {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Venue')) return;
    }
    const scopedVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : requestedVenueId;

    const rawScan = typeof qr_code === 'string' && qr_code.trim()
      ? qr_code.trim()
      : (typeof scan_input === 'string' && scan_input.trim() ? scan_input.trim() : '');
    const isElevatedDeskStaff = canDo(staff, 'promo.dual_custody_approve');

    let member = null;
    if (rawScan) {
      if (!scopedVenueId) {
        return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }
      const scanLookup = await lookupVenueMemberByScan(supabase, {
        venueId: scopedVenueId,
        rawInput: rawScan,
        allowUuid: false,
        allowPhone: false,
        detectOtherClubQr: true,
      });
      if (!scanLookup.ok) {
        return res.status(scanLookup.status || 400).json({
          success: false,
          code: scanLookup.code || 'CARD_SCAN_INVALID',
          error: scanLookup.error || 'Member Card Scan Could Not Be Verified',
        });
      }
      if (String(scanLookup.member.id) !== cleanMemberId) {
        return res.status(403).json({
          success: false,
          code: 'SCAN_MEMBER_MISMATCH',
          error: 'Scanned Member Card Does Not Match The Selected Member',
        });
      }
      member = scanLookup.member;
    } else if (!isElevatedDeskStaff) {
      return res.status(403).json({
        success: false,
        code: 'CARD_SCAN_REQUIRED',
        error: 'Physical Member Card Scan Is Required For Kiosk Comp Redemption',
      });
    } else {
      // Elevated desk override (owner / manager / admin / dualrate / cashier)
      const { data: loadedMember, error: memberErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, member_number, comp_balance, time_balance_minutes, membership_status, notes')
        .eq('id', cleanMemberId)
        .maybeSingle();

      if (memberErr) throw memberErr;
      if (!loadedMember) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }
      member = loadedMember;
    }

    if (denyCrossVenue(res, staff, member, 'Member')) return;

    // Self-exclusion and ban/suspension gate BEFORE any balance debit
    const eligibility = await checkCompRedemptionEligibility(supabase, {
      venueId: member.venue_id,
      member,
    });
    if (!eligibility.allowed) {
      if (eligibility.code === 'MEMBER_BANNED' || eligibility.code === 'SELF_EXCLUDED') {
        const parsedTable = Number.isInteger(Number(table_number)) && Number(table_number) > 0 ? Number(table_number) : null;
        await emitBlockedScanSecurityAlert(supabase, {
          venueId: member.venue_id,
          code: eligibility.code,
          memberName: [member.first_name, member.last_name].filter(Boolean).join(' ').trim(),
          memberId: member.id,
          tableNumber: parsedTable,
          doorLabel: parsedTable ? `Table ${parsedTable} Comp Spend` : 'Comp Kiosk Redeem',
        });
      }
      return res.status(eligibility.status).json({
        success: false,
        code: eligibility.code,
        error: eligibility.error,
        ...(eligibility.exclusion_type ? { exclusion_type: eligibility.exclusion_type } : {}),
        ...(eligibility.expires_at ? { expires_at: eligibility.expires_at } : {}),
      });
    }

    let priorLog = null;
    if (idemKey) {
      const { data, error } = await supabase.from('commander_member_comp_log')
        .select('*').eq('venue_id', member.venue_id).eq('member_id', member.id)
        .eq('idempotency_key', idemKey).maybeSingle();
      if (error) throw error;
      priorLog = data;
    }
    const currentBalance = Math.round((Number(member.comp_balance) || 0) * 100) / 100;
    if (!priorLog && currentBalance < parsedAmount) {
      return res.status(400).json({
        success: false,
        code: 'INSUFFICIENT_BALANCE',
        error: `Insufficient Comp Balance. Available: $${currentBalance.toFixed(2)}`,
      });
    }

    let timeDeltaMinutes = 0;
    if (redemption_type === 'cash_time' && !priorLog) {
      const { data: settings, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select('time_billing_rate')
        .eq('venue_id', member.venue_id)
        .maybeSingle();
      if (settingsErr) throw settingsErr;
      const hourlyRate = Number(settings?.time_billing_rate) || 0;
      const earnedMinutes = cashTimeMinutes(parsedAmount, hourlyRate);
      if (earnedMinutes <= 0) {
        return res.status(400).json({
          success: false,
          error: 'Cash Time Redemption Is Not Available Until A Time Billing Rate Is Configured',
        });
      }
      timeDeltaMinutes = earnedMinutes;
    }

    const voucherCode = deterministicKioskVoucherCode(member.venue_id, idemKey);
    const memberName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
    const noteParts = [
      `Voucher: ${voucherCode}`,
      'Channel: Kiosk',
      timeDeltaMinutes > 0 ? `+${timeDeltaMinutes}m Time Credit` : null,
      typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 120) : null,
    ].filter(Boolean);

    const { data: compResult, error: rpcErr } = await supabase.rpc('commander_txn_award_comp', {
      p_member_id: member.id,
      p_venue_id: member.venue_id,
      p_log_amount: -parsedAmount,
      p_comp_delta: -parsedAmount,
      p_time_delta: timeDeltaMinutes,
      p_earned_delta: 0,
      p_redeemed_delta: parsedAmount,
      p_type: 'redeem',
      p_reason: `Kiosk Self-Service: ${menuOption.label}`,
      p_authorized_by: 'Kiosk Self-Service',
      p_authorized_pin: false,
      p_processed_by: staff.id || null,
      p_comp_category: redemption_type,
      p_notes: noteParts.join(' | '),
      p_idempotency_key: idemKey,
    });

    if (rpcErr) {
      if (rpcErr.code === '23505' || /idempotency_key/i.test(String(rpcErr.message || ''))) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: 'Idempotency Key Was Already Used For A Different Redemption',
          },
        });
      }
      if (rpcErr.code === 'P0001') {
        return res.status(400).json({
          success: false,
          code: 'INSUFFICIENT_BALANCE',
          error: rpcErr.message || 'Insufficient Comp Balance',
        });
      }
      throw rpcErr;
    }

    const isReplayed = compResult?.replayed === true;
    let replayedTx = isReplayed ? (compResult?.transaction || priorLog || null) : null;
    if (isReplayed && !replayedTx && idemKey) {
      const { data: existingLog, error: existingLogErr } = await supabase
        .from('commander_member_comp_log')
        .select('id, member_id, venue_id, type, amount, comp_category, notes, balance_after, created_at')
        .eq('venue_id', member.venue_id).eq('member_id', member.id)
        .eq('idempotency_key', idemKey)
        .maybeSingle();
      if (existingLogErr) throw existingLogErr;
      replayedTx = existingLog || null;
    }

    if (isReplayed) {
      const replayMatches = Boolean(replayedTx)
        && String(replayedTx.member_id) === String(member.id)
        && String(replayedTx.venue_id) === String(member.venue_id)
        && replayedTx.type === 'redeem'
        && Math.round(Math.abs(Number(replayedTx.amount)) * 100) === Math.round(parsedAmount * 100)
        && (!replayedTx.comp_category || replayedTx.comp_category === redemption_type);
      if (!replayMatches) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: 'Idempotency Key Was Already Used For A Different Redemption',
          },
        });
      }
    }

    const origVoucherMatch = isReplayed
      ? String(replayedTx?.notes || '').match(/^Voucher:\s*([^\s|]+)/)
      : null;
    const responseVoucherCode = origVoucherMatch?.[1] || voucherCode;
    const newBalance = compResult?.member?.comp_balance !== undefined && compResult?.member?.comp_balance !== null
      ? Math.round(Number(compResult.member.comp_balance) * 100) / 100
      : (isReplayed ? currentBalance : Math.max(0, Math.round((currentBalance - parsedAmount) * 100) / 100));
    const newTimeBalance = compResult?.member?.time_balance_minutes !== undefined && compResult?.member?.time_balance_minutes !== null
      ? Number(compResult.member.time_balance_minutes)
      : (Number(member.time_balance_minutes) || 0) + (isReplayed ? 0 : timeDeltaMinutes);
    const original = replayedTx || compResult?.transaction;
    const createdAt = original?.created_at || new Date().toISOString();
    const printedMinutes = redemption_type !== 'cash_time' ? 0
      : isReplayed ? savedKioskRedemptionTimeMinutes(original?.notes) : timeDeltaMinutes;

    let compLogId = compResult?.transaction?.id || replayedTx?.id || compResult?.log_id || null;
    if (!compLogId && idemKey) {
      try {
        const { data: logRow, error: logErr } = await supabase
          .from('commander_member_comp_log')
          .select('id')
          .eq('venue_id', member.venue_id).eq('member_id', member.id)
          .eq('idempotency_key', idemKey)
          .maybeSingle();
        if (logErr) {
          console.warn('[comps/kiosk-redeem] comp log lookup for receipt verification failed:', logErr.message || logErr);
        }
        if (logRow?.id) compLogId = logRow.id;
      } catch (err) {
        console.warn('[comps/kiosk-redeem] comp log lookup threw:', err?.message || err);
      }
    }
    const verification = compLogId
      ? createSignedReceiptVerification({
        k: 'comp',
        id: compLogId,
        v: member.venue_id,
        amount: parsedAmount,
      })
      : null;

    // Queue 80mm thermal voucher at the print station (only once, never on replay
    // or when the kiosk is handling direct local silent auto-print).
    // job_type 'custom' matches commander_print_jobs_job_type_check; receiptTemplates
    // dispatches on receipt_kind 'comp_voucher'.
    let printJobId = null;
    if (!isReplayed && skip_print_queue !== true) {
      const printJob = await enqueuePrintJob(supabase, {
        venueId: member.venue_id,
        jobType: 'custom',
        receipts: [
          {
            receipt_kind: 'comp_voucher',
            comp_log_id: compLogId,
            reason: menuOption.label,
            authorized_by: 'Kiosk Self-Service',
            voucher_code: responseVoucherCode,
            member_id: member.id,
            member_name: memberName,
            member_number: member.member_number || null,
            redemption_type,
            redemption_label: menuOption.label,
            amount: parsedAmount,
            time_minutes_added: timeDeltaMinutes,
            new_balance: newBalance,
            created_at: createdAt,
            ...(verification ? {
              verification_token: verification.token,
              verification_url: verification.url,
              verification_qr_data_url: verification.verification_qr_data_url,
            } : {}),
          },
        ],
        title: `Comp Voucher: ${memberName} ($${parsedAmount.toFixed(2)})`,
        source: 'kiosk_comp_redeem',
        createdBy: staff.id || null,
        meta: {
          voucher_type: 'comp_voucher',
          voucher_code: responseVoucherCode,
          member_id: member.id,
          ...(compLogId ? { comp_log_id: compLogId } : {}),
        },
      });
      printJobId = printJob?.id || null;
    }

    return res.status(200).json({
      success: true,
      data: {
        comp_log_id: compLogId,
        voucher_code: responseVoucherCode,
        print_job_id: printJobId,
        member_id: member.id,
        member_name: memberName,
        member_number: member.member_number || null,
        amount: parsedAmount,
        redemption_type,
        redemption_label: menuOption.label,
        time_minutes_added: printedMinutes,
        receipt_balance_after: original?.balance_after ?? null,
        new_balance: newBalance,
        new_time_balance: newTimeBalance,
        replayed: isReplayed,
        created_at: createdAt,
        verification_token: verification?.token || null,
        verification_url: verification?.url || null,
        verification_qr_data_url: verification?.verification_qr_data_url || null,
      },
      message: `$${parsedAmount.toFixed(2)} Comp Voucher Issued`,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[comps/kiosk-redeem] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
