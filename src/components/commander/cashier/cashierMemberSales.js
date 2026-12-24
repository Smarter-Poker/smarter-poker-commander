/** Add Time and Update Membership: the sale, the card change and the receipt settle together. */
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { readJson, apiData } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { busEmit } from '../../../engine/EventBus';
import { generateCashierUuid, buildStaffOverrideHeaders, extractErrorMessage, formatCurrency, loadCashierUtils, MEMBERSHIP_QUOTE_FAILED } from './cashierPageBasics';
import { askWhetherRecorded, freezeMoneyRequest } from './cashierMoneyRequest';
import { isIdExpiredStop, idExpiredOverrideFields } from './expiredIdStopClient';

// Add Time to Player (atomic time_balance_delta — no client-side RMW race; C-P0-4 rate guard)
export async function sellTime(staff, {
  venueId, receiptOptions, timePricingUnavailable, setMessage, actionLoading, setActionLoading, selectedPlayer,
  setSelectedPlayer, setShowAddTime, setSelectedTime, timePayMethod, emitCustomerDisplay, fetchData,
  getSelectedTimeOption, playSuccessSound, showSuccessPopup, onPrintFailed = null, onNetworkRetryAvailable = null,
  idExpiredOverride = null, onIdExpiredStop = null,
}) {
  if (actionLoading) return;
  if (timePricingUnavailable) {
    setMessage({ type: 'error', text: 'Time Rate Unavailable, Retry Pricing Or Configure Time Billing' });
    return;
  }
  const timeOpt = getSelectedTimeOption();
  const mins = timeOpt?.minutes || 0;
  if (mins <= 0) { setMessage({ type: 'error', text: 'Select A Time Package' }); return; }
  if (!selectedPlayer?.id) { setMessage({ type: 'error', text: 'Select A Player First' }); return; }
  if (String(selectedPlayer.id).startsWith('wl-')) {
    setMessage({ type: 'error', text: 'Waitlist Player Only, Register Them As A Member First' });
    return;
  }
  const price = timeOpt?.price || 0;
  if (price <= 0) {
    setMessage({ type: 'error', text: 'Time Package Price Unavailable, Refresh Pricing First' });
    return;
  }
  const timeLabelPkg = timeOpt?.label || `${mins} Min`;

  // Keep a pending intent across a lost response or reload. Store only the
  // operation ID; a completed purchase releases this slot for a new sale.
  const purchaseSlot = `commander.prepaid.${JSON.stringify([venueId, selectedPlayer.id, mins, price, timePayMethod, staff?.id])}`;
  let operation;
  try {
    operation = sessionStorage.getItem(purchaseSlot) || generateCashierUuid();
    sessionStorage.setItem(purchaseSlot,operation);
  } catch {
    setMessage({ type: 'error', text: 'The Cashier Cannot Save A Purchase Receipt Key On This Device' });
    return;
  }
  const attemptKey = `prepaid_${operation}`;
  // Frozen now: a retry resends this sale, not what the page shows by then.
  const request = freezeMoneyRequest({
    url: '/api/commander/cashier/prepaid',
    headers: { ...buildStaffOverrideHeaders(staff), 'X-Idempotency-Key': attemptKey },
    body: {
      venue_id: venueId, player_name: selectedPlayer.player_name, type: 'time_purchase',
      amount: price, payment_method: timePayMethod,
      prepaid_card: { member_id: selectedPlayer.id, minutes: mins, operation_id: operation },
      ...idExpiredOverrideFields(idExpiredOverride),
      override_staff_session: staff?.sig ? staff : undefined,
    },
  });
  const retry = { key: attemptKey, label: `Table Time (${timeLabelPkg})`, request, slotKey: purchaseSlot, receipt: { type: 'time_purchase' } };
  setActionLoading(true);
  try {
    const res = await commanderFetch(request.url, { method: request.method, headers: request.headers, body: request.body });
    const json = await readJson(res);
    if (!res.ok || !json?.prepaid_settled) {
      if (isIdExpiredStop(json) && onIdExpiredStop) {
        // Refused before any write: this purchase key is released.
        sessionStorage.removeItem(purchaseSlot);
        setMessage({ type: 'error', text: extractErrorMessage(json, 'ID Expired'), about: operation });
        onIdExpiredStop({ memberId: selectedPlayer.id, memberName: selectedPlayer.player_name || '' });
        return;
      }
      if (res.ok || res.status >= 500) onNetworkRetryAvailable?.(retry);
      setMessage({ type: 'error', text: extractErrorMessage(json, 'Prepaid Purchase Unconfirmed. Press Collect Again: It Records Once.'), about: operation });
      return;
    }
    sessionStorage.removeItem(purchaseSlot);
    onNetworkRetryAvailable?.(null, attemptKey);
    if (apiData(json).voided_at) {
      setMessage({ type: 'warning', text: 'This Purchase Was Already Voided. Review Its Cashier Receipt.' });
      fetchData();
      return;
    }
    const wasReplayed = Boolean(json?.replayed || apiData(json)?.replayed);
    const newBalance = json.prepaid_balance;
    const transaction = apiData(json);
    const hours = Math.floor(mins / 60);
    const remainMins = mins % 60;
    const timeLabel = hours > 0 ? `${hours}h ${remainMins > 0 ? `${remainMins}m` : ''}`.trim() : `${mins}m`;
    setSelectedPlayer(prev => prev ? { ...prev, time_balance_minutes: newBalance } : prev);
    setShowAddTime(false);
    setSelectedTime(null);
    if (wasReplayed) {
      setMessage({ type: 'success', text: 'Purchase Already Recorded - Balance Confirmed', about: operation });
      fetchData();
      broadcastChange('cashier');
      broadcastChange('members');
      return;
    }
    playSuccessSound();
    busEmit.celebration('confetti');
    const newHrs = Math.floor(newBalance / 60);
    const newRm = newBalance % 60;
    showSuccessPopup({
      title: 'Time Added',
      amount: formatCurrency(price),
      detail: `${timeLabel} - ${selectedPlayer.player_name}`,
      balance: `New Balance: ${newHrs}h ${newRm > 0 ? `${newRm}m` : ''}`.trim(),
    });
    const { autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
    const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, transaction?.id, venueId);
    emitCustomerDisplay({
      title: 'Table Time Purchase',
      playerName: selectedPlayer.player_name,
      compBalance: selectedPlayer?.comp_balance,
      timeRemainingMinutes: newBalance,
      items: [{ label: `Table Time (${timeLabelPkg})`, amount: price }],
      total: price,
      status: 'completed',
      ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
    });
    setMessage({ type: 'success', text: `Added ${timeLabel}, ${formatCurrency(price)}, ${selectedPlayer.player_name}`, about: operation });
    fetchData();
    broadcastChange('cashier');
    broadcastChange('members');

    const printTx = {
      ...transaction,
      type: 'time_purchase',
      timeLabel,
      new_balance_minutes: newBalance,
    };
    const printed = await autoPrintThermalReceipt(printTx, receiptOptions);
    if (!printed) {
      onPrintFailed?.(printTx);
    } else {
      onPrintFailed?.(null);
    }
  } catch (err) {
    console.warn('Add time error:', err);
    onNetworkRetryAvailable?.(retry);
    setMessage({ type: 'error', text: 'Add Time Failed, Please Try Again', about: operation });
  } finally {
    setActionLoading(false);
  }
}

