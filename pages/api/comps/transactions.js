// @ts-check
/**
 * Comp Transactions API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET  /api/commander/comps/transactions - List transactions (PIN staff or Bearer player)
 * POST /api/commander/comps/transactions - Issue manual comp or adjustment
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canDo, denyUnless } from '../../../src/lib/commander/promotionRoles';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { refuseCompSelfDealing } from '../../../src/lib/commander/promotionCompliance';
import { isLawfullyErasedMember } from '../../../src/lib/commander/erasedMember';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 2026-12-10 (lane CMD-C): the same ceiling CMD-B put on one comp award in
// comps/balances. This route is a second door to the same balance and had none.
export const MAX_MANUAL_COMP_AMOUNT = 100000;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/transactions');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staffAuth = await guardWriteStaff(req, res);
    if (!staffAuth) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      return listTransactions(req, res);
    }

    if (req.method === 'POST') {
      return createTransaction(req, res, staffAuth);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listTransactions(req, res) {
  try {
    // Support BOTH PIN-only staff sessions and Bearer player tokens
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
      transaction_type,
      limit = '50',
      offset = '0',
    } = req.query;

    const parsedLimit = Math.min(Math.max(parseInt(String(limit), 10) || 50, 1), 200);
    const parsedOffset = Math.max(parseInt(String(offset), 10) || 0, 0);

    let query = getSupabase()
      .from('commander_comp_transactions')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:approved_by (id, display_name),
        commander_comp_rates:rate_id (id, name, rate_type)
      `, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(parsedOffset, parsedOffset + parsedLimit - 1);

    if (verifiedStaff) {
      if (denyUnless(res, verifiedStaff, 'comp.view')) return;
      if (venue_id && String(venue_id) !== String(verifiedStaff.venue_id)) {
        return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }
      query = query.eq('venue_id', verifiedStaff.venue_id);
      if (player_id) query = query.eq('player_id', player_id);
    } else if (venue_id && user) {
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
    } else if (user) {
      query = query.eq('player_id', user.id);
    }

    if (transaction_type) {
      query = query.eq('transaction_type', transaction_type);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    const formattedTransactions = (data || []).map((/** @type {any} */ t) => ({
      ...t,
      type: t.transaction_type === 'earn' || t.transaction_type === 'bonus' ? 'earn' : 'redeem',
      amount: parseFloat(t.amount || 0),
    }));

    return res.status(200).json({
      success: true,
      data: {
        transactions: formattedTransactions,
        total: count ?? 0,
        limit: parsedLimit,
        offset: parsedOffset,
      },
    });
  } catch (error) {
    console.warn('List transactions error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
  }
}

