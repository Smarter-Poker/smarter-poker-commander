// @ts-check
/**
 * Cashier Split-Tender Settlement & Idempotent Replay (extracted from cashierInflowGuards.js).
 */
import crypto from 'node:crypto';
import { redeemMemberComp, undoCompRedemption } from './cashierCompLedger';
import { readCashierStaffAttribution } from '../cashierReceiptDetails.server';
import { logAction } from '@smarter-poker/commander-shared/lib/commander/audit.js';
import { attachCompDeductedTag, roundMoney, validateSplitTenderInput } from './cashierSaleRules';
import { memberTagFor, placeMemberTag } from '../cashMemberTag';
import { enforceCashierMemberInflowGuard } from './cashierInflowGuards';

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
  const buildLegNotes = (idx) => {
    const taggedNotes = linkedMemberId ? placeMemberTag(baseRow.notes, memberTagFor(linkedMemberId)) : baseRow.notes;
    return idx === compLegIndex
      ? attachCompDeductedTag(taggedNotes, legs[idx].amount)
      : taggedNotes;
  };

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
    split_transactions: [attr0_alias(attrLeg0), attr0_alias(attrLeg1)],
    player_totals: playerTotals,
  });
}

/** @template T @param {T} x @returns {T} */
const attr0_alias = (x) => x;
