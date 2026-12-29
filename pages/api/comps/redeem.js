// @ts-check
/**
 * Comp Redemption API
 * POST /api/commander/comps/redeem - Redeem member comps (Desk) or player self-service comps
 * GET  /api/commander/comps/redeem - List redemptions (works for PIN staff terminals and Bearer players)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { cashTimeMinutes } from '../../../src/lib/commander/compRules';
import { savedDeskRedemptionTimeMinutes } from '../../../src/lib/commander/compRedemptionReceipt';
import { checkCompRedemptionEligibility } from '../../../src/lib/commander/compRedemptionGuard';
import { checkActiveFinancialHold, enforceFinancialHoldGate } from '../../../src/lib/commander/financialHolds';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import { canDo, denyUnless } from '../../../src/lib/commander/promotionRoles';
import { checkDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import {
  dispatchWalletPassLiveNotifications,
  loadWalletRegistrationsForPush,
} from '../../../src/lib/commander/walletLivePush';

export const MAX_REDEEM_AMOUNT = 10000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/redeem');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_DESK_TYPES = {
  food_beverage: 'Food & Beverage',
  merchandise: 'Merchandise',
  tournament_credit: 'Tournament Credit',
  cash_time: 'Cash Time',
  chips: 'Live Chips',
  other: 'Comp Redemption',
};

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'POST') {
      return redeemComps(req, res);
    }

    if (req.method === 'GET') {
      return listRedemptions(req, res);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function resolveStaffWithOverride(req) {
  const sessionResult = await verifyStaffSession(req);
  if (!sessionResult?.staff) return { staff: null };

  const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) return { staff: sessionResult.staff, overrideUsed: false };

  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const overrideResult = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!overrideResult?.staff || !overrideResult.receiptAuthorization) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (String(overrideResult.staff.venue_id) !== String(sessionResult.staff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: overrideResult.staff, overrideUsed: overrideResult.receiptAuthorization === 'pin_override' };
}

async function redeemComps(req, res) {
  try {
    const {
      venue_id,
      member_id,
      player_id,
      amount,
      redemption_type,
      description,
      notes,
      location,
      idempotency_key,
      time_minutes,
    } = req.body || {};

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Positive Redemption Amount Required' });
    }
    if (parsedAmount > MAX_REDEEM_AMOUNT) {
      return res.status(400).json({
        success: false,
        code: 'AMOUNT_OUT_OF_RANGE',
        error: `Single Comp Redemption May Not Exceed $${MAX_REDEEM_AMOUNT.toLocaleString()}`,
      });
    }

    // ═══ PATH A: Club Commander Member Redemption Desk (member_id) ═══
    if (member_id) {
      const staffRes = await resolveStaffWithOverride(req);
      if (staffRes.error) {
        return res.status(staffRes.error.status).json({ success: false, error: staffRes.error.message });
      }
      const staff = staffRes.staff;
      if (!staff) {
        return res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      }
      if (denyUnless(res, staff, 'comp.view')) return;

      if (!redemption_type || !VALID_DESK_TYPES[redemption_type]) {
        return res.status(400).json({ success: false, error: 'Valid Redemption Category Required' });
      }

      const { data: member, error: memberErr } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, comp_balance, time_balance_minutes, membership_status, notes, payment_hold, payment_hold_reason')
        .eq('id', member_id)
        .maybeSingle();

      if (memberErr || !member) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }

      if (String(member.venue_id) !== String(staff.venue_id)) {
        return res.status(403).json({ success: false, error: 'Staff Not Authorized For This Venue' });
      }
      if (venue_id && String(venue_id) !== String(staff.venue_id)) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }

      const eligibility = await checkCompRedemptionEligibility(getSupabase(), {
        venueId: member.venue_id,
        member,
      });
      if (!eligibility.allowed) {
        return res.status(eligibility.status).json({
          success: false,
          code: eligibility.code,
          error: eligibility.error,
          ...(eligibility.exclusion_type ? { exclusion_type: eligibility.exclusion_type } : {}),
          ...(eligibility.expires_at ? { expires_at: eligibility.expires_at } : {}),
        });
      }

      // P2-10: Block comp redemption when member has an active cashier financial hold
      const memberHoldCheck = await checkActiveFinancialHold(getSupabase(), {
        venueId: member.venue_id,
        memberId: member.id,
        playerId: member.user_id || null,
      });
      if (enforceFinancialHoldGate(res, memberHoldCheck)) return;

      const idemKey = typeof idempotency_key === 'string' && idempotency_key.trim()
        ? idempotency_key.trim().slice(0, 200)
        : null;
      let priorLog = null;
      if (idemKey) {
        const { data, error } = await getSupabase().from('commander_member_comp_log')
          .select('*').eq('venue_id', member.venue_id).eq('member_id', member.id)
          .eq('idempotency_key', idemKey).maybeSingle();
        if (error) throw error;
        priorLog = data;
      }
      const currentBalance = parseFloat(member.comp_balance || 0);
      if (!priorLog && currentBalance < parsedAmount) {
        return res.status(400).json({
          success: false,
          error: `Insufficient Comp Balance. Available: $${currentBalance.toFixed(2)}`,
        });
      }

      // Cash Time: the dollars redeemed buy table minutes at the room's own
      // time_billing_rate. 2026-12-10 route audit: the minutes used to be taken
      // from the request when it sent any, so one dollar of comps could be
      // "redeemed" for any number of prepaid minutes. The room's rate is now
      // the ceiling; a request may only ask for fewer minutes than that.
      let timeDeltaMinutes = 0;
      if (redemption_type === 'cash_time' && !priorLog) {
        const { data: settings, error: settingsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('time_billing_rate')
          .eq('venue_id', member.venue_id)
          .maybeSingle();
        if (settingsErr) throw settingsErr;
        const hourlyRate = Number(settings?.time_billing_rate) || 0;
        const earnedMinutes = cashTimeMinutes(parsedAmount, hourlyRate);
        // A room with no time billing rate has no price for a minute. This
        // used to go through anyway: the comp dollars were taken and no table
        // time was credited.
        if (earnedMinutes <= 0) {
          return res.status(400).json({
            success: false,
            error: 'Set A Time Billing Rate In Venue Settings Before Redeeming Comps For Table Time',
          });
        }
        const explicitMins = parseInt(time_minutes, 10);
        timeDeltaMinutes = Number.isFinite(explicitMins) && explicitMins > 0
          ? Math.min(explicitMins, earnedMinutes)
          : earnedMinutes;
      }

      const label = VALID_DESK_TYPES[redemption_type];
      const voucherCode = `VCH-${String(member.venue_id).slice(-4)}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
      const authorizerName = staff.display_name || staff.name || null;

      const reasonParts = [
        `Redeemed: ${label}`,
        location ? `@ ${String(location).trim()}` : null,
        description ? String(description).trim() : null,
      ].filter(Boolean);

      const noteParts = [
        `Desk Redemption v2: +${timeDeltaMinutes}m Time Credit`,
        `Voucher: ${voucherCode}`,
        notes ? String(notes).trim() : null,
      ].filter(Boolean);

      const { data: compResult, error: rpcErr } = await getSupabase().rpc('commander_txn_award_comp', {
        p_member_id: member.id,
        p_venue_id: member.venue_id,
        p_log_amount: -parsedAmount,
        p_comp_delta: -parsedAmount,
        p_time_delta: timeDeltaMinutes,
        p_earned_delta: 0,
        p_redeemed_delta: parsedAmount,
        p_type: 'redeem',
        p_reason: reasonParts.join(' - '),
        p_authorized_by: authorizerName,
        p_authorized_pin: Boolean(staffRes.overrideUsed),
        p_processed_by: staff.id,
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
          return res.status(400).json({ success: false, error: rpcErr.message || 'Insufficient Comp Balance' });
        }
        throw rpcErr;
      }

      const isReplayed = compResult?.replayed === true;
      let replayedTx = isReplayed ? (compResult?.transaction || priorLog || null) : null;
      if (isReplayed && !replayedTx && idemKey) {
        const { data: existingLog, error: existingLogErr } = await getSupabase()
          .from('commander_member_comp_log')
          .select('id, member_id, venue_id, type, amount, comp_category, reason, notes, authorized_by, authorized_pin, balance_after, created_at')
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
        ? String(replayedTx?.notes || '').match(/^(?:Desk Redemption v2: \+\d+m Time Credit \| )?Voucher:\s*([^\s|]+)/)
        : null;
      const original = replayedTx || compResult?.transaction;
      const responseVoucherCode = origVoucherMatch?.[1] || (isReplayed ? (original?.id || null) : voucherCode);
      const printedMinutes = redemption_type !== 'cash_time' ? 0
        : isReplayed ? savedDeskRedemptionTimeMinutes(original?.notes) : timeDeltaMinutes;
      const responseCreatedAt = (isReplayed && replayedTx?.created_at) ? replayedTx.created_at : new Date().toISOString();
      const newBalance = compResult?.member?.comp_balance
        ?? (isReplayed ? currentBalance : Math.max(0, Math.round((currentBalance - parsedAmount) * 100) / 100));
      const newTimeBalance = compResult?.member?.time_balance_minutes
        ?? ((member.time_balance_minutes || 0) + (isReplayed ? 0 : timeDeltaMinutes));

      let compLogId = compResult?.transaction?.id || replayedTx?.id || compResult?.log_id || null;
      if (!compLogId && idemKey) {
        try {
          const { data: logRow, error: logErr } = await getSupabase()
            .from('commander_member_comp_log')
            .select('id')
            .eq('venue_id', member.venue_id).eq('member_id', member.id)
            .eq('idempotency_key', idemKey)
            .maybeSingle();
          if (logErr) {
            console.warn('[comps/redeem] comp log lookup for receipt verification failed:', logErr.message || logErr);
          }
          if (logRow?.id) compLogId = logRow.id;
        } catch (err) {
          console.warn('[comps/redeem] comp log lookup threw:', err?.message || err);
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

      if (!isReplayed) {
        try {
          const walletTarget = await loadWalletRegistrationsForPush(getSupabase(), {
            venueId: member.venue_id,
            member: {
              ...member,
              comp_balance: newBalance,
              time_balance_minutes: newTimeBalance,
            },
          });
          if (walletTarget.member) {
            await dispatchWalletPassLiveNotifications({
              registrations: walletTarget.registrations,
              member: walletTarget.member,
              venueId: member.venue_id,
              reason: 'comp_balance_updated',
            });
          }
        } catch (_walletErr) { /* non-blocking wallet pass push */ }
      }

      return res.status(200).json({
        success: true,
        data: {
          comp_log_id: compLogId,
          voucher_code: responseVoucherCode,
          member_id: member.id,
          member_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member',
          amount: parsedAmount,
          redemption_type,
          redemption_label: label,
          location: isReplayed ? null : location || null,
          notes: isReplayed ? null : notes || null,
          reason: original?.reason || (isReplayed ? null : reasonParts.join(' - ')),
          time_minutes_added: printedMinutes,
          new_balance: newBalance,
          new_time_balance: newTimeBalance,
          authorized_by: original?.authorized_by || (isReplayed ? null : authorizerName),
          authorized_pin: original?.authorized_pin ?? (!isReplayed && Boolean(staffRes.overrideUsed)),
          receipt_balance_after: original?.balance_after ?? null,
          replayed: isReplayed,
          created_at: responseCreatedAt,
          verification_token: verification?.token || null,
          verification_url: verification?.url || null,
          verification_qr_data_url: verification?.verification_qr_data_url || null,
        },
        message: `$${parsedAmount.toFixed(2)} Comps Redeemed Successfully`,
      });
    }

    // ═══ PATH B: Legacy Player Self-Service Redemption (player_id) ═══
    if (!venue_id || !player_id || !redemption_type) {
      return res.status(400).json({
        success: false,
        error: 'Venue ID, Player ID, Amount, And Redemption Type Are Required',
      });
    }

    let staffId = null;
    const staffRes = await resolveStaffWithOverride(req);
    if (staffRes.error) {
      return res.status(staffRes.error.status).json({ success: false, error: staffRes.error.message });
    }
    if (staffRes.staff) {
      if (denyUnless(res, staffRes.staff, 'comp.view')) return;
      if (String(staffRes.staff.venue_id) !== String(venue_id)) {
        return res.status(403).json({ success: false, error: 'Not Authorized For This Venue' });
      }
      staffId = staffRes.staff.id;
    } else {
      // H-14: Block unverified self-redemption bypass — require a verified paired venue kiosk credential
      // in addition to the authenticated player's own Bearer JWT!
      const credHeader = DEVICE_CREDENTIAL_HEADER || 'x-device-credential';
      const rawKioskToken = req.headers?.[credHeader] ?? req.headers?.['x-device-credential'] ?? req.body?.device_credential ?? '';
      const kioskToken = Array.isArray(rawKioskToken) ? rawKioskToken[0] : rawKioskToken;
      if (!kioskToken || typeof kioskToken !== 'string' || !kioskToken.trim()) {
        return res.status(403).json({
          success: false,
          code: 'STAFF_OR_KIOSK_REQUIRED',
          error: 'Comp Redemption Requires Authorized Staff Or A Paired Venue Kiosk',
        });
      }
      const kioskCheck = await checkDeviceCredential(kioskToken.trim(), getSupabase);
      if (
        kioskCheck.error
        || !kioskCheck.device
        || kioskCheck.device.kind !== 'kiosk'
        || String(kioskCheck.device.venue_id) !== String(venue_id)
      ) {
        return res.status(403).json({
          success: false,
          code: 'INVALID_KIOSK_CREDENTIAL',
          error: 'Valid Paired Venue Kiosk Credential Required For Self-Service Comp Redemption',
        });
      }
      const user = await getUser(req, res);
      if (!user) {
        return res.status(401).json({ success: false, error: 'Authorization Required' });
      }
      if (String(user.id) !== String(player_id)) {
        return res.status(403).json({ success: false, error: 'Staff Access Required To Redeem Comps For Another Player' });
      }
    }

    // Check club member ban/suspension status + self-exclusions before debiting
    const { data: linkedMember, error: linkedMemberErr } = await getSupabase()
      .from('commander_members')
      .select('id, venue_id, user_id, membership_status, notes')
      .eq('venue_id', venue_id)
      .eq('user_id', player_id)
      .limit(1)
      .maybeSingle();
    if (linkedMemberErr) throw linkedMemberErr;

    const playerEligibility = await checkCompRedemptionEligibility(getSupabase(), {
      venueId: venue_id,
      member: linkedMember || null,
      playerId: player_id,
    });
    if (!playerEligibility.allowed) {
      return res.status(playerEligibility.status).json({
        success: false,
        code: playerEligibility.code,
        error: playerEligibility.error,
        ...(playerEligibility.exclusion_type ? { exclusion_type: playerEligibility.exclusion_type } : {}),
        ...(playerEligibility.expires_at ? { expires_at: playerEligibility.expires_at } : {}),
      });
    }

    // P2-10: Block player self-service comp redemption when an active cashier financial hold exists
    const playerHoldCheck = await checkActiveFinancialHold(getSupabase(), {
      venueId: venue_id,
      memberId: linkedMember?.id || null,
      playerId: player_id,
    });
    if (enforceFinancialHoldGate(res, playerHoldCheck)) return;

    const { data, error } = await getSupabase().rpc('redeem_comps', {
      p_venue_id: venue_id,
      p_player_id: player_id,
      p_amount: parsedAmount,
      p_redemption_type: redemption_type,
      p_description: description || `${redemption_type} Redemption`,
      p_staff_id: staffId,
    });

    if (error) {
      if (error.message && error.message.includes('Insufficient')) {
        return res.status(400).json({ success: false, error: error.message });
      }
      if (error.message && error.message.includes('frozen')) {
        return res.status(403).json({ success: false, error: 'Player Comp Balance Is Frozen' });
      }
      throw error;
    }

    const { data: redemption, error: redemptionErr } = await getSupabase()
      .from('commander_comp_redemptions')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:processed_by (id, display_name)
      `)
      .eq('id', data)
      .maybeSingle();
    if (redemptionErr) console.error('[comps/redeem] redemption lookup failed:', redemptionErr.message || redemptionErr);

    const { data: balance, error: balanceErr } = await getSupabase()
      .from('commander_comp_balances')
      .select('*')
      .eq('venue_id', venue_id)
      .eq('player_id', player_id)
      .maybeSingle();
    if (balanceErr) console.error('[comps/redeem] balance lookup failed:', balanceErr.message || balanceErr);

    try {
      const walletTarget = await loadWalletRegistrationsForPush(getSupabase(), {
        venueId: venue_id,
        member: linkedMember?.id
          ? {
              ...linkedMember,
              ...(balance?.current_balance !== undefined ? { comp_balance: balance.current_balance } : {}),
            }
          : null,
        playerId: player_id,
      });
      if (walletTarget.member) {
        await dispatchWalletPassLiveNotifications({
          registrations: walletTarget.registrations,
          member: walletTarget.member,
          venueId: venue_id,
          reason: 'comp_balance_updated',
        });
      }
    } catch (_walletErr) { /* non-blocking wallet pass push */ }

    return res.status(200).json({
      success: true,
      redemption,
      balance,
      message: `$${parsedAmount.toFixed(2)} Comps Redeemed Successfully`,
    });
  } catch (error) {
    console.warn('Redeem comps error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listRedemptions(req, res) {
  try {
    // Support BOTH PIN-only staff sessions and Bearer player sessions
    const sessionResult = await verifyStaffSession(req);
    let verifiedStaff = sessionResult?.staff || null;
    let user = null;

    if (!verifiedStaff) {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        return res.status(401).json({ success: false, error: 'Authorization Required' });
      }
      const token = authHeader.replace('Bearer ', '');
      const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
      if (authError || !authData?.user) {
        return res.status(401).json({ success: false, error: 'Invalid Token' });
      }
      user = authData.user;
    }

    const {
      venue_id,
      player_id,
      status,
      redemption_type,
      limit = '50',
      offset = '0',
    } = req.query;

    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const parsedOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let query = getSupabase()
      .from('commander_comp_redemptions')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:processed_by (id, display_name)
      `, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);

    if (verifiedStaff) {
      if (denyUnless(res, verifiedStaff, 'comp.view')) return;
      const scopedVenueId = verifiedStaff.venue_id;
      if (venue_id && String(venue_id) !== String(scopedVenueId)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      query = query.eq('venue_id', scopedVenueId);
      if (player_id) query = query.eq('player_id', player_id);
    } else if (venue_id) {
      const { data: staff, error: staffErr } = await getSupabase()
        .from('commander_staff')
        .select('id, role')
        .eq('venue_id', venue_id)
        .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      if (staffErr) throw staffErr;

      if (staff && canDo(staff, 'comp.view')) {
        query = query.eq('venue_id', venue_id);
        if (player_id) query = query.eq('player_id', player_id);
      } else {
        query = query.eq('venue_id', venue_id).eq('player_id', user.id);
      }
    } else {
      query = query.eq('player_id', user.id);
    }

    if (status) query = query.eq('status', status);
    if (redemption_type) query = query.eq('redemption_type', redemption_type);

    const { data, error, count } = await query;
    if (error) throw error;

    return res.status(200).json({
      success: true,
      redemptions: data || [],
      total: count ?? 0,
      limit: parsedLimit,
      offset: parsedOffset,
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('List redemptions error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
