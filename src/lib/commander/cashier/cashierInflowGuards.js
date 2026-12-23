/**
 * Cashier Inflow & Settlement Guardrails (Phase 3)
 *
 * Centralizes server-side enforcement for `/api/commander/cashier` and
 * `/api/commander/cashier/chip-preorder`:
 *  - Item 10: Fail-closed Responsible Gaming checks (`SELF_EXCLUDED`,
 *    `MEMBER_BANNED`, `MEMBER_SUSPENDED`, `LIMIT_EXCEEDED`,
 *    `503 EXCLUSION_CHECK_UNAVAILABLE`) on member-linked inflow writes.
 *  - Item 11: Atomic `comp_balance` verification, deduction, `[COMP_DEDUCTED:<amt>]`
 *    tagging, insert-failure rollback, and void restoration.
 *  - Item 5: Atomic two-leg `split_tender` validation, deterministic
 *    `${idempotencyKey}:split:0` / `:split:1` idempotency, comp-leg settlement,
 *    and balanced multi-row insertion.
 *  - Item 12: High-dollar `cash_out` dual-custody manager approval gate
 *    (`resolvePayoutDualCustodyThreshold`, default $5,000).
 */
import { businessDateKey, businessDayRange } from '../businessDate';
import { fetchVenueBusinessContext } from '../venueTimeZone';
import { hasRole, MANAGER_ROLES } from '../roleGuard';
import { isCashTxPaymentMethod, normalizeCashTxPaymentMethod } from '../paymentMethods';
import { readSnapshotRows } from '../cageReport';
import { PROMO_PAYOUT_PREFIX } from '../cageTags';
import { memberTagFor, placeMemberTag, stripMemberTags } from '../cashMemberTag';
import { readCashierStaffAttribution } from '../cashierReceiptDetails.server';
import { broadcastTableSync } from '../tableTabletAuth';
import { logAction } from '../audit';
import {
  evaluateMemberExclusionRecord,
  evaluateMemberSelfExclusionNotes,
  exclusionAppliesToVenue,
} from '../selfExclusionGuard';

export const DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD = 5000;
export const INFLOW_RG_TYPES = new Set(['buy_in', 'add_on', 'time_purchase', 'membership']);

