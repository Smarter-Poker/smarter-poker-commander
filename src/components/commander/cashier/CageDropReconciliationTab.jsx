/** Cage Vault drawer, Drop Reconciliation: expected against counted, and the manager sign-off. */
import { Lock, Loader2, ShieldCheck } from 'lucide-react';
import { getVarianceBadgeMeta } from './cageVaultDisplay';
import { formatCurrency } from './cashierUtils';

export default function CageDropReconciliationTab({
  dropReconciliations, dropTableNumber, setDropTableNumber, dropShiftLabel, setDropShiftLabel, expectedDrop,
  setExpectedDrop, countedDrop, setCountedDrop, tableOpeners, setTableOpeners, tableClosers, setTableClosers,
  fillsUsd, setFillsUsd, creditsUsd, setCreditsUsd, toleranceUsd, setToleranceUsd, dropNote, setDropNote,
  dropManagerPin, setDropManagerPin, savingDrop, liveDropPreview, handleRecordDrop,
}) {
  const dropBadge = getVarianceBadgeMeta(
    liveDropPreview.status,
    liveDropPreview.withinTolerance
  );

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleRecordDrop}
        className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Table Drop-Box Reconciliation
          </h3>
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-bold ${dropBadge.classes}`}
          >
            {dropBadge.label}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div>
            <label
              htmlFor="drop-table-number"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Table Number
            </label>
            <input
              id="drop-table-number"
              type="number"
              min="1"
              value={dropTableNumber}
              onChange={(e) => setDropTableNumber(e.target.value)}
              placeholder="All / Room"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-shift-label"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Shift Label
            </label>
            <input
              id="drop-shift-label"
              type="text"
              value={dropShiftLabel}
              onChange={(e) => setDropShiftLabel(e.target.value)}
              placeholder="Main Shift"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-tolerance"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Tolerance ($)
            </label>
            <input
              id="drop-tolerance"
              type="number"
              min="0"
              step="1"
              value={toleranceUsd}
              onChange={(e) => setToleranceUsd(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="drop-expected"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Expected Table Drop ($)
            </label>
            <input
              id="drop-expected"
              type="number"
              min="0"
              step="0.01"
              value={expectedDrop}
              onChange={(e) => setExpectedDrop(e.target.value)}
              placeholder="0.00"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-counted"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Counted Drop ($)
            </label>
            <input
              id="drop-counted"
              type="number"
              min="0"
              step="0.01"
              value={countedDrop}
              onChange={(e) => setCountedDrop(e.target.value)}
              placeholder="0.00"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div>
            <label
              htmlFor="drop-openers"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Openers ($)
            </label>
            <input
              id="drop-openers"
              type="number"
              min="0"
              step="0.01"
              value={tableOpeners}
              onChange={(e) => setTableOpeners(e.target.value)}
              placeholder="0"
              className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-closers"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Closers ($)
            </label>
            <input
              id="drop-closers"
              type="number"
              min="0"
              step="0.01"
              value={tableClosers}
              onChange={(e) => setTableClosers(e.target.value)}
              placeholder="0"
              className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-fills"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Fills ($)
            </label>
            <input
              id="drop-fills"
              type="number"
              min="0"
              step="0.01"
              value={fillsUsd}
              onChange={(e) => setFillsUsd(e.target.value)}
              placeholder="0"
              className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="drop-credits"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Credits ($)
            </label>
            <input
              id="drop-credits"
              type="number"
              min="0"
              step="0.01"
              value={creditsUsd}
              onChange={(e) => setCreditsUsd(e.target.value)}
              placeholder="0"
              className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>

        {/* Live Reconciliation Metrics */}
        <div className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] grid grid-cols-3 gap-2 text-center">
          <div>
            <p className="text-xs text-[#7F97B0]">Drop Variance</p>
            <p
              className={`text-sm font-extrabold mt-0.5 ${
                liveDropPreview.status === 'balanced'
                  ? 'text-[#F2F7FF]'
                  : liveDropPreview.withinTolerance
                    ? 'text-[#F2F7FF]'
                    : 'text-[#F87171]'
              }`}
            >
              {liveDropPreview.varianceUsd > 0 ? '+' : ''}
              {formatCurrency(liveDropPreview.varianceUsd)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#7F97B0]">Net Chip Delta</p>
            <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
              {liveDropPreview.netTableChipDelta > 0 ? '+' : ''}
              {formatCurrency(liveDropPreview.netTableChipDelta)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[#7F97B0]">Tolerance Status</p>
            <p
              className={`text-xs font-bold mt-1 ${
                liveDropPreview.withinTolerance ? 'text-[#F2F7FF]' : 'text-[#F87171]'
              }`}
            >
              {liveDropPreview.withinTolerance ? 'Within Tolerance' : 'PIN Required'}
            </p>
          </div>
        </div>

        <div>
          <label
            htmlFor="drop-note"
            className="block text-xs font-semibold text-[#BDD0E2] mb-1"
          >
            Reconciliation Note (Optional)
          </label>
          <input
            id="drop-note"
            type="text"
            value={dropNote}
            onChange={(e) => setDropNote(e.target.value)}
            placeholder="Explain Variance Or Shift Details"
            className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
          />
        </div>

        {liveDropPreview.requiresManagerSignoff && (
          <div className="p-3 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#F87171]">
              <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                Manager PIN Sign-Off Required (Variance Exceeds{' '}
                {formatCurrency(liveDropPreview.toleranceUsd)})
              </span>
            </div>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              aria-label="Manager PIN For Drop Reconciliation"
              value={dropManagerPin}
              onChange={(e) => setDropManagerPin(e.target.value.replace(/\D/g, ''))}
              placeholder="Enter Manager PIN"
              className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#DC2626]/60 text-sm font-bold text-[#FFFFFF] tracking-widest focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={savingDrop}
          className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
        >
          {savingDrop ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
          )}
          {savingDrop ? 'Recording Drop...' : 'Record Drop Reconciliation'}
        </button>
      </form>

      {/* Recent Drop Reconciliations */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-2.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
          Recent Drop Reconciliations ({dropReconciliations.length})
        </h3>
        {dropReconciliations.length === 0 ? (
          <p className="text-xs text-[#7F97B0] py-4 text-center">
            No Drop Reconciliations Recorded Yet
          </p>
        ) : (
          <div className="space-y-2">
            {dropReconciliations.slice(0, 15).map((item) => {
              const badge = getVarianceBadgeMeta(item.status, item.within_tolerance);
              return (
                <div
                  key={item.id}
                  className="p-3 rounded-xl bg-[#040D18] border border-[#445E77]/70 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-[#F2F7FF]">
                        {item.table_number
                          ? `Table ${item.table_number}`
                          : 'Room Drop'}{' '}
                        - {item.shift_label || 'Main Shift'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge.classes}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <span className="text-xs text-[#7F97B0]">
                      {item.business_date || ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                    <span>
                      Expected:{' '}
                      <strong className="text-[#F2F7FF]">
                        {formatCurrency(item.expected_table_drop_usd)}
                      </strong>
                    </span>
                    <span>
                      Counted:{' '}
                      <strong className="text-[#F2F7FF]">
                        {formatCurrency(item.counted_drop_usd)}
                      </strong>
                    </span>
                    <span>
                      Variance:{' '}
                      <strong className="text-[#F2F7FF]">
                        {Number(item.variance_usd) > 0 ? '+' : ''}
                        {formatCurrency(item.variance_usd)}
                      </strong>
                    </span>
                    {item.manager_signoff_verified && (
                      <span className="text-[#F2F7FF] font-semibold">
                        Signed By {item.manager_signoff_actor || 'Manager'}
                      </span>
                    )}
                  </div>
                  {item.note && (
                    <p className="text-xs text-[#7F97B0]">{item.note}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
