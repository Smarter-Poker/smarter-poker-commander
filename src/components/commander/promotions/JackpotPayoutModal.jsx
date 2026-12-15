/**
 * Bad Beat Jackpot Payout Split Calculator Modal (extracted from
 * pages/commander/promotions.js).
 * Includes felt photo proof upload and displays any configured Backup Pool
 * Auto-Seed transfer that will run on payout.
 */
import dynamic from 'next/dynamic';
import { RefreshCw, X } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import FeltPhotoPickerField from './FeltPhotoPickerField';

const BbjTableShareScanner = dynamic(() => import('./BbjTableShareScanner'), { ssr: false });

export default function JackpotPayoutModal({
  payoutJackpot,
  payoutPreview,
  payoutForm,
  setPayoutForm,
  jackpotBusy,
  backupPoolLabel = '',
  onClose,
  onConfirm,
}) {
  if (!payoutJackpot || !payoutPreview) return null;

  return (
    <SatinDialog
      id="promo-jackpot-payout"
      open={Boolean(payoutJackpot && payoutPreview)}
      onDismiss={jackpotBusy ? undefined : onClose}
      labelledBy="jackpot-payout-modal-title"
      tone="danger"
      sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-center justify-between border-b border-[#2A4560] pb-3">
        <div>
          <h3 id="jackpot-payout-modal-title" className="text-lg font-bold text-white">
            Pay Out Bad Beat Jackpot
          </h3>
          <p className="text-xs text-[#9FB3C8]">
            {`${payoutJackpot.name} | Pool: $${payoutPreview.total.toLocaleString()}`}
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          disabled={jackpotBusy}
          aria-label="Close Jackpot Payout Modal"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <BbjTableShareScanner
        tableNumber={payoutForm.table_number}
        onApplyRoster={({ loserName, winnerName, tableSeats, tableNumber }) => {
          setPayoutForm((f) => ({
            ...f,
            ...(loserName ? { loser_name: loserName } : {}),
            ...(winnerName ? { winner_name: winnerName } : {}),
            ...(tableSeats ? { table_seats: tableSeats } : {}),
            ...(tableNumber && !f.table_number ? { table_number: String(tableNumber) } : {}),
          }));
        }}
      />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Losing Hand Player</label>
          <input
            type="text"
            value={payoutForm.loser_name}
            onChange={(e) => setPayoutForm((f) => ({ ...f, loser_name: e.target.value }))}
            placeholder="Player Name"
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Winning Hand Player</label>
          <input
            type="text"
            value={payoutForm.winner_name}
            onChange={(e) => setPayoutForm((f) => ({ ...f, winner_name: e.target.value }))}
            placeholder="Player Name"
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Number</label>
          <input
            type="text"
            value={payoutForm.table_number}
            onChange={(e) => setPayoutForm((f) => ({ ...f, table_number: e.target.value }))}
            placeholder="E.g., 4"
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table Share Seats</label>
          <input
            type="number"
            min="1"
            max="10"
            value={payoutForm.table_seats}
            onChange={(e) => setPayoutForm((f) => ({ ...f, table_seats: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Loser %</label>
          <input
            type="number"
            value={payoutForm.loser_pct}
            onChange={(e) => setPayoutForm((f) => ({ ...f, loser_pct: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Winner %</label>
          <input
            type="number"
            value={payoutForm.winner_pct}
            onChange={(e) => setPayoutForm((f) => ({ ...f, winner_pct: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Table %</label>
          <input
            type="number"
            value={payoutForm.table_pct}
            onChange={(e) => setPayoutForm((f) => ({ ...f, table_pct: e.target.value }))}
            className="cmd-input w-full text-sm min-h-[44px]"
          />
        </div>
      </div>

      <FeltPhotoPickerField
        value={payoutForm.photo_data_url || ''}
        onChange={(url) => setPayoutForm((f) => ({ ...f, photo_data_url: url }))}
        disabled={jackpotBusy}
        label="Felt Photo Proof Of Qualifying Hand (Optional)"
      />

      <SatinPanel depth="inset" className="p-3.5 space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-[#9FB3C8]">{`Loser Share (${payoutForm.loser_pct}%)`}</span>
          <span className="font-bold text-[#F2F7FF]">${payoutPreview.loser.toLocaleString()}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[#9FB3C8]">{`Winner Share (${payoutForm.winner_pct}%)`}</span>
          <span className="font-bold text-[#F2F7FF]">${payoutPreview.winner.toLocaleString()}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[#9FB3C8]">{`Table Share (${payoutForm.table_pct}%, ${payoutPreview.seats} Seats)`}</span>
          <span className="font-bold text-[#F2F7FF]">
            {`$${payoutPreview.tableTotal.toLocaleString()} ($${payoutPreview.perSeat.toLocaleString()}/Seat)`}
          </span>
        </div>
        <div className="flex justify-between pt-2 border-t border-[#2A4560] text-xs text-[#BDD0E2]">
          <span>Pool Resets To Seed</span>
          <span className="font-bold">${Number(payoutJackpot.seed_amount || 0).toLocaleString()}</span>
        </div>
        {backupPoolLabel && (
          <div className="flex items-center gap-2 pt-1 text-xs text-[#F2F7FF] font-semibold">
            <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{`Auto-Seed Mapped From ${backupPoolLabel}`}</span>
          </div>
        )}
      </SatinPanel>

      {payoutPreview.error && (
        <p role="alert" className="text-sm font-semibold text-[#EF4444]">{payoutPreview.error}</p>
      )}

      <div className="flex gap-3">
        <SatinButton
          variant="secondary"
          onClick={onClose}
          disabled={jackpotBusy}
          className="flex-1 min-h-[44px] text-sm font-semibold"
        >
          Cancel
        </SatinButton>
        <SatinButton
          variant="danger"
          disabled={jackpotBusy || Boolean(payoutPreview.error)}
          onClick={onConfirm}
          data-testid="confirm-jackpot-payout-btn"
          className="flex-1 min-h-[44px] text-sm font-bold"
        >
          Confirm Payout And Reset
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