const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMP_DEDUCTED_TAG_GLOBAL_RE = /\[COMP_DEDUCTED:[^\]]*\]/gi;
const COMP_DEDUCTED_PARSE_RE = /\[COMP_DEDUCTED:([0-9]+(?:\.[0-9]{1,2})?)\]/i;
const MEMBER_TAG_PARSE_RE = /\[MEMBER:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/i;

export function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function stripForgedCompTags(notes) {
  if (typeof notes !== 'string') return null;
  const cleaned = notes.replace(COMP_DEDUCTED_TAG_GLOBAL_RE, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned || null;
}

export function attachCompDeductedTag(notes, deductedAmount) {
  const amtText = roundMoney(deductedAmount).toFixed(2);
  const compTag = `[COMP_DEDUCTED:${amtText}]`;
  const memberMatch = String(notes || '').match(MEMBER_TAG_PARSE_RE);
  const memberTag = memberMatch ? memberTagFor(memberMatch[1].toLowerCase()) : '';
  const baseBody = stripForgedCompTags(stripMemberTags(notes));
  const combinedBody = baseBody ? `${baseBody} ${compTag}` : compTag;
  return memberTag ? placeMemberTag(combinedBody, memberTag) : combinedBody;
}

function classifyTxForSpend(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

export function buildDailySummary(transactions) {
  const active = transactions.filter((t) => !t.voided_at && t.type !== 'void');
  const voided = transactions.filter((t) => !!t.voided_at && t.type !== 'void');

  const buyInsOnly = active.filter((t) => t.type === 'buy_in' || t.type === 'add_on');
  const timeSales = active.filter((t) => t.type === 'time_purchase');
  const memberships = active.filter((t) => t.type === 'membership');
  const cashOuts = active.filter((t) => t.type === 'cash_out');
  const chipFills = active.filter((t) => t.type === 'chip_fill');
  const tableCredits = active.filter((t) => t.type === 'table_credit');
  const promoPayouts = active.filter((t) => t.type === 'promo_payout');

  const sum = (list) => roundMoney(list.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0));

  const buyInsOnlyTotal = sum(buyInsOnly);
  const timeSalesTotal = sum(timeSales);
  const membershipsTotal = sum(memberships);
  const totalCashOuts = sum(cashOuts);
  const totalChipFills = sum(chipFills);
  const totalTableCredits = sum(tableCredits);

  const allMoneyIn = [...buyInsOnly, ...timeSales, ...memberships];
  const totalMoneyIn = sum(allMoneyIn);

  let cashIn = 0;
  let cardIn = 0;
  let compIn = 0;
  let chipsIn = 0;
  let otherIn = 0;
  for (const t of allMoneyIn) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashIn += amt;
    else if (method === 'card' || method === 'credit') cardIn += amt;
    else if (method === 'comp') compIn += amt;
    else if (method === 'chips') chipsIn += amt;
    else otherIn += amt;
  }

  let cashOutPaidCash = 0;
  let cashOutOther = 0;
  for (const t of cashOuts) {
    const amt = parseFloat(t.amount) || 0;
    const method = String(t.payment_method || 'cash').toLowerCase();
    if (method === 'cash') cashOutPaidCash += amt;
    else cashOutOther += amt;
  }

  let promoPayoutCash = 0;
  for (const t of promoPayouts) {
    if (String(t.payment_method || 'cash').toLowerCase() === 'cash') {
      promoPayoutCash += parseFloat(t.amount) || 0;
    }
  }

  cashIn = roundMoney(cashIn);
  cashOutPaidCash = roundMoney(cashOutPaidCash);
  promoPayoutCash = roundMoney(promoPayoutCash);
  const expectedCashDrawer = roundMoney(cashIn - cashOutPaidCash - promoPayoutCash);

  return {
    total_buy_ins: totalMoneyIn,
    buy_ins_only: buyInsOnlyTotal,
    buy_ins_only_count: buyInsOnly.length,
    total_cash_outs: totalCashOuts,
    buy_in_count: allMoneyIn.length,
    cash_out_count: cashOuts.length,
    total_time_sales: timeSalesTotal,
    time_sale_count: timeSales.length,
    total_memberships: membershipsTotal,
    membership_count: memberships.length,
    total_chip_fills: totalChipFills,
    chip_fill_count: chipFills.length,
    total_table_credits: totalTableCredits,
    table_credit_count: tableCredits.length,
    total_promo_payouts: sum(promoPayouts),
    promo_payout_count: promoPayouts.length,
    net_drop: roundMoney(totalMoneyIn - totalCashOuts),
    net_chip_drop: roundMoney(buyInsOnlyTotal - totalCashOuts),
    net_table_chips: roundMoney(totalTableCredits - totalChipFills),
    void_count: voided.length,
    void_total: sum(voided),
    net_cash_flow: expectedCashDrawer,
    expected_cash_drawer: expectedCashDrawer,
    by_payment_method: {
      cash_in: cashIn,
      cash_out: cashOutPaidCash,
      promo_payout_cash: promoPayoutCash,
      cash_net: expectedCashDrawer,
      card_in: roundMoney(cardIn),
      comp_in: roundMoney(compIn),
      chips_in: roundMoney(chipsIn),
      other_in: roundMoney(otherIn),
      cash_out_other: roundMoney(cashOutOther),
    },
  };
}

export async function notifyPrepaidActiveTables(supabase, venueId, prepaidMemberId) {
  if (!prepaidMemberId) return;
  try {
    const { data: activeSessions, error: sessErr } = await supabase
      .from('commander_table_sessions')
      .select('table_number')
      .eq('venue_id', venueId)
      .eq('member_id', prepaidMemberId)
      .in('status', ['active', 'paused', 'meal_break'])
      .limit(3);
    if (sessErr) {
      console.warn('[cashier] active table session lookup warning:', sessErr.message || sessErr);
      return;
    }
    if (!Array.isArray(activeSessions) || activeSessions.length === 0) return;
    const notifiedTables = new Set();
    const broadcastPromises = [];
    for (const s of activeSessions) {
      if (s?.table_number !== null && s?.table_number !== undefined && !notifiedTables.has(String(s.table_number))) {
        notifiedTables.add(String(s.table_number));
        broadcastPromises.push(
          Promise.resolve(
            broadcastTableSync({
              venueId,
              tableNumber: s.table_number,
              reason: 'member_card_time_updated',
            }),
          ),
        );
      }
    }
    if (broadcastPromises.length > 0) {
      let syncTimer;
      try {
        await Promise.race([
          Promise.allSettled(broadcastPromises),
          new Promise((resolve) => {
            syncTimer = setTimeout(resolve, 800);
            if (syncTimer && typeof syncTimer.unref === 'function') syncTimer.unref();
          }),
        ]);
      } finally {
        if (syncTimer) clearTimeout(syncTimer);
      }
    }
  } catch (syncErr) {
    console.warn('[cashier] table sync notification warning:', syncErr?.message || syncErr);
  }
}

export function resolvePayoutDualCustodyThreshold(settingsRow) {
  const raw = settingsRow?.desk_customization?.tc_config?.payout_dual_custody_threshold;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD;
  }
  const stored = Number(raw);
  return Number.isFinite(stored) && stored >= 0 ? stored : DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD;
}

