/** Buy-In, Cash-Out, Chip Fill, Table Credit and the no-sale drawer: one request, one receipt, one key. */
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { busEmit } from '../../../engine/EventBus';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { ATTEMPT_UNKNOWN_TEXT, ATTEMPT_RECORDED_TEXT } from '../../../lib/commander/moneyAttempt';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { formatCurrency, loadResilientWrite, buildStaffOverrideHeaders, loadCashierUtils, extractErrorMessage, CAGE_OPERATION_LABELS } from './cashierPageBasics';
import { freezeMoneyRequest } from './cashierMoneyRequest';
import { isIdExpiredStop, idExpiredOverrideFields } from './expiredIdStopClient';

export async function openDrawerNoSale(staff, { setMessage, actionLoading, setActionLoading }) {
  if (actionLoading) return;
  setActionLoading(true);
  try {
    const { kickLanCashDrawer, recordServerPrintAudit } = await import('../../../lib/commander/escposPrinter');
    const res = await kickLanCashDrawer();
    await recordServerPrintAudit({
      actionType: 'drawer_kick',
      kind: 'no_sale_drawer',
      title: 'No-Sale Cash Drawer Open',
      reason: 'PIN-Authorized No-Sale Cash Drawer Open',
      staffName: staff?.display_name || staff?.name || 'Staff',
      ok: Boolean(res?.kicked || res?.ok),
    }).catch(() => {});
    if (res?.kicked || res?.ok) {
      setMessage({ type: 'success', text: `Cash Drawer Opened (No Sale) By ${staff?.display_name || staff?.name || 'Staff'}` });
    } else {
      setMessage({ type: 'warning', text: res?.error || 'Could Not Pulse Cash Drawer - Check Star LAN Printer In Print Station' });
    }
  } catch {
    setMessage({ type: 'error', text: 'Cash Drawer Open Failed - Check Print Station Connection' });
  } finally {
    setActionLoading(false);
  }
}

