/**
 * Daily Summary / Shift Z-Report
 * /commander/reports/daily-summary
 * Full Table Captain Z-Report uniting Cashier Drawer (Buy-Ins, Cash-Outs, Net Drop,
 * Time Sales, Memberships, Voids) + Floor Operations (/api/commander/reports/daily),
 * Prev/Next business day stepper, Day/Swing/Graveyard shift filter, CSV & HTML-safe Print.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  BarChart3, Users, DollarSign, Clock, TrendingUp, Loader2, Printer,
  CreditCard, Banknote, AlertTriangle, ChevronLeft, ChevronRight,
  Download, RefreshCw, Gift, Trophy, LayoutGrid
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, formatDateKey, zonedParts } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../../src/hooks/useVenueTimeZone';
import { cashTxPaymentMethodLabel } from '../../../src/lib/commander/paymentMethods';
import { buildCageZReport } from '../../../src/lib/commander/cageReport';
import { displayTxNotes } from '../../../src/components/commander/cashier/cashierUtils';
import {
  computeZReportCashier,
  downloadCsv,
  isVoidCashTransaction,
  openPrintReport,
} from '../../../src/lib/commander/reportExport';

const SHIFTS = [
  { value: 'all', label: 'Full Day' },
  { value: 'day', label: 'Day (6 AM - 2 PM)' },
  { value: 'swing', label: 'Swing (2 PM - 10 PM)' },
  { value: 'graveyard', label: 'Graveyard (10 PM - 6 AM)' },
];

function fmtMoney(v) {
  const n = asNumber(v, 0);
  return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function matchesShift(tx, shift, timeZone) {
  if (shift === 'all' || !tx?.created_at) return true;
  const parts = zonedParts(new Date(tx.created_at), timeZone);
  if (!parts) return true;
  const h = parts.hour;
  if (shift === 'day') return h >= 6 && h < 14;
  if (shift === 'swing') return h >= 14 && h < 22;
  if (shift === 'graveyard') return h >= 22 || h < 6;
  return true;
}

export default function DailySummaryReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-daily-summary'); }, []);
  const venueTimeZone = useVenueTimeZone();

  const [requestedDate, setDate] = useState('today');
  const [resolvedDate, setResolvedDate] = useState('');
  const [today, setToday] = useState('');
  const date = requestedDate === 'today' ? resolvedDate : requestedDate;
  const [shift, setShift] = useState('all');
  const [venueId, setVenueId] = useState('');
  const [venueName, setVenueName] = useState('');
  const [rawTransactions, setRawTransactions] = useState([]);
  const [openingBank, setOpeningBank] = useState(null);
  const [dailyReport, setDailyReport] = useState(null);
  const [summaryData, setSummaryData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [partialWarning, setPartialWarning] = useState('');

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_name) setVenueName(s.venue_name);
      const vid = s?.venue_id || getVenueId() || '';
      if (vid) setVenueId(vid);
    } catch { /* ignore */ }
  }, []);

  const fetchAll = useCallback(async (signal) => {
    const venueId = getVenueId();
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }

    setLoading(true);
    setPartialWarning('');
    try {
      // Independent requests so a single failure never wipes out valid cashier or floor data
      const [summaryRes, cashierRes, dailyRes] = await Promise.all([
        commanderFetch(`/api/commander/reports/summary?range=today&date=${requestedDate}&venue_id=${venueId}`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/cashier?venue_id=${venueId}&date=${requestedDate}&report=daily`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/reports/daily?venue_id=${venueId}&date=${requestedDate}`, { signal }).catch(() => null),
      ]);
      if (signal?.aborted) return;

      const [summaryJson, cashierJson, dailyJson] = await Promise.all([
        summaryRes ? readJson(summaryRes) : null,
        cashierRes ? readJson(cashierRes) : null,
        dailyRes ? readJson(dailyRes) : null,
      ]);

      const summaryOk = summaryRes && !apiFailed(summaryRes, summaryJson);
      const cashierOk = cashierRes && !apiFailed(cashierRes, cashierJson);
      const dailyOk = dailyRes && !apiFailed(dailyRes, dailyJson);
      if (cashierOk && cashierJson.business_today) setToday(cashierJson.business_today);
      if (requestedDate === 'today') {
        setResolvedDate((cashierOk && cashierJson.business_date) || (dailyOk && apiData(dailyJson).report?.date) || '');
      }
      setOpeningBank(cashierOk && Number.isFinite(cashierJson?.summary?.opening_bank)
        ? cashierJson.summary.opening_bank : null);

      if (!summaryOk && !cashierOk && !dailyOk) {
        setLoadError(apiError(cashierRes || summaryRes, cashierJson || summaryJson, 'Daily Summary'));
        setRawTransactions([]);
        setDailyReport(null);
        setSummaryData(null);
        return;
      }

      if (summaryOk) setSummaryData(apiData(summaryJson));
      else setSummaryData(null);

      if (cashierOk) {
        const txns = Array.isArray(cashierJson?.data)
          ? cashierJson.data
          : asArray(apiData(cashierJson).transactions);
        setRawTransactions(txns);
      } else {
        setRawTransactions([]);
      }

      if (dailyOk) {
        setDailyReport(asObject(apiData(dailyJson).report));
      } else {
        setDailyReport(null);
      }

      const missed = [];
      if (!cashierOk) missed.push('Cashier Ledger');
      if (!dailyOk) missed.push('Floor Operations');
      if (!summaryOk) missed.push('Summary Metrics');
      setPartialWarning(missed.length > 0 ? `Partial Data Loaded (${missed.join(', ')} Unavailable)` : '');
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Daily Summary');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [requestedDate]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAll(controller.signal);
    return () => controller.abort();
  }, [fetchAll]);

  useCommanderSync(venueId || '', () => fetchAll(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  const filteredTxns = useMemo(
    () => rawTransactions.filter((tx) => matchesShift(tx, shift, venueTimeZone)),
    [rawTransactions, shift, venueTimeZone]
  );

  const cashier = useMemo(() => computeZReportCashier(filteredTxns), [filteredTxns]);
  const hasBank = shift === 'all' && openingBank !== null;
  const drawerLabel = hasBank ? 'Expected Cash Drawer' : 'Net Cash Movement';
  const drawerAmount = useMemo(() => buildCageZReport(filteredTxns, hasBank ? openingBank : 0).expected_cash_drawer,
    [filteredTxns, hasBank, openingBank]);
  const floorSummary = asObject(dailyReport?.summary);
  const gamesByStakes = asArray(dailyReport?.gamesByStakes);
  const dailyTournaments = asArray(dailyReport?.tournaments);
  const comps = asObject(dailyReport?.comps);
  const shiftLabel = SHIFTS.find((s) => s.value === shift)?.label || 'Full Day';

  const handleStepDay = (delta) => {
    if (!date) return;
    const next = addDaysToKey(date, delta);
    if (next) setDate(next === today ? 'today' : next);
  };

  const handleExportCsv = () => {
    const sections = [
      {
        title: `Shift Z-Report - ${date} (${shiftLabel})`,
        headers: ['Metric', 'Value'],
        rows: [
          ['Gross Money In', fmtMoney(cashier.grossMoneyIn)],
          ['House Revenue (Time + Memberships)', fmtMoney(cashier.houseRevenue)],
          ['Cash-Outs Paid', fmtMoney(cashier.totalCashOuts)],
          ['Net Drop', fmtMoney(cashier.netDrop)],
          [drawerLabel, fmtMoney(drawerAmount)],
          ['Cash Collected', fmtMoney(cashier.cashTotal)],
          ['Card Collected', fmtMoney(cashier.cardTotal)],
          ['Other Payment Methods', fmtMoney(cashier.otherTotal)],
          ['Voids / Refunds Count', cashier.voids.count],
          ['Voids / Refunds Total', fmtMoney(cashier.totalVoids)],
          ['Total Players', asNumber(floorSummary.total_players || summaryData?.total_players)],
          ['Peak Tables', asNumber(floorSummary.peak_tables)],
          ['Waitlist Joins / Seated', `${asNumber(floorSummary.waitlist_joins)} / ${asNumber(floorSummary.waitlist_seated)}`],
          ['Comps Issued (Net)', fmtMoney(comps.net)],
        ],
      },
      {
        title: 'Cashier Transactions',
        headers: ['Time', 'Player', 'Type', 'Payment Method', 'Amount', 'Status', 'Notes / Void Reason'],
        rows: cashier.transactions.map((tx) => {
          const voided = isVoidCashTransaction(tx);
          return [
            tx.created_at ? new Date(tx.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '',
            tx.player_name || 'Walk-In',
            tx.type || 'buy_in',
            cashTxPaymentMethodLabel(tx.payment_method || 'cash'),
            fmtMoney(tx.amount),
            voided ? 'Voided' : 'Active',
            tx.void_reason || displayTxNotes(tx.notes) || '',
          ];
        }),
      },
    ];
    downloadCsv({ filename: `daily-z-report-${date}-${shift}.csv`, sections });
  };

  const handlePrint = () => {
    const formattedDate = formatDateKey(date, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    openPrintReport({
      title: `Shift Z-Report - ${formattedDate}`,
      subtitle: `Shift Window: ${shiftLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Net Drop', value: fmtMoney(cashier.netDrop) },
        { label: drawerLabel, value: fmtMoney(drawerAmount) },
        { label: 'House Revenue', value: fmtMoney(cashier.houseRevenue) },
        { label: 'Active Players', value: String(asNumber(floorSummary.total_players || summaryData?.total_players)) },
      ],
      sections: [
        {
          title: 'Cash Drawer Reconciliation',
          headers: ['Line Item', 'Count', 'Amount'],
          rows: [
            ['Buy-Ins & Add-Ons', String(cashier.buyIn.count), fmtMoney(cashier.buyIn.total)],
            ['Time Sales', String(cashier.time.count), fmtMoney(cashier.time.total)],
            ['Membership Sales', String(cashier.membership.count), fmtMoney(cashier.membership.total)],
            ['Cash-Outs Paid', String(cashier.cashOut.count), `-${fmtMoney(cashier.totalCashOuts)}`],
            { className: 'void', cells: ['Voids & Refunds (Excluded From Totals)', String(cashier.voids.count), `-${fmtMoney(cashier.totalVoids)}`] },
            { className: 'total', cells: ['Net Drop (Money In Less Cash-Outs)', String(cashier.activeCount), fmtMoney(cashier.netDrop)] },
          ],
        },
        {
          title: 'Payment Method Split',
          headers: ['Method', 'Collected'],
          rows: [
            ['Cash Collected', fmtMoney(cashier.cashTotal)],
            ['Card / Credit Collected', fmtMoney(cashier.cardTotal)],
            ['Other Methods', fmtMoney(cashier.otherTotal)],
            { className: 'total', cells: [drawerLabel, fmtMoney(drawerAmount)] },
          ],
        },
        {
          title: 'Floor Operations & Comps',
          headers: ['Metric', 'Value'],
          rows: [
            ['Peak Tables Open', String(asNumber(floorSummary.peak_tables))],
            ['Total Play Hours', `${asNumber(floorSummary.total_hours || summaryData?.table_hours)}h`],
            ['Waitlist Joins / Seated', `${asNumber(floorSummary.waitlist_joins)} / ${asNumber(floorSummary.waitlist_seated)}`],
            ['Tournaments Scheduled', String(dailyTournaments.length || asNumber(summaryData?.tournaments_run))],
            ['Comps Issued / Voided / Net', `${fmtMoney(comps.issued)} / ${fmtMoney(comps.voided)} / ${fmtMoney(comps.net)}`],
          ],
        },
        {
          title: `Transactions (${cashier.transactions.length} Total)`,
          headers: ['Time', 'Player', 'Type', 'Method', 'Amount', 'Notes'],
          rows: cashier.transactions.map((tx) => {
            const voided = isVoidCashTransaction(tx);
            return {
              className: voided ? 'void' : '',
              cells: [
                tx.created_at ? new Date(tx.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '',
                tx.player_name || 'Walk-In',
                tx.type || 'buy_in',
                cashTxPaymentMethodLabel(tx.payment_method || 'cash'),
                `${voided || tx.type === 'cash_out' ? '-' : ''}${fmtMoney(tx.amount)}`,
                tx.void_reason ? `Void: ${tx.void_reason}` : displayTxNotes(tx.notes),
              ],
            };
          }),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Daily Summary" backHref="/commander/reports">
      <SEOHead title="Commander - Daily Summary" description="Shift Z-Report With Cashier Reconciliation And Floor Operations." noindex={true} />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Shift / Daily Summary"
          summary="Complete Shift Z-Report Uniting Cash Drawer Reconciliation (Buy-Ins, Cash-Outs, Net Drop, Time Sales, Memberships, Voids) With Floor Operations, Tournaments, And Comps. Step Through Business Days, Filter By Shift, Print, Or Export CSV."
          status={date ? formatDateKey(date, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleStepDay(-1)}
                className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
                aria-label="Previous Day"
              >
                <ChevronLeft className="w-4 h-4 text-white" />
              </button>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                aria-label="Report Date"
                className="min-h-[40px] bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-[#F2F7FF]"
              />
              <button
                type="button"
                onClick={() => handleStepDay(1)}
                disabled={Boolean(today && date >= today)}
                className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753] disabled:opacity-40"
                aria-label="Next Day"
              >
                <ChevronRight className="w-4 h-4 text-white" />
              </button>
            </div>
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-white hover:bg-[#1B3753] flex items-center gap-1.5"
            >
              <Download className="w-4 h-4 text-[#86DAFF]" /> CSV
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-bold flex items-center gap-1.5 hover:bg-[#0A4AA8]"
            >
              <Printer className="w-4 h-4" /> Print Z-Report
            </button>
            <button
              type="button"
              onClick={() => fetchAll()}
              className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
              aria-label="Refresh Daily Summary"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </PageBar>

        {/* Shift Filter Strip */}
        <div className="px-4 py-3 flex gap-2 overflow-x-auto">
          {SHIFTS.map((s) => (
            <button
              type="button"
              key={s.value}
              onClick={() => setShift(s.value)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap ${
                shift === s.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2] hover:bg-[#1B3753]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {partialWarning && (
          <div className="mx-4 mb-3 px-3 py-2 rounded-lg bg-[#22D3EE]/10 border border-[#22D3EE]/30 text-xs text-[#86DAFF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{partialWarning}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#86DAFF] animate-spin" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchAll()} />
        ) : (
          <div className="px-4 pb-8 space-y-4">
            {/* Top Z-Report KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard icon={DollarSign} label="Net Drop" value={fmtMoney(cashier.netDrop)} sub={`In ${fmtMoney(cashier.grossMoneyIn)} / Out ${fmtMoney(cashier.totalCashOuts)}`} color="#31A24C" />
              <StatCard icon={Banknote} label={drawerLabel} value={fmtMoney(drawerAmount)} sub={`${cashier.activeCount} Active Txns`} color="#22D3EE" />
              <StatCard icon={BarChart3} label="House Revenue" value={fmtMoney(cashier.houseRevenue)} sub="Time + Memberships" color="#1981EC" />
              <StatCard icon={Users} label="Active Players" value={asNumber(floorSummary.total_players || summaryData?.total_players)} sub={`${asNumber(floorSummary.peak_tables)} Peak Tables`} color="#5AA9FF" />
            </div>

            {/* Payment Breakdown */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
              <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-3">Payment Breakdown</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="bg-[#31A24C]/10 border border-[#31A24C]/30 rounded-lg p-3 text-center">
                  <Banknote className="w-5 h-5 mx-auto mb-1 text-[#31A24C]" />
                  <p className="text-xl font-bold text-[#31A24C]">{fmtMoney(cashier.cashTotal)}</p>
                  <p className="text-xs text-[#BDD0E2] font-semibold">Cash Collected</p>
                </div>
                <div className="bg-[#0C55C0]/15 border border-[#1981EC]/30 rounded-lg p-3 text-center">
                  <CreditCard className="w-5 h-5 mx-auto mb-1 text-[#86DAFF]" />
                  <p className="text-xl font-bold text-[#86DAFF]">{fmtMoney(cashier.cardTotal)}</p>
                  <p className="text-xs text-[#BDD0E2] font-semibold">Card / Credit Collected</p>
                </div>
                <div className="bg-[#132A42] border border-[#445E77] rounded-lg p-3 text-center">
                  <DollarSign className="w-5 h-5 mx-auto mb-1 text-[#5AA9FF]" />
                  <p className="text-xl font-bold text-white">{fmtMoney(cashier.otherTotal)}</p>
                  <p className="text-xs text-[#BDD0E2] font-semibold">Other Methods</p>
                </div>
              </div>
            </div>

            {/* Category Breakdown + Floor Operations */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-3">Cashier Category Breakdown</h2>
                <div className="space-y-2">
                  <CategoryRow icon={Clock} label="Time Sales" amount={cashier.time.total} count={cashier.time.count} cash={cashier.time.cash} card={cashier.time.card} color="#22D3EE" />
                  <CategoryRow icon={CreditCard} label="Memberships" amount={cashier.membership.total} count={cashier.membership.count} cash={cashier.membership.cash} card={cashier.membership.card} color="#5AA9FF" />
                  <CategoryRow icon={DollarSign} label="Buy-Ins & Add-Ons" amount={cashier.buyIn.total} count={cashier.buyIn.count} cash={cashier.buyIn.cash} card={cashier.buyIn.card} color="#31A24C" />
                  <CategoryRow icon={Banknote} label="Cash-Outs Paid" amount={cashier.cashOut.total} count={cashier.cashOut.count} cash={cashier.cashOut.cash} card={cashier.cashOut.card} color="#86DAFF" isNegative />
                  <CategoryRow icon={AlertTriangle} label="Voids & Refunds (Excluded)" amount={cashier.voids.total} count={cashier.voids.count} cash={0} card={0} color="#EF4444" isNegative />
                </div>
              </div>

              <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-4">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Floor Operations, Tournaments & Comps</h2>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <LayoutGrid className="w-3.5 h-3.5 text-[#86DAFF]" /> Peak Tables
                    </div>
                    <p className="text-lg font-bold text-white">{asNumber(floorSummary.peak_tables)}</p>
                  </div>
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <TrendingUp className="w-3.5 h-3.5 text-[#22D3EE]" /> Waitlist Seated
                    </div>
                    <p className="text-lg font-bold text-white">
                      {asNumber(floorSummary.waitlist_seated)} / {asNumber(floorSummary.waitlist_joins)}
                    </p>
                  </div>
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <Trophy className="w-3.5 h-3.5 text-[#31A24C]" /> Tournaments
                    </div>
                    <p className="text-lg font-bold text-white">
                      {dailyTournaments.length || asNumber(summaryData?.tournaments_run)}
                    </p>
                  </div>
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <Gift className="w-3.5 h-3.5 text-[#EF4444]" /> Comps Net
                    </div>
                    <p className="text-lg font-bold text-white">{fmtMoney(comps.net)}</p>
                  </div>
                </div>

                {gamesByStakes.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Cash Games By Stakes</p>
                    <div className="space-y-1.5">
                      {gamesByStakes.map((g) => (
                        <div key={g.stakes} className="flex items-center justify-between bg-[#040D18] rounded-lg px-3 py-2 text-xs">
                          <span className="font-semibold text-white">{g.stakes}</span>
                          <span className="text-[#BDD0E2]">{g.tables_run} Tables</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {dailyTournaments.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-[#BDD0E2] mb-1.5">Daily Tournaments</p>
                    <div className="space-y-1.5">
                      {dailyTournaments.map((t) => (
                        <div key={t.id} className="flex items-center justify-between bg-[#040D18] rounded-lg px-3 py-2 text-xs">
                          <span className="font-semibold text-white truncate pr-2">{t.name}</span>
                          <span className="text-[#31A24C] shrink-0">{t.entries} Entries / {fmtMoney(t.prizepool)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Full Transaction Ledger */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">
                  Transactions ({cashier.transactions.length})
                </h2>
                <span className="text-xs text-[#93A9C0]">{shiftLabel}</span>
              </div>
              {cashier.transactions.length > 0 ? (
                <div className="space-y-1 max-h-96 overflow-y-auto">
                  {cashier.transactions.map((tx) => {
                    const voided = isVoidCashTransaction(tx);
                    const isOut = tx.type === 'cash_out';
                    return (
                      <div key={tx.id} className="flex items-center justify-between py-2 border-b border-[#445E77]/60 last:border-0 gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className={`text-xs font-semibold ${voided ? 'text-[#93A9C0] line-through' : 'text-white'}`}>
                              {tx.player_name || 'Walk-In'}
                            </p>
                            <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] text-[#BDD0E2] capitalize">
                              {String(tx.type || 'buy_in').replace(/_/g, ' ')}
                            </span>
                            {voided && (
                              <span className="text-xs px-2 py-0.5 rounded bg-[#EF4444]/20 text-[#EF4444] font-semibold">
                                Voided
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#93A9C0] mt-0.5 truncate">
                            {cashTxPaymentMethodLabel(tx.payment_method || 'cash')}
                            {tx.created_at ? ` - ${new Date(tx.created_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}` : ''}
                            {tx.void_reason ? ` - Void Reason: ${tx.void_reason}` : (displayTxNotes(tx.notes) ? ` - ${displayTxNotes(tx.notes)}` : '')}
                          </p>
                        </div>
                        <span className={`text-sm font-bold shrink-0 ${voided ? 'text-[#EF4444] line-through' : isOut ? 'text-[#86DAFF]' : 'text-[#31A24C]'}`}>
                          {voided || isOut ? '-' : ''}{fmtMoney(tx.amount)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-[#BDD0E2] text-center py-6">No Transactions For This Date And Shift</p>
              )}
            </div>
          </div>
        )}
      </div>
    </CommanderLayout>
  );
}

function StatCard({ icon: Icon, label, value, sub, color }) {
  return (
    <div className="cmd-metric-card bg-[#0A1829] rounded-xl border border-[#445E77] p-4 text-center">
      <Icon className="w-5 h-5 mx-auto mb-1.5" style={{ color }} />
      <p className="text-xl font-bold text-white truncate">{value}</p>
      <p className="text-xl text-[#BDD0E2] font-semibold mt-0.5">{label}</p>
      {sub && <p className="text-xs text-[#93A9C0] mt-0.5 truncate">{sub}</p>}
    </div>
  );
}

function CategoryRow({ icon: Icon, label, amount, count, cash, card, color, isNegative }) {
  return (
    <div className="bg-[#040D18] rounded-lg p-3 flex items-center justify-between border border-[#445E77]/50">
      <div className="flex items-center gap-2.5">
        <Icon className="w-4 h-4 shrink-0" style={{ color }} />
        <div>
          <p className="text-xs font-semibold text-white">{label}</p>
          {cash + card > 0 && (
            <p className="text-xs text-[#93A9C0]">{cash} Cash / {card} Card</p>
          )}
        </div>
      </div>
      <div className="text-right">
        <p className={`text-sm font-bold ${isNegative ? 'text-[#EF4444]' : ''}`} style={!isNegative ? { color } : {}}>
          {isNegative ? '-' : ''}{fmtMoney(amount)}
        </p>
        <p className="text-xs text-[#93A9C0]">{count} Transactions</p>
      </div>
    </div>
  );
}