export async function refuseHighDollarCashOut(supabase, res, { venueId, amount, actorStaff }) {
  const { data: settingsRow, error } = await supabase
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) {
    console.error('[cashier] payout dual custody threshold lookup error:', error.message || error);
    res.status(503).json({
      success: false,
      code: 'DUAL_CUSTODY_CHECK_UNAVAILABLE',
      error: 'Could Not Read The Dual Custody Threshold, Try Again',
    });
    return true;
  }
  const threshold = resolvePayoutDualCustodyThreshold(settingsRow);
  const amt = Number(amount) || 0;
  const requiresApproval = threshold === 0 ? amt > 0 : amt >= threshold;
  if (!requiresApproval) return false;
  if (hasRole(actorStaff, MANAGER_ROLES)) return false;
  res.status(403).json({
    success: false,
    code: 'MANAGER_APPROVAL_REQUIRED',
    error: `Manager Or Owner PIN Required For Cash-Out Payouts At Or Above $${threshold.toLocaleString('en-US')}`,
  });
  return true;
}

function exclusionAppliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (GLOBAL_EXCLUSION_SCOPES.has(scope)) return true;
  if (!scope && (row.venue_id === null || row.venue_id === undefined || row.venue_id === '')) {
    return true;
  }
  return exclusionAppliesToVenue(row, venueId);
}

function refusal(status, code, error) {
  return {
    ok: false,
    status,
    body: { success: false, ...(code ? { code } : {}), error },
  };
}

function rgUnavailableResult() {
  return refusal(503, 'EXCLUSION_CHECK_UNAVAILABLE', 'Could Not Verify Responsible Gaming Eligibility. Please Retry.');
}

function evaluateMemberStatusOrNotes(member, nowMs) {
  if (!member || typeof member !== 'object') return null;
  const status = String(member.membership_status || '').trim().toLowerCase();
  if (status === 'banned') return refusal(403, 'MEMBER_BANNED', 'Member Is Banned From This Venue');
  if (status === 'suspended') return refusal(403, 'MEMBER_SUSPENDED', 'Member Account Is Suspended');
  if (status === 'self_excluded' || status === 'excluded' || member.is_self_excluded === true) {
    return refusal(403, 'SELF_EXCLUDED', 'Active Self-Exclusion On File');
  }
  const noteVerdict = evaluateMemberSelfExclusionNotes(member, nowMs);
  if (noteVerdict.excluded) {
    return refusal(403, 'SELF_EXCLUDED', 'Active Self-Exclusion On File');
  }
  return null;
}

async function queryTableByIds(supabase, table, selectPrimary, selectFallback, column, ids, { allowMissingColumn = false } = {}) {
  if (!ids || ids.length === 0) return { rows: [], error: null };
  const exec = async (cols) => {
    let q = supabase.from(table).select(cols).in(column, ids);
    if (table === 'commander_self_exclusions') {
      q = q.is('lifted_at', null);
    }
    return await q.limit(50);
  };
  let res = await exec(selectPrimary);
  if (res?.error && String(res.error.code || '') === '42703') {
    if (allowMissingColumn) return { rows: [], error: null };
    if (selectFallback) res = await exec(selectFallback);
  }
  if (res?.error) return { rows: [], error: res.error };
  const list = Array.isArray(res?.data) ? res.data : (res?.data ? [res.data] : []);
  return { rows: list, error: null };
}

/**
 * Item 10: Fail-closed Responsible Gaming check for member-linked cashier inflows.
 */