// Buy-In Receipt (C-P0-2: safe error extraction & readJson)
export async function recordBuyIn(staff, {
  venueId, showClubFeatures, receiptOptions, setMessage, actionLoading, setActionLoading, selectedPlayer,
  setShowBuyIn, buyInAmount, setBuyInAmount, payMethod, splitTender = null, setSplitTender = null,
  activeSession = null, emitCustomerDisplay, fetchData, moneyAttemptsRef,
  trackAttempt, playSuccessSound, showSuccessPopup, onPrintFailed = null, onNetworkRetryAvailable = null,
  idExpiredOverride = null, onIdExpiredStop = null,
}) {
  if (actionLoading) return;
  const amt = parseFloat(buyInAmount);
  if (!Number.isFinite(amt) || amt <= 0) {
    setMessage({ type: 'error', text: 'Enter A Valid Amount' });
    return;
  }
  const validSplit = Array.isArray(splitTender) && splitTender.length === 2
    && splitTender.every((leg) => leg && typeof leg.method === 'string' && Number.isFinite(Number(leg.amount)) && Number(leg.amount) > 0)
    ? splitTender.map((leg) => ({ method: leg.method, amount: Math.round(Number(leg.amount) * 100) / 100 }))
    : null;
  setActionLoading(true);
  let recorded = false;
  const buyInLabel = `Buy-In ${formatCurrency(amt)}, ${selectedPlayer?.player_name || 'Walk-Up'}`;
  const attemptKey = moneyAttemptsRef.current.key([
    'buy_in', venueId, realMemberId(selectedPlayer), selectedPlayer?.player_name || 'Walk-Up', amt,
    validSplit ? JSON.stringify(validSplit) : payMethod,
  ]);
  const playerName = selectedPlayer?.player_name || 'Walk-Up';
  // Frozen now: a retry resends this, not what the form shows by then.
  const request = freezeMoneyRequest({
    url: '/api/commander/cashier',
    headers: { ...buildStaffOverrideHeaders(staff), 'X-Idempotency-Key': attemptKey },
    body: {
      venue_id: venueId,
      player_name: playerName,
      // The member card this buy-in is for, by id (the route verifies it
      // belongs to this room and ties the ledger row to it).
      ...(realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),
      ...(activeSession?.table_number ? { table_number: activeSession.table_number } : {}),
      ...(activeSession?.session_id ? { session_id: activeSession.session_id } : {}),
      type: 'buy_in',
      amount: amt,
      payment_method: validSplit ? validSplit[0].method : payMethod,
      ...(validSplit ? { split_tender: validSplit } : {}),
      ...idExpiredOverrideFields(idExpiredOverride),
      override_staff_session: staff?.sig ? staff : undefined,
    },
  });
  const retry = { key: attemptKey, label: buyInLabel, request, receipt: { type: 'buy_in', amount: amt } };
  try {
    const { resilientWrite } = await loadResilientWrite();
    const wr = await resilientWrite(
      request.url,
      { method: request.method, headers: request.headers, body: request.body },
      {
        actionType: 'cashier_tx',
        label: `Buy-In ${formatCurrency(amt)} (${playerName})`,
      }
    );
    // A queued buy-in travels with its key: it is settled here.
    const buyInKnown = moneyAttemptsRef.current.settle(wr.status, wr.queuedOffline || (wr.ok && wr.data?.success), attemptKey);
    trackAttempt(buyInKnown, buyInLabel, attemptKey);
    if (!buyInKnown) onNetworkRetryAvailable?.(retry);
    if (wr.queuedOffline) {
      setShowBuyIn(false);
      setMessage({ type: 'warning', text: `Offline - Buy-In (${formatCurrency(amt)}, ${playerName}) Queued For Auto-Sync` });
      return;
    }
    const json = wr.data;
    if (wr.ok && json?.success) {
      recorded = true;
      const saved = apiData(json);
      setMessage({ type: 'success', text: json.replayed ? `Buy-In Was Already Recorded Once, ${formatCurrency(amt)}, ${playerName}` : `Buy-In Recorded, ${formatCurrency(amt)}, ${playerName}` });
      setShowBuyIn(false);
      const { autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
      const printTx = {
        ...saved,
        type: 'buy_in',
        amount: amt,
        player_name: saved?.player_name || playerName,
        ...(validSplit ? { split_transactions: json.split_transactions || validSplit } : {}),
      };
      const printed = await autoPrintThermalReceipt(printTx, receiptOptions);
      if (!printed) {
        onPrintFailed?.(printTx);
        setMessage({ type: 'warning', text: 'Buy-In Recorded, Check Print Station Before Reprinting' });
      } else {
        onPrintFailed?.(null);
      }
      playSuccessSound();
      busEmit.celebration('confetti');
      showSuccessPopup({ title: 'Buy-In Recorded', amount: formatCurrency(amt), detail: playerName });
      const primaryTxId = saved?.id || saved?.transaction?.id || (Array.isArray(saved?.transactions) ? saved.transactions[0]?.id : null);
      const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, primaryTxId, venueId);
      const displayItems = validSplit
        ? validSplit.map((leg) => ({
            label: `Chip Buy-In (${cashTxPaymentMethodLabel(leg.method)})`,
            amount: leg.amount,
          }))
        : [{ label: 'Chip Buy-In', amount: amt }];
      emitCustomerDisplay({
        title: 'Buy-In Complete',
        playerName,
        compBalance: saved?.comp_balance_after ?? selectedPlayer?.comp_balance,
        timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
        items: displayItems,
        total: amt,
        status: 'completed',
        ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
      });
      setBuyInAmount('');
      setSplitTender?.(null);
      fetchData();
      broadcastChange('cashier');
      broadcastChange('members');
    } else if (buyInKnown && isIdExpiredStop(json) && onIdExpiredStop) {
      // Nothing was recorded: the cashier captures an updated ID or a manager overrides.
      setMessage({ type: 'error', text: extractErrorMessage(json, 'ID Expired') });
      onIdExpiredStop({ memberId: realMemberId(selectedPlayer), memberName: selectedPlayer?.player_name || '' });
    } else {
      setMessage({ type: 'error', text: buyInKnown ? extractErrorMessage(json, 'Transaction Failed') : ATTEMPT_UNKNOWN_TEXT });
    }
  } catch (err) {
    console.warn('Buy-in error:', err);
    if (!recorded) {
      moneyAttemptsRef.current.unanswered(attemptKey);
      trackAttempt(false, buyInLabel, attemptKey);
      onNetworkRetryAvailable?.(retry);
    }
    setMessage(recorded ? { type: 'warning', text: ATTEMPT_RECORDED_TEXT } : { type: 'error', text: ATTEMPT_UNKNOWN_TEXT });
  } finally {
    setActionLoading(false);
  }
}

