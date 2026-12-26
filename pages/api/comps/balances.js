/**
 * Comp Balances API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET   /api/commander/comps/balances - List balances or venue comp log + server-aggregated KPIs
 * POST  /api/commander/comps/balances - Award comp (supports manager PIN override)
 * PATCH /api/commander/comps/balances - Void/revoke comp (supports manager PIN override)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  addDaysToKey,
  businessDateKey,
  businessDayRange,
  isDateKey,
  zonedDayStart,
} from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { membershipAfterCompVoid, membershipCompDays, membershipCompNotes } from '../../../src/lib/commander/compRules';
import { reversibleRedemptionTimeMinutes } from '../../../src/lib/commander/compRedemptionReceipt';
import { canDo, denyUnless } from '../../../src/lib/commander/promotionRoles';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import {
  checkPlayerSelfExclusion,
  evaluateMemberExclusionRecord,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';
import { refuseCompSelfDealing } from '../../../src/lib/commander/promotionCompliance';
import { refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { recordFinancialRollbackFailure } from '../../../src/lib/commander/rollbackAudit';

const TOMBSTONE_NOTE_RE = /\[LAWFUL-ERASURE-TOMBSTONE:/i;

export function sanitizePostgrestFilterToken(raw) {
  return String(raw || '')
    .replace(/[,().%*\\"'`[\]{}:;|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

async function resolveCompAwardLog(supabase, compResult, { idempotencyKey, member }) {
  const direct = compResult?.transaction || compResult?.log;
  if (direct?.id) return direct;
  const logId = compResult?.log_id || compResult?.id;
  if (!logId && !idempotencyKey) return null;
  try {
    let query = supabase.from('commander_member_comp_log')
      .select('id, reason, notes, authorized_by, authorized_pin, created_at, amount, balance_after')
      .eq('venue_id', member.venue_id).eq('member_id', member.id);
    query = logId ? query.eq('id', logId) : query.eq('idempotency_key', idempotencyKey);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    return data || null;
  } catch (err) {
    console.warn('[comps/balances] comp receipt lookup failed:', err?.message || err);
    return null;
  }
}

function compAwardReceiptMetadata(log, replayed, authorizer, verifiedByPin) {
  return {
    reason: log?.reason || null,
    receipt_notes: log?.notes || null,
    created_at: log?.created_at || null,
    authorized_by: log?.authorized_by || (replayed ? null : authorizer),
    authorized_pin: log?.authorized_pin ?? (!replayed && verifiedByPin),
  };
}

function buildCompReceiptVerification(logId, venueId, amount) {
  if (!logId) return {};
  const signed = createSignedReceiptVerification({
    k: 'comp',
    id: logId,
    v: venueId,
    amount: Math.max(0, Number(amount) || 0),
  });
  if (!signed) return { comp_log_id: logId };
  return {
    comp_log_id: logId,
    verification_token: signed.token,
    verification_url: signed.url,
    verification_qr_data_url: signed.verification_qr_data_url,
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('comps/balances');
    _supabase = createClient(url, key);
  }
  return _supabase;
}


// 2026-12-10 route audit (CMD-B). One award had no ceiling at all: a single
// request could credit any number of comp dollars, prepaid minutes or
// membership days. These are sanity ceilings, not room policy, and reuse the
// largest values other routes already accept for the same things: 100,000 is
// the most a time-billing payment or a jackpot drop may be, 100,000 minutes is
// the most PUT /api/members/[id] adds to a time balance in one step, and ten
// years of membership days is beyond any plan a room sells.
const MAX_COMP_AWARD_AMOUNT = 100000;
const MAX_COMP_AWARD_MINUTES = 100000;
const MAX_COMP_AWARD_DAYS = 3660;

/**
 * Resolve the effective authorizing staff member for a comp write.
 * If a floor/cashier terminal submits a manager PIN override (signed session from
 * /api/commander/staff/verify-pin) via `x-staff-override` header or `override_staff_session`
 * body field, verify its HMAC signature and same-venue scope via verifyStaffSession.
 */
async function resolveCompAuthorizer(req, terminalStaff) {
  const rawOverride = req.headers['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }

  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff || !verified.receiptAuthorization) {
    return {
      error: {
        status: 403,
        message: 'Invalid Or Expired Manager Override Session',
      },
    };
  }

  // Override staff must belong to the same venue as the terminal session
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return {
      error: {
        status: 403,
        message: 'Override Staff Is Not Authorized For This Venue',
      },
    };
  }

  return { staff: verified.staff, overrideUsed: verified.receiptAuthorization === 'pin_override' };
}

/**
 * Every comp log row of a room, for the dashboard totals (2026-12-11).
 * All-Time Awarded and Total Redeemed came from ONE read capped at 5000
 * rows (and PostgREST caps a single read at its own max rows, commonly
 * 1000), so a busy room's totals stopped growing. The rows are now read
 * 1000 at a time until a short page, newest first so that if the bound of
 * COMP_LOG_MAX_PAGES is ever reached the rows left out are the oldest and
 * Today and This Week stay right; `truncated` says so. A row written while
 * the pages are read can shift a later page by one; ids are de-duplicated
 * so nothing is counted twice. No aggregate function for this table exists
 * in the repository.
 */
const COMP_LOG_PAGE_SIZE = 1000;
const COMP_LOG_MAX_PAGES = 200;

function isMissingCompTotalsRpcError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === '42883' || code === 'PGRST202') return true;
  return /could not find the function|function .* does not exist/i.test(String(err.message || ''));
}

function parseCompTotalsRpc(data) {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return null;
  const hasField = ['all_time_awarded', 'all_time_redeemed', 'all_time_expired', 'tx_count', 'active_balance_sum']
    .some((k) => row[k] !== undefined && row[k] !== null);
  if (!hasField) return null;
  return {
    all_time_awarded: Number(row.all_time_awarded) || 0,
    all_time_redeemed: Number(row.all_time_redeemed) || 0,
    all_time_expired: Number(row.all_time_expired) || 0,
    tx_count: Number(row.tx_count) || 0,
    active_balance_sum: Number(row.active_balance_sum) || 0,
  };
}

