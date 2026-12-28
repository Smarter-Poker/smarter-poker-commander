// @ts-check
/**
 * Cashier Inflow & Settlement Guardrails (Phase 3): RG checks, split_tender, and payout dual custody.
 */
import crypto from 'node:crypto';
import { businessDateKey, businessDayRange } from '../businessDate';
import { fetchVenueBusinessContext } from '../venueTimeZone';
import { refuseWithoutDualCustody } from '../dualCustody';
import { readSnapshotRows } from '../cageReport';
import { PROMO_PAYOUT_PREFIX } from '../cageTags';
import { memberTagFor } from '../cashMemberTag';
import { redeemMemberComp, undoCompRedemption } from './cashierCompLedger';
import { readCashierStaffAttribution } from '../cashierReceiptDetails.server';
import { broadcastTableSync } from '../tableTabletAuth';
import { logAction } from '../audit';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
} from '../selfExclusionGuard';
import {
  INFLOW_RG_TYPES, attachCompDeductedTag, evaluateMemberStatusOrNotes, highDollarCashOutRefusal, refusal,
  resolvePayoutDualCustodyThreshold, roundMoney, validateSplitTenderInput,
} from './cashierSaleRules';

// The pure half lives in cashierSaleRules.js, which the practice cashier shares.
export {
  DEFAULT_PAYOUT_DUAL_CUSTODY_THRESHOLD, INFLOW_RG_TYPES, attachCompDeductedTag, resolvePayoutDualCustodyThreshold,
  roundMoney, stripForgedCompTags, validateSplitTenderInput,
} from './cashierSaleRules';

const GLOBAL_EXCLUSION_SCOPES = new Set(['network', 'global', 'all']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {Record<string, any> | null | undefined} tx
 * @returns {string}
 */
function classifyTxForSpend(tx) {
  if (!tx) return 'buy_in';
  if (tx.type === 'chip_fill' || tx.type === 'table_credit') return tx.type;
  const notes = String(tx.notes || '');
  if (notes.startsWith('[CHIP FILL]')) return 'chip_fill';
  if (notes.startsWith('[TABLE CREDIT]')) return 'table_credit';
  if (notes.startsWith(PROMO_PAYOUT_PREFIX)) return 'promo_payout';
  return tx.type || 'buy_in';
}

/**
 * @param {Array<Record<string, any>>} transactions
 */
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

  /** @param {Array<Record<string, any>>} list */
  const sum = (list) => roundMoney(list.reduce((s, t) => s + (parseFloat(String(t.amount ?? 0)) || 0), 0));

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

/**
 * @param {any} supabase
 * @param {number | string} venueId
 * @param {string | null | undefined} prepaidMemberId
 */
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
            broadcastTableSync(/** @type {any} */ ({
              venueId,
              tableNumber: s.table_number,
              reason: 'member_card_time_updated',
            })),
          ),
        );
      }
    }
    if (broadcastPromises.length > 0) {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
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
    const errObj = /** @type {any} */ (syncErr);
    console.warn('[cashier] table sync notification warning:', errObj?.message || errObj);
  }
}

/**
 * @param {any} supabase
 * @param {any} res
 * @param {{
 *   venueId: number | string,
 *   amount: number | string,
 *   actorStaff: any,
 *   terminalStaff?: any,
 *   req?: any,
 *   approvalOut?: Record<string, any> | null,
 * }} params
 * @returns {Promise<boolean>}
 */
export async function refuseHighDollarCashOut(supabase, res, {
  venueId,
  amount,
  actorStaff,
  terminalStaff = null,
  req = null,
  approvalOut = null,
}) {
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
  const refused = highDollarCashOutRefusal(amount, threshold);
  if (!refused) return false;
  return await refuseWithoutDualCustody(supabase, res, {
    venueId,
    amount,
    actorStaff,
    terminalStaff,
    req,
    what: 'A High-Dollar Cash-Out',
    forceDualCustody: true,
    inclusive: true,
    customThreshold: threshold,
    refusalBody: refused.body,
    approvalOut,
  });
}

