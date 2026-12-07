/**
 * Player Transaction History Modal
 * Lazy-loaded via next/dynamic on /commander/cashier.
 */
import { Users, Loader2, Receipt } from 'lucide-react';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { getTxDisplayMeta, resolveTxType, formatCurrency, displayTxNotes } from './cashierUtils';

export default function PlayerHistoryModal({
  player,
  transactions = [],
  loading = false,
  onClose,
  onPreviewReceipt,
}) {
  const list = Array.isArray(transactions) ? transactions : [];
  const active = list.filter(tx => !tx.voided_at && resolveTxType(tx) !== 'void');
  const totalIn = active
    .filter(tx => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(resolveTxType(tx)))
    .reduce((s, tx) => s + (parseFloat(tx.amount) || 0), 0);
  const totalOut = active
    .filter(tx => resolveTxType(tx) === 'cash_out')
    .reduce((s, tx) => s + (parseFloat(tx.amount) || 0), 0);

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF]">Transaction History</h3>
          <button type="button" onClick={onClose} aria-label="Close Transaction History" className="text-[#BDD0E2] text-2xl leading-none">
            &times;
          </button>
        </div>

        <div className="bg-[#132A42]/30 rounded-xl p-3 mb-4 flex items-center gap-2">
          <Users className="w-4 h-4 text-[#86DAFF]" aria-hidden="true" />
          <span className="text-sm text-[#F2F7FF] font-medium">{player?.player_name || 'Player'}</span>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="w-6 h-6 text-[#86DAFF] animate-spin" aria-hidden="true" />
          </div>
        ) : list.length > 0 ? (
          <>
            <div className="grid grid-cols-3 gap-2 mb-4">
              <div className="bg-[#31A24C]/10 border border-[#31A24C]/25 rounded-lg px-3 py-2 text-center">
                <p className="text-[10px] text-[#31A24C] font-semibold uppercase">Total In</p>
                <p className="text-base font-black text-[#31A24C]">{formatCurrency(totalIn)}</p>
              </div>
              <div className="bg-[#EF4444]/10 border border-[#EF4444]/25 rounded-lg px-3 py-2 text-center">
                <p className="text-[10px] text-[#EF4444] font-semibold uppercase">Cash-Outs</p>
                <p className="text-base font-black text-[#EF4444]">{formatCurrency(totalOut)}</p>
              </div>
              <div className="bg-[#0C55C0]/10 border border-[#1981EC]/25 rounded-lg px-3 py-2 text-center">
                <p className="text-[10px] text-[#86DAFF] font-semibold uppercase">Transactions</p>
                <p className="text-base font-black text-[#86DAFF]">{list.length}</p>
              </div>
            </div>

            <div className="space-y-1.5">
              {list.map(tx => {
                const type = resolveTxType(tx);
                const meta = getTxDisplayMeta(tx);
                const isVoidOrOut = !!tx.voided_at || type === 'void' || type === 'cash_out';
                const txDate = new Date(tx.created_at);
                return (
                  <div key={tx.id} className="bg-[#040D18] border border-[#445E77]/40 rounded-lg p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#F2F7FF] truncate">
                        {displayTxNotes(tx.notes) || meta.label}
                      </p>
                      <p className="text-[10px] text-[#BDD0E2]">
                        {meta.label} • {cashTxPaymentMethodLabel(tx.payment_method || 'cash')} • {txDate.toLocaleDateString()} {txDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-sm font-bold ${isVoidOrOut ? 'text-[#EF4444]' : 'text-[#31A24C]'}`}>
                        {isVoidOrOut ? '-' : ''}{formatCurrency(parseFloat(tx.amount) || 0)}
                      </span>
                      {onPreviewReceipt && (
                        <button
                          type="button"
                          onClick={() => onPreviewReceipt(tx)}
                          aria-label="View Thermal Receipt"
                          className="w-7 h-7 rounded-lg bg-[#132A42] flex items-center justify-center active:bg-[#1B3753]"
                        >
                          <Receipt className="w-3.5 h-3.5 text-[#86DAFF]" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="bg-[#040D18] rounded-xl p-8 text-center">
            <p className="text-sm text-[#BDD0E2]">No Transactions Found</p>
          </div>
        )}
      </div>
    </div>
  );
}