export async function checkCashierMemberInflowEligibility(
  supabase,
  { venueId, memberId = null, userId = null, amount = 0, excludeIdempotencyKeys = [] } = {},
) {
  const cleanMemberId = typeof memberId === 'string' && UUID_PATTERN.test(memberId.trim())
    ? memberId.trim().toLowerCase()
    : null;
  const cleanUserId = typeof userId === 'string' && UUID_PATTERN.test(userId.trim())
    ? userId.trim().toLowerCase()
    : null;

  if (!cleanMemberId && !cleanUserId) {
    return { ok: true };
  }

  const nowMs = Date.now();
  let memberRow = null;

  try {
    if (cleanMemberId) {
      let memberRes = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, membership_status, notes')
        .eq('id', cleanMemberId)
        .maybeSingle();
      if (memberRes?.error && String(memberRes.error.code || '') === '42703') {
        memberRes = await supabase
          .from('commander_members')
          .select('id, venue_id, membership_status, notes')
          .eq('id', cleanMemberId)
          .maybeSingle();
      }
      if (memberRes?.error) {
        console.error('[cashier/rg] member lookup error:', memberRes.error.message || memberRes.error);
        return rgUnavailableResult();
      }
      memberRow = memberRes?.data || null;
    } else if (cleanUserId) {
      const byUserRes = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, membership_status, notes')
        .eq('venue_id', venueId)
        .eq('user_id', cleanUserId)
        .limit(5);
      if (byUserRes?.error && String(byUserRes.error.code || '') !== '42703') {
        console.error('[cashier/rg] member user_id lookup error:', byUserRes.error.message || byUserRes.error);
        return rgUnavailableResult();
      }
      const list = Array.isArray(byUserRes?.data) ? byUserRes.data : [];
      for (const candidate of list) {
        const blocked = evaluateMemberStatusOrNotes(candidate, nowMs);
        if (blocked) return blocked;
      }
      memberRow = list[0] || null;
    }

    if (memberRow && (venueId === undefined || venueId === null || String(memberRow.venue_id) === String(venueId))) {
      const blocked = evaluateMemberStatusOrNotes(memberRow, nowMs);
      if (blocked) return blocked;
    }

    const memberIds = Array.from(
      new Set([cleanMemberId, memberRow?.id ? String(memberRow.id).trim().toLowerCase() : ''].filter(Boolean)),
    );
    const playerIds = Array.from(
      new Set([
        ...memberIds,
        cleanUserId || '',
        memberRow?.user_id ? String(memberRow.user_id).trim().toLowerCase() : '',
      ].filter(Boolean)),
    );

    // 1. Check commander_self_exclusions across player_id and member_id
    const exclCols = 'id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';
    const exclLegacyCols = 'id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at';

    const [exclByPlayer, exclByMember] = await Promise.all([
      queryTableByIds(supabase, 'commander_self_exclusions', exclCols, exclLegacyCols, 'player_id', playerIds),
      queryTableByIds(supabase, 'commander_self_exclusions', exclCols, exclLegacyCols, 'member_id', memberIds, { allowMissingColumn: true }),
    ]);

    if (exclByPlayer.error || exclByMember.error) {
      const err = exclByPlayer.error || exclByMember.error;
      console.error('[cashier/rg] self-exclusions lookup error:', err.message || err);
      return rgUnavailableResult();
    }

    for (const row of [...exclByPlayer.rows, ...exclByMember.rows]) {
      if (!exclusionAppliesToVenueOrGlobal(row, venueId)) continue;
      const verdict = evaluateMemberExclusionRecord({ exclusionRow: row, nowMs });
      if (verdict.excluded) return refusal(403, 'SELF_EXCLUDED', 'Active Self-Exclusion On File');
    }

    // 2. Check commander_spending_limits across player_id and member_id
    const limCols = 'id, player_id, member_id, daily_limit, enabled';
    const limLegacyCols = 'id, player_id, daily_limit';

    const [limByPlayer, limByMember] = await Promise.all([
      queryTableByIds(supabase, 'commander_spending_limits', limCols, limLegacyCols, 'player_id', playerIds),
      queryTableByIds(supabase, 'commander_spending_limits', limCols, limLegacyCols, 'member_id', memberIds, { allowMissingColumn: true }),
    ]);

    if (limByPlayer.error || limByMember.error) {
      const err = limByPlayer.error || limByMember.error;
      console.error('[cashier/rg] spending limits lookup error:', err.message || err);
      return rgUnavailableResult();
    }

    const activeDailyLimits = [...limByPlayer.rows, ...limByMember.rows]
      .filter((row) => row && row.enabled !== false && Number(row.daily_limit) > 0 && Number.isFinite(Number(row.daily_limit)))
      .map((row) => roundMoney(Number(row.daily_limit)));

    if (activeDailyLimits.length > 0) {
      const dailyLimit = Math.min(...activeDailyLimits);
      const parsedAmount = roundMoney(Number(amount) || 0);
      const targetMemberId = memberIds[0] || null;
      let spentToday = 0;

      if (targetMemberId) {
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
        const todayKey = businessDateKey(new Date(nowMs), timeZone, rolloverHour);
        const day = businessDayRange(todayKey, timeZone, rolloverHour);
        const expectedTagLower = `[member:${targetMemberId.toLowerCase()}]`;
        const excludeSet = new Set((excludeIdempotencyKeys || []).filter(Boolean).map(String));

        const rows = await readSnapshotRows(() => supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, notes, voided_at, idempotency_key')
          .eq('venue_id', venueId)
          .gte('created_at', day.start)
          .lt('created_at', day.end)
          .like('notes', `%${memberTagFor(targetMemberId)}%`));

        for (const tx of rows || []) {
          if (!tx || tx.voided_at || tx.type === 'void') continue;
          if (tx.idempotency_key && excludeSet.has(String(tx.idempotency_key))) continue;
          if (!String(tx.notes || '').toLowerCase().includes(expectedTagLower)) continue;
          const kind = classifyTxForSpend(tx);
          if (!INFLOW_RG_TYPES.has(kind)) continue;
          spentToday = roundMoney(spentToday + (parseFloat(tx.amount) || 0));
        }
      }

      if (roundMoney(spentToday + parsedAmount) > dailyLimit + 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Daily Spending Limit Reached For This Member');
      }
    }

    return { ok: true };
  } catch (err) {
    console.error('[cashier/rg] unexpected RG eligibility failure:', err?.message || err);
    return rgUnavailableResult();
  }
}