/**
 * @param {Record<string, any> | null | undefined} row
 * @param {number | string | null | undefined} venueId
 * @returns {boolean}
 */
function exclusionAppliesToVenueOrGlobal(row, venueId) {
  if (!row) return false;
  const scope = String(row.scope || '').trim().toLowerCase();
  if (GLOBAL_EXCLUSION_SCOPES.has(scope)) return true;
  if (!scope && (row.venue_id === null || row.venue_id === undefined || row.venue_id === '')) {
    return true;
  }
  return exclusionAppliesToVenue(row, venueId);
}

function rgUnavailableResult() {
  return refusal(503, 'EXCLUSION_CHECK_UNAVAILABLE', 'Could Not Verify Responsible Gaming Eligibility. Please Retry.');
}

/**
 * @param {any} supabase
 * @param {string} table
 * @param {string} selectPrimary
 * @param {string | null} selectFallback
 * @param {string} column
 * @param {Array<string>} ids
 * @param {{ allowMissingColumn?: boolean }} [options]
 * @returns {Promise<{ rows: Array<Record<string, any>>, error: any }>}
 */
async function queryTableByIds(supabase, table, selectPrimary, selectFallback, column, ids, { allowMissingColumn = false } = {}) {
  if (!ids || ids.length === 0) return { rows: [], error: null };
  /** @param {string} cols */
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
 *
 * @param {any} supabase
 * @param {{
 *   venueId?: number | string | null,
 *   memberId?: string | null,
 *   userId?: string | null,
 *   sessionId?: string | null,
 *   amount?: number | string,
 *   excludeIdempotencyKeys?: Array<string>,
 * }} [params]
 * @returns {Promise<{ ok: boolean, status?: number, body?: { success: boolean, code?: string, error: string } }>}
 */
export async function checkCashierMemberInflowEligibility(
  supabase,
  { venueId = null, memberId = null, userId = null, sessionId = null, amount = 0, excludeIdempotencyKeys = [] } = {},
) {
  const cleanMemberId = typeof memberId === 'string' && UUID_PATTERN.test(memberId.trim())
    ? memberId.trim().toLowerCase()
    : null;
  const cleanUserId = typeof userId === 'string' && UUID_PATTERN.test(userId.trim())
    ? userId.trim().toLowerCase()
    : null;
  const cleanSessionId = typeof sessionId === 'string' && UUID_PATTERN.test(sessionId.trim())
    ? sessionId.trim().toLowerCase()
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

    // 2. Check commander_spending_limits across player_id and member_id across ALL 6 RG dimensions (strictest Math.min)
    const [limByPlayer, limByMember] = await Promise.all([
      queryTableByIds(supabase, 'commander_spending_limits', '*', '*', 'player_id', playerIds),
      queryTableByIds(supabase, 'commander_spending_limits', '*', '*', 'member_id', memberIds, { allowMissingColumn: true }),
    ]);

    if (limByPlayer.error || limByMember.error) {
      const err = limByPlayer.error || limByMember.error;
      console.error('[cashier/rg] spending limits lookup error:', err.message || err);
      return rgUnavailableResult();
    }

    const seenLimKeys = new Set();
    const activeRows = [];
    for (const row of [...limByPlayer.rows, ...limByMember.rows]) {
      if (!row || row.enabled === false) continue;
      const k = row.id ? String(row.id) : JSON.stringify([row.player_id || '', row.member_id || '']);
      if (seenLimKeys.has(k)) continue;
      seenLimKeys.add(k);
      activeRows.push(row);
    }

    /**
     * @param {Array<string>} keys
     * @param {(n: number) => number} [roundFn]
     * @returns {number | null}
     */
    const strictestPositive = (keys, roundFn = roundMoney) => {
      const vals = [];
      for (const row of activeRows) {
        for (const k of keys) {
          const n = Number(row[k]);
          if (Number.isFinite(n) && n > 0) vals.push(roundFn(n));
        }
      }
      return vals.length > 0 ? Math.min(...vals) : null;
    };

    const dailyLimit = strictestPositive(['daily_limit']);
    const weeklyLimit = strictestPositive(['weekly_limit']);
    const monthlyLimit = strictestPositive(['monthly_limit']);
    const buyInLimit = strictestPositive(['buy_in_limit', 'session_limit']);
    const lossLimit = strictestPositive(['loss_limit']);
    const timeLimitHours = strictestPositive(['time_limit_hours', 'session_duration_limit'], (n) => Math.round(n * 100) / 100);

    const parsedAmount = roundMoney(Number(amount) || 0);
    const excludeSet = new Set((excludeIdempotencyKeys || []).filter(Boolean).map(String));

    // Dimension 4: Per-transaction / session buy-in limit
    if (buyInLimit !== null) {
      if (parsedAmount > buyInLimit + 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Session Buy-In Limit Reached For This Member');
      }
      if (cleanSessionId) {
        const { data: sessRows, error: sessTxErr } = await supabase
          .from('commander_cash_transactions')
          .select('id, type, amount, notes, voided_at, idempotency_key')
          .eq('venue_id', venueId)
          .eq('session_id', cleanSessionId)
          .limit(500);
        if (sessTxErr) {
          console.error('[cashier/rg] session spend lookup error:', sessTxErr.message || sessTxErr);
          return rgUnavailableResult();
        }
        let sessionSpent = 0;
        for (const tx of sessRows || []) {
          if (!tx || tx.voided_at || tx.type === 'void') continue;
          if (tx.idempotency_key && excludeSet.has(String(tx.idempotency_key))) continue;
          if (INFLOW_RG_TYPES.has(classifyTxForSpend(tx))) {
            sessionSpent = roundMoney(sessionSpent + (parseFloat(tx.amount) || 0));
          }
        }
        if (roundMoney(sessionSpent + parsedAmount) > buyInLimit + 1e-6) {
          return refusal(403, 'LIMIT_EXCEEDED', 'Session Buy-In Limit Reached For This Member');
        }
      }
    }

    // Dimensions 1, 2, 3, 5: Daily, Weekly, Monthly, and Net Loss limits
    if (dailyLimit !== null || weeklyLimit !== null || monthlyLimit !== null || lossLimit !== null) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const todayKey = businessDateKey(new Date(nowMs), timeZone, rolloverHour);
      const day = businessDayRange(todayKey, timeZone, rolloverHour) || {
        start: new Date(nowMs - 24 * 60 * 60 * 1000).toISOString(),
        end: new Date(nowMs + 24 * 60 * 60 * 1000).toISOString(),
      };
      const dayStartMs = new Date(day.start).getTime();
      const dayEndMs = new Date(day.end).getTime();
      const oneDayMs = 24 * 60 * 60 * 1000;
      const sevenDaysAgoMs = nowMs - 7 * oneDayMs;
      const thirtyDaysAgoMs = nowMs - 30 * oneDayMs;
      const needsExtendedWindow = weeklyLimit !== null || monthlyLimit !== null;
      const windowStartIso = monthlyLimit !== null
        ? new Date(thirtyDaysAgoMs).toISOString()
        : weeklyLimit !== null
        ? new Date(sevenDaysAgoMs).toISOString()
        : day.start;

      let cashierToday = 0;
      let cashierWeek = 0;
      let cashierMonth = 0;
      let cashOutToday = 0;
      const seenTxIds = new Set();

      /**
       * @param {Record<string, any> | null | undefined} tx
       * @param {string | null} [requireNoteTagLower]
       */
      const accumulateTxRow = (tx, requireNoteTagLower = null) => {
        if (!tx || tx.voided_at || tx.type === 'void') return;
        if (tx.idempotency_key && excludeSet.has(String(tx.idempotency_key))) return;
        if (requireNoteTagLower && !String(tx.notes || '').toLowerCase().includes(requireNoteTagLower)) return;
        const rowKey = tx.id !== undefined && tx.id !== null ? String(tx.id) : null;
        if (rowKey) {
          if (seenTxIds.has(rowKey)) return;
          seenTxIds.add(rowKey);
        }
        const kind = classifyTxForSpend(tx);
        const amt = parseFloat(tx.amount) || 0;
        const hasCreated = Boolean(tx.created_at);
        const txMs = hasCreated ? new Date(tx.created_at).getTime() : NaN;
        const inToday = !hasCreated ? !needsExtendedWindow : (Number.isFinite(txMs) && txMs >= dayStartMs && txMs < dayEndMs);
        const inWeek = !hasCreated ? true : (Number.isFinite(txMs) && txMs >= sevenDaysAgoMs);
        const inMonth = !hasCreated ? true : (Number.isFinite(txMs) && txMs >= thirtyDaysAgoMs);

        if (INFLOW_RG_TYPES.has(kind)) {
          if (inToday) cashierToday = roundMoney(cashierToday + amt);
          if (inWeek) cashierWeek = roundMoney(cashierWeek + amt);
          if (inMonth) cashierMonth = roundMoney(cashierMonth + amt);
        } else if (kind === 'cash_out' && inToday) {
          cashOutToday = roundMoney(cashOutToday + amt);
        }
      };

      for (const targetMemberId of memberIds) {
        const expectedTagLower = `[member:${targetMemberId.toLowerCase()}]`;
        const rows = await readSnapshotRows(() => {
          let q = supabase
            .from('commander_cash_transactions')
            .select('id, type, amount, notes, voided_at, idempotency_key, created_at')
            .eq('venue_id', venueId)
            .gte('created_at', windowStartIso);
          if (!needsExtendedWindow) q = q.lt('created_at', day.end);
          return q.like('notes', `%${memberTagFor(targetMemberId)}%`);
        });
        for (const tx of rows || []) accumulateTxRow(tx, expectedTagLower);
      }

      /**
       * @param {string} col
       * @param {Array<string>} ids
       */
      const queryDirectCashColumn = async (col, ids) => {
        if (!ids || ids.length === 0) return;
        let q = supabase.from('commander_cash_transactions')
          .select('id, type, amount, notes, voided_at, idempotency_key, created_at')
          .eq('venue_id', venueId).in(col, ids).gte('created_at', windowStartIso);
        if (!needsExtendedWindow) q = q.lt('created_at', day.end);
        const { data: colRows, error: colErr } = await q.limit(500);
        if (colErr) {
          if (String(colErr.code || '') === '42703') return;
          throw colErr;
        }
        for (const tx of colRows || []) accumulateTxRow(tx, null);
      };
      await queryDirectCashColumn('member_id', memberIds);
      await queryDirectCashColumn('player_id', playerIds);

      let sessionToday = 0;
      let sessionWeek = 0;
      let sessionMonth = 0;
      if (playerIds.length > 0 && (needsExtendedWindow || memberIds.length === 0)) {
        const { data: appSessions, error: appSessErr } = await supabase
          .from('commander_player_sessions')
          .select('id, total_buyin, check_in_at')
          .in('player_id', playerIds)
          .gte('check_in_at', new Date(thirtyDaysAgoMs).toISOString())
          .limit(500);
        if (appSessErr && String(appSessErr.code || '') !== '42P01') {
          console.error('[cashier/rg] player sessions spend lookup error:', appSessErr.message || appSessErr);
          return rgUnavailableResult();
        }
        for (const s of appSessions || []) {
          const buyin = roundMoney(Number(s?.total_buyin) || 0);
          if (buyin <= 0) continue;
          const ts = s?.check_in_at ? new Date(s.check_in_at).getTime() : nowMs;
          if (ts >= thirtyDaysAgoMs) sessionMonth = roundMoney(sessionMonth + buyin);
          if (ts >= sevenDaysAgoMs) sessionWeek = roundMoney(sessionWeek + buyin);
          if (ts >= dayStartMs || nowMs - ts <= oneDayMs) sessionToday = roundMoney(sessionToday + buyin);
        }
      }

      const spentToday = Math.max(cashierToday, sessionToday);
      const spentWeek = Math.max(cashierWeek, sessionWeek);
      const spentMonth = Math.max(cashierMonth, sessionMonth);

      if (dailyLimit !== null && roundMoney(spentToday + parsedAmount) > dailyLimit + 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Daily Spending Limit Reached For This Member');
      }
      if (weeklyLimit !== null && roundMoney(spentWeek + parsedAmount) > weeklyLimit + 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Weekly Spending Limit Reached For This Member');
      }
      if (monthlyLimit !== null && roundMoney(spentMonth + parsedAmount) > monthlyLimit + 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Monthly Spending Limit Reached For This Member');
      }
      if (lossLimit !== null) {
        const projectedNetLoss = roundMoney(Math.max(0, spentToday + parsedAmount - cashOutToday));
        if (projectedNetLoss > lossLimit + 1e-6) {
          return refusal(403, 'LIMIT_EXCEEDED', 'Daily Loss Limit Reached For This Member');
        }
      }
    }

    // Dimension 6: Time limit (hours played in rolling 24h / current business day)
    if (timeLimitHours !== null) {
      const oneDayAgoIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
      let tableMinutes = 0;
      let appMinutes = 0;

      if (memberIds.length > 0) {
        const { data: tableSeats, error: seatErr } = await supabase
          .from('commander_table_sessions')
          .select('id, started_at, ended_at')
          .eq('venue_id', venueId)
          .in('member_id', memberIds)
          .gte('started_at', oneDayAgoIso)
          .limit(200);
        if (seatErr) {
          console.error('[cashier/rg] table sessions time limit lookup error:', seatErr.message || seatErr);
          return rgUnavailableResult();
        }
        for (const seat of tableSeats || []) {
          const startMs = seat?.started_at ? new Date(seat.started_at).getTime() : 0;
          const endMs = seat?.ended_at ? new Date(seat.ended_at).getTime() : nowMs;
          if (startMs > 0 && endMs > startMs) {
            tableMinutes += Math.round((endMs - startMs) / 60000);
          }
        }
      }

      if (playerIds.length > 0) {
        const { data: playerSeats, error: pSeatErr } = await supabase
          .from('commander_player_sessions')
          .select('id, check_in_at, check_out_at, total_time_minutes')
          .in('player_id', playerIds)
          .gte('check_in_at', oneDayAgoIso)
          .limit(200);
        if (pSeatErr && String(pSeatErr.code || '') !== '42P01') {
          console.error('[cashier/rg] player sessions time limit lookup error:', pSeatErr.message || pSeatErr);
          return rgUnavailableResult();
        }
        for (const s of playerSeats || []) {
          const rec = Number(s?.total_time_minutes);
          if (Number.isFinite(rec) && rec > 0) {
            appMinutes += rec;
          } else {
            const startMs = s?.check_in_at ? new Date(s.check_in_at).getTime() : 0;
            const endMs = s?.check_out_at ? new Date(s.check_out_at).getTime() : nowMs;
            if (startMs > 0 && endMs > startMs) appMinutes += Math.round((endMs - startMs) / 60000);
          }
        }
      }

      const playedMinutes = Math.max(tableMinutes, appMinutes);
      if (playedMinutes >= timeLimitHours * 60 - 1e-6) {
        return refusal(403, 'LIMIT_EXCEEDED', 'Daily Playing Time Limit Reached For This Member');
      }
    }

    return { ok: true };
  } catch (err) {
    const errObj = /** @type {any} */ (err);
    console.error('[cashier/rg] unexpected RG eligibility failure:', errObj?.message || errObj);
    return rgUnavailableResult();
  }
}

