/**
 * Dealer Toke Pool Calculator & ADP / Gusto Payroll Exporter Modal (#SMARTERDESIGN)
 *
 * Interactive Toke Pool Calculator:
 * - Load dealer cash downs, tournament downs, and worked hours for any business date range
 * - Live cent-accurate preview of Cash Share, Tournament Share, and Total Payout per dealer
 * - Save And Finalize Pool via POST /api/commander/dealers/toke-pool (audit logged)
 * - 1-Click Download For ADP Payroll CSV Or Gusto Payroll CSV (formula-injection safe)
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X,
  DollarSign,
  Download,
  Calculator,
  CheckCircle,
  AlertCircle,
  RefreshCw,
  Calendar,
  Users,
  Clock,
  FileSpreadsheet,
  History,
  Loader2,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';
import { triggerTextDownload } from '../../../lib/commander/accountingExport';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

function toCents(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function formatMoney(value) {
  const num = Number(value);
  const safe = Number.isFinite(num) ? num : 0;
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function escapePayrollCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  let safe = raw;
  if (/^['=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function allocateCentsPreview(poolCents, weights) {
  const result = new Array(weights.length).fill(0);
  if (poolCents <= 0 || weights.length === 0) return result;
  const totalWeight = weights.reduce((acc, w) => acc + (w > 0 ? w : 0), 0);
  if (totalWeight <= 0) return result;

  const entries = [];
  let assigned = 0;
  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i] > 0 ? weights[i] : 0;
    if (w <= 0) continue;
    const exact = (poolCents * w) / totalWeight;
    const floorVal = Math.floor(exact);
    result[i] = floorVal;
    assigned += floorVal;
    entries.push({ index: i, weight: w, remainder: exact - floorVal });
  }

  const leftover = poolCents - assigned;
  if (leftover > 0 && entries.length > 0) {
    entries.sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.index - b.index;
    });
    for (let i = 0; i < leftover; i += 1) {
      result[entries[i % entries.length].index] += 1;
    }
  }
  return result;
}

function computeLiveDistribution(dealers, cashPoolVal, tournamentPoolVal) {
  const cashPoolCents = Math.max(0, toCents(cashPoolVal));
  const tournamentPoolCents = Math.max(0, toCents(tournamentPoolVal));
  const totalPoolCents = cashPoolCents + tournamentPoolCents;

  const cashWeights = dealers.map((d) => Math.max(0, Number(d.cash_downs) || 0));
  const tournamentWeights = dealers.map((d) => Math.max(0, Number(d.tournament_downs) || 0));
  const combinedWeights = dealers.map((d, idx) => cashWeights[idx] + tournamentWeights[idx]);
  const hoursWeights = dealers.map((d) => Math.max(0, Number(d.hours_worked) || 0));

  const totalCashDowns = cashWeights.reduce((a, b) => a + b, 0);
  const totalTournamentDowns = tournamentWeights.reduce((a, b) => a + b, 0);
  const totalDowns = totalCashDowns + totalTournamentDowns;
  const totalHours = round2(hoursWeights.reduce((a, b) => a + b, 0));

  const effCashWeights = totalCashDowns > 0
    ? cashWeights
    : totalDowns > 0
      ? combinedWeights
      : hoursWeights;
  const effTournamentWeights = totalTournamentDowns > 0
    ? tournamentWeights
    : totalDowns > 0
      ? combinedWeights
      : hoursWeights;

  const cashShares = allocateCentsPreview(cashPoolCents, effCashWeights);
  const tournamentShares = allocateCentsPreview(tournamentPoolCents, effTournamentWeights);

  const rows = dealers.map((d, idx) => {
    const cashShareCents = cashShares[idx] || 0;
    const tournamentShareCents = tournamentShares[idx] || 0;
    const totalPayoutCents = cashShareCents + tournamentShareCents;
    return {
      ...d,
      cash_downs: cashWeights[idx],
      tournament_downs: tournamentWeights[idx],
      total_downs: combinedWeights[idx],
      cash_share_cents: cashShareCents,
      cash_share: fromCents(cashShareCents),
      tournament_share_cents: tournamentShareCents,
      tournament_share: fromCents(tournamentShareCents),
      total_payout_cents: totalPayoutCents,
      total_payout: fromCents(totalPayoutCents),
    };
  });

  const distributedCashCents = rows.reduce((acc, r) => acc + r.cash_share_cents, 0);
  const distributedTournamentCents = rows.reduce((acc, r) => acc + r.tournament_share_cents, 0);
  const distributedTotalCents = distributedCashCents + distributedTournamentCents;

  return {
    rows,
    summary: {
      dealer_count: rows.length,
      total_cash_downs: totalCashDowns,
      total_tournament_downs: totalTournamentDowns,
      total_downs: totalDowns,
      total_hours: totalHours,
      cash_toke_pool: fromCents(cashPoolCents),
      tournament_staff_pool: fromCents(tournamentPoolCents),
      total_pool: fromCents(totalPoolCents),
      distributed_cash_total: fromCents(distributedCashCents),
      distributed_tournament_total: fromCents(distributedTournamentCents),
      distributed_total: fromCents(distributedTotalCents),
      cash_rate_per_down: totalCashDowns > 0 ? round2((cashPoolCents / 100) / totalCashDowns) : 0,
      tournament_rate_per_down: totalTournamentDowns > 0
        ? round2((tournamentPoolCents / 100) / totalTournamentDowns)
        : 0,
      reconciled: distributedTotalCents === totalPoolCents || totalPoolCents === 0,
    },
  };
}

function buildLocalPayrollCsv(rows, provider, periodLabel) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const period = String(periodLabel || '').trim();

  if (provider === 'gusto') {
    const headers = [
      'first_name',
      'last_name',
      'employee_id',
      'pay_period',
      'regular_hours',
      'overtime_hours',
      'cash_tips',
      'tournament_bonus',
      'total_toke_payout',
      'total_downs',
    ];
    const lines = [headers.map(escapePayrollCell).join(',')];
    for (const r of safeRows) {
      const fullName = String(r.dealer_name || r.name || '').trim();
      const parts = fullName ? fullName.split(/\s+/) : [];
      const firstName = parts[0] || '';
      const lastName = parts.length > 1 ? parts.slice(1).join(' ') : '';
      lines.push([
        firstName,
        lastName,
        r.employee_id || r.dealer_id || '',
        period,
        (Number(r.regular_hours ?? r.hours_worked ?? 0) || 0).toFixed(2),
        (Number(r.overtime_hours ?? 0) || 0).toFixed(2),
        (Number(r.cash_share ?? 0) || 0).toFixed(2),
        (Number(r.tournament_share ?? 0) || 0).toFixed(2),
        (Number(r.total_payout ?? 0) || 0).toFixed(2),
        String(Number(r.total_downs ?? 0) || 0),
      ].map(escapePayrollCell).join(','));
    }
    return lines.join('\n');
  }

  const headers = [
    'Co Code',
    'Batch ID',
    'File #',
    'Employee Name',
    'Pay Period',
    'Reg Hours',
    'O/T Hours',
    'Cash Downs',
    'Tournament Downs',
    'Cash Toke Earnings',
    'Tournament Staff Earnings',
    'Total Toke Earnings',
  ];
  const lines = [headers.map(escapePayrollCell).join(',')];
  for (const r of safeRows) {
    lines.push([
      'CMD',
      period || 'TOKE',
      r.employee_id || r.dealer_id || '',
      r.dealer_name || r.name || '',
      period,
      (Number(r.regular_hours ?? r.hours_worked ?? 0) || 0).toFixed(2),
      (Number(r.overtime_hours ?? 0) || 0).toFixed(2),
      String(Number(r.cash_downs ?? 0) || 0),
      String(Number(r.tournament_downs ?? 0) || 0),
      (Number(r.cash_share ?? 0) || 0).toFixed(2),
      (Number(r.tournament_share ?? 0) || 0).toFixed(2),
      (Number(r.total_payout ?? 0) || 0).toFixed(2),
    ].map(escapePayrollCell).join(','));
  }
  return lines.join('\n');
}

function formatShortTimestamp(iso) {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function TokePoolModal({
  venueId,
  initialStartDate = '',
  initialEndDate = '',
  onClose,
  onFinalized,
}) {
  const [startDate, setStartDate] = useState(initialStartDate || '');
  const [endDate, setEndDate] = useState(initialEndDate || initialStartDate || '');
  const [periodLabel, setPeriodLabel] = useState('');
  const [dealers, setDealers] = useState([]);
  const [savedRuns, setSavedRuns] = useState([]);
  // 'own' when the session may see only its own share (the route decides).
  const [ownView, setOwnView] = useState(false);

  const [cashPoolInput, setCashPoolInput] = useState('');
  const [tournamentPoolInput, setTournamentPoolInput] = useState('');
  const [runNotes, setRunNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [finalizedCsvs, setFinalizedCsvs] = useState(null);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const loadTokeData = useCallback(async (overrideStart, overrideEnd) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const params = new URLSearchParams({ venue_id: String(venueId) });
      const sDate = overrideStart !== undefined ? overrideStart : startDate;
      const eDate = overrideEnd !== undefined ? overrideEnd : endDate;
      if (sDate) params.set('start_date', sDate);
      if (eDate) params.set('end_date', eDate);

      const res = await commanderFetch(`/api/commander/dealers/toke-pool?${params.toString()}`);
      const json = await readJson(res);

      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Failed To Load Toke Pool Data'));
        return;
      }

      const payload = apiData(json);
      setDealers(asArray(payload.dealers));
      setSavedRuns(asArray(payload.saved_runs));
      setOwnView(payload.view === 'own');
      if (payload.start_date) setStartDate(String(payload.start_date));
      if (payload.end_date) setEndDate(String(payload.end_date));
      setPeriodLabel(String(payload.period_label || payload.business_date || ''));
    } catch (err) {
      console.warn('[TokePoolModal] Load failed:', err);
      setErrorMsg('Failed To Load Dealer Toke Data');
    } finally {
      setLoading(false);
    }
  }, [venueId, startDate, endDate]);

  useEffect(() => {
    loadTokeData(initialStartDate || '', initialEndDate || initialStartDate || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId]);

  const parsedCashPool = useMemo(() => {
    if (cashPoolInput === '') return 0;
    const n = Number(cashPoolInput);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }, [cashPoolInput]);

  const parsedTournamentPool = useMemo(() => {
    if (tournamentPoolInput === '') return 0;
    const n = Number(tournamentPoolInput);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  }, [tournamentPoolInput]);

  const liveDistribution = useMemo(() => {
    return computeLiveDistribution(
      dealers,
      Number.isFinite(parsedCashPool) ? parsedCashPool : 0,
      Number.isFinite(parsedTournamentPool) ? parsedTournamentPool : 0
    );
  }, [dealers, parsedCashPool, parsedTournamentPool]);

  const handlePoolChange = (setter) => (e) => {
    setter(e.target.value);
    setFinalizedCsvs(null);
    setSuccessMsg('');
    setErrorMsg('');
  };

  const handleFinalize = async (e) => {
    e.preventDefault();
    if (!venueId || saving) return;

    if (!Number.isFinite(parsedCashPool) || parsedCashPool < 0) {
      setErrorMsg('Cash Toke Pool Must Be Zero Or Greater');
      return;
    }
    if (!Number.isFinite(parsedTournamentPool) || parsedTournamentPool < 0) {
      setErrorMsg('Tournament Staff Pool Must Be Zero Or Greater');
      return;
    }

    setSaving(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const res = await commanderFetch('/api/commander/dealers/toke-pool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          start_date: startDate || undefined,
          end_date: endDate || undefined,
          cash_toke_pool: parsedCashPool,
          tournament_staff_pool: parsedTournamentPool,
          notes: runNotes.trim(),
        }),
      });
      const json = await readJson(res);

      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Failed To Finalize Toke Pool'));
        return;
      }

      const payload = apiData(json);
      const serverPeriod = String(payload.period_label || periodLabel || startDate || 'Toke-Pool');
      setPeriodLabel(serverPeriod);
      setFinalizedCsvs({
        adpCsv: String(payload.adp_csv || ''),
        gustoCsv: String(payload.gusto_csv || ''),
        periodLabel: serverPeriod,
      });

      const doneMsg = `Toke Pool Finalized (${formatMoney(liveDistribution.summary.total_pool)})`;
      setSuccessMsg(doneMsg);
      broadcastChange('dealers');
      if (typeof onFinalized === 'function') {
        onFinalized(doneMsg);
      }

      await loadTokeData(startDate, endDate);
    } catch (err) {
      console.warn('[TokePoolModal] Finalize failed:', err);
      setErrorMsg('Failed To Save Toke Pool Run');
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadCsv = (provider) => {
    const safePeriod = (finalizedCsvs?.periodLabel || periodLabel || startDate || 'Current-Period')
      .replace(/[^a-zA-Z0-9_-]/g, '_');
    const isGusto = provider === 'gusto';
    const content = isGusto
      ? (finalizedCsvs?.gustoCsv || buildLocalPayrollCsv(liveDistribution.rows, 'gusto', periodLabel || startDate))
      : (finalizedCsvs?.adpCsv || buildLocalPayrollCsv(liveDistribution.rows, 'adp', periodLabel || startDate));

    const filename = isGusto
      ? `Gusto_Dealer_Toke_Payroll_${safePeriod}.csv`
      : `ADP_Dealer_Toke_Payroll_${safePeriod}.csv`;

    triggerTextDownload(filename, content, 'text/csv;charset=utf-8;');
    setSuccessMsg(isGusto ? 'Gusto Payroll CSV Downloaded' : 'ADP Payroll CSV Downloaded');
  };

  const handleDownloadSavedRunCsv = (run, provider) => {
    const runRows = asArray(run?.rows);
    const label = run?.period_label || run?.business_date || 'Saved-Run';
    const safePeriod = label.replace(/[^a-zA-Z0-9_-]/g, '_');
    const isGusto = provider === 'gusto';
    const content = buildLocalPayrollCsv(runRows, isGusto ? 'gusto' : 'adp', label);
    const filename = isGusto
      ? `Gusto_Dealer_Toke_Payroll_${safePeriod}.csv`
      : `ADP_Dealer_Toke_Payroll_${safePeriod}.csv`;

    triggerTextDownload(filename, content, 'text/csv;charset=utf-8;');
    setSuccessMsg(isGusto ? 'Saved Gusto Payroll CSV Downloaded' : 'Saved ADP Payroll CSV Downloaded');
  };

  const { rows, summary } = liveDistribution;

  return (
    <div
      className="fixed inset-0 bg-[#0A1829]/85 flex items-center justify-center z-50 p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="toke-pool-modal-title"
        className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl bg-[#0D192E] border border-[#445E77] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 bg-[#0D192E] border-b border-[#1E3A5F]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#132240] border border-[#1E3A5F] flex items-center justify-center flex-shrink-0">
              <Calculator className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div className="min-w-0">
              <h2 id="toke-pool-modal-title" className="text-lg font-bold text-white truncate">
                Dealer Toke Pool And Payroll Export
              </h2>
              <p className="text-xs text-[#A9BDD1] truncate">
                Exact Cent-Accurate Down Split With ADP And Gusto Payroll CSV Export
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Toke Pool Modal"
            className="p-2 rounded-lg text-[#9FB3C8] hover:text-white hover:bg-[#132240] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleFinalize} className="p-5 space-y-5">
          {/* Date Range Bar */}
          <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] p-4 flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[140px]">
              <label htmlFor="toke-start-date" className="block text-xs font-semibold text-[#A9BDD1] mb-1">
                Start Date
              </label>
              <div className="relative">
                <Calendar className="w-4 h-4 text-[#F2F7FF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="toke-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setFinalizedCsvs(null);
                  }}
                  className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#132240] border border-[#445E77] text-sm text-white focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>

            <div className="flex-1 min-w-[140px]">
              <label htmlFor="toke-end-date" className="block text-xs font-semibold text-[#A9BDD1] mb-1">
                End Date
              </label>
              <div className="relative">
                <Calendar className="w-4 h-4 text-[#F2F7FF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="toke-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setFinalizedCsvs(null);
                  }}
                  className="w-full h-10 pl-9 pr-3 rounded-lg bg-[#132240] border border-[#445E77] text-sm text-white focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => loadTokeData(startDate, endDate)}
              disabled={loading}
              className="h-10 px-4 rounded-lg bg-[#132240] border border-[#445E77] text-sm font-semibold text-[#F2F7FF] hover:border-[#1054AE] flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              Reload Downs
            </button>
          </div>

          {/* Pool Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl bg-[#132240] border border-[#1E3A5F] p-4">
              <label htmlFor="cash-toke-pool-input" className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">
                Cash Toke Pool ($)
              </label>
              <div className="relative">
                <DollarSign className="w-4 h-4 text-[#F2F7FF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="cash-toke-pool-input"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={cashPoolInput}
                  onChange={handlePoolChange(setCashPoolInput)}
                  placeholder="0.00"
                  className="w-full h-11 pl-9 pr-3 rounded-lg bg-[#0A1829] border border-[#445E77] text-base font-bold text-white placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
              <p className="text-xs text-[#9FB3C8] mt-1.5">
                Cash Downs Recorded: {summary.total_cash_downs}
              </p>
            </div>

            <div className="rounded-xl bg-[#132240] border border-[#1E3A5F] p-4">
              <label htmlFor="tournament-staff-pool-input" className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">
                Tournament Staff Fee Pool ($)
              </label>
              <div className="relative">
                <DollarSign className="w-4 h-4 text-[#F2F7FF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="tournament-staff-pool-input"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={tournamentPoolInput}
                  onChange={handlePoolChange(setTournamentPoolInput)}
                  placeholder="0.00"
                  className="w-full h-11 pl-9 pr-3 rounded-lg bg-[#0A1829] border border-[#445E77] text-base font-bold text-white placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
              <p className="text-xs text-[#9FB3C8] mt-1.5">
                Tournament Downs Recorded: {summary.total_tournament_downs}
              </p>
            </div>

            <div className="rounded-xl bg-[#132240] border border-[#1E3A5F] p-4">
              <label htmlFor="toke-run-notes-input" className="block text-xs font-semibold text-[#A9BDD1] mb-1.5">
                Payroll Run Note
              </label>
              <input
                id="toke-run-notes-input"
                type="text"
                maxLength={200}
                value={runNotes}
                onChange={(e) => setRunNotes(e.target.value)}
                placeholder="Shift Note Or Pay Period Memo"
                className="w-full h-11 px-3 rounded-lg bg-[#0A1829] border border-[#445E77] text-sm text-white placeholder-[#9FB3C8] focus:outline-none focus:border-[#1054AE]"
              />
              <p className="text-xs text-[#9FB3C8] mt-1.5">
                Saved To Venue Audit Log On Finalize
              </p>
            </div>
          </div>

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] p-3">
              <div className="text-xs font-medium text-[#9FB3C8]">Total Toke Pool</div>
              <div className="text-xl font-bold text-[#F2F7FF] mt-1">{formatMoney(summary.total_pool)}</div>
            </div>
            <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] p-3">
              <div className="text-xs font-medium text-[#9FB3C8]">Cash Rate Per Down</div>
              <div className="text-xl font-bold text-[#F2F7FF] mt-1">{formatMoney(summary.cash_rate_per_down)}</div>
            </div>
            <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] p-3">
              <div className="text-xs font-medium text-[#9FB3C8]">Tournament Rate Per Down</div>
              <div className="text-xl font-bold text-[#F2F7FF] mt-1">{formatMoney(summary.tournament_rate_per_down)}</div>
            </div>
            <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] p-3">
              <div className="text-xs font-medium text-[#9FB3C8]">Distributed Total</div>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-xl font-bold text-white">{formatMoney(summary.distributed_total)}</span>
                {summary.reconciled && summary.total_pool > 0 && (
                  <span className="px-2 py-0.5 rounded text-xs font-bold bg-[#0C55C0]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                    Exact
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Alerts */}
          {errorMsg && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center gap-2 text-sm text-white"
            >
              <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
              <span className="flex-1">{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="p-3 rounded-xl bg-[#0C55C0]/15 border border-[#1054AE]/40 flex items-center gap-2 text-sm text-white"
            >
              <CheckCircle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
              <span className="flex-1">{successMsg}</span>
            </div>
          )}

          {/* Live Dealer Breakdown Table */}
          <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] overflow-hidden">
            <div className="px-4 py-3 bg-[#132240] border-b border-[#1E3A5F] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#F2F7FF]" />
                <h3 className="text-sm font-bold text-white">
                  Per-Dealer Distribution ({rows.length})
                </h3>
              </div>
              <div className="flex items-center gap-3 text-xs text-[#A9BDD1]">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#F2F7FF]" />
                  {summary.total_hours.toFixed(2)} Total Hours
                </span>
                <span>{summary.total_downs} Total Downs</span>
              </div>
            </div>

            {loading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-sm text-[#A9BDD1]">
                <Loader2 className="w-5 h-5 animate-spin text-[#F2F7FF]" />
                Loading Dealer Downs And Hours...
              </div>
            ) : rows.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#9FB3C8]">
                No Active Dealers Or Rotations Found For Selected Period
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#1E3A5F] text-xs font-semibold text-[#9FB3C8] bg-[#0D192E]">
                      <th className="py-2.5 px-4">Dealer</th>
                      <th className="py-2.5 px-3 text-right">Hours</th>
                      <th className="py-2.5 px-3 text-right">Cash Downs</th>
                      <th className="py-2.5 px-3 text-right">Tournament Downs</th>
                      <th className="py-2.5 px-3 text-right">Cash Share</th>
                      <th className="py-2.5 px-3 text-right">Tournament Share</th>
                      <th className="py-2.5 px-4 text-right">Total Payout</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E3A5F] text-sm">
                    {rows.map((dealer) => (
                      <tr key={dealer.dealer_id} className="hover:bg-[var(--cmd-surface-2)] transition-colors">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-white">{dealer.dealer_name}</div>
                          {dealer.employee_id && (
                            <div className="text-xs text-[#9FB3C8]">ID: {dealer.employee_id}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#A9BDD1] tabular-nums">
                          {Number(dealer.hours_worked || 0).toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-white tabular-nums">
                          {dealer.cash_downs}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#F2F7FF] tabular-nums">
                          {dealer.tournament_downs}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#F2F7FF] font-medium tabular-nums">
                          {formatMoney(dealer.cash_share)}
                        </td>
                        <td className="py-2.5 px-3 text-right text-[#F2F7FF] font-medium tabular-nums">
                          {formatMoney(dealer.tournament_share)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-bold text-white tabular-nums">
                          {formatMoney(dealer.total_payout)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-[#132240] border-t border-[#445E77] text-sm font-bold text-white">
                      <td className="py-3 px-4">Totals</td>
                      <td className="py-3 px-3 text-right tabular-nums">{summary.total_hours.toFixed(2)}</td>
                      <td className="py-3 px-3 text-right tabular-nums">{summary.total_cash_downs}</td>
                      <td className="py-3 px-3 text-right text-[#F2F7FF] tabular-nums">{summary.total_tournament_downs}</td>
                      <td className="py-3 px-3 text-right text-[#F2F7FF] tabular-nums">{formatMoney(summary.distributed_cash_total)}</td>
                      <td className="py-3 px-3 text-right text-[#F2F7FF] tabular-nums">{formatMoney(summary.distributed_tournament_total)}</td>
                      <td className="py-3 px-4 text-right text-[#F2F7FF] tabular-nums">{formatMoney(summary.distributed_total)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleDownloadCsv('adp')}
                disabled={rows.length === 0}
                className="h-11 px-4 rounded-xl bg-[#132240] border border-[#445E77] hover:border-[#1054AE] text-sm font-semibold text-[#F2F7FF] flex items-center gap-2 disabled:opacity-50"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#F2F7FF]" />
                ADP Payroll CSV
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCsv('gusto')}
                disabled={rows.length === 0}
                className="h-11 px-4 rounded-xl bg-[#132240] border border-[#445E77] hover:border-[#1054AE] text-sm font-semibold text-[#F2F7FF] flex items-center gap-2 disabled:opacity-50"
              >
                <Download className="w-4 h-4 text-[#F2F7FF]" />
                Gusto Payroll CSV
              </button>
            </div>

            <div className="flex items-center gap-2 ml-auto">
              {ownView && (
                <span className="text-xs text-[#A9BDD1]">Showing Your Own Share</span>
              )}
              <button
                type="button"
                onClick={onClose}
                className="h-11 px-4 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm font-semibold text-[#A9BDD1] hover:text-white"
              >
                Close
              </button>
              {!ownView && (
              <button
                type="submit"
                disabled={saving || loading}
                className="h-11 px-5 rounded-xl bg-[#1054AE] hover:bg-[#1054AE] text-sm font-bold text-white flex items-center gap-2 disabled:opacity-50 transition-colors"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Finalizing Pool...
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-4 h-4" />
                    Save And Finalize Pool
                  </>
                )}
              </button>
              )}
            </div>
          </div>

          {/* Recent Finalized Runs */}
          {savedRuns.length > 0 && (
            <div className="rounded-xl bg-[#0A1829] border border-[#1E3A5F] overflow-hidden">
              <div className="px-4 py-2.5 bg-[#132240] border-b border-[#1E3A5F] flex items-center gap-2">
                <History className="w-4 h-4 text-[#F2F7FF]" />
                <h3 className="text-xs font-bold text-white">
                  Recent Finalized Toke Runs ({savedRuns.length})
                </h3>
              </div>
              <div className="divide-y divide-[#1E3A5F]">
                {savedRuns.slice(0, 5).map((run) => (
                  <div key={run.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-white">
                        {run.period_label || run.business_date || 'Toke Pool Run'} · {formatMoney(run.total_pool)}
                      </div>
                      <div className="text-[#9FB3C8]">
                        Cash {formatMoney(run.cash_toke_pool)} · Tournament {formatMoney(run.tournament_staff_pool)} · {run.dealer_count} Dealers · {formatShortTimestamp(run.created_at)}
                      </div>
                    </div>
                    {asArray(run.rows).length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDownloadSavedRunCsv(run, 'adp')}
                          className="px-2.5 py-1 rounded-lg bg-[#132240] border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE] font-semibold"
                        >
                          ADP CSV
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadSavedRunCsv(run, 'gusto')}
                          className="px-2.5 py-1 rounded-lg bg-[#132240] border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE] font-semibold"
                        >
                          Gusto CSV
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
