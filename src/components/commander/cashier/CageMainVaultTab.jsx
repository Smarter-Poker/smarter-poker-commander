/** Cage Vault drawer, Main Vault: chip racks, cash bills and the bankroll summary. */
import { Minus, Plus, Loader2, Save } from 'lucide-react';
import { formatCurrency } from './cashierUtils';
import { DENOM_RING_STYLE } from './cageVaultDisplay';

export default function CageMainVaultTab({
  cashBillsUsd, setCashBillsUsd, vaultNote, setVaultNote, vaultMeta, savingVault, markerAgeing,
  liveVaultBalance, updateDenomChips, adjustDenomRacks, handleSaveVault,
}) {
  return (
    <form onSubmit={handleSaveVault} className="space-y-4">
      {/* Bankroll Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
          <p className="text-xs font-semibold text-[#BDD0E2]">Total Chips</p>
          <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(liveVaultBalance.totalChipsUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {liveVaultBalance.totalChipCount.toLocaleString()} Chips
          </p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
          <p className="text-xs font-semibold text-[#BDD0E2]">Cash Bills</p>
          <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(liveVaultBalance.cashBillsUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">Vault Currency</p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
          <p className="text-xs font-semibold text-[#BDD0E2]">Markers Out</p>
          <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(liveVaultBalance.markerReceivablesUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {markerAgeing.activeCount} Active
          </p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/60">
          <p className="text-xs font-semibold text-[#F2F7FF]">Cage Bankroll</p>
          <p className="text-base font-extrabold text-[#FFFFFF] mt-0.5">
            {formatCurrency(liveVaultBalance.totalCageBankrollUsd)}
          </p>
          <p className="text-xs text-[#BDD0E2]">Total Value</p>
        </div>
      </div>

      {/* Denomination Rack Inventory */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Chip Denomination Racks (100 Chips Per Rack)
          </h3>
          {vaultMeta.updated_by && (
            <span className="text-xs text-[#7F97B0]">
              Saved By {vaultMeta.updated_by}
            </span>
          )}
        </div>

        <div className="space-y-2">
          {liveVaultBalance.denominations.map((entry) => {
            const ringClass =
              DENOM_RING_STYLE[entry.denom] ||
              'bg-[#132A42] text-[#F2F7FF] border-[#445E77]';
            return (
              <div
                key={entry.denom}
                className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]/70 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 min-w-[130px]">
                  <span
                    className={`w-10 h-10 rounded-full border-2 flex items-center justify-center text-xs font-extrabold shrink-0 ${ringClass}`}
                  >
                    ${entry.denom}
                  </span>
                  <div>
                    <p className="text-sm font-bold text-[#F2F7FF]">
                      ${entry.denom.toLocaleString()} {entry.colorName}
                    </p>
                    <p className="text-xs text-[#7F97B0]">
                      {entry.racks.toLocaleString()} Racks
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={`Remove One Rack Of $${entry.denom} Chips`}
                    onClick={() => adjustDenomRacks(entry.denom, -1)}
                    className="px-2 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#BDD0E2] hover:border-[#1054AE] flex items-center gap-0.5"
                  >
                    <Minus className="w-3 h-3" aria-hidden="true" /> 100
                  </button>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    aria-label={`$${entry.denom} ${entry.colorName} Chip Count`}
                    value={entry.chips === 0 ? '' : entry.chips}
                    placeholder="0"
                    onChange={(e) => updateDenomChips(entry.denom, e.target.value)}
                    className="w-24 px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-center text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                  />
                  <button
                    type="button"
                    aria-label={`Add One Rack Of $${entry.denom} Chips`}
                    onClick={() => adjustDenomRacks(entry.denom, 1)}
                    className="px-2 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] hover:border-[#1054AE] flex items-center gap-0.5"
                  >
                    <Plus className="w-3 h-3" aria-hidden="true" /> 100
                  </button>
                </div>

                <div className="min-w-[92px] text-right">
                  <p className="text-sm font-extrabold text-[#F2F7FF]">
                    {formatCurrency(entry.totalUsd)}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Cash Bills & Audit Note */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="vault-cash-bills"
            className="block text-xs font-bold text-[#BDD0E2] mb-1"
          >
            Cash Bills In Vault ($)
          </label>
          <input
            id="vault-cash-bills"
            type="number"
            min="0"
            step="0.01"
            value={cashBillsUsd}
            onChange={(e) => setCashBillsUsd(e.target.value)}
            placeholder="0.00"
            className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
          />
        </div>
        <div>
          <label
            htmlFor="vault-snapshot-note"
            className="block text-xs font-bold text-[#BDD0E2] mb-1"
          >
            Vault Count Note (Optional)
          </label>
          <input
            id="vault-snapshot-note"
            type="text"
            value={vaultNote}
            onChange={(e) => setVaultNote(e.target.value)}
            placeholder="Shift Opening Or Closing Count"
            className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={savingVault}
        className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
      >
        {savingVault ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <Save className="w-4 h-4" aria-hidden="true" />
        )}
        {savingVault ? 'Saving Vault Snapshot...' : 'Save Main Vault Snapshot'}
      </button>
    </form>
  );
}