async function createTransaction(req, res, terminalStaff) {
  try {
    const {
      venue_id,
      player_id: rawBodyPlayerId,
      member_id: rawBodyMemberId,
      amount,
      description,
    } = req.body || {};
    const player_id = rawBodyPlayerId || rawBodyMemberId;

    if (!venue_id || !player_id || amount === undefined) {
      return res.status(400).json({ success: false, error: 'Venue ID, Player ID, And Amount Are Required' });
    }

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount === 0) {
      return res.status(400).json({ success: false, error: 'Valid Non-Zero Amount Required' });
    }
    if (Math.abs(parsedAmount) > MAX_MANUAL_COMP_AMOUNT) {
      return res.status(400).json({
        success: false,
        code: 'AMOUNT_OUT_OF_RANGE',
        error: `One Comp May Not Exceed $${MAX_MANUAL_COMP_AMOUNT.toLocaleString()}`,
      });
    }

    /** @type {any} */
    let staff = terminalStaff && terminalStaff !== true ? terminalStaff : null;
    const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
    if (rawOverride) {
      const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
      const overrideResult = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
      if (!overrideResult?.staff) {
        return res.status(403).json({ success: false, error: 'Invalid Or Expired Manager Override Session' });
      }
      if (staff && String(overrideResult.staff.venue_id) !== String(staff.venue_id)) {
        return res.status(403).json({ success: false, error: 'Override Staff Is Not Authorized For This Venue' });
      }
      staff = overrideResult.staff;
    }

    if (!staff) {
      return res.status(403).json({ success: false, error: 'Staff Access Required To Issue Comps' });
    }
    if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) {
      return;
    }

    // Enforce the comp.issue rule (promotionRoles.js) on ALL manual comp issuances and adjustments
    if (!staff.role || !canDo(staff, 'comp.issue')) {
      return res.status(403).json({
        success: false,
        error: 'Comp Issuance Requires Owner, Manager, Or Dual Rate Role',
      });
    }

    // Resolve target member record (if any) at this venue for H-12 RG / tombstone / C-06 self-dealing guards
    const rawMemberId = req.body?.member_id ? String(req.body.member_id).trim() : '';
    const cleanPlayerId = String(player_id).trim();
    let targetMember = null;
    if (rawMemberId && UUID_RE.test(rawMemberId)) {
      const { data: mById, error: mByIdErr } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, notes')
        .eq('venue_id', venue_id)
        .eq('id', rawMemberId)
        .maybeSingle();
      if (mByIdErr) throw mByIdErr;
      targetMember = mById || null;
    }
    if (!targetMember && UUID_RE.test(cleanPlayerId)) {
      const { data: mRows, error: mErr } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, notes')
        .eq('venue_id', venue_id)
        .or(`id.eq.${cleanPlayerId},user_id.eq.${cleanPlayerId}`)
        .limit(2);
      if (mErr && String(mErr.code || '') !== '42703') throw mErr;
      if (Array.isArray(mRows) && mRows.length > 0) targetMember = mRows[0];
    }

    if (targetMember) {
      if (isLawfullyErasedMember(targetMember)) {
        return res.status(403).json({
          success: false,
          code: 'MEMBER_ERASED',
          error: 'Cannot Issue Comps To A Lawfully Erased Member Record',
        });
      }
      const memberVerdict = evaluateMemberExclusionRecord({ member: targetMember });
      if (memberVerdict.excluded) {
        return res.status(403).json({
          success: false,
          code: 'SELF_EXCLUDED',
          error: 'Cannot Issue Comps To Self-Excluded, Banned, Or Suspended Patron',
        });
      }
    }

    const rgVerdict = await checkPlayerSelfExclusion(getSupabase(), {
      venueId: venue_id,
      playerId: targetMember?.user_id || cleanPlayerId,
      memberId: targetMember?.id || (UUID_RE.test(rawMemberId) ? rawMemberId : null),
    });
    if (!rgVerdict || rgVerdict.unavailable) {
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }
    if (rgVerdict.excluded) {
      return res.status(403).json({
        success: false,
        code: 'SELF_EXCLUDED',
        error: 'Active Self-Exclusion Or Ban On File - Cannot Issue Comps',
      });
    }

    if (await refuseCompSelfDealing(getSupabase(), req, res, /** @type {any} */ ({
      venueId: venue_id,
      actorStaff: staff,
      terminalStaff: terminalStaff && terminalStaff !== true ? terminalStaff : null,
      targetMember,
      targetPlayerId: cleanPlayerId,
    }))) {
      return;
    }
    const { data, error } = await getSupabase().rpc('issue_manual_comp', {
      p_venue_id: venue_id,
      p_player_id: player_id,
      p_amount: parsedAmount,
      p_description: description || (parsedAmount >= 0 ? 'Manual Comp Issued' : 'Manual Adjustment'),
      p_staff_id: staff.id,
    });

    if (error) throw error;

    const { data: transaction, error: transactionErr } = await getSupabase()
      .from('commander_comp_transactions')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url),
        commander_staff:approved_by (id, display_name)
      `)
      .eq('id', data)
      .maybeSingle();
    if (transactionErr) console.error('[comps/transactions] transaction lookup failed:', transactionErr.message || transactionErr);

    const { data: balance, error: balanceErr } = await getSupabase()
      .from('commander_comp_balances')
      .select('*')
      .eq('venue_id', venue_id)
      .eq('player_id', player_id)
      .maybeSingle();
    if (balanceErr) console.error('[comps/transactions] balance lookup failed:', balanceErr.message || balanceErr);

    return res.status(201).json({
      success: true,
      transaction,
      balance,
      message: parsedAmount >= 0
        ? `$${parsedAmount.toFixed(2)} Comp Issued Successfully`
        : `$${Math.abs(parsedAmount).toFixed(2)} Adjustment Applied`,
    });
  } catch (/** @type {any} */ error) {
    try { reportApiError(error, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create transaction error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
