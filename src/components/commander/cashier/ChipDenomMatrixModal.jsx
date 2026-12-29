/**
 * Per-Denomination Chip-Tray & Cash-Bill Reconciliation Matrix Modal (P6-18)
 *
 * Uses SatinDialog (registered in SATIN_DIALOG_IDS as 'cashier-chip-denom-matrix')
 * and #SMARTERDESIGN palette strictly (zero baby blue, zero yellow/amber,
 * zero light text on #EF4444, zero em-dashes, Title Case).
 */
import { useState, useMemo } from 'react';
import { Calculator, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { SatinDialog, SatinButton } from '../shared/Satin';
import {
  CHIP_DENOMS,
  CASH_BILL_DENOMS,
  computeChipDenomMatrix,
} from '../../../lib/commander/chipDenomMatrix';
import dlg from './CashierDialogs.module.css';

function emptyMap(denoms) {
  const out = {};
  for (const d of denoms) out[String(d)] = '';
  return out;
}

function formatUsd(amount) {
  return `$${Number(amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ChipDenomMatrixModal({
  initialChips = null,
  initialBills = null,
  expectedChips = null,
  expectedBills = null,
  onApply,
  onClose,
}) {
  const [chipInputs, setChipInputs] = useState(() => {
    const base = emptyMap(CHIP_DENOMS);
    if (initialChips && typeof initialChips === 'object') {
      for (const d of CHIP_DENOMS) {
        const key = String(d);
        if (initialChips[key] !== undefined && initialChips[key] !== null) {
          base[key] = String(initialChips[key]);
        }
      }
    }
    return base;
  });

  const [billInputs, setBillInputs] = useState(() => {
    const base = emptyMap(CASH_BILL_DENOMS);
    if (initialBills && typeof initialBills === 'object') {
      for (const d of CASH_BILL_DENOMS) {
        const key = String(d);
        if (initialBills[key] !== undefined && initialBills[key] !== null) {
          base[key] = String(initialBills[key]);
        }
      }
    }
    return base;
  });

  const matrix = useMemo(
    () =>
      computeChipDenomMatrix({
        chips: chipInputs,
        bills: billInputs,
        expected_chips: expectedChips,
        expected_bills: expectedBills,
      }),
    [chipInputs, billInputs, expectedChips, expectedBills],
  );

  const handleChipChange = (denom, value) => {
    const cleaned = value.replace(/[^0-9]/g, '');
    setChipInputs((prev) => ({ ...prev, [String(denom)]: cleaned }));
  };

  const handleBillChange = (denom, value) => {
    const cleaned = value.replace(/[^0-9]/g, '');
    setBillInputs((prev) => ({ ...prev, [String(denom)]: cleaned }));
  };

  const handleReset = () => {
    setChipInputs(emptyMap(CHIP_DENOMS));
    setBillInputs(emptyMap(CASH_BILL_DENOMS));
  };

  const handleConfirm = () => {
    if (!matrix.ok) return;
    onApply?.(matrix);
  };

  return (
    <SatinDialog
      id="cashier-chip-denom-matrix"
      onDismiss={onClose}
      label="Per-Denomination Chip-Tray Reconciliation Matrix"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetLarge || dlg.sheetMedium}`}
    >
      <div className="p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-[#445E77] pb-3">
          <h3 className="text-lg font-bold text-[#F2F7FF] flex items-center gap-2">
            <Calculator className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            Chip-Tray &amp; Cash-Bill Matrix
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Chip-Tray Matrix"
            className="text-[#BDD0E2] hover:text-[#F2F7FF] text-2xl leading-none px-1"
          >
            &times;
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Chip Denominations */}
          <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between border-b border-[#1B3753] pb-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                Chip Denominations
              </span>
              <span className="text-sm font-bold text-[#F2F7FF]" data-testid="matrix-chips-total">
                {formatUsd(matrix.chips_total_dollars)}
              </span>
            </div>
            <div className="space-y-1.5">
              {matrix.chip_rows.map((row) => (
                <div
                  key={`chip-${row.denom}`}
                  className="grid grid-cols-[72px_1fr_92px] items-center gap-2 text-xs"
                >
                  <label
                    htmlFor={`chip-denom-${row.denom}`}
                    className="font-bold text-[#F2F7FF]"
                  >
                    {row.label}
                  </label>
                  <input
                    id={`chip-denom-${row.denom}`}
                    type="text"
                    inputMode="numeric"
                    value={chipInputs[String(row.denom)]}
                    onChange={(e) => handleChipChange(row.denom, e.target.value)}
                    placeholder="0"
                    aria-label={`${row.label} Chip Count`}
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-[#F2F7FF] text-sm font-semibold outline-none focus:border-[#1054AE]"
                  />
                  <div className="text-right">
                    <div className="font-semibold text-[#F2F7FF]">
                      {formatUsd(row.subtotal_dollars)}
                    </div>
                    {row.variance_count !== 0 && (
                      <div className="text-[11px] font-bold text-[#EF4444]">
                        {row.variance_count > 0 ? `+${row.variance_count}` : row.variance_count} ({row.variance_dollars >= 0 ? '+' : '-'}${Math.abs(row.variance_dollars).toLocaleString('en-US')})
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Cash Bill Denominations */}
          <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between border-b border-[#1B3753] pb-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#BDD0E2]">
                Cash Bill Denominations
              </span>
              <span className="text-sm font-bold text-[#F2F7FF]" data-testid="matrix-bills-total">
                {formatUsd(matrix.bills_total_dollars)}
              </span>
            </div>
            <div className="space-y-1.5">
              {matrix.bill_rows.map((row) => (
                <div
                  key={`bill-${row.denom}`}
                  className="grid grid-cols-[72px_1fr_92px] items-center gap-2 text-xs"
                >
                  <label
                    htmlFor={`bill-denom-${row.denom}`}
                    className="font-bold text-[#F2F7FF]"
                  >
                    {row.label}
                  </label>
                  <input
                    id={`bill-denom-${row.denom}`}
                    type="text"
                    inputMode="numeric"
                    value={billInputs[String(row.denom)]}
                    onChange={(e) => handleBillChange(row.denom, e.target.value)}
                    placeholder="0"
                    aria-label={`${row.label} Bill Count`}
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-[#F2F7FF] text-sm font-semibold outline-none focus:border-[#1054AE]"
                  />
                  <div className="text-right">
                    <div className="font-semibold text-[#F2F7FF]">
                      {formatUsd(row.subtotal_dollars)}
                    </div>
                    {row.variance_count !== 0 && (
                      <div className="text-[11px] font-bold text-[#EF4444]">
                        {row.variance_count > 0 ? `+${row.variance_count}` : row.variance_count} ({row.variance_dollars >= 0 ? '+' : '-'}${Math.abs(row.variance_dollars).toLocaleString('en-US')})
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Variance & Grand Total Summary */}
        <div className="bg-[#0B1A2C] border border-[#445E77] rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[#BDD0E2]">
              Combined Tray &amp; Cash Total
            </p>
            <p className="text-xl font-black text-[#F2F7FF]" data-testid="matrix-grand-total">
              {formatUsd(matrix.grand_total_dollars)}
            </p>
          </div>
          {matrix.hidden_offset_variance ? (
            <div
              role="alert"
              className="flex items-center gap-2 bg-[#132A42] border border-[#EF4444] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF]"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              Hidden Denomination Offset Detected (Flat Total Matches, Individual Denominations Vary)
            </div>
          ) : matrix.has_denomination_variance ? (
            <div
              role="alert"
              className="flex items-center gap-2 bg-[#132A42] border border-[#EF4444] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF]"
            >
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              Denomination Variance: {formatUsd(matrix.total_variance_dollars)} Across {matrix.variance_by_denomination.length} Row(s)
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#BDD0E2]">
              <CheckCircle2 className="w-4 h-4 text-[#1054AE]" aria-hidden="true" />
              All Denominations Validated
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <SatinButton variant="ghost" size="sm" className="px-3 py-2" onClick={handleReset}>
            Clear Counts
          </SatinButton>
          <SatinButton variant="secondary" size="sm" className="px-3 py-2" onClick={onClose}>
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            size="md"
            className="px-4 py-2"
            disabled={!matrix.ok}
            onClick={handleConfirm}
          >
            Apply Denomination Breakdown
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