async function readEveryCompLogRow(venueId) {
  const rows = [];
  const seen = new Set();
  for (let page = 0; page < COMP_LOG_MAX_PAGES; page += 1) {
    const from = page * COMP_LOG_PAGE_SIZE;
    const { data, error } = await getSupabase()
      .from('commander_member_comp_log')
      .select('id, amount, type, notes, created_at')
      .eq('venue_id', venueId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + COMP_LOG_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const list = Array.isArray(data) ? data : [];
    for (const r of list) {
      const key = r.id === undefined || r.id === null ? null : String(r.id);
      if (key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      rows.push(r);
    }
    if (list.length < COMP_LOG_PAGE_SIZE) return { data: rows, error: null, truncated: false };
  }
  return { data: rows, error: null, truncated: true };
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
      return getBalances(req, res);
    }
    if (req.method === 'POST') {
      return awardComp(req, res, staffAuth);
    }
    if (req.method === 'PATCH') {
      return voidComp(req, res, staffAuth);
    }

    res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function awardComp(req, res, terminalStaff) {
  try {
    const resolved = await resolveCompAuthorizer(req, terminalStaff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const staffRecord = resolved.staff;

    // Role check: strictly fail-closed via promotionRoles (owner, manager, dualrate)
    if (denyUnless(res, staffRecord, 'comp.issue')) return;

    const {
      member_id,
      amount,
      reason,
      type,
      comp_category,
      notes,
      membership_days,
      time_minutes,
    } = req.body || {};

    if (!member_id) {
      return res.status(400).json({ success: false, error: 'Member ID Required' });
    }

    const rawHeaderIdem = req.headers?.['x-idempotency-key'] ?? req.headers?.['idempotency-key'];
    const headerIdem = Array.isArray(rawHeaderIdem) ? rawHeaderIdem[0] : rawHeaderIdem;
    const rawIdem = (typeof headerIdem === 'string' && headerIdem.trim())
      ? headerIdem.trim()
      : (typeof req.body?.idempotency_key === 'string' ? req.body.idempotency_key.trim() : '');
    const idempotencyKey = rawIdem ? rawIdem.slice(0, 200) : null;

    const parsedMembershipDays = parseInt(membership_days, 10) || 0;
    const parsedTimeMinutes = parseInt(time_minutes, 10) || 0;
    const isFreeTimeComp = comp_category === 'free_time';
    const isMembershipComp = comp_category === 'free_membership' || parsedMembershipDays > 0;

    // Validate required value by comp category (free_time uses time_minutes even when rate/amount is $0)
    if (!isMembershipComp && !isFreeTimeComp && !amount) {
      return res.status(400).json({ success: false, error: 'Amount Or Membership Days Required' });
    }
    if (isFreeTimeComp && parsedTimeMinutes <= 0) {
      return res.status(400).json({ success: false, error: 'Time Minutes Required For Free Time Comps' });
    }
    const amountNumber = Number(amount);
    if ((amount !== undefined && amount !== null && amount !== '' && Number.isFinite(amountNumber) && Math.abs(amountNumber) > MAX_COMP_AWARD_AMOUNT)
      || parsedTimeMinutes > MAX_COMP_AWARD_MINUTES
      || parsedMembershipDays > MAX_COMP_AWARD_DAYS) {
      return res.status(400).json({
        success: false,
        error: `One Comp Award May Not Exceed $${MAX_COMP_AWARD_AMOUNT.toLocaleString()}, ${MAX_COMP_AWARD_MINUTES.toLocaleString()} Minutes Or ${MAX_COMP_AWARD_DAYS.toLocaleString()} Membership Days`,
      });
    }

    // Look up member in commander_members first, then fallback to commander_staff match
    const MEMBER_COMP_COLS = 'id, venue_id, user_id, first_name, last_name, notes, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, membership_status, membership_expires, membership_tier, time_balance_minutes';
    let member = null;
    const { data: directMember, error: directMemberErr } = await getSupabase()
      .from('commander_members')
      .select(MEMBER_COMP_COLS)
      .eq('id', member_id)
      .maybeSingle();
    if (directMemberErr) throw directMemberErr;

    if (directMember) {
      member = directMember;
    } else {
      const { data: staffMember, error: staffMemberErr } = await getSupabase()
        .from('commander_staff')
        .select('id, venue_id, display_name, user_id, role')
        .eq('id', member_id)
        .eq('venue_id', staffRecord.venue_id)
        .maybeSingle();
      if (staffMemberErr) throw staffMemberErr;

      if (staffMember) {
        const sanitizedDisplay = sanitizePostgrestFilterToken(staffMember.display_name || '');
        const nameParts = sanitizedDisplay.split(/\s+/).filter(Boolean);
        const sfFirst = sanitizePostgrestFilterToken(nameParts[0] || '');
        const sfLast = sanitizePostgrestFilterToken(nameParts.length > 1 ? nameParts.slice(1).join(' ') : '');
        if (sfFirst) {
          let matchQuery = getSupabase()
            .from('commander_members')
            .select(MEMBER_COMP_COLS)
            .eq('venue_id', staffRecord.venue_id)
            .ilike('first_name', sfFirst);
          if (sfLast) matchQuery = matchQuery.ilike('last_name', sfLast);
          const { data: existingMember, error: existingMemberErr } = await matchQuery.maybeSingle();
          if (existingMemberErr) throw existingMemberErr;
          if (existingMember) {
            member = existingMember;
          } else {
            const orTargetLast = sfLast || sfFirst;
            const { data: broaderMatch, error: broaderMatchErr } = await getSupabase()
              .from('commander_members')
              .select(MEMBER_COMP_COLS)
              .eq('venue_id', staffRecord.venue_id)
              .or(`first_name.ilike.%${sfFirst}%,last_name.ilike.%${orTargetLast}%`)
              .limit(5);
            if (broaderMatchErr) throw broaderMatchErr;

            const realMatch = (broaderMatch || []).find(m => {
              const fMatch = (m.first_name || '').toLowerCase().includes(sfFirst.toLowerCase())
                || sfFirst.toLowerCase().includes((m.first_name || '').toLowerCase());
              const lMatch = sfLast
                ? ((m.last_name || '').toLowerCase().includes(sfLast.toLowerCase())
                  || sfLast.toLowerCase().includes((m.last_name || '').toLowerCase()))
                : true;
              return fMatch && lMatch;
            });

            if (realMatch) member = realMatch;
          }
        }

        if (!member) {
          return res.status(404).json({
            success: false,
            error: `No Member Record Found For Staff "${staffMember.display_name}". Register Them As A Member First.`,
          });
        }
      }
    }

    if (!member) return res.status(404).json({ success: false, error: 'Member Not Found' });

    // Verify staff is at the same venue as the member BEFORE revealing member eligibility details
    if (denyCrossVenue(res, staffRecord, member, 'Member')) {
      return;
    }

    // H-12: Block tombstoned, banned, suspended, and self-excluded members across ALL comp categories (including free_membership)
    const memberNotesStr = String(member.notes || '');
    const isTombstoned = TOMBSTONE_NOTE_RE.test(memberNotesStr)
      || (String(member.first_name || '').trim().toUpperCase() === 'REDACTED'
        && String(member.last_name || '').trim().toUpperCase() === 'ERASURE');
    if (isTombstoned) {
      return res.status(403).json({
        success: false,
        code: 'MEMBER_ERASED',
        error: 'Cannot Issue Comps To A Lawfully Erased Member Record',
      });
    }

    const mStatus = String(member.membership_status || 'active').toLowerCase();
    if (mStatus === 'banned') {
      return res.status(403).json({ success: false, code: 'MEMBER_BANNED', error: 'Member Is Banned - Cannot Issue Comps' });
    }
    if (mStatus === 'suspended') {
      return res.status(403).json({ success: false, code: 'MEMBER_SUSPENDED', error: 'Membership Is Suspended - Cannot Issue Comps' });
    }
    if (mStatus === 'self_excluded' || mStatus === 'excluded') {
      return res.status(403).json({ success: false, code: 'SELF_EXCLUDED', error: 'Active Self-Exclusion On File - Cannot Issue Comps' });
    }
    if (!isMembershipComp && mStatus === 'expired') {
      const expDate = member.membership_expires ? new Date(member.membership_expires).toLocaleDateString() : 'Unknown';
      return res.status(403).json({ success: false, error: `Membership Expired (${expDate}) - Renew Before Issuing Comps` });
    }

    const noteExclusion = evaluateMemberExclusionRecord({ member });
    if (noteExclusion.excluded) {
      return res.status(403).json({
        success: false,
        code: 'SELF_EXCLUDED',
        error: 'Active Self-Exclusion On File - Cannot Issue Comps',
      });
    }

    const rgVerdict = await checkPlayerSelfExclusion(getSupabase(), {
      venueId: member.venue_id,
      memberId: member.id,
      playerId: member.user_id || null,
    });
    if (rgVerdict.unavailable) {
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
        error: 'Active Self-Exclusion On File - Cannot Issue Comps',
      });
    }

    // C-06: Block comp self-dealing without a distinct second manager PIN co-sign
    const selfDealApproval = {};
    if (await refuseCompSelfDealing(getSupabase(), req, res, {
      venueId: member.venue_id,
      actorStaff: staffRecord,
      terminalStaff,
      targetMember: member,
      approvalOut: selfDealApproval,
    })) {
      return;
    }

    const authorizerDisplayName = staffRecord.display_name || staffRecord.name || null;

    // ═══ MEMBERSHIP COMP: Deterministic idempotency + atomic compensation if membership_expires update fails (H-15) ═══
    if (parsedMembershipDays > 0) {
      const compCost = Math.max(0, parseFloat(amount) || 0);
      const minuteBucket = Math.floor(Date.now() / 60000);
      const effectiveMembershipIdemKey = idempotencyKey || `free_membership:${ crypto
        .createHash('sha256')
        .update(`${member.venue_id}:${member.id}:${parsedMembershipDays}:${compCost}:${String(reason || '').trim()}:${minuteBucket}`)
        .digest('hex')
        .slice(0, 32) }`;

      const { data: compResult, error: compErr } = await getSupabase()
        .rpc('commander_txn_award_comp', {
          p_member_id: member.id,
          p_venue_id: member.venue_id,
          p_log_amount: compCost,
          p_comp_delta: 0,
          p_time_delta: 0,
          p_earned_delta: compCost > 0 ? compCost : 0,
          p_redeemed_delta: 0,
          p_type: type || 'award',
          p_reason: reason || `Free Membership - ${parsedMembershipDays} Days`,
          p_authorized_by: authorizerDisplayName,
          p_authorized_pin: Boolean(resolved.overrideUsed || selfDealApproval.dual_custody_verified),
          p_processed_by: staffRecord.id,
          p_comp_category: 'free_membership',
          p_notes: membershipCompNotes(parsedMembershipDays, notes),
          p_idempotency_key: effectiveMembershipIdemKey,
        });

      if (compErr) {
        if (compErr.code === 'P0001') {
          return res.status(400).json({ success: false, error: compErr.message || 'Comp Rejected' });
        }
        throw compErr;
      }

      const isReplayed = compResult?.replayed === true;
      let finalExpiryIso = member.membership_expires || null;

      if (!isReplayed) {
        const now = new Date();
        const currentExpiry = member.membership_expires ? new Date(member.membership_expires) : null;
        const startDate = (currentExpiry && currentExpiry > now) ? currentExpiry : now;
        const newExpiry = new Date(startDate);
        newExpiry.setDate(newExpiry.getDate() + parsedMembershipDays);
        finalExpiryIso = newExpiry.toISOString();

        const { error: updateErr } = await getSupabase()
          .from('commander_members')
          .update({ membership_status: 'active', membership_expires: finalExpiryIso })
          .eq('id', member.id)
          .eq('venue_id', member.venue_id);

        if (updateErr) {
          // H-15: Compensate the already-committed comp log row so comp log and membership_expires never diverge
          const createdLogId = compResult?.transaction?.id || compResult?.log?.id || compResult?.log_id || compResult?.id || null;
          const rollbackRef = createdLogId || effectiveMembershipIdemKey;
          const { error: rollbackErr } = await getSupabase().rpc('commander_txn_award_comp', {
            p_member_id: member.id,
            p_venue_id: member.venue_id,
            p_log_amount: -compCost,
            p_comp_delta: 0,
            p_time_delta: 0,
            p_earned_delta: compCost > 0 ? -compCost : 0,
            p_redeemed_delta: 0,
            p_type: 'void',
            p_reason: 'ROLLBACK: Failed Free Membership Activation',
            p_authorized_by: authorizerDisplayName,
            p_authorized_pin: Boolean(resolved.overrideUsed),
            p_processed_by: staffRecord.id,
            p_comp_category: 'free_membership',
            p_notes: `VOID-REF:${rollbackRef} | Automatic Rollback On Membership Update Error`,
            p_idempotency_key: `rollback:${rollbackRef}`,
          });
          if (rollbackErr) {
            await recordFinancialRollbackFailure(getSupabase(), {
              route: 'comps/balances',
              action: 'free_membership_comp_rollback_failed',
              venueId: member.venue_id,
              staffId: staffRecord.id,
              actorName: authorizerDisplayName,
              memberId: member.id,
              amount: compCost,
              idempotencyKey: effectiveMembershipIdemKey,
              error: rollbackErr,
            });
          }
          throw updateErr;
        }
      }

      const log = await resolveCompAwardLog(getSupabase(), compResult, { idempotencyKey: effectiveMembershipIdemKey, member });
      const receiptVerify = buildCompReceiptVerification(log?.id, member.venue_id, log?.amount ?? compCost);

      return res.json({
        success: true,
        data: {
          member_id: member.id,
          amount: compCost,
          membership_days: parsedMembershipDays,
          membership_expires: finalExpiryIso,
          new_balance: compResult?.member?.comp_balance ?? (member.comp_balance || 0),
          ...compAwardReceiptMetadata(log, compResult?.replayed === true, authorizerDisplayName, Boolean(resolved.overrideUsed)),
          replayed: isReplayed,
          receipt_balance_after: log?.balance_after ?? null,
          ...receiptVerify,
        },
      });
    }

    // ═══ FREE TIME COMP: Add time_balance_minutes ONLY (never double-credit comp_balance!) ═══
    if (isFreeTimeComp) {
      let dollarValue = (amount !== null && amount !== undefined && amount !== '') ? Number(amount) : NaN;
      if (!Number.isFinite(dollarValue) || dollarValue < 0) {
        const { data: venueSettings, error: venueSettingsErr } = await getSupabase()
          .from('commander_venue_settings')
          .select('time_billing_rate')
          .eq('venue_id', member.venue_id)
          .maybeSingle();
        if (venueSettingsErr) console.error('[comps/balances] venueSettings lookup failed:', venueSettingsErr.message || venueSettingsErr);
        const hourlyRate = Number(venueSettings?.time_billing_rate) || 0;
        dollarValue = Math.round(((parsedTimeMinutes / 60) * hourlyRate) * 100) / 100;
      }

      const hrs = Math.floor(parsedTimeMinutes / 60);
      const mins = parsedTimeMinutes % 60;
      const timeLabel = hrs > 0 ? `${hrs}h${mins > 0 ? ` ${mins}m` : ''}` : `${mins}m`;

      const { data: compResult, error: updateErr } = await getSupabase()
        .rpc('commander_txn_award_comp', {
          p_member_id: member.id,
          p_venue_id: member.venue_id,
          p_log_amount: dollarValue,
          p_comp_delta: 0,
          p_time_delta: parsedTimeMinutes,
          p_earned_delta: dollarValue > 0 ? dollarValue : 0,
          p_redeemed_delta: 0,
          p_type: type || 'award',
          p_reason: reason || `Free Time - ${timeLabel}`,
          p_authorized_by: authorizerDisplayName,
          p_authorized_pin: Boolean(resolved.overrideUsed),
          p_processed_by: staffRecord.id,
          p_comp_category: 'free_time',
          p_notes: `${parsedTimeMinutes} minutes${notes ? ' - ' + notes : ''}`,
          p_idempotency_key: idempotencyKey,
        });

      if (updateErr) throw updateErr;

      const log = await resolveCompAwardLog(getSupabase(), compResult, { idempotencyKey, member });
      const receiptVerify = buildCompReceiptVerification(log?.id, member.venue_id, log?.amount ?? dollarValue);

      return res.json({
        success: true,
        data: {
          member_id: member.id,
          amount: dollarValue,
          time_minutes: parsedTimeMinutes,
          new_balance: compResult?.member?.comp_balance ?? (member.comp_balance || 0),
          new_time_balance: compResult?.member?.time_balance_minutes ?? ((member.time_balance_minutes || 0) + parsedTimeMinutes),
          ...compAwardReceiptMetadata(log, compResult?.replayed === true, authorizerDisplayName, Boolean(resolved.overrideUsed)),
          replayed: compResult?.replayed === true,
          receipt_balance_after: log?.balance_after ?? null,
          ...receiptVerify,
        },
      });
    }

    // ═══ DOLLAR COMP: Update comp_balance ═══
    const parsedAmount = parseFloat(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Amount Must Be A Positive Number' });
    }

    const { data: compResult, error: updateErr } = await getSupabase()
      .rpc('commander_txn_award_comp', {
        p_member_id: member.id,
        p_venue_id: member.venue_id,
        p_log_amount: parsedAmount,
        p_comp_delta: parsedAmount,
        p_time_delta: 0,
        p_earned_delta: parsedAmount,
        p_redeemed_delta: 0,
        p_type: type || 'award',
        p_reason: reason || 'Manual Comp Award',
        p_authorized_by: authorizerDisplayName,
        p_authorized_pin: Boolean(resolved.overrideUsed),
        p_processed_by: staffRecord.id,
        p_comp_category: comp_category || 'cash_bonus',
        p_notes: notes || null,
        p_idempotency_key: idempotencyKey,
      });

    if (updateErr) {
      if (updateErr.code === 'P0001') {
        return res.status(400).json({ success: false, error: updateErr.message || 'Comp Rejected' });
      }
      throw updateErr;
    }

    const log = await resolveCompAwardLog(getSupabase(), compResult, { idempotencyKey, member });
    const receiptVerify = buildCompReceiptVerification(log?.id, member.venue_id, log?.amount ?? parsedAmount);

    return res.json({
      success: true,
      data: {
        member_id: member.id,
        amount: parsedAmount,
        new_balance: compResult?.member?.comp_balance ?? null,
        ...compAwardReceiptMetadata(log, compResult?.replayed === true, authorizerDisplayName, Boolean(resolved.overrideUsed)),
        replayed: compResult?.replayed === true,
        receipt_balance_after: log?.balance_after ?? null,
        ...receiptVerify,
      },
    });
  } catch (error) {
    console.warn('Award comp error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getBalances(req, res) {
  try {
    const {
      venue_id,
      history,
      member_id,
      comp_category,
      type,
      date_from,
      date_to,
      search,
      limit: rawLimit = '50',
      offset: rawOffset = '0',
    } = req.query;

    // ── Venue Comp History + Server-Aggregated KPIs + Top Earners ──
    if (history && venue_id) {
      const historySession = await verifyStaffSession(req);
      if (!historySession.staff) {
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' },
        });
      }
      if (denyCrossVenue(res, historySession.staff, { venue_id }, 'Venue')) {
        return;
      }
      if (denyUnless(res, historySession.staff, 'comp.view')) {
        return;
      }

      const limit = Math.min(Math.max(parseInt(rawLimit, 10) || 50, 1), 500);
      const offset = Math.max(parseInt(rawOffset, 10) || 0, 0);
      const searchTerm = search && String(search).trim() ? String(search).trim().toLowerCase() : '';
      const { timeZone: venueTz, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);

      // 1. Filtered log query
      let logQuery = getSupabase()
        .from('commander_member_comp_log')
        .select('*', { count: 'exact' })
        .eq('venue_id', venue_id)
        .order('created_at', { ascending: false });

      if (member_id) logQuery = logQuery.eq('member_id', member_id);
      if (comp_category && comp_category !== 'all') logQuery = logQuery.eq('comp_category', comp_category);
      if (type && type !== 'all') logQuery = logQuery.eq('type', type);

      if (date_from) {
        const rawFrom = String(date_from).trim();
        if (isDateKey(rawFrom)) {
          const range = businessDayRange(rawFrom, venueTz, rolloverHour);
          if (range?.start) logQuery = logQuery.gte('created_at', range.start);
        } else {
          const parsedFrom = new Date(rawFrom);
          if (Number.isNaN(parsedFrom.getTime())) {
            return res.status(400).json({ success: false, error: 'Invalid Start Date' });
          }
          logQuery = logQuery.gte('created_at', parsedFrom.toISOString());
        }
      }

      if (date_to) {
        const rawTo = String(date_to).trim();
        if (isDateKey(rawTo)) {
          const range = businessDayRange(rawTo, venueTz, rolloverHour);
          if (range?.end) logQuery = logQuery.lt('created_at', range.end);
        } else {
          const parsedTo = new Date(rawTo);
          if (Number.isNaN(parsedTo.getTime())) {
            return res.status(400).json({ success: false, error: 'Invalid End Date' });
          }
          logQuery = logQuery.lte('created_at', parsedTo.toISOString());
        }
      }

      // If text search is active, fetch a wider window BEFORE slicing so pagination and total are accurate
      if (searchTerm) {
        logQuery = logQuery.limit(1000);
      } else {
        logQuery = logQuery.range(offset, offset + limit - 1);
      }

      // 2. Server-side KPI aggregation: prefer SQL SUM RPC (fn_commander_comp_totals),
      // falling back seamlessly to paged aggregation if the RPC is not yet installed (42883 / PGRST202).
      const now = new Date();
      const todayKey = businessDateKey(now, venueTz, rolloverHour);
      const todayRange = businessDayRange(todayKey, venueTz, rolloverHour);
      const todayStart = todayRange?.start
        ? new Date(todayRange.start)
        : (zonedDayStart(todayKey, venueTz) || new Date(now.getFullYear(), now.getMonth(), now.getDate()));
      const weekKey = addDaysToKey(todayKey, -7);
      const weekRange = businessDayRange(weekKey, venueTz, rolloverHour);
      const weekStart = weekRange?.start
        ? new Date(weekRange.start)
        : (zonedDayStart(weekKey, venueTz) || new Date(todayStart.getTime() - 7 * 24 * 60 * 60 * 1000));
      const venueIdParam = Number.isFinite(Number(venue_id)) ? Number(venue_id) : venue_id;

      const [pageResult, totalsRpcResult, topEarnersResult] = await Promise.all([
        logQuery,
        typeof getSupabase().rpc === 'function'
          ? getSupabase().rpc('fn_commander_comp_totals', { p_venue_id: venueIdParam })
          : Promise.resolve({ data: null, error: { code: '42883', message: 'rpc unavailable' } }),
        getSupabase()
          .from('commander_members')
          .select('id, first_name, last_name, member_number, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, membership_tier')
          .eq('venue_id', venue_id)
          .gt('comp_balance', 0)
          .order('comp_balance', { ascending: false })
          .limit(10),
      ]);

      if (pageResult.error) {
        console.warn('Comp history query error:', pageResult.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Comp History' });
      }
      if (topEarnersResult.error) {
        console.warn('Comp top earners query error:', topEarnersResult.error);
        return res.status(500).json({ success: false, error: 'Failed To Load Top Comp Earners' });
      }

      const logs = Array.isArray(pageResult.data) ? pageResult.data : [];
      const rpcTotals = !totalsRpcResult?.error ? parseCompTotalsRpc(totalsRpcResult?.data) : null;

      if (totalsRpcResult?.error && !isMissingCompTotalsRpcError(totalsRpcResult.error)) {
        console.warn('[comps/balances] fn_commander_comp_totals fallback:', totalsRpcResult.error.message || totalsRpcResult.error);
      }

      const voidedSet = new Set();
      let summary;

      if (rpcTotals) {
        // Fast path: all-time totals came from SQL SUM RPC; read only the 7-day
        // window for Today/This Week KPIs and void rows for voided_ids tagging.
        const [recentRes, voidsRes] = await Promise.all([
          readAllPages(
            () => getSupabase()
              .from('commander_member_comp_log')
              .select('id, amount, type, notes, created_at')
              .eq('venue_id', venue_id)
              .gte('created_at', weekStart.toISOString()),
            { maxRows: 50000 }
          ),
          readAllPages(
            () => getSupabase()
              .from('commander_member_comp_log')
              .select('id, notes')
              .eq('venue_id', venue_id)
              .eq('type', 'void'),
            { maxRows: 50000 }
          ),
        ]);

        voidsRes.rows.forEach((r) => {
          if (typeof r.notes === 'string') {
            const match = r.notes.match(/^VOID-REF:([^\s|]+)/);
            if (match && match[1]) voidedSet.add(match[1]);
          }
        });

        let today = 0;
        let week = 0;
        let todayCount = 0;
        let weekCount = 0;

        recentRes.rows.forEach((r) => {
          if (r.type === 'void' || r.type === 'redeem' || r.type === 'expired') return;
          if (r.id && voidedSet.has(String(r.id))) return;
          const amt = Math.abs(parseFloat(r.amount) || 0);
          const created = r.created_at ? new Date(r.created_at) : null;
          if (created && created >= todayStart) {
            today += amt;
            todayCount += 1;
          }
          if (created && created >= weekStart) {
            week += amt;
            weekCount += 1;
          }
        });

        summary = {
          today: Math.round(today * 100) / 100,
          week: Math.round(week * 100) / 100,
          all_time: Math.round(rpcTotals.all_time_awarded * 100) / 100,
          total_redeemed: Math.round(rpcTotals.all_time_redeemed * 100) / 100,
          total_expired: Math.round(rpcTotals.all_time_expired * 100) / 100,
          active_balance_sum: Math.round(rpcTotals.active_balance_sum * 100) / 100,
          total_count: rpcTotals.tx_count,
          today_count: todayCount,
          week_count: weekCount,
          truncated: Boolean(recentRes.truncated || voidsRes.truncated),
          totals_source: 'rpc',
        };
      } else {
        // Safe paged fallback before fn_commander_comp_totals is installed
        const aggResult = await readEveryCompLogRow(venue_id);
        if (aggResult.error) {
          console.warn('Comp summary aggregation error:', aggResult.error);
          return res.status(500).json({ success: false, error: 'Failed To Load Comp Summary' });
        }

        const aggRows = Array.isArray(aggResult.data) ? aggResult.data : logs;

        // Build complete set of voided original comp IDs across venue
        aggRows.forEach(r => {
          if (r.type === 'void' && typeof r.notes === 'string') {
            const match = r.notes.match(/^VOID-REF:([^\s|]+)/);
            if (match && match[1]) voidedSet.add(match[1]);
          }
        });

        let today = 0;
        let week = 0;
        let allTime = 0;
        let totalRedeemed = 0;
        let totalExpired = 0;
        let totalCount = 0;
        let todayCount = 0;
        let weekCount = 0;

        aggRows.forEach(r => {
          if (r.type === 'void') return;
          if (r.id && voidedSet.has(String(r.id))) return;
          const amt = Math.abs(parseFloat(r.amount) || 0);
          const created = r.created_at ? new Date(r.created_at) : null;

          if (r.type === 'redeem') {
            totalRedeemed += amt;
          } else if (r.type === 'expired') {
            totalExpired += amt;
          } else {
            allTime += amt;
            totalCount += 1;
            if (created && created >= todayStart) {
              today += amt;
              todayCount += 1;
            }
            if (created && created >= weekStart) {
              week += amt;
              weekCount += 1;
            }
          }
        });

        summary = {
          today: Math.round(today * 100) / 100,
          week: Math.round(week * 100) / 100,
          all_time: Math.round(allTime * 100) / 100,
          total_redeemed: Math.round(totalRedeemed * 100) / 100,
          total_expired: Math.round(totalExpired * 100) / 100,
          total_count: totalCount,
          today_count: todayCount,
          week_count: weekCount,
          // True only past COMP_LOG_MAX_PAGES x COMP_LOG_PAGE_SIZE rows.
          truncated: Boolean(aggResult.truncated),
          totals_source: 'paged',
        };
      }

      // Enrich rows with member names (chunked in batches of 100 to prevent HTTP 414 on large searches)
      const memberIds = [...new Set(logs.map(l => l.member_id).filter(Boolean))];
      const memberMap = {};
      const MEMBER_CHUNK_SIZE = 100;
      for (let i = 0; i < memberIds.length; i += MEMBER_CHUNK_SIZE) {
        const chunk = memberIds.slice(i, i + MEMBER_CHUNK_SIZE);
        const { data: members, error: membersErr } = await getSupabase()
          .from('commander_members')
          .select('id, first_name, last_name')
          .eq('venue_id', venue_id)
          .in('id', chunk);
        if (membersErr) throw membersErr;
        (members || []).forEach(m => {
          memberMap[m.id] = `${m.first_name || ''} ${m.last_name || ''}`.trim() || 'Member';
        });
      }

      let enriched = logs.map(l => ({
        ...l,
        member_name: memberMap[l.member_id] || 'Unknown',
        is_voided: l.type === 'void' || voidedSet.has(String(l.id)),
      }));

      let totalCountOut = pageResult.count ?? enriched.length;
      if (searchTerm) {
        const matched = enriched.filter(l =>
          (l.member_name || '').toLowerCase().includes(searchTerm)
          || (l.reason || '').toLowerCase().includes(searchTerm)
          || (l.authorized_by || '').toLowerCase().includes(searchTerm)
          || (l.notes || '').toLowerCase().includes(searchTerm)
        );
        totalCountOut = matched.length;
        enriched = matched.slice(offset, offset + limit);
      }

      return res.json({
        success: true,
        data: {
          transactions: enriched,
          total: totalCountOut,
          limit,
          offset,
          summary,
          top_earners: Array.isArray(topEarnersResult.data) ? topEarnersResult.data : [],
          voided_ids: [...voidedSet],
        },
      });
    }

    // ── Standard Balance Lookup (supports PIN staff session OR Bearer player) ──
    let userId = null;
    let verifiedStaff = null;
    if (req.headers['x-staff-session']) {
      const { staff } = await verifyStaffSession(req);
      if (staff) {
        verifiedStaff = staff;
        userId = staff.user_id || staff.linked_user_id || null;
      }
    }

    if (!verifiedStaff && !userId) {
      const authHeader = req.headers.authorization;
      if (!authHeader) return res.status(401).json({ success: false, error: 'Authorization Required' });
      const token = authHeader.replace('Bearer ', '');
      const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
      const user = authData?.user;
      if (authError || !user) return res.status(401).json({ success: false, error: 'Session Expired - Please Refresh The Page' });
      userId = user.id;
    }

    const { player_id, sort_by = 'current_balance' } = req.query;
    const limit = Math.min(parseInt(rawLimit, 10) || 50, 500);
    const offset = parseInt(rawOffset, 10) || 0;

    if (!venue_id) {
      if (!userId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
      const { data: balances, error } = await getSupabase()
        .from('commander_comp_balances')
        .select(`
          *,
          poker_venues:venue_id (id, name, city, state)
        `)
        .eq('player_id', userId)
        .order('current_balance', { ascending: false });

      if (error) throw error;

      const totalBalance = balances?.reduce((sum, b) => sum + parseFloat(b.current_balance || 0), 0) || 0;
      const totalLifetime = balances?.reduce((sum, b) => sum + parseFloat(b.lifetime_earned || 0), 0) || 0;

      const { data: sessions, error: sessionsErr } = await getSupabase()
        .from('commander_player_sessions')
        .select('total_time_minutes')
        .eq('player_id', userId);
      if (sessionsErr) console.error('[comps/balances] sessions lookup failed:', sessionsErr.message || sessionsErr);

      const totalHours = sessions?.reduce((sum, s) => sum + ((s.total_time_minutes || 0) / 60), 0) || 0;

      return res.status(200).json({
        success: true,
        data: {
          balances,
          balance: Math.round(totalBalance * 100) / 100,
          lifetime_earned: Math.round(totalLifetime * 100) / 100,
          total_hours: Math.round(totalHours * 10) / 10,
        },
      });
    }

    // A staff session asking about another room is refused (it used to fall
    // through to the player lookup with no player and answer 500) - D-19.
    if (verifiedStaff && String(verifiedStaff.venue_id) !== String(venue_id)) {
      if (denyCrossVenue(res, verifiedStaff, { venue_id }, 'Venue')) return;
    }
    if (!userId && !verifiedStaff) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    // Determine if caller is authorized staff at this venue (works for PIN-only staff too).
    // Low-privilege staff PIN sessions (e.g. dealer, brush, security) are refused 403 on venue balance dumps;
    // Bearer users without comp.view fall through to their own self-read balance path.
    let isVenueStaff = false;
    if (verifiedStaff && String(verifiedStaff.venue_id) === String(venue_id)) {
      if (denyUnless(res, verifiedStaff, 'comp.view')) return;
      isVenueStaff = true;
    } else if (userId) {
      const { data: staffRow, error: staffRowErr } = await getSupabase()
        .from('commander_staff')
        .select('id, role')
        .eq('venue_id', venue_id)
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      if (staffRowErr) throw staffRowErr;
      if (staffRow && canDo(staffRow, 'comp.view')) isVenueStaff = true;
    }

    if (isVenueStaff) {
      let query = getSupabase()
        .from('commander_comp_balances')
        .select(`
          *,
          profiles:player_id (id, display_name, avatar_url, email)
        `, { count: 'exact' })
        .eq('venue_id', venue_id);

      if (player_id) query = query.eq('player_id', player_id);

      const validSortFields = ['current_balance', 'lifetime_earned', 'lifetime_redeemed', 'last_earned_at'];
      const sortField = validSortFields.includes(sort_by) ? sort_by : 'current_balance';
      query = query.order(sortField, { ascending: false }).range(offset, offset + limit - 1);

      const { data, error, count } = await query;
      if (error) throw error;

      const { rows: totals } = await readAllPages(
        () => getSupabase()
          .from('commander_comp_balances')
          .select('id, current_balance, lifetime_earned, lifetime_redeemed')
          .eq('venue_id', venue_id),
        { maxRows: 100000 }
      );

      const summary = (totals || []).reduce((acc, b) => ({
        total_outstanding: acc.total_outstanding + parseFloat(b.current_balance || 0),
        total_earned: acc.total_earned + parseFloat(b.lifetime_earned || 0),
        total_redeemed: acc.total_redeemed + parseFloat(b.lifetime_redeemed || 0),
      }), { total_outstanding: 0, total_earned: 0, total_redeemed: 0 });

      return res.status(200).json({
        success: true,
        balances: data,
        total: count,
        summary,
        limit,
        offset,
      });
    }

    // Non-staff can only see their own balance
    const { data: balance, error } = await getSupabase()
      .from('commander_comp_balances')
      .select(`
        *,
        poker_venues:venue_id (id, name, city, state)
      `)
      .eq('venue_id', venue_id)
      .eq('player_id', userId)
      .maybeSingle();

    if (error && error.code !== 'PGRST116') throw error;

    return res.status(200).json({
      success: true,
      balance: balance || {
        current_balance: 0,
        lifetime_earned: 0,
        lifetime_redeemed: 0,
      },
    });
  } catch (error) {
    console.warn('Get comp balances error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// ═══════════════════════════════════════════
// PATCH - Void / Revoke a comp (supports manager PIN override)
// ═══════════════════════════════════════════
async function voidComp(req, res, terminalStaff) {
  try {
    const resolved = await resolveCompAuthorizer(req, terminalStaff);
    if (resolved.error) {
      return res.status(resolved.error.status).json({ success: false, error: resolved.error.message });
    }
    const staffAuth = resolved.staff;

    // Role check: strictly fail-closed via promotionRoles (owner, manager, dualrate)
    if (denyUnless(res, staffAuth, 'comp.void')) return;

    // `authorized_pin` in the body is no longer read (2026-12-10, CMD-B): the
    // ledger's PIN flag said a PIN was checked whenever the request said so.
    // It is now set only by a verified override session, as in comps/redeem.
    const { comp_log_id, void_reason } = req.body || {};
    if (!comp_log_id) return res.status(400).json({ success: false, error: 'Comp Log ID Required' });

    const { data: logEntry, error: logErr } = await getSupabase()
      .from('commander_member_comp_log')
      .select('*')
      .eq('id', comp_log_id)
      .maybeSingle();

    if (logErr || !logEntry) return res.status(404).json({ success: false, error: 'Comp Log Entry Not Found' });
    // Enforce cross-venue isolation immediately before disclosing void state or member existence.
    if (denyCrossVenue(res, staffAuth, logEntry, 'Comp Entry')) {
      return;
    }
    if (logEntry.type === 'void') return res.status(400).json({ success: false, error: 'This Is Already A Void Entry' });

    const { data: existingVoid, error: existingVoidErr } = await getSupabase()
      .from('commander_member_comp_log')
      .select('id')
      .eq('venue_id', logEntry.venue_id)
      .eq('member_id', logEntry.member_id)
      .eq('type', 'void')
      .like('notes', `VOID-REF:${comp_log_id} |%`)
      .maybeSingle();
    if (existingVoidErr) throw existingVoidErr;

    if (existingVoid) return res.status(400).json({ success: false, error: 'This Comp Has Already Been Voided' });

    const { data: member, error: memberErr } = await getSupabase()
      .from('commander_members')
      .select('id, user_id, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, membership_status, membership_expires')
      .eq('id', logEntry.member_id)
      .eq('venue_id', logEntry.venue_id)
      .maybeSingle();

    if (memberErr || !member) return res.status(404).json({ success: false, error: 'Member Not Found' });

    // C-06: Block self-dealing or unilateral self-voiding of own comp transaction without second distinct manager co-sign
    if (await refuseCompSelfDealing(getSupabase(), req, res, {
      venueId: logEntry.venue_id,
      actorStaff: staffAuth,
      terminalStaff,
      targetMember: member,
    })) return;

    if (logEntry.processed_by && await refuseWithoutDualCustody(getSupabase(), res, {
      venueId: logEntry.venue_id,
      amount: Math.abs(parseFloat(logEntry.amount) || 0),
      actorStaff: staffAuth,
      terminalStaff,
      req,
      processedBy: logEntry.processed_by,
      what: 'A Comp Void',
    })) return;

    const compCategory = logEntry.comp_category || 'cash_bonus';
    const originalAmount = Math.abs(parseFloat(logEntry.amount) || 0);
    const isRedeemReversal = logEntry.type === 'redeem';
    const isExpiryReversal = logEntry.type === 'expired';

    let compDelta = 0;
    let timeDelta = 0;
    let earnedDelta = 0;
    let redeemedDelta = 0;
    let membershipUpdate = null;

    if (isRedeemReversal) {
      // Reversing a redemption restores the comp balance AND reclaims credited time on cash_time redemptions
      compDelta = originalAmount;
      redeemedDelta = -originalAmount;
      if (compCategory === 'cash_time') {
        const creditedMinutes = reversibleRedemptionTimeMinutes(logEntry);
        if (!(creditedMinutes > 0)) {
          return res.status(409).json({
            success: false,
            code: 'ORIGINAL_TIME_CREDIT_UNAVAILABLE',
            error: 'The Original Cash Time Credit Could Not Be Verified. No Balances Were Changed.',
          });
        }
        timeDelta = -creditedMinutes;
      }
    } else if (isExpiryReversal) {
      // Reversing an inactivity expiry restores the expired comp balance
      compDelta = originalAmount;
    } else if (compCategory === 'free_membership') {
      // Only the comped days come off. This used to end the membership on the
      // spot, so voiding a one-day comp expired a member who had paid for a year.
      membershipUpdate = membershipAfterCompVoid(member.membership_expires, membershipCompDays(logEntry));
      if (originalAmount > 0) earnedDelta = -originalAmount;
    } else if (compCategory === 'free_time') {
      // Free time comps credit ONLY time_balance_minutes (never comp_balance), so void deducts time only
      const minuteMatch = String(logEntry.notes || '').match(/^(\d+)\s*minutes/i);
      if (minuteMatch) timeDelta = -parseInt(minuteMatch[1], 10);
      if (originalAmount > 0) earnedDelta = -originalAmount;
    } else if (originalAmount > 0) {
      compDelta = -originalAmount;
      earnedDelta = -originalAmount;
    }

    const authorizerDisplayName = staffAuth.display_name || staffAuth.name || null;

    // Claim idempotency via commander_txn_award_comp BEFORE mutating membership_expires,
    // so two concurrent voids cannot both shorten the member's expiration date.
    const { data: voidResult, error: voidErr } = await getSupabase()
      .rpc('commander_txn_award_comp', {
        p_member_id: member.id,
        p_venue_id: logEntry.venue_id,
        p_log_amount: (isRedeemReversal || isExpiryReversal) ? originalAmount : -originalAmount,
        p_comp_delta: compDelta,
        p_time_delta: timeDelta,
        p_earned_delta: earnedDelta,
        p_redeemed_delta: redeemedDelta,
        p_type: 'void',
        p_reason: `VOIDED: ${logEntry.reason || logEntry.comp_category || 'Comp'}`,
        p_authorized_by: authorizerDisplayName,
        p_authorized_pin: Boolean(resolved.overrideUsed),
        p_processed_by: staffAuth.id,
        p_comp_category: compCategory,
        p_notes: `VOID-REF:${comp_log_id} | ${void_reason || 'Voided By Staff'}`,
        p_idempotency_key: `void:${comp_log_id}`,
      });

    if (voidErr) {
      if (voidErr.code === 'P0001') {
        return res.status(400).json({ success: false, error: voidErr.message || 'Void Rejected' });
      }
      throw voidErr;
    }

    if (voidResult?.replayed === true) {
      return res.status(400).json({ success: false, error: 'This Comp Has Already Been Voided' });
    }

    if (membershipUpdate) {
      const { error: membershipErr } = await getSupabase()
        .from('commander_members')
        .update(membershipUpdate)
        .eq('id', member.id)
        .eq('venue_id', logEntry.venue_id);
      if (membershipErr) throw membershipErr;
    }

    const voidLog = await resolveCompAwardLog(getSupabase(), voidResult, {
      idempotencyKey: `void:${comp_log_id}`,
      member,
    });

    return res.json({
      success: true,
      data: {
        voided_comp_id: comp_log_id,
        member_id: member.id,
        reversed_amount: originalAmount,
        new_balance: voidResult?.member?.comp_balance ?? (member.comp_balance || 0),
        comp_category: compCategory,
        voided_by: authorizerDisplayName,
        comp_log_id: voidLog?.id || null,
        ...compAwardReceiptMetadata(voidLog, false, authorizerDisplayName, Boolean(resolved.overrideUsed)),
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Void comp error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