/**
 * @param {any} supabase
 * @param {any} res
 * @param {Parameters<typeof checkCashierMemberInflowEligibility>[1]} params
 * @returns {Promise<boolean>}
 */
export async function enforceCashierMemberInflowGuard(supabase, res, params) {
  const verdict = await checkCashierMemberInflowEligibility(supabase, params);
  if (!verdict.ok) {
    res.status(verdict.status || 403).json(verdict.body);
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
/**
 * @param {any} supabase
 * @param {any} res
 * @param {Parameters<typeof checkCashierMemberInflowEligibility>[1]} params
 * @param {{ afterTheFact?: boolean }} [options]
 */
export async function guardCashierMemberInflow(supabase, res, params, { afterTheFact = false } = {}) {
  if (!afterTheFact) return { answered: await enforceCashierMemberInflowGuard(supabase, res, params), flag: null };
  const verdict = await checkCashierMemberInflowEligibility(supabase, params);
  if (!verdict.ok && (verdict.status || 0) >= 500) {
    res.status(verdict.status || 503).json(verdict.body);
    return { answered: true, flag: null };
  }
  return { answered: false, flag: verdict.ok ? null : (verdict.body?.code || 'RG_REFUSED') };
}

/**
 * @param {any} supabase
 * @param {any} res
 * @param {{
 *   venueId: number | string,
 *   leg0Key: string,
 *   leg1Key: string,
 *   legs: Array<{ method: string, amount: number }>,
 *   type: string,
 *   playerName: string | null | undefined,
 *   actorStaff: any,
 *   normalizeRow: (row: any) => any,
 * }} params
 * @returns {Promise<boolean>}
 */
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

/**
 * @param {any} supabase
 * @param {any} req
 * @param {any} res
 * @param {{
 *   rawSplitTender: any,
 *   baseRow: Record<string, any>,
 *   parsedAmount: number,
 *   parsedChipCount: number,
 *   maxTxnAmount: number,
 *   linkedMemberId: string | null | undefined,
 *   actorStaff: any,
 *   normalizeRow: (row: any) => any,
 *   computeSessionTotals: () => Promise<any>,
 * }} params
 */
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
      sessionId: baseRow.session_id,
      amount: roundMoney(parsedAmount),
      excludeIdempotencyKeys: [leg0Key, leg1Key],
    })) {
      return undefined;
    }
  }

  const legIds = [crypto.randomUUID(), crypto.randomUUID()];
  /** @type {any} */
  let redemption = null;
  if (compLegIndex >= 0) {
    const compRes = await redeemMemberComp(supabase, {
      venueId: baseRow.venue_id,
      memberId: linkedMemberId,
      amount: legs[compLegIndex].amount,
      txId: legIds[compLegIndex],
      actor: actorStaff,
    });
    if (compRes.ok === false) {
      return res.status(compRes.status).json(compRes.body);
    }
    redemption = compRes;
  }

  const totalRounded = roundMoney(parsedAmount);
  const leg0Chips = totalRounded > 0
    ? roundMoney(roundMoney(parsedChipCount) * (legs[0].amount / totalRounded))
    : 0;
  const leg1Chips = roundMoney(Math.max(0, roundMoney(parsedChipCount) - leg0Chips));

  /** @param {number} idx */
  const buildLegNotes = (idx) => (idx === compLegIndex
    ? attachCompDeductedTag(baseRow.notes, legs[idx].amount)
    : baseRow.notes);

  const legRows = [
    {
      ...baseRow,
      id: legIds[0],
      amount: legs[0].amount,
      chip_count: leg0Chips,
      payment_method: legs[0].method,
      notes: buildLegNotes(0),
      idempotency_key: leg0Key,
    },
    {
      ...baseRow,
      id: legIds[1],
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
    await undoCompRedemption(supabase, { venueId: baseRow.venue_id, redemption, actor: actorStaff });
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
    data: { ...attrLeg0, ...(redemption ? { comp_balance_after: redemption.newBalance } : {}) },
    split_transactions: [attrLeg0, attrLeg1],
    player_totals: playerTotals,
  });
}
