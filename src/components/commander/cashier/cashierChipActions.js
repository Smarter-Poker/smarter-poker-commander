/** Buy-In, Cash-Out, Chip Fill, Table Credit and the no-sale drawer: one request, one receipt, one key. */
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { busEmit } from '../../../engine/EventBus';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { ATTEMPT_UNKNOWN_TEXT, ATTEMPT_RECORDED_TEXT } from '../../../lib/commander/moneyAttempt';
import { formatCurrency, loadResilientWrite, buildStaffOverrideHeaders, loadCashierUtils, extractErrorMessage, CAGE_OPERATION_LABELS } from './cashierPageBasics';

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
  setShowBuyIn, buyInAmount, setBuyInAmount, payMethod, emitCustomerDisplay, fetchData, moneyAttemptsRef,
  trackAttempt, playSuccessSound, showSuccessPopup,
}) {
  if (actionLoading) return;
  const amt = parseFloat(buyInAmount);
  if (!Number.isFinite(amt) || amt <= 0) {
    setMessage({ type: 'error', text: 'Enter A Valid Amount' });
    return;
  }
  setActionLoading(true);
  let recorded = false;
  const buyInLabel = `Buy-In ${formatCurrency(amt)}, ${selectedPlayer?.player_name || 'Walk-Up'}`;
  try {
    const playerName = selectedPlayer?.player_name || 'Walk-Up';
    const { resilientWrite } = await loadResilientWrite();
    const wr = await resilientWrite(
      '/api/commander/cashier',
      {
        method: 'POST',
        headers: {
          ...buildStaffOverrideHeaders(staff),
          'X-Idempotency-Key': moneyAttemptsRef.current.key(['buy_in', venueId, realMemberId(selectedPlayer), playerName, amt, payMethod]),
        },
        body: {
          venue_id: venueId,
          player_name: playerName,
          // The member card this buy-in is for, by id (the route verifies it
          // belongs to this room and ties the ledger row to it).
          ...(realMemberId(selectedPlayer) ? { member_id: realMemberId(selectedPlayer) } : {}),
          type: 'buy_in',
          amount: amt,
          payment_method: payMethod,
          override_staff_session: staff?.sig ? staff : undefined,
        },
      },
      {
        actionType: 'cashier_tx',
        label: `Buy-In ${formatCurrency(amt)} (${playerName})`,
      }
    );
    // A queued buy-in travels with its key: it is settled here.
    const buyInKnown = moneyAttemptsRef.current.settle(wr.status, wr.queuedOffline || (wr.ok && wr.data?.success));
    trackAttempt(buyInKnown, buyInLabel);
    if (wr.queuedOffline) {
      setShowBuyIn(false);
      setMessage({ type: 'warning', text: `Offline - Buy-In (${formatCurrency(amt)}, ${playerName}) Queued For Auto-Sync` });
      return;
    }
    const res = wr.res;
    const json = wr.data;
    if (wr.ok && json?.success) {
      recorded = true;
      const saved = apiData(json);
      setMessage({ type: 'success', text: json.replayed ? `Buy-In Was Already Recorded Once, ${formatCurrency(amt)}, ${playerName}` : `Buy-In Recorded, ${formatCurrency(amt)}, ${playerName}` });
      setShowBuyIn(false);
      const { autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
      const printed = await autoPrintThermalReceipt({
        ...saved,
        type: 'buy_in',
      }, receiptOptions);
      if (!printed) {
        setMessage({ type: 'warning', text: 'Buy-In Recorded, Check Print Station Before Reprinting' });
      }
      playSuccessSound();
      busEmit.celebration('confetti');
      showSuccessPopup({ title: 'Buy-In Recorded', amount: formatCurrency(amt), detail: playerName });
      const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, saved?.id || saved?.transaction?.id, venueId);
      emitCustomerDisplay({
        title: 'Buy-In Complete',
        playerName,
        compBalance: selectedPlayer?.comp_balance,
        timeRemainingMinutes: showClubFeatures ? selectedPlayer?.time_balance_minutes ?? null : null,
        items: [{ label: 'Chip Buy-In', amount: amt }],
        total: amt,
        status: 'completed',
        ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
      });
      setBuyInAmount('');
      fetchData();
      broadcastChange('members');
    } else {
      setMessage({ type: 'error', text: buyInKnown ? extractErrorMessage(json, 'Transaction Failed') : ATTEMPT_UNKNOWN_TEXT });
    }
  } catch (err) {
    console.warn('Buy-in error:', err);
    if (!recorded) trackAttempt(false, buyInLabel);
    setMessage(recorded ? { type: 'warning', text: ATTEMPT_RECORDED_TEXT } : { type: 'error', text: ATTEMPT_UNKNOWN_TEXT });
  } finally {
    setActionLoading(false);
  }
}

