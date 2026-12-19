import { Search, ChevronDown, Users, AlertTriangle, RefreshCw, Clock } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { displayTxNotes } from './cashierUtils';
import { DialogHead, PaymentMethodGrid, CashierPinSubmitButton } from './CashierDialogParts';
import dlg from './CashierDialogs.module.css';

export function CashierAddTimeModal({
  selectedPlayer,
  timeOptions = [],
  selectedTime,
  setSelectedTime,
  timePayMethod,
  setTimePayMethod,
  timePricingUnavailable,
  pricingLoading,
  recentTimeTxs = [],
  showRecentTime,
  setShowRecentTime,
  formatCurrency,
  onClose,
  onFindPlayer,
  onRetryPricing,
  onVoidTransaction,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
  timeRateUnavailableLabel = 'Time Rate Unavailable',
  retryPricingLabel = 'Retry Pricing',
}) {
  const selectedOpt = selectedTime
    ? (timeOptions.find((o) => o.key === selectedTime)
      || timeOptions.find((o) => o.minutes === selectedTime)
      || null)
    : null;
  const timePrice = selectedOpt?.price || 0;

  return (
    <SatinDialog
      id="cashier-add-time"
      onDismiss={onClose}
      disableEscape
      label="Add Time"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Add Time" closeLabel="Close Add Time Modal" onClose={onClose} Icon={Clock} art="tool-add-time.webp" />
      <div className={`${dlg.body} ${dlg.split}`}>
        <div className={`${dlg.stack} ${dlg.splitLead}`}>
          {selectedPlayer ? (
            <SatinPanel depth="inset" className={dlg.player}>
              <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
              <div className={dlg.playerCopy}>
                <span className={dlg.playerName}>{selectedPlayer.player_name}</span>
              </div>
              <span className={dlg.playerAside}>
                Balance: {Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m
              </span>
            </SatinPanel>
          ) : (
            <div className={dlg.group}>
              <p className={dlg.alertText}>Select A Player First</p>
              <SatinButton variant="primary" size="lg" onClick={onFindPlayer} className={dlg.block}>
                <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
              </SatinButton>
            </div>
          )}

          {timePricingUnavailable ? (
            <div className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeColumn}`}>
              <div className={dlg.noticeRow}>
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className={dlg.noticeDangerText}>{timeRateUnavailableLabel}</span>
              </div>
              <p className={dlg.noticeCopy}>
                Unable To Load Hourly Time Rate Or Packages. Time Sales Are Blocked To Prevent Free Grants.
              </p>
              <div>
                <SatinButton variant="primary" onClick={onRetryPricing} disabled={pricingLoading} className={dlg.touch}>
                  <RefreshCw className={`w-3.5 h-3.5 ${pricingLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {retryPricingLabel}
                </SatinButton>
              </div>
            </div>
          ) : (
            <div className={dlg.group}>
              <p className={dlg.label}>Select Time Package</p>
              <div className={`${dlg.tiles} ${dlg.tilesTwo}`}>
                {timeOptions.map((opt) => (
                  <SatinButton
                    key={opt.key}
                    variant="secondary"
                    size="lg"
                    pressed={selectedTime === opt.key}
                    onClick={() => setSelectedTime(opt.key)}
                    className={dlg.tileStack}
                  >
                    <span>{opt.label}</span>
                    <span>
                      {formatCurrency(opt.price)}
                    </span>
                  </SatinButton>
                ))}
              </div>
            </div>
          )}
        </div>

        {selectedTime && !timePricingUnavailable && (
          <SatinPanel depth="inset" className={dlg.total}>
            <div className={dlg.totalDue}>
              <span>Total Due</span>
              <span className={dlg.totalAmount}>{formatCurrency(timePrice)}</span>
            </div>
          </SatinPanel>
        )}

        <div className={dlg.group}>
          <p className={dlg.label}>Payment Method</p>
          <PaymentMethodGrid value={timePayMethod} onChange={setTimePayMethod} />
        </div>

        <CashierPinSubmitButton
          action="addtime"
          color="#0C55C0"
          label={
            timePricingUnavailable
              ? timeRateUnavailableLabel
              : `Collect ${formatCurrency(timePrice)} - ${selectedOpt?.label || 'Time'}`
          }
          disabled={timePricingUnavailable || !selectedTime || !selectedPlayer?.id || timePrice <= 0}
          pinCached={pinCached}
          verifiedStaff={verifiedStaff}
          actionLoading={actionLoading}
          onLockPin={onLockPin}
          onRequestPin={onRequestPin}
        />

        {(!selectedPlayer?.id || !selectedTime) && !timePricingUnavailable && (
          <p className={`${dlg.hint} ${dlg.hintCenter}`}>
            {!selectedPlayer?.id ? 'Select A Player Above To Continue' : 'Choose A Time Package Above'}
          </p>
        )}

        {recentTimeTxs.length > 0 && (
          <div className={`${dlg.group} ${dlg.splitFull}`}>
            <SatinButton
              variant="ghost"
              onClick={() => setShowRecentTime(!showRecentTime)}
              className={`${dlg.disclosure} ${showRecentTime ? dlg.disclosureOpen : ''}`}
            >
              <span>Recent Time Sales (Void If Mistake)</span>
              <ChevronDown className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
            {showRecentTime && (
              <div className={dlg.list}>
                {recentTimeTxs.slice(0, 5).map((tx) => {
                  const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                  const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                  return (
                    <SatinPanel key={tx.id} depth="row" className={dlg.row}>
                      <div className={dlg.rowCopy}>
                        <p className={dlg.rowTitle}>{tx.player_name}</p>
                        <p className={dlg.rowMeta}>
                          {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <SatinButton
                        variant="danger"
                        onClick={() => onVoidTransaction(tx.id, 'time', {
                          member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                          player_name: tx.player_name,
                          amount: parseFloat(tx.amount) || 0,
                          payment_method: tx.payment_method,
                          notes: tx.notes,
                          minutes: mins,
                          created_at: tx.created_at,
                        })}
                        className={dlg.touch}
                      >
                        VOID
                      </SatinButton>
                    </SatinPanel>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}

export default CashierAddTimeModal;