export async function enforceCashierMemberInflowGuard(supabase, res, params) {
  const verdict = await checkCashierMemberInflowEligibility(supabase, params);
  if (!verdict.ok) {
    res.status(verdict.status).json(verdict.body);
    return true;
  }
  return false;
}

/**
 * The cashier POST's member inflow guard. At the window a refusal answers the
 * request ({ answered: true }). A row recorded after the fact (afterTheFact: a
 * cage-down slip row, money that already changed hands while the cage was
 * offline) cannot be undone by a refusal, and refusing it would push staff to
 * enter it untagged and out of the member's Title 31 total, so it is written
 * with its member and flagged ({ answered: false, flag: <code> }). A check that
 * cannot run (5xx) still answers, so the row is retried, never written blind.
 */
export async function guardCashierMemberInflow(supabase, res, params, { afterTheFact = false } = {}) {
  if (!afterTheFact) return { answered: await enforceCashierMemberInflowGuard(supabase, res, params), flag: null };
  const verdict = await checkCashierMemberInflowEligibility(supabase, params);
  if (!verdict.ok && verdict.status >= 500) {
    res.status(verdict.status).json(verdict.body);
    return { answered: true, flag: null };
  }
  return { answered: false, flag: verdict.ok ? null : (verdict.body?.code || 'RG_REFUSED') };
}

/**
 * Item 11: Atomically verify & deduct `commander_members.comp_balance`.
 */
