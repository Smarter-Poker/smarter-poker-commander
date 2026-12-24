/** Cage Compliance drawer, Denomination Counter: chips, bills, blind count and the manager co-sign. */
import { EyeOff, Eye, RotateCcw, CheckCircle2, ShieldCheck, Lock, Loader2, Minus, Plus } from 'lucide-react';
import { STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { formatCurrency } from './cashierUtils';
import { CHIP_DENOMINATIONS, BILL_DENOMINATIONS } from './cageComplianceRules';

export default function CageDenominationCounterTab({
  denomCounts, expectedInput, setExpectedInput, blindMode, blindSubmitted, blindResult, managerPin,
  setManagerPin, managerPinError, setManagerPinError, managerPinBusy, managerCoSign, chipTrayTotal,
  cashDrawerTotal, grandTrayTotal, bankVariance, adjustDenomCount, setDenomExact, handleToggleBlindMode,
  handleResetCounter, handleSubmitBlindCount, handleVerifyManagerCoSign,
}) {
  return (
    <div className="space-y-4">
      {/* Blind Count Mode Header Toggle */}
      <div className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
        blindMode
          ? 'bg-[#0C55C0]/20 border-[#1054AE]/50'
          : 'bg-[#0A1829] border-[#445E77]'
      }`}>
        <div className="flex items-center gap-2.5 min-w-0">
          {blindMode
            ? <EyeOff className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
            : <Eye className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />}
          <div>
            <p className="text-xs font-bold text-[#F2F7FF]">
              {blindMode ? 'Blind Count Mode Active' : 'Standard Count Mode'}
            </p>
            <p className="text-xs text-[#9FB3C8]">
              {blindMode
                ? 'System Expected Balance Hidden Until Count Is Submitted'
                : 'Enable Blind Count Mode To Hide Expected Cage Balance While Counting'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleToggleBlindMode}
          aria-pressed={blindMode}
          className={`px-3 py-2 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 transition-colors ${
            blindMode
              ? 'bg-[#1054AE] text-white border-[#1054AE]'
              : 'bg-[#132A42] text-[#F2F7FF] border-[#445E77]'
          }`}
        >
          {blindMode ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
          Blind Count Mode
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
          <p className="text-xs text-[#9FB3C8]">Chip Tray Total</p>
          <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(chipTrayTotal)}</p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
          <p className="text-xs text-[#9FB3C8]">Cash Bills Total</p>
          <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(cashDrawerTotal)}</p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]">
          <p className="text-xs text-[#F2F7FF]">Physical Count Total</p>
          <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(grandTrayTotal)}</p>
        </div>
      </div>

      {!blindMode ? (
        <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-3">
          <div className="flex-1 min-w-[180px]">
            <label htmlFor="expected-bank-input" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Expected Bank Amount
            </label>
            <input
              id="expected-bank-input"
              type="number"
              min="0"
              step="0.01"
              value={expectedInput}
              onChange={(e) => setExpectedInput(e.target.value)}
              placeholder="Enter Expected Bank"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div className="text-right">
            <p className="text-xs text-[#9FB3C8]">Variance Vs Expected Bank</p>
            <p
              className={`text-xl font-black ${
                bankVariance === 0
                  ? 'text-[#F2F7FF]'
                  : bankVariance > 0
                    ? 'text-[#F2F7FF]'
                    : 'text-[#EF4444]'
              }`}
            >
              {bankVariance > 0 ? '+' : ''}{formatCurrency(bankVariance)}
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetCounter}
            className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset Counter
          </button>
        </div>
      ) : !blindSubmitted ? (
        <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-[#F2F7FF]">System Expected Balance Hidden</p>
            <p className="text-xs text-[#9FB3C8] mt-0.5">
              Count Physical Chips And Bills Below, Then Submit To Reveal Variance.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetCounter}
              className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset Counter
            </button>
            <button
              type="button"
              onClick={handleSubmitBlindCount}
              className="px-4 py-2 rounded-lg bg-[#0C55C0] border border-[#1054AE] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Submit Blind Count
            </button>
          </div>
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-[#0A1829] border border-[#1054AE]/50 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
              Blind Count Reveal: Expected Vs Physical
            </h3>
            <button
              type="button"
              onClick={handleResetCounter}
              className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#BDD0E2] inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              New Blind Count
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560]">
              <p className="text-xs text-[#9FB3C8]">Expected Balance</p>
              <p className="text-lg font-black text-[#F2F7FF] mt-0.5">
                {formatCurrency(blindResult?.expectedTotal || 0)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560]">
              <p className="text-xs text-[#9FB3C8]">Physical Count</p>
              <p className="text-lg font-black text-[#F2F7FF] mt-0.5">
                {formatCurrency(blindResult?.physicalTotal || 0)}
              </p>
            </div>
            <div className={`p-3 rounded-xl border ${
              blindResult?.status === 'balanced'
                ? 'bg-[#0C55C0]/15 border-[#1054AE]/40'
                : blindResult?.status === 'over'
                  ? 'bg-[#1054AE]/15 border-[#1054AE]/40'
                  : 'bg-[#EF4444]/15 border-[#EF4444]/40'
            }`}>
              <p className="text-xs text-[#BDD0E2]">
                {blindResult?.status === 'balanced'
                  ? 'Balanced'
                  : blindResult?.status === 'over'
                    ? 'Over Variance'
                    : 'Short Variance'}
              </p>
              <p className={`text-lg font-black mt-0.5 ${
                blindResult?.status === 'balanced'
                  ? 'text-[#F2F7FF]'
                  : blindResult?.status === 'over'
                    ? 'text-[#F2F7FF]'
                    : 'text-[#EF4444]'
              }`}>
                {(blindResult?.variance || 0) > 0 ? '+' : ''}
                {formatCurrency(blindResult?.variance || 0)}
              </p>
            </div>
          </div>

          {blindResult?.requiresManagerSignoff && (
            <div className="p-3 rounded-xl bg-[#040D18] border border-[#EF4444]/45 space-y-2.5">
              {managerCoSign ? (
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#F2F7FF]">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                    Manager Co-Sign Verified: {managerCoSign.name}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#0C55C0]/15 border border-[#1054AE]/40 uppercase">
                    {managerCoSign.role}
                  </span>
                </div>
              ) : (
                <form onSubmit={handleVerifyManagerCoSign} className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                    <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Manager PIN Co-Sign Required For Non-Zero Variance</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={STAFF_PIN_ENTRY_MAX}
                      value={managerPin}
                      onChange={(e) => {
                        setManagerPinError('');
                        setManagerPin(e.target.value.replace(/\D/g, '').slice(0, STAFF_PIN_ENTRY_MAX));
                      }}
                      placeholder="Manager PIN (4 Digits)"
                      aria-label="Manager Co-Sign PIN"
                      autoComplete="off"
                      className="flex-1 min-w-[160px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs font-bold tracking-widest text-center text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                    <button
                      type="submit"
                      disabled={managerPinBusy || managerPin.length !== STAFF_PIN_ENTRY_MAX}
                      className="px-4 py-2 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {managerPinBusy
                        ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        : <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />}
                      Co-Sign Variance
                    </button>
                  </div>
                  {managerPinError && (
                    <p className="text-xs font-semibold text-[#EF4444]">{managerPinError}</p>
                  )}
                </form>
              )}
            </div>
          )}
        </div>
      )}

      {/* Poker Chips */}
      <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2">
        <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Poker Chips</h3>
        {CHIP_DENOMINATIONS.map((d) => {
          const qty = Number(denomCounts[d.key]) || 0;
          const sub = qty * d.value;
          return (
            <div key={d.key} className="flex items-center justify-between gap-2 py-1.5 border-b border-[#132A42] last:border-b-0">
              <span className="text-xs font-bold text-[#F2F7FF] w-28">{d.label}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={`Decrease ${d.label}`}
                  onClick={() => adjustDenomCount(d.key, -1)}
                  className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                >
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <input
                  type="number"
                  min="0"
                  aria-label={`${d.label} Count`}
                  value={qty === 0 ? '' : qty}
                  placeholder="0"
                  onChange={(e) => setDenomExact(d.key, e.target.value)}
                  className="w-20 bg-[#132A42] border border-[#445E77] rounded-lg px-2 py-1.5 text-center text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                />
                <button
                  type="button"
                  aria-label={`Increase ${d.label}`}
                  onClick={() => adjustDenomCount(d.key, 1)}
                  className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => adjustDenomCount(d.key, 20)}
                  className="px-2 h-8 rounded-lg bg-[#0C55C0]/30 border border-[#1054AE]/50 text-xs font-bold text-[#F2F7FF]"
                >
                  +20
                </button>
              </div>
              <span className="text-xs font-bold text-[#F2F7FF] w-24 text-right">{formatCurrency(sub)}</span>
            </div>
          );
        })}
      </div>

      {/* Cash Bills */}
      <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2">
        <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Cash Bills</h3>
        {BILL_DENOMINATIONS.map((d) => {
          const qty = Number(denomCounts[d.key]) || 0;
          const sub = qty * d.value;
          return (
            <div key={d.key} className="flex items-center justify-between gap-2 py-1.5 border-b border-[#132A42] last:border-b-0">
              <span className="text-xs font-bold text-[#F2F7FF] w-28">{d.label}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={`Decrease ${d.label}`}
                  onClick={() => adjustDenomCount(d.key, -1)}
                  className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                >
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <input
                  type="number"
                  min="0"
                  aria-label={`${d.label} Count`}
                  value={qty === 0 ? '' : qty}
                  placeholder="0"
                  onChange={(e) => setDenomExact(d.key, e.target.value)}
                  className="w-20 bg-[#132A42] border border-[#445E77] rounded-lg px-2 py-1.5 text-center text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                />
                <button
                  type="button"
                  aria-label={`Increase ${d.label}`}
                  onClick={() => adjustDenomCount(d.key, 1)}
                  className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
              <span className="text-xs font-bold text-[#F2F7FF] w-24 text-right">{formatCurrency(sub)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
