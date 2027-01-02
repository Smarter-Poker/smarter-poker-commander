/**
 * Close Day Step 3 Sign-Off & Step 4 Confirmation + Casino Blind Cage Count Panel (lazy-loaded).
 * Exports `CloseDayBlindCountPanel` (used inside Step 2 when Blind Count Mode is enabled)
 * and default `CloseDayStep3BlindCount` (handles Step 3 Manager PIN Sign-Off & Step 4 Done).
 */
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FileText,
  Loader2,
  Lock,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import LostAnswerNotice from '../shared/LostAnswer';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { PIN_PAD_KEYS } from '../../../lib/commander/usePinPadKeys';
import { formatClientDate } from '../../../hooks/useClientNow';
import {
  BILL_DENOMINATIONS,
  CHIP_DENOMINATIONS,
  formatMoney,
} from './closeDayShared';
import { AccountingDigestBar, StatCard } from './CloseDayWidgets';

export function CloseDayBlindCountPanel({ ctx }) {
  const {
    blindSubmitted,
    blindPhysicalTotal,
    hasActualCash,
    parsedActualCash,
    handleResetBlindCount,
    blindDenomCounts,
    adjustBlindDenom,
    setBlindDenomExact,
    handleSubmitBlindCount,
    blindResult,
    blindManagerCoSign,
    handleVerifyBlindManagerPin,
    blindManagerPin,
    setBlindManagerError,
    setBlindManagerPin,
    blindManagerBusy,
    blindManagerError,
  } = ctx;

  if (!blindSubmitted) {
    return (
      <div className="bg-[#040D18] border border-[#1054AE]/40 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
              Physical Bill &amp; Chip Denomination Count
            </p>
            <p className="text-lg font-black text-white mt-0.5">
              {formatMoney(blindPhysicalTotal > 0 ? blindPhysicalTotal : (hasActualCash ? parsedActualCash : 0))}
            </p>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleResetBlindCount}
            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset Count
          </SatinButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="p-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Cash Bills</p>
            {BILL_DENOMINATIONS.map((d) => {
              const qty = Number(blindDenomCounts[d.key]) || 0;
              return (
                <div key={d.key} className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-[#F2F7FF] w-16">{d.label}</span>
                  <div className="flex items-center gap-1">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      aria-label={`Decrease ${d.label}`}
                      onClick={() => adjustBlindDenom(d.key, -1)}
                      className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                    >
                      <Minus className="w-3 h-3" />
                    </SatinButton>
                    <input
                      type="number"
                      min="0"
                      aria-label={`${d.label} Count`}
                      value={qty === 0 ? '' : qty}
                      placeholder="0"
                      onChange={(e) => setBlindDenomExact(d.key, e.target.value)}
                      className="w-16 bg-[#132A42] border border-[#445E77] rounded px-1.5 py-1 text-center text-xs font-bold text-white outline-none focus:border-[#1054AE]"
                    />
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      aria-label={`Increase ${d.label}`}
                      onClick={() => adjustBlindDenom(d.key, 1)}
                      className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                    >
                      <Plus className="w-3 h-3" />
                    </SatinButton>
                  </div>
                  <span className="text-xs font-bold text-[#F2F7FF] w-16 text-right">
                    {formatMoney(qty * d.value)}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="p-2.5 rounded-xl bg-[#0A1829] border border-[#2A4560] space-y-1.5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">Poker Chips</p>
            {CHIP_DENOMINATIONS.map((d) => {
              const qty = Number(blindDenomCounts[d.key]) || 0;
              return (
                <div key={d.key} className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-[#F2F7FF] w-20">{d.label}</span>
                  <div className="flex items-center gap-1">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      aria-label={`Decrease ${d.label}`}
                      onClick={() => adjustBlindDenom(d.key, -1)}
                      className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                    >
                      <Minus className="w-3 h-3" />
                    </SatinButton>
                    <input
                      type="number"
                      min="0"
                      aria-label={`${d.label} Count`}
                      value={qty === 0 ? '' : qty}
                      placeholder="0"
                      onChange={(e) => setBlindDenomExact(d.key, e.target.value)}
                      className="w-16 bg-[#132A42] border border-[#445E77] rounded px-1.5 py-1 text-center text-xs font-bold text-white outline-none focus:border-[#1054AE]"
                    />
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      aria-label={`Increase ${d.label}`}
                      onClick={() => adjustBlindDenom(d.key, 1)}
                      className="min-w-[44px] min-h-[44px] sm:min-w-[32px] sm:min-h-[32px] p-0 flex items-center justify-center"
                    >
                      <Plus className="w-3 h-3" />
                    </SatinButton>
                  </div>
                  <span className="text-xs font-bold text-[#F2F7FF] w-16 text-right">
                    {formatMoney(qty * d.value)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <SatinButton
          variant="primary"
          onClick={handleSubmitBlindCount}
          className="w-full min-h-[48px] py-3 text-sm font-bold flex items-center justify-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" />
          Submit Blind Count
        </SatinButton>
      </div>
    );
  }

  return (
    <div className="bg-[#040D18] border border-[#1054AE]/50 rounded-xl p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
          Blind Count Reveal: Expected Vs Physical
        </span>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={handleResetBlindCount}
          className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1"
        >
          <RotateCcw className="w-3 h-3" /> Recount
        </SatinButton>
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <StatCard label="Expected Balance" value={formatMoney(blindResult?.expectedTotal ?? 0)} color="#F2F7FF" />
        <StatCard label="Physical Count" value={formatMoney(blindResult?.physicalTotal ?? 0)} color="#1054AE" />
        <StatCard
          label={blindResult?.status === 'balanced' ? 'Balanced' : blindResult?.status === 'over' ? 'Cash Over' : 'Cash Short'}
          value={`${(blindResult?.variance || 0) > 0 ? '+' : ''}${formatMoney(blindResult?.variance ?? 0)}`}
          color={blindResult?.status === 'balanced' ? '#1054AE' : blindResult?.status === 'over' ? '#1054AE' : '#EF4444'}
        />
      </div>

      {blindResult?.requiresManagerSignoff && (
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#EF4444]/45 space-y-2.5">
          {blindManagerCoSign ? (
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#F2F7FF]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                Manager PIN Co-Sign Verified: {blindManagerCoSign.name}
              </span>
              <span className="px-2 py-0.5 rounded bg-[#1054AE]/15 border border-[#1054AE]/40 uppercase">
                {blindManagerCoSign.role}
              </span>
            </div>
          ) : (
            <form onSubmit={handleVerifyBlindManagerPin} className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                <Lock className="w-4 h-4 shrink-0" />
                <span>Manager PIN Co-Sign Required For Non-Zero Variance</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={blindManagerPin}
                  onChange={(e) => {
                    setBlindManagerError('');
                    setBlindManagerPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                  }}
                  placeholder="4-Digit Manager PIN"
                  aria-label="Manager Co-Sign PIN"
                  autoComplete="off"
                  className="flex-1 min-w-[160px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs font-bold tracking-widest text-center text-white focus:outline-none focus:border-[#1054AE]"
                />
                <SatinButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={blindManagerBusy || blindManagerPin.length !== 4}
                  className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {blindManagerBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  Co-Sign Variance
                </SatinButton>
              </div>
              {blindManagerError && (
                <p className="text-xs font-semibold text-[#EF4444]">{blindManagerError}</p>
              )}
            </form>
          )}
        </div>
      )}
    </div>
  );
}

export default function CloseDayStep3BlindCount({ ctx }) {
  const {
    step,
    setStep,
    venueId,
    statusVersion,
    setChecklistBlocking,
    CloseoutChecklist,
    showPreCloseRadar,
    setShowPreCloseRadar,
    AnomalyRadarPanel,
    todayClose,
    pinError,
    lost,
    setPinError,
    pin,
    setPin,
    submitClose,
    verifying,
    checklistBlocking,
    todayKey,
    now,
    cageStats,
    dayStats,
    hasActualCash,
    cashVariance,
    digestPhone,
    setDigestPhone,
    sendingDigest,
    digestPreview,
    handleDownloadQuickBooks,
    handleDownloadXero,
    handleSendOwnerDigest,
    lastClose,
    printZReport,
    printThermalZTape,
    router,
    isDemoSession,
  } = ctx;

  if (step === 4) {
    const isDryRunResult = Boolean(isDemoSession || lastClose?.dry_run);
    return (
      <div className="py-8 text-center space-y-6">
        <div className="w-20 h-20 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-10 h-10 text-[#F2F7FF]" />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-white mb-1">
            {isDryRunResult ? 'Sample Dry-Run Z-Report Generated' : 'Business Day Closed'}
          </h2>
          <p className="text-sm text-[#BDD0E2]">
            {isDryRunResult
              ? '24/7 Live Sample Floor Remains Open. Cash Games, Tournaments, And Waitlist Continue Uninterrupted.'
              : `${todayKey ? formatDateKey(todayKey, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : formatClientDate(now, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} Has Been Locked And The Room Is Set To Closed.`}
          </p>
        </div>

        <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 text-center">
          <StatCard label="Net Cage Drop" value={formatMoney(cageStats.net_drop)} color="#1054AE" />
          <StatCard label="Time + Tourney Rev" value={formatMoney(dayStats.total_revenue)} color="#1054AE" />
          <StatCard
            label="Cash Variance"
            value={hasActualCash ? `${cashVariance > 0 ? '+' : ''}${formatMoney(cashVariance)}` : 'Not Entered'}
            color={cashVariance === 0 ? '#1054AE' : cashVariance != null && cashVariance < 0 ? '#EF4444' : '#1054AE'}
          />
        </div>

        <div className="text-left">
          <AccountingDigestBar
            digestPhone={digestPhone}
            onDigestPhoneChange={setDigestPhone}
            sendingDigest={sendingDigest}
            digestPreview={digestPreview}
            onQuickBooks={() => handleDownloadQuickBooks(lastClose)}
            onXero={() => handleDownloadXero(lastClose)}
            onSendDigest={() => handleSendOwnerDigest(lastClose)}
          />
        </div>

        <div className="space-y-3 max-w-md mx-auto">
          <SatinButton
            variant="primary"
            size="lg"
            data-testid="close-day-final-ztape-btn"
            onClick={() => printThermalZTape?.(lastClose)}
            className="w-full min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2"
          >
            <Printer className="w-5 h-5" /> Print Cage Z-Tape (80mm)
          </SatinButton>
          <SatinButton
            variant="primary"
            size="lg"
            onClick={() => printZReport(lastClose)}
            className="w-full min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2"
          >
            <Printer className="w-5 h-5" /> Print Z-Report
          </SatinButton>
          <SatinButton
            variant="primary"
            size="lg"
            onClick={() => router.push('/commander/reports/daily-summary')}
            className="w-full min-h-[48px] py-3.5 text-base font-semibold flex items-center justify-center gap-2"
          >
            <FileText className="w-5 h-5" /> View Daily Report
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="lg"
            onClick={() => router.push('/commander/dashboard')}
            className="w-full min-h-[48px] py-3.5 text-base font-semibold"
          >
            Return To Dashboard
          </SatinButton>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SatinButton
        variant="ghost"
        size="sm"
        onClick={() => setStep(2)}
        className="min-h-[44px] flex items-center gap-1.5 text-sm font-medium"
      >
        <ChevronLeft className="w-4 h-4" /> Back To Z-Report
      </SatinButton>

      {venueId && CloseoutChecklist && (
        <CloseoutChecklist
          venueId={venueId}
          refreshKey={statusVersion}
          onBlockingChange={setChecklistBlocking}
        />
      )}

      {/* Collapsible Pre-Close Anomaly Check */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden">
        <SatinButton
          variant="ghost"
          onClick={() => setShowPreCloseRadar((v) => !v)}
          aria-expanded={showPreCloseRadar}
          className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between text-left"
        >
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <span className="text-sm font-bold text-white">Pre-Close Anomaly Check</span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] font-semibold">
              Floor &amp; Cage Radar
            </span>
          </div>
          {showPreCloseRadar ? (
            <ChevronUp className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
          )}
        </SatinButton>
        {showPreCloseRadar && venueId && AnomalyRadarPanel && (
          <div className="p-3 border-t border-[#445E77]">
            <AnomalyRadarPanel
              venueId={venueId}
              range="today"
              compact
              title="Pre-Close Anomaly Check"
            />
          </div>
        )}
      </div>

      <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 text-center space-y-4">
        <h2 className="text-xl font-bold text-white">
          {todayClose ? 'Owner Override Sign-Off' : 'Manager Sign-Off'}
        </h2>
        <p className="text-sm text-[#BDD0E2]">
          {todayClose
            ? 'Enter An Owner 4-Digit PIN To Amend Today And Lock The Room'
            : 'Enter An Owner Or Manager 4-Digit PIN To Confirm Close (Keyboard Supported)'}
        </p>

        {pinError && (
          <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-semibold">
            {pinError}
          </div>
        )}

        <LostAnswerNotice lost={lost} />

        <div className="flex justify-center gap-3 my-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`w-14 h-14 rounded-xl border-2 flex items-center justify-center text-2xl font-bold ${
                pin.length > i
                  ? 'border-[#1054AE] bg-[#0C55C0]/15 text-white'
                  : 'border-[#445E77] bg-[#040D18] text-[#7F97B0]'
              }`}
            >
              {pin[i] ? '*' : ''}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-3 max-w-xs mx-auto" {...PIN_PAD_KEYS}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((key, i) => {
            if (key === null) return <div key={i} />;
            return (
              <SatinButton
                key={i}
                variant="secondary"
                onClick={() => {
                  setPinError('');
                  if (key === 'del') setPin((prev) => prev.slice(0, -1));
                  else if (pin.length < 4) setPin((prev) => prev + key);
                }}
                className="py-4 min-h-[56px] text-xl font-semibold"
              >
                {key === 'del' ? 'Del' : key}
              </SatinButton>
            );
          })}
        </div>

        <SatinButton
          variant="primary"
          size="lg"
          onClick={submitClose}
          disabled={pin.length !== 4 || verifying || (!isDemoSession && checklistBlocking > 0)}
          className="w-full mt-4 min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
        >
          {verifying ? <Loader2 className="w-5 h-5 animate-spin" /> : <Lock className="w-5 h-5" />}
          {isDemoSession ? 'Generate Sample Dry-Run Z-Report' : 'Confirm Close & Lock Room'}
        </SatinButton>
      </div>
    </div>
  );
}