export async function verifyAndDeductMemberCompBalance(supabase, { venueId, memberId, amount }) {
  const deductAmt = roundMoney(amount);
  if (!memberId) {
    return refusal(400, 'COMP_REQUIRES_MEMBER', 'Select A Member Card Before Redeeming Comps');
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { data: memberRow, error: readErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, comp_balance')
      .eq('id', memberId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr) {
      console.error('[cashier/comp] member comp_balance lookup error:', readErr.message || readErr);
      return refusal(503, 'MEMBER_CHECK_UNAVAILABLE', 'Could Not Verify Member Comp Balance, Try Again');
    }

    if (!memberRow) {
      return refusal(404, 'MEMBER_NOT_FOUND', 'Member Not Found For This Room');
    }

    const currentComp = roundMoney(Number(memberRow.comp_balance || 0));
    if (currentComp + 1e-6 < deductAmt) {
      return refusal(409, 'INSUFFICIENT_COMP_BALANCE', 'Insufficient Comp Balance For This Transaction');
    }

    const nextComp = roundMoney(Math.max(0, currentComp - deductAmt));
    let updQuery = supabase
      .from('commander_members')
      .update({ comp_balance: nextComp })
      .eq('id', memberId)
      .eq('venue_id', venueId)
      .gte('comp_balance', deductAmt);
    if (memberRow.comp_balance !== null && memberRow.comp_balance !== undefined) {
      updQuery = updQuery.eq('comp_balance', memberRow.comp_balance);
    }

    const { data: updated, error: updErr } = await updQuery.select('id, comp_balance').maybeSingle();
    if (updErr) {
      console.error('[cashier/comp] member comp_balance deduction error:', updErr.message || updErr);
      return refusal(500, null, 'Failed To Update Member Comp Balance');
    }
    if (updated) {
      return { ok: true, deductedAmount: deductAmt, newBalance: roundMoney(Number(updated.comp_balance || 0)) };
    }
  }

  return refusal(409, 'INSUFFICIENT_COMP_BALANCE', 'Insufficient Comp Balance For This Transaction');
}

/**
 * Credits `amount` back onto `commander_members.comp_balance` (used on failed insert rollback
 * and on `handlePatch` void restoration of a `[COMP_DEDUCTED:<amt>]` row).
 */
export async function creditMemberCompBalance(supabase, { venueId, memberId, amount }) {
  const creditAmt = roundMoney(amount);
  if (!memberId || !(creditAmt > 0)) return { ok: false };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data: memberRow, error: readErr } = await supabase
      .from('commander_members')
      .select('id, venue_id, comp_balance')
      .eq('id', memberId)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr || !memberRow) {
      if (readErr) console.error('[cashier/comp] comp credit read error:', readErr.message || readErr);
      return { ok: false, error: readErr || null };
    }

    const currentComp = roundMoney(Number(memberRow.comp_balance || 0));
    const nextComp = roundMoney(currentComp + creditAmt);
    let updQuery = supabase
      .from('commander_members')
      .update({ comp_balance: nextComp })
      .eq('id', memberId)
      .eq('venue_id', venueId);
    if (memberRow.comp_balance !== null && memberRow.comp_balance !== undefined) {
      updQuery = updQuery.eq('comp_balance', memberRow.comp_balance);
    }
    const { data: updated, error: updErr } = await updQuery.select('id, comp_balance').maybeSingle();
    if (updErr) {
      console.error('[cashier/comp] comp credit update error:', updErr.message || updErr);
      return { ok: false, error: updErr };
    }
    if (updated) {
      return { ok: true, restoredAmount: creditAmt, newBalance: roundMoney(Number(updated.comp_balance || 0)) };
    }
  }
  return { ok: false };
}

export async function restoreCompOnCashierVoid(supabase, existingRow) {
  if (!existingRow) return null;
  const kind = classifyTxForSpend(existingRow);
  if (kind !== 'buy_in' && kind !== 'add_on') return null;
  const notes = String(existingRow.notes || '');
  const compMatch = notes.match(COMP_DEDUCTED_PARSE_RE);
  const memberMatch = notes.match(MEMBER_TAG_PARSE_RE);
  if (!compMatch || !memberMatch) return null;
  const taggedAmount = roundMoney(Number(compMatch[1]));
  const maxTxAmount = roundMoney(Number(existingRow.amount) || 0);
  const refundAmt = maxTxAmount > 0 ? Math.min(taggedAmount, maxTxAmount) : taggedAmount;
  if (!(refundAmt > 0)) return null;
  return await creditMemberCompBalance(supabase, {
    venueId: existingRow.venue_id,
    memberId: memberMatch[1].toLowerCase(),
    amount: refundAmt,
  });
}

/**
 * Item 5: Validate and execute atomic two-leg split_tender on `buy_in` / `add_on`.
 */