export async function sellMembership(staff, {
  club, venueId, receiptOptions, membershipPricingUnavailable, MEMBERSHIP_TIERS, setMessage, actionLoading,
  setActionLoading, selectedPlayer, setSelectedPlayer, setShowMembership, selectedTier, memberPayMethod,
  emitCustomerDisplay, fetchData, membershipPromo, membershipQuote, membershipQuoteError, playSuccessSound,
  showSuccessPopup, onPrintFailed = null, onNetworkRetryAvailable = null,
  idExpiredOverride = null, onIdExpiredStop = null,
}) {
  if (actionLoading) return;
  if (membershipPricingUnavailable) {
    setMessage({ type: 'error', text: 'Pricing Unavailable, Manager Sign-In Required' });
    return;
  }
  if (!selectedTier) { setMessage({ type: 'error', text: 'Select A Membership Tier' }); return; }
  if (!selectedPlayer?.id) { setMessage({ type: 'error', text: 'Select A Player First' }); return; }
  if (String(selectedPlayer.id).startsWith('wl-')) {
    setMessage({ type: 'error', text: 'Waitlist Player Only, Register Them As A Member First' });
    return;
  }
  const tierInfo = MEMBERSHIP_TIERS.find(t => t.planId === selectedTier);
  if (!tierInfo?.planId) {
    setMessage({ type: 'error', text: 'Select An Available Membership Plan' });
    return;
  }

  const memberId = selectedPlayer.id;
  const slot = `commander.membership.${JSON.stringify([venueId, memberId])}`;
  // The desk only collects a price the server quoted for this member, plan
  // and promo. No usable quote (failed, refused or still loading) is a stop,
  // never a fall back to the list price.
  const quoteUsable = Boolean(membershipQuote && membershipQuote.plan_id === tierInfo.planId
    && Number.isFinite(Number(membershipQuote.final_price)) && Number(membershipQuote.final_price) >= 0
    && (membershipQuote.promo_code || '') === (membershipPromo || ''));
  if (!quoteUsable) {
    setMessage({ type: 'error', text: membershipQuoteError || (membershipPromo ? 'Wait For The Promo Price Before Collecting' : MEMBERSHIP_QUOTE_FAILED) });
    return;
  }
  // Same shape as before this guard (a quoted sale), so an unconfirmed receipt key saved earlier still matches.
  const intent = JSON.stringify([tierInfo.planId, memberPayMethod, staff?.id, membershipPromo, true]);
  let operation;
  let priceAtConfirmation;
  // An earlier send of this same sale may already be on the ledger.
  let sentBefore = false;
  try {
    const pending = JSON.parse(sessionStorage.getItem(slot));
    if (pending && pending.intent !== intent) {
      setMessage({ type: 'error', text: 'A Membership Receipt Is Unconfirmed. Retry With The Original Plan, Payment Method, Promo Code, And Staff PIN.' });
      return;
    }
    sentBefore = Boolean(pending?.operation);
    operation = pending?.operation || generateCashierUuid();
    priceAtConfirmation = pending?.price ?? Number(membershipQuote.final_price);
    sessionStorage.setItem(slot, JSON.stringify({ intent, operation, price: priceAtConfirmation }));
  } catch {
    setMessage({ type: 'error', text: 'The Cashier Cannot Save A Membership Receipt Key On This Device' });
    return;
  }

  const attemptKey = `membership_${operation}`;
  const request = freezeMoneyRequest({
    url: '/api/commander/cashier/membership',
    headers: { ...buildStaffOverrideHeaders(staff), 'X-Idempotency-Key': attemptKey },
    body: {
      venue_id: venueId, player_name: selectedPlayer.player_name, type: 'membership',
      member_id: memberId, plan_id: tierInfo.planId, operation_id: operation,
      amount: priceAtConfirmation, payment_method: memberPayMethod,
      // quoteUsable is always true past the guard above; the form is kept for membershipLifecycle.test.js.
      ...(quoteUsable ? { apply_credit: true, ...(membershipPromo ? { promo_code: membershipPromo } : {}) } : {}),
      ...idExpiredOverrideFields(idExpiredOverride),
      override_staff_session: staff?.sig ? staff : undefined,
    },
  });
  const retry = { key: attemptKey, label: `${tierInfo.label} Membership`, request, slotKey: slot, receipt: { type: 'membership', tier: tierInfo.label } };
  setActionLoading(true);
  try {
    const res = await commanderFetch(request.url, { method: request.method, headers: request.headers, body: request.body });
    const json = await readJson(res);
    if (!res.ok || !json?.membership_settled) {
      if (isIdExpiredStop(json) && onIdExpiredStop) {
        // Refused before the settlement function ran: this receipt key is released.
        sessionStorage.removeItem(slot);
        setMessage({ type: 'error', text: extractErrorMessage(json, 'ID Expired'), about: operation });
        onIdExpiredStop({ memberId, memberName: selectedPlayer.player_name || '' });
        return;
      }
      // Only the server saying "not posted" proves this request made no write.
      // It speaks for this request alone, so when the sale was sent before, the
      // ledger is asked too. The choice is then free again.
      const notPosted = json?.not_posted === true || json?.code === 'MEMBERSHIP_NOT_POSTED';
      if (notPosted && (!sentBefore || await askWhetherRecorded(venueId, attemptKey) === false)) {
        sessionStorage.removeItem(slot);
        onNetworkRetryAvailable?.(null, attemptKey);
      } else if (res.ok || res.status >= 500) onNetworkRetryAvailable?.(retry);
      setMessage({ type: 'error', text: extractErrorMessage(json, 'Membership Receipt Unconfirmed. Retry The Same Request.'), about: operation });
      return;
    }
    const transaction = apiData(json);
    sessionStorage.removeItem(slot);
    onNetworkRetryAvailable?.(null, attemptKey);
    if (!club.current()) return;
    const membership = json.membership;
    setSelectedPlayer(prev => prev?.id === memberId ? { ...prev, ...membership } : prev);
    fetchData();
    broadcastChange('cashier');
    broadcastChange('members');
    if (transaction.voided_at) {
      setMessage({ type: 'warning', text: 'This Membership Receipt Was Already Voided.' });
      return;
    }

    const price = Number(transaction.amount);
    const name = transaction.player_name;
    const planName = json.membership_plan_name || tierInfo.label;
    const expires = new Date(json.membership_expires_at).toLocaleDateString();
    setShowMembership(false);
    playSuccessSound();
    busEmit.celebration('confetti');
    showSuccessPopup({
      title: 'Membership Updated', amount: formatCurrency(price),
      detail: `${planName} Membership - ${name}`, balance: `Expires: ${expires}`,
    });
    const { autoPrintThermalReceipt, signCashierReceiptUrl } = await loadCashierUtils();
    const receiptVerificationUrl = await signCashierReceiptUrl(commanderFetch, transaction?.id, venueId);
    emitCustomerDisplay({
      title: 'Membership Updated', playerName: name,
      items: [{ label: `${planName} Membership`, amount: price }], total: price, status: 'completed',
      ...(receiptVerificationUrl ? { receiptVerificationUrl } : {}),
    });
    setMessage({ type: 'success', text: `${planName} Membership, ${formatCurrency(price)}, ${name}`, about: operation });
    const printTx = {
      ...transaction, tier: planName, expires,
    };
    const printed = await autoPrintThermalReceipt(printTx, receiptOptions);
    if (!printed) {
      onPrintFailed?.(printTx);
    } else {
      onPrintFailed?.(null);
    }
  } catch (err) {
    console.warn('Membership settlement error:', err);
    onNetworkRetryAvailable?.(retry);
    setMessage({ type: 'error', text: 'Check The Cashier Receipt. If Unconfirmed, Retry The Same Membership Request.', about: operation });
  } finally {
    setActionLoading(false);
  }
}