// Cash-Out, Table Chip Fill, Table Credit (P1 Cage Operations)
export async function recordCageOperation(payload, staff, {
  venueId, receiptOptions, setMessage, actionLoading, setActionLoading, setCageOpMode, emitCustomerDisplay,
  fetchData, moneyAttemptsRef, trackAttempt, playSuccessSound, showSuccessPopup,
  onPrintFailed = null, onNetworkRetryAvailable = null, idExpiredOverride = null, onIdExpiredStop = null,
}) {
  if (actionLoading) return;
  const amt = parseFloat(payload?.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    setMessage({ type: 'error', text: 'Enter A Valid Amount' });
    return;
  }
  setActionLoading(true);
  let recorded = false;
  const operationLabel = `${CAGE_OPERATION_LABELS[payload.type] || 'Cage Operation'} ${formatCurrency(amt)}, ${payload.player_name}`;
  const attemptKey = moneyAttemptsRef.current.key([
    payload.type, venueId, payload.member_id || null, payload.player_name, payload.table_number || null, amt, payload.payment_method || 'cash',
  ]);
  // One key per operation until its outcome is known, and one frozen request: a retry is one row.
  const request = freezeMoneyRequest({
    url: '/api/commander/cashier',
    headers: { ...buildStaffOverrideHeaders(staff), 'X-Idempotency-Key': attemptKey },
    body: {
      venue_id: venueId,
      player_name: payload.player_name,
      // Set by the dialog only for a player operation with a member card selected.
      ...(payload.member_id ? { member_id: payload.member_id } : {}),
      ...(payload.session_id ? { session_id: payload.session_id } : {}),
      table_number: payload.table_number || null,
      type: payload.type,
      amount: amt,
      payment_method: payload.payment_method || 'cash',
      notes: payload.notes || null,
      ...idExpiredOverrideFields(idExpiredOverride),
      override_staff_session: staff?.sig ? staff : undefined,
    },
  });
  const retry = { key: attemptKey, label: operationLabel, request, receipt: { type: payload.type, amount: amt } };
  try {
    const res = await commanderFetch(request.url, { method: request.method, headers: request.headers, body: request.body });
    const json = await readJson(res);
    const outcomeKnown = moneyAttemptsRef.current.settle(res.status, res.ok && json?.success, attemptKey);
    trackAttempt(outcomeKnown, operationLabel, attemptKey);
    if (!outcomeKnown) onNetworkRetryAvailable?.(retry);
    if (res.ok && json?.success) {
      recorded = true;
      const saved = apiData(json);
      setCageOpMode(null);
      const { getTxDisplayMeta, autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
      const meta = getTxDisplayMeta({ type: payload.type });
      setMessage({ type: 'success', text: `${meta.label} ${json.replayed ? 'Was Already Recorded Once' : 'Recorded'}, ${formatCurrency(amt)}, ${payload.player_name}` });
      const printTx = {
        ...saved,
        type: payload.type,
        amount: amt,
        player_name: saved?.player_name || payload.player_name,
      };
      const printed = await autoPrintThermalReceipt(printTx, receiptOptions);
      if (!printed) {
        onPrintFailed?.(printTx);
        setMessage({ type: 'warning', text: `${meta.label} Recorded, Check Print Station Before Reprinting` });
      } else {
        onPrintFailed?.(null);
      }
      playSuccessSound();
      showSuccessPopup({ title: `${meta.label} Recorded`, amount: formatCurrency(amt), detail: payload.player_name });
      if (payload.type === 'cash_out') {
        const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, saved?.id || saved?.transaction?.id, venueId);
        emitCustomerDisplay({
          title: `${meta.label} Complete`,
          playerName: payload.player_name,
          items: [{ label: meta.label, amount: amt }],
          total: amt,
          status: 'completed',
          ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
        });
      }
      fetchData();
      broadcastChange('cashier');
      broadcastChange('members');
    } else if (outcomeKnown && isIdExpiredStop(json) && onIdExpiredStop) {
      setMessage({ type: 'error', text: extractErrorMessage(json, 'ID Expired') });
      onIdExpiredStop({ memberId: payload.member_id || null, memberName: payload.player_name || '' });
    } else {
      setMessage({ type: 'error', text: outcomeKnown ? extractErrorMessage(json, 'Cage Operation Failed') : ATTEMPT_UNKNOWN_TEXT });
    }
  } catch (err) {
    console.warn('Cage operation error:', err);
    if (!recorded) {
      moneyAttemptsRef.current.unanswered(attemptKey);
      trackAttempt(false, operationLabel, attemptKey);
      onNetworkRetryAvailable?.(retry);
    }
    setMessage(recorded ? { type: 'warning', text: ATTEMPT_RECORDED_TEXT } : { type: 'error', text: ATTEMPT_UNKNOWN_TEXT });
  } finally {
    setActionLoading(false);
  }
}

export async function saveOpeningBank(amount, staff, {
  venueId, savingOpeningBank, setSavingOpeningBank, pendingBankClearRef, setMessage, fetchData,
}) {
  if (savingOpeningBank) return;
  setSavingOpeningBank(true);
  try {
    const res = await commanderFetch('/api/commander/cashier', {
      method: 'PATCH',
      headers: buildStaffOverrideHeaders(staff),
      body: JSON.stringify({
        venue_id: venueId,
        action: 'set_opening_bank',
        opening_bank: amount,
        override_staff_session: staff?.sig ? staff : undefined,
      }),
    });
    const json = await readJson(res);
    if (apiFailed(res, json)) {
      setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Save Opening Bank') });
      return;
    }
    pendingBankClearRef.current?.();
    pendingBankClearRef.current = null;
    setMessage({ type: 'success', text: `Opening Bank Saved: ${formatCurrency(amount)}` });
    await fetchData();
    broadcastChange('cashier');
    broadcastChange('settings');
  } catch {
    setMessage({ type: 'error', text: 'Could Not Save Opening Bank' });
  } finally {
    setSavingOpeningBank(false);
  }
}