export function validateSplitTenderInput(rawSplitTender, totalAmount, type, maxTxnAmount) {
  if (type !== 'buy_in' && type !== 'add_on') {
    return refusal(400, 'UNBALANCED_SPLIT_TENDER', 'Split Tender Is Supported Only For Buy-Ins And Add-Ons');
  }
  const splitErr = () => refusal(400, 'UNBALANCED_SPLIT_TENDER', 'Split Tender Amounts Must Match The Transaction Total');
  if (!Array.isArray(rawSplitTender) || rawSplitTender.length !== 2) return splitErr();

  const parsedLegs = [];
  for (const leg of rawSplitTender) {
    if (!leg || typeof leg !== 'object' || Array.isArray(leg)) return splitErr();
    if (!isCashTxPaymentMethod(leg.method)) return splitErr();
    const method = normalizeCashTxPaymentMethod(leg.method);
    const rawAmt = typeof leg.amount === 'number' || typeof leg.amount === 'string' ? Number(leg.amount) : NaN;
    const amt = roundMoney(rawAmt);
    if (!Number.isFinite(rawAmt) || amt <= 0 || amt > maxTxnAmount) return splitErr();
    parsedLegs.push({ method, amount: amt });
  }

  if (parsedLegs[0].method === parsedLegs[1].method) return splitErr();
  if (roundMoney(parsedLegs[0].amount + parsedLegs[1].amount) !== roundMoney(totalAmount)) return splitErr();
  return { ok: true, legs: parsedLegs };
}

async function replaySplitTenderIfPresent(supabase, res, {
  venueId, leg0Key, leg1Key, legs, type, playerName, actorStaff, normalizeRow,
}) {
  const { data: existingRows, error } = await supabase
    .from('commander_cash_transactions')
    .select('*')
    .eq('venue_id', venueId)
    .in('idempotency_key', [leg0Key, leg1Key]);
  if (error) throw error;
  const list = Array.isArray(existingRows) ? existingRows : [];
  if (list.length === 0) return false;

  const row0 = list.find((r) => r.idempotency_key === leg0Key) || null;
  const row1 = list.find((r) => r.idempotency_key === leg1Key) || null;
  if (!row0 || !row1) {
    res.status(409).json({
      success: false,
      code: 'IDEMPOTENCY_KEY_CONFLICT',
      error: 'This Transaction Was Already Submitted',
    });
    return true;
  }

  const saved0 = normalizeRow(row0);
  const saved1 = normalizeRow(row1);
  const sameTx = saved0.type === type
    && saved1.type === type
    && roundMoney(row0.amount) === legs[0].amount
    && roundMoney(row1.amount) === legs[1].amount
    && String(row0.payment_method) === legs[0].method
    && String(row1.payment_method) === legs[1].method
    && String(row0.player_name || '') === String(playerName || '')
    && String(row1.player_name || '') === String(playerName || '');

  if (!sameTx) {
    res.status(409).json({
      success: false,
      code: 'IDEMPOTENCY_KEY_REUSED',
      error: 'Idempotency Key Was Already Used For A Different Transaction',
    });
    return true;
  }

  const attr0 = { ...saved0, ...await readCashierStaffAttribution(supabase, saved0, actorStaff) };
  const attr1 = { ...saved1, ...await readCashierStaffAttribution(supabase, saved1, actorStaff) };
  res.status(200).json({
    success: true,
    replayed: true,
    data: attr0,
    split_transactions: [attr0, attr1],
    player_totals: null,
  });
  return true;
}

