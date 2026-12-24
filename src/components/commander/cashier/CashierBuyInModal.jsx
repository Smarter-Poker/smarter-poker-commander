import { useState, useEffect } from 'react';
import { Users, DollarSign, Receipt, ShieldAlert } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { isMemberIdExpired } from '../../../lib/commander/memberIdExpired';
import { BUY_IN_PAYMENT_METHOD_OPTIONS, cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { DialogHead, PaymentMethodGrid, CashierPinSubmitButton } from './CashierDialogParts';
import { useTitle31Watch } from './useTitle31Watch';
import CashierTitle31Notices from './CashierTitle31Notices';
import dlg from './CashierDialogs.module.css';

function roundCents(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function CashierBuyInModal({
  venueId = null,
  businessDate = '',
  selectedPlayer,
  activeSession = null,
  quickAmounts,
  buyInAmount,
  setBuyInAmount,
  payMethod,
  setPayMethod,
  onSplitTenderChange = null,
  formatCurrency,
  onClose,
  onFindPlayer,
  pinSubmitNode,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const parsedAmount = parseFloat(buyInAmount);
  const totalAmount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? roundCents(parsedAmount) : 0;
  const memberId = realMemberId(selectedPlayer);

  // A player pays in cash, in chips, or in some of each (owner, 2026-12-24).
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [leg1Input, setLeg1Input] = useState('');
  const leg1Method = 'chips';
  const leg2Method = 'cash';

  const leg1Amount = roundCents(parseFloat(leg1Input));
  const leg2Amount = totalAmount > 0 && leg1Amount > 0 && leg1Amount < totalAmount
    ? roundCents(totalAmount - leg1Amount)
    : 0;
  const splitBalanced = splitEnabled && totalAmount > 0 && leg1Amount > 0 && leg2Amount > 0
    && roundCents(leg1Amount + leg2Amount) === totalAmount;

  useEffect(() => {
    if (!onSplitTenderChange) return;
    if (splitBalanced) {
      onSplitTenderChange([
        { method: leg1Method, amount: leg1Amount },
        { method: leg2Method, amount: leg2Amount },
      ]);
    } else {
      onSplitTenderChange(null);
    }
  }, [splitBalanced, leg1Amount, leg2Amount, onSplitTenderChange]);

  const { title31Row, title31Unconfirmed, title31UnlinkedTotal } = useTitle31Watch({
    venueId,
    businessDate,
    selectedPlayer,
  });

  const cashPortion = splitEnabled
    ? leg2Amount
    : (payMethod === 'cash' ? totalAmount : 0);
  const priorCashIn = Number(title31Row?.cash_in || 0);
  const projectedCashIn = cashPortion > 0 ? roundCents(priorCashIn + cashPortion) : 0;
  const idExpired = Boolean(selectedPlayer && isMemberIdExpired(selectedPlayer));
  const ctrReached = cashPortion > 0 && projectedCashIn >= 10000;
  const ctrBlockedReason = ctrReached
    ? (!memberId
      ? 'Title 31 CTR ($10,000+) Requires A Verified Member Profile Before Cash Settlement'
      : idExpired
        ? 'Title 31 CTR ($10,000+) Blocked: Member Government ID Is Expired'
        : '')
    : '';
  const mtlReached = !ctrReached && cashPortion > 0 && projectedCashIn >= 3000;

  const submitDisabled = !buyInAmount || totalAmount <= 0
    || (splitEnabled && !splitBalanced)
    || Boolean(ctrBlockedReason);

  return (
    <SatinDialog
      id="cashier-buy-in"
      onDismiss={onClose}
      disableEscape
      label="Cash Game Buy-In"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Cash Game Buy-In" closeLabel="Close Buy-In Modal" onClose={onClose} Icon={Receipt} art="tool-cash-buyin.webp" />
      <div className={`${dlg.body} ${dlg.split}`}>
        <div className={`${dlg.stack} ${dlg.splitLead}`}>
          <SatinPanel depth="inset" className={dlg.player}>
            <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
            <div className={dlg.playerCopy}>
              <span className={dlg.playerName}>{selectedPlayer?.player_name || 'Walk-Up Player'}</span>
              {activeSession?.table_number && (
                <span className={dlg.playerMeta} data-testid="cashier-buyin-active-seat">
                  {`Seated At Table #${activeSession.table_number}${activeSession.seat_number ? ` · Seat #${activeSession.seat_number}` : ''}`}
                </span>
              )}
            </div>
            <SatinButton variant="secondary" onClick={onFindPlayer} className={dlg.touch}>
              {selectedPlayer ? 'Change Player' : 'Find Player'}
            </SatinButton>
          </SatinPanel>

          <CashierTitle31Notices
            title31Row={title31Row}
            title31Unconfirmed={title31Unconfirmed}
            title31UnlinkedTotal={title31UnlinkedTotal}
          />

          <div className={dlg.group}>
            <p className={dlg.label}>Select Amount</p>
            <div className={dlg.tiles}>
              {quickAmounts.map((qa) => (
                <SatinButton
                  key={qa}
                  variant="secondary"
                  size="lg"
                  pressed={buyInAmount === String(qa)}
                  onClick={() => setBuyInAmount(String(qa))}
                  className={dlg.tile}
                >
                  ${qa}
                </SatinButton>
              ))}
            </div>
            <div className={dlg.fieldIcon}>
              <DollarSign className="w-5 h-5" aria-hidden="true" />
              <SatinInput
                type="number"
                min="0"
                step="0.01"
                value={buyInAmount}
                onChange={(e) => setBuyInAmount(e.target.value)}
                placeholder="Custom Amount"
                aria-label="Custom Amount"
                className={`${dlg.field} ${dlg.fieldLarge}`}
              />
            </div>
          </div>
        </div>

        <div className={dlg.group}>
          <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
            <p className={dlg.label}>Payment Method</p>
            <SatinChip
              selected={splitEnabled}
              onClick={() => setSplitEnabled((prev) => !prev)}
              data-testid="cashier-split-tender-toggle"
              className={dlg.toggle}
            >
              {splitEnabled ? 'Cash And Chips: On' : 'Cash And Chips'}
            </SatinChip>
          </div>

          {!splitEnabled ? (
            <PaymentMethodGrid value={payMethod} onChange={setPayMethod} withIcons methods={BUY_IN_PAYMENT_METHOD_OPTIONS} />
          ) : (
            <SatinPanel depth="inset" className={`${dlg.panel} ${dlg.panelStack}`} data-testid="cashier-split-tender-panel">
              <div className={dlg.group}>
                <p className={dlg.label}>Paid In Chips</p>
                <div className={dlg.fieldIcon}>
                  <DollarSign className="w-4 h-4" aria-hidden="true" />
                  <SatinInput
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={leg1Input}
                    onChange={(e) => setLeg1Input(e.target.value)}
                    placeholder="Chips Amount"
                    aria-label="Chips Amount"
                    className={dlg.field}
                  />
                </div>
              </div>
              {totalAmount > 0 && !splitBalanced && (
                <p role="alert" className={dlg.alertText}>
                  Enter How Much Is Paid In Chips. The Rest Is Cash.
                </p>
              )}
              {splitBalanced && (
                <p className={dlg.hint} data-testid="cashier-split-tender-summary">
                  {`Split Summary: ${formatCurrency(leg1Amount)} ${cashTxPaymentMethodLabel(leg1Method)} + ${formatCurrency(leg2Amount)} ${cashTxPaymentMethodLabel(leg2Method)}`}
                </p>
              )}
            </SatinPanel>
          )}
        </div>

        {ctrBlockedReason && (
          <div role="alert" data-testid="cashier-ctr-id-block" className={`${dlg.notice} ${dlg.noticeDanger}`}>
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className={dlg.noticeDangerText}>{ctrBlockedReason}</span>
          </div>
        )}

        {ctrReached && !ctrBlockedReason && (
          <div role="status" data-testid="cashier-ctr-ready-notice" className={`${dlg.notice} ${dlg.noticeDanger}`}>
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <div>
              <p className={dlg.noticeTitle}>Title 31 CTR Filing Threshold Reached ($10,000+)</p>
              <p className={dlg.noticeCopy}>
                {`Projected 24h Cash In: ${formatCurrency(projectedCashIn)}. Confirm Patron Government ID And Taxpayer ID Before Completing Buy-In.`}
              </p>
            </div>
          </div>
        )}

        {mtlReached && (
          <div role="status" data-testid="cashier-mtl-warning" className={dlg.notice}>
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <div>
              <p className={dlg.noticeTitle}>Title 31 Multiple Transaction Log ($3,000+) Reached</p>
              <p className={dlg.noticeCopy}>
                {`Projected 24h Cash In: ${formatCurrency(projectedCashIn)}. Verify Patron Photo ID For The Room Log.`}
              </p>
            </div>
          </div>
        )}

        {pinSubmitNode || (
          <CashierPinSubmitButton
            action="buyin"
            label={`Print Buy-In Receipt${buyInAmount && totalAmount > 0 ? ` - ${formatCurrency(totalAmount)}` : ''}`}
            disabled={submitDisabled}
            pinCached={pinCached}
            verifiedStaff={verifiedStaff}
            actionLoading={actionLoading}
            onLockPin={onLockPin}
            onRequestPin={onRequestPin}
          />
        )}
      </div>
    </SatinDialog>
  );
}

export default CashierBuyInModal;
