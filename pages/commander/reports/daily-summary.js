/**
 * Daily Summary / Shift Z-Report
 * /commander/reports/daily-summary
 * Full Table Captain Z-Report uniting Cashier Drawer (Buy-Ins, Cash-Outs, Net Drop,
 * Time Sales, Memberships, Voids) + Floor Operations (/api/commander/reports/daily),
 * Prev/Next business day stepper, Day/Swing/Graveyard shift filter, CSV & HTML-safe Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  DollarSign, Clock, TrendingUp, Loader2, Printer, CreditCard, Banknote, AlertTriangle,
  ChevronLeft, ChevronRight, Download, RefreshCw, Gift, Trophy, LayoutGrid,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip, SatinPanel } from '../../../src/components/commander/shared/Satin';
import { SatinInput } from '../../../src/components/commander/shared/SatinForms';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import RestrictedLeagueEscrowCard from '../../../src/components/commander/reports/RestrictedLeagueEscrowCard';

const CurrencyReportsPanel = dynamic(
  () => import('../../../src/components/commander/reports/CurrencyReportsPanel'),
  { ssr: false }
);
const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const CardTimeAdjustmentsSection = dynamic(
  () => import('../../../src/components/commander/reports/CardTimeAdjustmentsSection'),
  { ssr: false }
);
const CageExceptionsSection = dynamic(
  () => import('../../../src/components/commander/reports/CageExceptionsSection'),
  { ssr: false }
);
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, formatDateKey, isDateKey, zonedParts } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone from '../../../src/hooks/useVenueTimeZone';
import { cashTxPaymentMethodLabel } from '../../../src/lib/commander/paymentMethods';
import { cashierReceiptReference, cashierTenderFields } from '../../../src/lib/commander/cashierReceiptDetails';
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

// A reduction reads "-$12.00"; nothing to reduce reads "$0.00", never "-$0.00".
function fmtNegative(v) {
  const n = Math.abs(asNumber(v, 0));
  return n > 0 ? `-${fmtMoney(n)}` : fmtMoney(0);
}

// Transaction times are printed on the venue's clock, the same clock the shift
// filter uses. They were formatted in the viewing device's zone, so an owner
// reading the Z-report from another time zone saw a 9 PM sale under "Day".
function fmtTxTime(stamp, timeZone) {
  if (!stamp) return '';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }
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
  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState('');
  const [venueName, setVenueName] = useState('');
  const [rawTransactions, setRawTransactions] = useState([]);
  const [openingBank, setOpeningBank] = useState(null);
  const [dailyReport, setDailyReport] = useState(null);
  const [summaryData, setSummaryData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [partialWarning, setPartialWarning] = useState('');
  const [cashierLoaded, setCashierLoaded] = useState(false);
  const [floorLoaded, setFloorLoaded] = useState(false);
  const [currencyRefresh, setCurrencyRefresh] = useState(0);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);
  const [exportingAuditedCsv, setExportingAuditedCsv] = useState(false);
  const [exportingGlFormat, setExportingGlFormat] = useState('');
  const [auditedExportError, setAuditedExportError] = useState('');

  useEffect(() => {
    const syncStaff = () => {
      try {
        const s = getStaffData();
        setStaff(s || null);
        if (s?.venue_name) setVenueName(s.venue_name);
        const vid = s?.venue_id || getVenueId() || '';
        if (vid) setVenueId(vid);
      } catch { /* ignore */ }
    };
    syncStaff();
    if (typeof window === 'undefined') return;
    window.addEventListener('focus', syncStaff);
    window.addEventListener('storage', syncStaff);
    return () => {
      window.removeEventListener('focus', syncStaff);
      window.removeEventListener('storage', syncStaff);
    };
  }, []);

  // `silent` refreshes (live room events) keep the report on screen. Every
  // table, waitlist or cashier event used to swap the whole Z-report for a
  // spinner, which on a busy night meant it never stayed readable.
  const fetchAll = useCallback(async (signal, { silent = false } = {}) => {
    const venueId = getVenueId();
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }

    if (!silent) {
      setLoading(true);
      setPartialWarning('');
    }
    setCurrencyRefresh((n) => n + 1);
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

      setCashierLoaded(Boolean(cashierOk));
      setFloorLoaded(Boolean(dailyOk));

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
      setDataAsOf(new Date().toISOString());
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

  useCommanderSync(venueId || '', () => fetchAll(undefined, { silent: true }), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments', 'members'],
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
  // The same count the Reports Hub shows for this day (timed seats, desk
  // seatings and tournament entrants). The floor report is the fallback.
  const totalPlayers = summaryData ? asNumber(summaryData.total_players) : asNumber(floorSummary.total_players);
  const tournamentCount = floorLoaded ? dailyTournaments.length : asNumber(summaryData?.tournaments_run);
  // A Z-report is a cash document: it is not exported or printed from zeros
  // when the cashier ledger did not load.
  const canExport = !loading && !loadError && cashierLoaded && Boolean(date);
  const money = (v) => (cashierLoaded ? fmtMoney(v) : 'Unavailable');

  const handleStepDay = (delta) => {
    if (!date) return;
    const next = addDaysToKey(date, delta);
    if (next) setDate(next === today ? 'today' : next);
  };

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (['all', 'day', 'swing', 'graveyard'].includes(f.shift)) setShift(f.shift);
    if (f.requestedDate === 'today') {
      setDate('today');
    } else if (isDateKey(f.requestedDate) && (!today || f.requestedDate <= today)) {
      setDate(f.requestedDate);
    }
  };

  const openKpiDrillDown = (metricKey, label, formattedVal) => {
    if (metricKey === 'total_players') {
      const rows = [
        ...gamesByStakes.map((g) => [`Cash Game (${g.stakes})`, `${asNumber(g.tables_run)} Tables`, '--']),
        ...dailyTournaments.map((t) => [t.name || 'Tournament', `${asNumber(t.entries)} Entries`, fmtMoney(t.prizepool)]),
      ];
      if (rows.length === 0) {
        rows.push(
          ['Total Players', String(totalPlayers), `${asNumber(floorSummary.peak_tables)} Peak Tables`],
          ['Waitlist Seated', `${asNumber(floorSummary.waitlist_seated)} / ${asNumber(floorSummary.waitlist_joins)}`, 'Floor Queue'],
          ['Total Play Hours', `${asNumber(floorSummary.total_hours || summaryData?.table_hours)}h`, 'Recorded Hours'],
        );
      }
      setDrillDown({
        title: `${label} Breakdown`,
        subtitle: `${date || 'Today'} · ${shiftLabel}`,
        value: String(formattedVal),
        columns: ['Floor Source', 'Activity', 'Pool / Note'],
        rows,
      });
      return;
    }

    if (metricKey === 'house_revenue') {
      const revTxns = cashier.transactions.filter((tx) => (
        !isVoidCashTransaction(tx) && ['time', 'time_purchase', 'membership', 'membership_fee'].includes(String(tx.type || '').toLowerCase())
      ));
      const rows = revTxns.length > 0
        ? revTxns.slice(0, 40).map((tx) => [
            fmtTxTime(tx.created_at, venueTimeZone) || '--',
            tx.player_name || 'Walk-In',
            String(tx.type || '').replace(/_/g, ' '),
            cashTxPaymentMethodLabel(tx.payment_method || 'cash'),
            fmtMoney(tx.amount),
          ])
        : [
            ['Summary', 'Time Sales', `${cashier.time.count} Txns`, `${cashier.time.cash} Cash / ${cashier.time.card} Card`, fmtMoney(cashier.time.total)],
            ['Summary', 'Memberships', `${cashier.membership.count} Txns`, `${cashier.membership.cash} Cash / ${cashier.membership.card} Card`, fmtMoney(cashier.membership.total)],
          ];
      setDrillDown({
        title: `${label} Breakdown`,
        subtitle: `${date || 'Today'} · ${shiftLabel}`,
        value: String(formattedVal),
        columns: ['Time', 'Player / Line', 'Type', 'Method', 'Amount'],
        rows,
      });
      return;
    }

    setDrillDown({
      title: `${label} Reconciliation`,
      subtitle: `${date || 'Today'} · ${shiftLabel}`,
      value: String(formattedVal),
      columns: ['Category', 'Count', 'Cash / Card', 'Amount'],
      rows: [
        ['Buy-Ins & Add-Ons', String(cashier.buyIn.count), `${cashier.buyIn.cash} / ${cashier.buyIn.card}`, fmtMoney(cashier.buyIn.total)],
        ['Time Sales', String(cashier.time.count), `${cashier.time.cash} / ${cashier.time.card}`, fmtMoney(cashier.time.total)],
        ['Memberships', String(cashier.membership.count), `${cashier.membership.cash} / ${cashier.membership.card}`, fmtMoney(cashier.membership.total)],
        ['Cash-Outs Paid', String(cashier.cashOut.count), `${cashier.cashOut.cash} / ${cashier.cashOut.card}`, fmtNegative(cashier.totalCashOuts)],
        ['Voids & Refunds (Excluded)', String(cashier.voids.count), '--', fmtNegative(cashier.totalVoids)],
      ],
    });
  };

  const handleExportCsv = () => {
    if (!canExport) return;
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
          ['Total Players', totalPlayers],
          ['Peak Tables', asNumber(floorSummary.peak_tables)],
          ['Waitlist Joins / Seated', `${asNumber(floorSummary.waitlist_joins)} / ${asNumber(floorSummary.waitlist_seated)}`],
          ['Comps Issued (Net)', fmtMoney(comps.net)],
        ],
      },
      {
        title: 'Cashier Transactions',
        headers: ['Time', 'Receipt #', 'Player', 'Type', 'Payment Method', 'Amount', 'Amount Tendered', 'Change Due', 'Status', 'Notes / Void Reason'],
        rows: cashier.transactions.map((tx) => {
          const voided = isVoidCashTransaction(tx);
          return [
            fmtTxTime(tx.created_at, venueTimeZone),
            cashierReceiptReference(tx),
            tx.player_name || 'Walk-In',
            tx.type || 'buy_in',
            cashTxPaymentMethodLabel(tx.payment_method || 'cash'),
            fmtMoney(tx.amount),
            Number.isFinite(tx.amount_collected) ? fmtMoney(tx.amount_collected) : '',
            Number.isFinite(tx.change_due) ? fmtMoney(tx.change_due) : '',
            voided ? 'Voided' : 'Active',
            tx.void_reason || displayTxNotes(tx.notes) || '',
          ];
        }),
      },
    ];
    downloadCsv({ filename: `daily-z-report-${date}-${shift}.csv`, sections });
  };

  const handleExportAuditedDailyCsv = async () => {
    if (!canExport || !venueId || !date || exportingAuditedCsv) return;
    setExportingAuditedCsv(true);
    setAuditedExportError('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        date: String(date),
        format: 'csv',
      });
      const res = await commanderFetch(`/api/commander/reports/export?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setAuditedExportError(apiError(errJson, 'Could Not Export Audited Daily CSV'));
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audited-daily-report-${date}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      setAuditedExportError('Network Error Exporting Audited Daily CSV');
    } finally {
      setExportingAuditedCsv(false);
    }
  };

  const handleExportAccountingGlCsv = async (glFormat) => {
    if (!canExport || !venueId || !date || exportingGlFormat) return;
    const safeFmt = glFormat === 'xero_csv' ? 'xero_csv' : 'quickbooks_csv';
    setExportingGlFormat(safeFmt);
    setAuditedExportError('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        date: String(date),
        format: safeFmt,
      });
      const res = await commanderFetch(`/api/commander/exports/accounting-journal?${qs.toString()}`);
      if (!res.ok) {
        const errJson = await readJson(res);
        setAuditedExportError(apiError(res, errJson, 'Accounting Journal CSV'));
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFmt === 'xero_csv'
        ? `xero-gl-journal-${date}.csv`
        : `quickbooks-gl-journal-${date}.csv`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    } catch {
      setAuditedExportError('Network Error Exporting Accounting Journal CSV');
    } finally {
      setExportingGlFormat('');
    }
  };

  const handlePrint = () => {
    if (!canExport) return;
    const formattedDate = formatDateKey(date, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    openPrintReport({
      title: `Shift Z-Report - ${formattedDate}`,
      orientation: 'landscape',
      subtitle: `Shift Window: ${shiftLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Net Drop', value: fmtMoney(cashier.netDrop) },
        { label: drawerLabel, value: fmtMoney(drawerAmount) },
        { label: 'House Revenue', value: fmtMoney(cashier.houseRevenue) },
        { label: 'Total Players', value: String(totalPlayers) },
      ],
      sections: [
        {
          title: 'Cash Drawer Reconciliation',
          headers: ['Line Item', 'Count', 'Amount'],
          rows: [
            ['Buy-Ins & Add-Ons', String(cashier.buyIn.count), fmtMoney(cashier.buyIn.total)],
            ['Time Sales', String(cashier.time.count), fmtMoney(cashier.time.total)],
            ['Membership Sales', String(cashier.membership.count), fmtMoney(cashier.membership.total)],
            ['Cash-Outs Paid', String(cashier.cashOut.count), fmtNegative(cashier.totalCashOuts)],
            { className: 'void', cells: ['Voids & Refunds (Excluded From Totals)', String(cashier.voids.count), fmtNegative(cashier.totalVoids)] },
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
            ['Tournaments Scheduled', String(tournamentCount)],
            ['Comps Issued / Voided / Net', `${fmtMoney(comps.issued)} / ${fmtMoney(comps.voided)} / ${fmtMoney(comps.net)}`],
          ],
        },
        {
          title: `Transactions (${cashier.transactions.length} Total)`,
          headers: ['Time', 'Receipt #', 'Player', 'Type', 'Method', 'Amount', 'Tender Details', 'Notes'],
          rows: cashier.transactions.map((tx) => {
            const voided = isVoidCashTransaction(tx);
            return {
              className: voided ? 'void' : '',
              cells: [
                fmtTxTime(tx.created_at, venueTimeZone),
                cashierReceiptReference(tx),
                tx.player_name || 'Walk-In',
                tx.type || 'buy_in',
                cashTxPaymentMethodLabel(tx.payment_method || 'cash'),
                `${voided || tx.type === 'cash_out' ? '-' : ''}${fmtMoney(tx.amount)}`,
                cashierTenderFields(tx).map(({ label, amount }) => `${label}: ${fmtMoney(amount)}`).join(' / '),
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
      <CobaltWorkspace section="reports">
      <SEOHead title="Commander - Daily Summary" description="Shift Z-Report With Cashier Reconciliation And Floor Operations." noindex={true} />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Shift / Daily Summary"
          summary="Complete Shift Z-Report Uniting Cash Drawer Reconciliation (Buy-Ins, Cash-Outs, Net Drop, Time Sales, Memberships, Voids) With Floor Operations, Tournaments, And Comps. Step Through Business Days, Filter By Shift, Print, Or Export CSV."
          status={date ? formatDateKey(date, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <div className="flex items-center gap-1">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => handleStepDay(-1)}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Previous Day"
              >
                <ChevronLeft className="w-4 h-4 text-white" aria-hidden="true" />
              </SatinButton>
              <SatinInput
                type="date"
                value={date}
                max={today || undefined}
                onChange={(e) => {
                  // A cleared field is not a date. It used to be sent as an
                  // empty date, which the server read as today while the
                  // heading showed no day at all.
                  const next = e.target.value;
                  if (!isDateKey(next) || (today && next > today)) return;
                  setDate(next === today ? 'today' : next);
                }}
                aria-label="Report Date"
                className="min-h-[44px] px-2.5 py-1.5 text-xs"
              />
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => handleStepDay(1)}
                disabled={Boolean(today && date >= today)}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Next Day"
              >
                <ChevronRight className="w-4 h-4 text-white" aria-hidden="true" />
              </SatinButton>
            </div>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleExportCsv}
              disabled={!canExport}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleExportAuditedDailyCsv}
              disabled={!canExport || exportingAuditedCsv}
              data-testid="export-audited-daily-csv-btn"
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              {exportingAuditedCsv ? <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" /> : <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />}
              Export Audited Daily CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => handleExportAccountingGlCsv('quickbooks_csv')}
              disabled={!canExport || Boolean(exportingGlFormat)}
              data-testid="daily-quickbooks-gl-csv-btn"
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              {exportingGlFormat === 'quickbooks_csv' ? <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" /> : <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />}
              QuickBooks GL CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => handleExportAccountingGlCsv('xero_csv')}
              disabled={!canExport || Boolean(exportingGlFormat)}
              data-testid="daily-xero-gl-csv-btn"
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              {exportingGlFormat === 'xero_csv' ? <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" /> : <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />}
              Xero GL CSV
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => window.print()}
              data-no-print=""
              style={{ minHeight: 44 }}
              className="print:hidden min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" /> Print Report
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handlePrint}
              disabled={!canExport}
              className="min-h-[44px] px-3 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" aria-hidden="true" /> Print Z-Report
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchAll()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Daily Summary"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Freshness & Saved Presets */}
        <div className="px-4 pt-3 space-y-2.5">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            onRefresh={() => fetchAll()}
            refreshing={loading}
          />
          <ReportPresetsBar
            venueId={venueId}
            reportKey="daily_summary"
            currentFilters={{ shift, requestedDate }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range: 'today' }}
          />
        </div>

        {/* Shift Filter Strip */}
        <CobaltSection title="Shift Summary" className="mx-4 my-3" data-report-filters="">
          <div className="flex gap-2 overflow-x-auto" role="group" aria-label="Report Shift">
          {SHIFTS.map((s) => (
            <SatinChip
              key={s.value}
              selected={shift === s.value}
              onClick={() => setShift(s.value)}
              className="min-h-[44px] px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
            >
              {s.label}
            </SatinChip>
          ))}
        </div>
        </CobaltSection>

        {partialWarning && (
          <div className="mx-4 mb-3 px-3 py-2 rounded-lg bg-[#1054AE]/10 border border-[#1054AE]/30 text-xs text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{partialWarning}</span>
          </div>
        )}
        {auditedExportError && (
          <div role="alert" className="mx-4 mb-3 px-3 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
            <span>{auditedExportError}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchAll()} />
        ) : (
          <div className="px-4 pb-8 space-y-4" data-print-unclip="">
            {/* Top Z-Report KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard
                label="Net Drop"
                value={money(cashier.netDrop)}
                sub={cashierLoaded ? `In ${fmtMoney(cashier.grossMoneyIn)} / Out ${fmtMoney(cashier.totalCashOuts)}` : 'Cashier Ledger Did Not Load'}
                onClick={() => openKpiDrillDown('net_drop', 'Net Drop', money(cashier.netDrop))}
              />
              <StatCard
                label={drawerLabel}
                value={money(drawerAmount)}
                sub={cashierLoaded ? `${cashier.activeCount} Active ${cashier.activeCount === 1 ? 'Transaction' : 'Transactions'}` : 'Cashier Ledger Did Not Load'}
                onClick={() => openKpiDrillDown('drawer', drawerLabel, money(drawerAmount))}
              />
              <StatCard
                label="House Revenue"
                value={money(cashier.houseRevenue)}
                sub="Time + Memberships"
                onClick={() => openKpiDrillDown('house_revenue', 'House Revenue', money(cashier.houseRevenue))}
              />
              <StatCard
                label="Total Players"
                value={(summaryData || floorLoaded) ? totalPlayers.toLocaleString() : 'Unavailable'}
                sub={floorLoaded ? `${asNumber(floorSummary.peak_tables)} Peak Tables` : 'Floor Report Did Not Load'}
                onClick={() => openKpiDrillDown('total_players', 'Total Players', (summaryData || floorLoaded) ? totalPlayers.toLocaleString() : 'Unavailable')}
              />
            </div>

            {/* Payment Breakdown */}
            <SatinPanel depth="raised" className="rounded-xl p-4">
              <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-3">Payment Breakdown</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <CommanderMetricCard
                  className="p-3.5 text-xl"
                  label="Cash Collected"
                  value={money(cashier.cashTotal)}
                  color="#F2F7FF"
                />
                <CommanderMetricCard
                  className="p-3.5 text-xl"
                  label="Card / Credit Collected"
                  value={money(cashier.cardTotal)}
                  color="#F2F7FF"
                />
                <CommanderMetricCard
                  className="p-3.5 text-xl"
                  label="Other Methods"
                  value={money(cashier.otherTotal)}
                />
              </div>
            </SatinPanel>

            {/* Category Breakdown + Floor Operations */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-3">Cashier Category Breakdown</h2>
                <div className="space-y-2">
                  <CategoryRow icon={Clock} label="Time Sales" amount={cashier.time.total} count={cashier.time.count} cash={cashier.time.cash} card={cashier.time.card} color="#F2F7FF" />
                  <CategoryRow icon={CreditCard} label="Memberships" amount={cashier.membership.total} count={cashier.membership.count} cash={cashier.membership.cash} card={cashier.membership.card} color="#F2F7FF" />
                  <CategoryRow icon={DollarSign} label="Buy-Ins & Add-Ons" amount={cashier.buyIn.total} count={cashier.buyIn.count} cash={cashier.buyIn.cash} card={cashier.buyIn.card} color="#F2F7FF" />
                  <CategoryRow icon={Banknote} label="Cash-Outs Paid" amount={cashier.cashOut.total} count={cashier.cashOut.count} cash={cashier.cashOut.cash} card={cashier.cashOut.card} color="#F2F7FF" isNegative />
                  <CategoryRow icon={AlertTriangle} label="Voids & Refunds (Excluded)" amount={cashier.voids.total} count={cashier.voids.count} cash={0} card={0} color="#EF4444" isNegative />
                </div>
              </div>

              <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4 space-y-4">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">
                  Floor Operations, Tournaments & Comps{shift !== 'all' ? ' (Full Day)' : ''}
                </h2>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <LayoutGrid className="w-3.5 h-3.5 text-[#F2F7FF]" /> Peak Tables
                    </div>
                    <p className="text-lg font-bold text-white">{asNumber(floorSummary.peak_tables)}</p>
                  </div>
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <TrendingUp className="w-3.5 h-3.5 text-[#F2F7FF]" /> Waitlist Seated
                    </div>
                    <p className="text-lg font-bold text-white">
                      {asNumber(floorSummary.waitlist_seated)} / {asNumber(floorSummary.waitlist_joins)}
                    </p>
                  </div>
                  <div className="bg-[#040D18] rounded-lg p-3 border border-[#445E77]/60">
                    <div className="flex items-center gap-1.5 text-xs text-[#BDD0E2] mb-1">
                      <Trophy className="w-3.5 h-3.5 text-[#F2F7FF]" /> Tournaments
                    </div>
                    <p className="text-lg font-bold text-white">
                      {tournamentCount}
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
                          <span className="text-[#F2F7FF] shrink-0">{t.entries} Entries / {fmtMoney(t.prizepool)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Segregated Non-House Custodial League Escrow Liability */}
            <RestrictedLeagueEscrowCard
              escrow={dailyReport?.league_escrow}
              periodLabel={date || 'Today'}
            />

            {/* Title 31 currency reports for this business day (manager read). */}
            {venueId && <CurrencyReportsPanel venueId={venueId} date={requestedDate} variant="section" refreshKey={currencyRefresh} />}

            {/* Manual card time adjustments & reversals audit (manager read). */}
            {venueId && hasRole(staff, MANAGER_ROLES) && (
              <CardTimeAdjustmentsSection
                venueId={venueId}
                date={requestedDate}
                refreshKey={currencyRefresh}
                shiftLabel={shift !== 'all' ? shiftLabel : ''}
              />
            )}

            {/* Per-cashier voids, refunds and manual payouts against their own baseline (manager read). */}
            {venueId && hasRole(staff, MANAGER_ROLES) && (
              <CageExceptionsSection venueId={venueId} date={requestedDate} refreshKey={currencyRefresh} />
            )}

            {/* Full Transaction Ledger */}
            <div className="bg-[#0A1829] rounded-xl border border-[#445E77] p-4">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">
                  Transactions ({cashier.transactions.length})
                </h2>
                <span className="text-xs text-[#93A9C0]">{shiftLabel}</span>
              </div>
              {cashier.transactions.length > 0 ? (
                <div className="space-y-1 max-h-96 overflow-y-auto" data-print-unclip="">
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
                            {tx.created_at ? ` - ${fmtTxTime(tx.created_at, venueTimeZone)}` : ''}
                            {tx.void_reason ? ` - Void Reason: ${tx.void_reason}` : (displayTxNotes(tx.notes) ? ` - ${displayTxNotes(tx.notes)}` : '')}
                          </p>
                          {cashierReceiptReference(tx) && (
                            <p className="text-xs text-[#93A9C0] mt-0.5 break-all">Receipt # {cashierReceiptReference(tx)}</p>
                          )}
                          {cashierTenderFields(tx).map(({ label, amount }) => (
                            <p className="text-xs text-[#93A9C0] mt-0.5" key={label}>{label}: {fmtMoney(amount)}</p>
                          ))}
                        </div>
                        <span className={`text-sm font-bold shrink-0 ${voided ? 'text-[#EF4444] line-through' : isOut ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                          {voided || isOut ? '-' : ''}{fmtMoney(tx.amount)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-[#BDD0E2] text-center py-6">
                  {cashierLoaded ? 'No Transactions For This Date And Shift' : 'Cashier Ledger Did Not Load. Refresh To Try Again.'}
                </p>
              )}
            </div>
          </div>
        )}
        {drillDown && (
          <KpiDrillDownDialog
            open={Boolean(drillDown)}
            onClose={() => setDrillDown(null)}
            title={drillDown?.title}
            subtitle={drillDown?.subtitle}
            value={drillDown?.value}
            columns={drillDown?.columns}
            rows={drillDown?.rows}
          />
        )}
      </main>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}

function StatCard({ label, value, sub, onClick }) {
  return (
    <CommanderMetricCard
      label={label}
      value={value}
      className={`p-4 text-xl ${onClick ? 'cursor-pointer hover:border-[#1054AE] transition-colors' : ''}`}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? `Inspect ${label} Breakdown` : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      } : undefined}
      footer={sub && <p className="text-xs text-[#93A9C0] mt-0.5">{sub}</p>}
    />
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
          {isNegative ? fmtNegative(amount) : fmtMoney(amount)}
        </p>
        <p className="text-xs text-[#93A9C0]">{count} {count === 1 ? 'Transaction' : 'Transactions'}</p>
      </div>
    </div>
  );
}