export async function handleSplitTenderPost(supabase, req, res, {
  rawSplitTender,
  baseRow,
  parsedAmount,
  parsedChipCount,
  maxTxnAmount,
  linkedMemberId,
  actorStaff,
  normalizeRow,
  computeSessionTotals,
}) {
  const validation = validateSplitTenderInput(rawSplitTender, parsedAmount, baseRow.type, maxTxnAmount);
  if (!validation.ok) {
    return res.status(validation.status).json(validation.body);
  }
  const { legs } = validation;
  const leg0Key = `${baseRow.idempotency_key}:split:0`;
  const leg1Key = `${baseRow.idempotency_key}:split:1`;

  if (await replaySplitTenderIfPresent(supabase, res, {
    venueId: baseRow.venue_id,
    leg0Key,
    leg1Key,
    legs,
    type: baseRow.type,
    playerName: baseRow.player_name,
    actorStaff,
    normalizeRow,
  })) {
    return undefined;
  }

  const compLegIndex = legs.findIndex((l) => l.method === 'comp');
  if (compLegIndex >= 0 && !linkedMemberId) {
    return res.status(400).json({
      success: false,
      code: 'COMP_REQUIRES_MEMBER',
      error: 'Select A Member Card Before Redeeming Comps',
    });
  }

  if (linkedMemberId) {
    if (await enforceCashierMemberInflowGuard(supabase, res, {
      venueId: baseRow.venue_id,
      memberId: linkedMemberId,
      amount: roundMoney(parsedAmount),
      excludeIdempotencyKeys: [leg0Key, leg1Key],
    })) {
      return undefined;
    }
  }

  let compDeductedAmt = 0;
  if (compLegIndex >= 0) {
    const compResult = await verifyAndDeductMemberCompBalance(supabase, {
      venueId: baseRow.venue_id,
      memberId: linkedMemberId,
      amount: legs[compLegIndex].amount,
    });
    if (!compResult.ok) {
      return res.status(compResult.status).json(compResult.body);
    }
    compDeductedAmt = compResult.deductedAmount;
  }

  const totalRounded = roundMoney(parsedAmount);
  const leg0Chips = totalRounded > 0
    ? roundMoney(roundMoney(parsedChipCount) * (legs[0].amount / totalRounded))
    : 0;
  const leg1Chips = roundMoney(Math.max(0, roundMoney(parsedChipCount) - leg0Chips));

  const buildLegNotes = (idx) => (idx === compLegIndex
    ? attachCompDeductedTag(baseRow.notes, legs[idx].amount)
    : baseRow.notes);

  const legRows = [
    {
      ...baseRow,
      amount: legs[0].amount,
      chip_count: leg0Chips,
      payment_method: legs[0].method,
      notes: buildLegNotes(0),
      idempotency_key: leg0Key,
    },
    {
      ...baseRow,
      amount: legs[1].amount,
      chip_count: leg1Chips,
      payment_method: legs[1].method,
      notes: buildLegNotes(1),
      idempotency_key: leg1Key,
    },
  ];

  const insertRes = await supabase
    .from('commander_cash_transactions')
    .insert(legRows)
    .select();

  if (insertRes.error || !Array.isArray(insertRes.data) || insertRes.data.length < 2) {
    if (compDeductedAmt > 0) {
      await creditMemberCompBalance(supabase, {
        venueId: baseRow.venue_id,
        memberId: linkedMemberId,
        amount: compDeductedAmt,
      });
    }
    if (insertRes.error && String(insertRes.error.code) === '23505') {
      if (await replaySplitTenderIfPresent(supabase, res, {
        venueId: baseRow.venue_id,
        leg0Key,
        leg1Key,
        legs,
        type: baseRow.type,
        playerName: baseRow.player_name,
        actorStaff,
        normalizeRow,
      })) {
        return undefined;
      }
    }
    if (insertRes.error) throw insertRes.error;
    return res.status(500).json({ success: false, error: 'Failed To Record Split Tender Transaction' });
  }

  const ordered = [
    insertRes.data.find((r) => r.idempotency_key === leg0Key) || insertRes.data[0],
    insertRes.data.find((r) => r.idempotency_key === leg1Key) || insertRes.data[1],
  ];
  const savedLeg0 = normalizeRow(ordered[0]);
  const savedLeg1 = normalizeRow(ordered[1]);

  await Promise.all([
    logAction({ action: `cashier_${baseRow.type}`, category: 'cashier' }, {
      venueId: baseRow.venue_id,
      staffId: actorStaff.id,
      targetId: savedLeg0.id,
      targetType: 'commander_cash_transactions',
      targetName: baseRow.player_name,
      metadata: {
        amount: legs[0].amount,
        method: legs[0].method,
        table_number: baseRow.table_number,
        split_tender: true,
        split_leg: 1,
        split_total: totalRounded,
        ...(linkedMemberId ? { member_id: linkedMemberId } : {}),
      },
      req,
    }),
    logAction({ action: `cashier_${baseRow.type}`, category: 'cashier' }, {
      venueId: baseRow.venue_id,
      staffId: actorStaff.id,
      targetId: savedLeg1.id,
      targetType: 'commander_cash_transactions',
      targetName: baseRow.player_name,
      metadata: {
        amount: legs[1].amount,
        method: legs[1].method,
        table_number: baseRow.table_number,
        split_tender: true,
        split_leg: 2,
        split_total: totalRounded,
        ...(linkedMemberId ? { member_id: linkedMemberId } : {}),
      },
      req,
    }),
  ]);

  const playerTotals = await computeSessionTotals();
  const attrLeg0 = { ...savedLeg0, ...await readCashierStaffAttribution(supabase, savedLeg0, actorStaff) };
  const attrLeg1 = { ...savedLeg1, ...await readCashierStaffAttribution(supabase, savedLeg1, actorStaff) };

  return res.status(201).json({
    success: true,
    data: attrLeg0,
    split_transactions: [attrLeg0, attrLeg1],
    player_totals: playerTotals,
  });
}