// Cash-Out, Table Chip Fill, Table Credit (P1 Cage Operations)
export async function recordCageOperation(payload, staff, {
  venueId, receiptOptions, setMessage, actionLoading, setActionLoading, setCageOpMode, emitCustomerDisplay,
  fetchData, moneyAttemptsRef, trackAttempt, playSuccessSound, showSuccessPopup,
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
  try {
    const res = await commanderFetch('/api/commander/cashier', {
      method: 'POST',
      // One key per operation until its outcome is known: a retry is one row.
      headers: {
        ...buildStaffOverrideHeaders(staff),
        'X-Idempotency-Key': moneyAttemptsRef.current.key([
          payload.type, venueId, payload.member_id || null, payload.player_name, payload.table_number || null, amt, payload.payment_method || 'cash',
        ]),
      },
      body: JSON.stringify({
        venue_id: venueId,
        player_name: payload.player_name,
        // Set by the dialog only for a player operation with a member card selected.
        ...(payload.member_id ? { member_id: payload.member_id } : {}),
        table_number: payload.table_number || null,
        type: payload.type,
        amount: amt,
        payment_method: payload.payment_method || 'cash',
        notes: payload.notes || null,
        override_staff_session: staff?.sig ? staff : undefined,
      }),
    });
    const json = await readJson(res);
    const outcomeKnown = moneyAttemptsRef.current.settle(res.status, res.ok && json?.success);
    trackAttempt(outcomeKnown, operationLabel);
    if (res.ok && json?.success) {
      recorded = true;
      const saved = apiData(json);
      setCageOpMode(null);
      const { getTxDisplayMeta, autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
      const meta = getTxDisplayMeta({ type: payload.type });
      setMessage({ type: 'success', text: `${meta.label} ${json.replayed ? 'Was Already Recorded Once' : 'Recorded'}, ${formatCurrency(amt)}, ${payload.player_name}` });
      const printed = await autoPrintThermalReceipt({
        ...saved,
        type: payload.type,
      }, receiptOptions);
      if (!printed) {
        setMessage({ type: 'warning', text: `${meta.label} Recorded, Check Print Station Before Reprinting` });
      }
      playSuccessSound();
      showSuccessPopup({ title: `${meta.label} Recorded`, amount: formatCurrency(amt), detail: payload.player_name });
      const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, saved?.id || saved?.transaction?.id, venueId);
      emitCustomerDisplay({
        title: `${meta.label} Complete`,
        playerName: payload.player_name,
        items: [{ label: meta.label, amount: amt }],
        total: amt,
        status: 'completed',
        ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
      });
      fetchData();
      broadcastChange('members');
    } else {
      setMessage({ type: 'error', text: outcomeKnown ? extractErrorMessage(json, 'Cage Operation Failed') : ATTEMPT_UNKNOWN_TEXT });
    }
  } catch (err) {
    console.warn('Cage operation error:', err);
    if (!recorded) trackAttempt(false, operationLabel);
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
    broadcastChange('settings');
  } catch {
    setMessage({ type: 'error', text: 'Could Not Save Opening Bank' });
  } finally {
    setSavingOpeningBank(false);
  }
}
