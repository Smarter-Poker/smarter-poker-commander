import { useState, useEffect } from 'react';
import { Users, DollarSign, Receipt, ShieldAlert } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { isMemberIdExpired } from '../../../lib/commander/memberIdExpired';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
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
  const compBalance = roundCents(Number(selectedPlayer?.comp_balance || 0));

  const [splitEnabled, setSplitEnabled] = useState(false);
  const [leg1Method, setLeg1Method] = useState('comp');
  const [leg1Input, setLeg1Input] = useState('');
  const [leg2Method, setLeg2Method] = useState('cash');

  useEffect(() => {
    if (leg2Method === leg1Method) {
      setLeg2Method(leg1Method === 'cash' ? 'card' : 'cash');
    }
  }, [leg1Method, leg2Method]);

  const leg1Amount = roundCents(parseFloat(leg1Input));
  const leg2Amount = totalAmount > 0 && leg1Amount > 0 && leg1Amount < totalAmount
    ? roundCents(totalAmount - leg1Amount)
    : 0;
  const splitBalanced = splitEnabled && totalAmount > 0 && leg1Amount > 0 && leg2Amount > 0
    && leg1Method !== leg2Method && roundCents(leg1Amount + leg2Amount) === totalAmount;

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
  }, [splitBalanced, leg1Method, leg1Amount, leg2Method, leg2Amount, onSplitTenderChange]);

  const compAmountRequested = splitEnabled
    ? (leg1Method === 'comp' ? leg1Amount : leg2Method === 'comp' ? leg2Amount : 0)
    : (payMethod === 'comp' ? totalAmount : 0);
  const usesComp = splitEnabled
    ? (leg1Method === 'comp' || leg2Method === 'comp')
    : payMethod === 'comp';
  const compMissingMember = usesComp && !memberId;
  const compInsufficient = usesComp && Boolean(memberId) && compAmountRequested > compBalance;

  const { title31Row, title31Unconfirmed, title31UnlinkedTotal } = useTitle31Watch({
    venueId,
    businessDate,
    selectedPlayer,
  });

  const cashPortion = splitEnabled
    ? ((leg1Method === 'cash' ? leg1Amount : 0) + (leg2Method === 'cash' ? leg2Amount : 0))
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
    || compMissingMember
    || compInsufficient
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
              {memberId && (
                <span className={dlg.playerMeta}>
                  {`Comps Available: ${formatCurrency(compBalance)}`}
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
              onClick={() => {
                setSplitEnabled((prev) => {
                  const next = !prev;
                  if (next && compBalance > 0 && totalAmount > compBalance) {
                    setLeg1Method('comp');
                    setLeg1Input(String(compBalance));
                    setLeg2Method('cash');
                  }
                  return next;
                });
              }}
              data-testid="cashier-split-tender-toggle"
              className={dlg.toggle}
            >
              {splitEnabled ? 'Split Tender: On' : 'Split Tender'}
            </SatinChip>
          </div>

          {!splitEnabled ? (
            <PaymentMethodGrid value={payMethod} onChange={setPayMethod} withIcons />
          ) : (
            <SatinPanel depth="inset" className={`${dlg.panel} ${dlg.panelStack}`} data-testid="cashier-split-tender-panel">
              <div className={dlg.group}>
                <div className={`${dlg.noticeRow} ${dlg.noticeBetween}`}>
                  <p className={dlg.label}>First Tender Leg</p>
                  {leg1Method === 'comp' && memberId && compBalance > 0 && totalAmount > 0 && (
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setLeg1Input(String(roundCents(Math.min(compBalance, Math.max(0.01, totalAmount - 0.01)))))}
                      className={dlg.touch}
                    >
                      {`Use Comps (${formatCurrency(Math.min(compBalance, totalAmount))})`}
                    </SatinButton>
                  )}
                </div>
                <PaymentMethodGrid value={leg1Method} onChange={setLeg1Method} withIcons />
                <div className={dlg.fieldIcon}>
                  <DollarSign className="w-4 h-4" aria-hidden="true" />
                  <SatinInput
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={leg1Input}
                    onChange={(e) => setLeg1Input(e.target.value)}
                    placeholder="First Tender Amount"
                    aria-label="Split Tender First Amount"
                    className={dlg.field}
                  />
                </div>
              </div>
              <div className={dlg.group}>
                <p className={dlg.label}>
                  {`Second Tender Leg (${formatCurrency(leg2Amount)} Remainder)`}
                </p>
                <PaymentMethodGrid value={leg2Method} onChange={setLeg2Method} withIcons excludeMethod={leg1Method} />
              </div>
              {totalAmount > 0 && !splitBalanced && (
                <p role="alert" className={dlg.alertText}>
                  Enter A First Leg Between $0.01 And Below The Total Amount Using Two Distinct Payment Methods.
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

        {compMissingMember && (
          <div role="alert" data-testid="cashier-comp-member-required" className={`${dlg.notice} ${dlg.noticeDanger}`}>
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className={dlg.noticeDangerText}>Member Card Required For Comp Buy-In. Scan Or Select A Member First.</span>
          </div>
        )}

        {compInsufficient && (
          <div role="alert" data-testid="cashier-comp-insufficient" className={`${dlg.notice} ${dlg.noticeDanger}`}>
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className={dlg.noticeDangerText}>
              {`Insufficient Comp Balance (${formatCurrency(compBalance)} Available For ${formatCurrency(compAmountRequested)} Comp Tender).`}
            </span>
          </div>
        )}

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
