/**
 * Player Transaction History Modal
 * Lazy-loaded via next/dynamic on /commander/cashier.
 */
import { Users, Loader2, Receipt, X, History } from 'lucide-react';
import { SatinButton, SatinPanel, useDialogFocus } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { getTxDisplayMeta, resolveTxType, formatCurrency, displayTxNotes } from './cashierUtils';
import { splitHistoryByMatch } from '../../../lib/commander/cashierDialogRules';

export default function PlayerHistoryModal({
  player,
  transactions = [],
  loading = false,
  onClose,
  onPreviewReceipt,
}) {
  // The page owns Escape: it closes the windows in order.
  const sheetRef = useDialogFocus({ disableEscape: true });
  // Rows tied to this player by id, and rows that only share the name
  // (matched_by: 'name'). The second kind may be another person: it is listed
  // apart and is never part of the totals.
  const { confirmed: list, unconfirmed } = splitHistoryByMatch(transactions);
  const active = list.filter(tx => !tx.voided_at && resolveTxType(tx) !== 'void');
  const totalIn = active
    .filter(tx => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(resolveTxType(tx)))
    .reduce((s, tx) => s + (parseFloat(tx.amount) || 0), 0);
  const totalOut = active
    .filter(tx => resolveTxType(tx) === 'cash_out')
    .reduce((s, tx) => s + (parseFloat(tx.amount) || 0), 0);

  const renderRow = (tx) => {
    const type = resolveTxType(tx);
    const meta = getTxDisplayMeta(tx);
    const isVoidOrOut = !!tx.voided_at || type === 'void' || type === 'cash_out';
    const txDate = new Date(tx.created_at);
    return (
      <SatinPanel key={tx.id} depth="row" className={dlg.row}>
        <div className={dlg.rowCopy}>
          <p className={dlg.rowTitle}>
            {displayTxNotes(tx.notes) || meta.label}
          </p>
          <p className={dlg.rowMeta}>
            {meta.label} • {cashTxPaymentMethodLabel(tx.payment_method || 'cash')} • {txDate.toLocaleDateString()} {txDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
        <div className={dlg.rowAside}>
          <span className={`${dlg.rowAmount} ${isVoidOrOut ? dlg.rowAmountOut : ''}`}>
            {isVoidOrOut ? '-' : ''}{formatCurrency(parseFloat(tx.amount) || 0)}
          </span>
          {onPreviewReceipt && (
            <SatinButton
              variant="secondary"
              size="lg"
              onClick={() => onPreviewReceipt(tx)}
              aria-label="View Thermal Receipt"
              className={dlg.iconKey}
            >
              <Receipt className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </SatinPanel>
    );
  };

  const unconfirmedSection = unconfirmed.length > 0 ? (
    <div className={`${dlg.notice} ${dlg.noticeDashed} ${dlg.noticeColumn}`} data-testid="player-history-unconfirmed">
      <div>
        <p className={dlg.noticeTitle}>Unconfirmed: Same Name ({unconfirmed.length})</p>
        <p className={dlg.noticeCopy}>
          Matched By Name Only. These May Belong To Another Person And Are Not Included In The Totals.
        </p>
      </div>
      <div className={dlg.list}>{unconfirmed.map(renderRow)}</div>
    </div>
  ) : null;

  return (
    <div className={`fixed inset-0 z-50 ${dlg.scrim} ${dlg.scrimCover}`} onClick={onClose}>
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label="Transaction History" tabIndex={-1} className={`cmd-satin-sheet ${dlg.sheet} ${dlg.sheetMedium}`} onClick={e => e.stopPropagation()}>
        <div className={dlg.head}>
          <div className={dlg.headText}>
            <span className={dlg.headIcon} aria-hidden="true"><History size={21} /></span>
            <h3 className={dlg.title}>Transaction History</h3>
          </div>
          <SatinButton variant="secondary" size="lg" onClick={onClose} aria-label="Close Transaction History" className={dlg.close}>
            <X size={20} aria-hidden="true" />
          </SatinButton>
        </div>

        <div className={dlg.body}>
          <SatinPanel depth="inset" className={dlg.player}>
            <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
            <div className={dlg.playerCopy}>
              <span className={dlg.playerName}>{player?.player_name || 'Player'}</span>
            </div>
          </SatinPanel>

          {loading ? (
            <div className={dlg.status}>
              <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            </div>
          ) : list.length > 0 ? (
            <>
              <div className={dlg.metrics}>
                <SatinPanel depth="inset" className={dlg.metric}>
                  <p>Total In</p>
                  <p>{formatCurrency(totalIn)}</p>
                </SatinPanel>
                <SatinPanel depth="inset" className={`${dlg.metric} ${dlg.metricOut}`}>
                  <p>Cash-Outs</p>
                  <p>{formatCurrency(totalOut)}</p>
                </SatinPanel>
                <SatinPanel depth="inset" className={dlg.metric}>
                  <p>Transactions</p>
                  <p>{list.length}</p>
                </SatinPanel>
              </div>

              <div className={dlg.list} data-testid="player-history-confirmed">
                {list.map(renderRow)}
              </div>
              {unconfirmedSection}
            </>
          ) : unconfirmed.length > 0 ? (
            <>
              <SatinPanel depth="inset" className={dlg.empty}>
                <p>No Transactions Linked To This Player By Member Card</p>
              </SatinPanel>
              {unconfirmedSection}
            </>
          ) : (
            <SatinPanel depth="inset" className={dlg.empty}>
              <p>No Transactions Found</p>
            </SatinPanel>
          )}
        </div>
      </div>
    </div>
  );
}
