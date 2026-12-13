/**
 * Manual Card Time Adjustments & Reversals Section
 * Mounted inside Daily Summary (/commander/reports/daily-summary) for managers/owners.
 * Deep-link target: /commander/reports/daily-summary?section=card-time
 *
 * Fetches GET /api/commander/reports/card-time-adjustments and renders:
 *  - Date range switcher (Selected Day, Last 7 Days, Last 30 Days) + Kind filter pills + staff filter + full CSV export
 *  - 4 reconciled summary KPI tiles (Manual or Cashier / System totals matching active filter)
 *  - Persistent per-staff breakdown chips (exact actor_id selection) & reconciled mini-table
 *  - Scrollable receipt ledger with Kind badge, clickable member links, Before -> After, delta badges, and Reversed tags
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  Clock, Download, Loader2, Printer, RefreshCw, Search, AlertTriangle, RotateCcw, Users, X,
} from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { isDateKey } from '../../../lib/commander/businessDate';
import {
  CARD_TIME_CSV_HEADERS,
  buildCardTimeAdjustmentsCsv,
  buildCardTimeReportPrintHtml,
  downloadCsv,
  escapeCsvCell,
  printCardTimeReportHtml,
} from '../../../lib/commander/reportExport';
import useVenueTimeZone from '../../../hooks/useVenueTimeZone';

const KIND_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'manual', label: 'Manual' },
  { value: 'reversal', label: 'Reversals' },
  { value: 'adjustment', label: 'Cashier / System' },
];

const RANGE_OPTIONS = [
  { value: 'day', label: 'Selected Day' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
];

export function formatSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
}

export function formatSignedMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '$0.00';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n > 0) return `+$${abs}`;
  if (n < 0) return `-$${abs}`;
  return '$0.00';
}

export function formatKindLabel(kind) {
  const k = String(kind || '').toLowerCase();
  if (k === 'manual') return 'Manual';
  if (k === 'reversal') return 'Reversal';
  if (k === 'adjustment' || k === 'balance_change') return 'Cashier / System';
  return 'Adjustment';
}

export function formatReceiptTimestamp(stamp, timeZone) {
  if (!stamp) return '--';
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return '--';
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    });
  } catch {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

function staffEntryKey(entry) {
  if (entry?.actor_id) return `id:${entry.actor_id}`;
  return `name:${String(entry?.actor_name || 'System')}`;
}

function firstQueryValue(val) {
  return Array.isArray(val) ? val[0] : val;
}

export { CARD_TIME_CSV_HEADERS, buildCardTimeAdjustmentsCsv, escapeCsvCell };

export default function CardTimeAdjustmentsSection({
  venueId,
  venueName = '',
  date = 'today',
  refreshKey = 0,
  shiftLabel = '',
}) {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const sectionRef = useRef(null);
  const scrolledRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const appliedQueryRangeRef = useRef('');
  const prevDatePropRef = useRef(date);

  const [rangeMode, setRangeMode] = useState('day');
  const [customWindow, setCustomWindow] = useState(null);
  const [kind, setKind] = useState('all');
  const [actorInput, setActorInput] = useState('');
  const [debouncedActor, setDebouncedActor] = useState('');
  const [selectedStaff, setSelectedStaff] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [exportError, setExportError] = useState('');
  const [reportData, setReportData] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedActor(actorInput.trim());
    }, 220);
    return () => clearTimeout(timer);
  }, [actorInput]);

  // Honor ?section=card-time&range=... passed from Reports Hub navigation.
  useEffect(() => {
    if (!router.isReady) return;
    const rawSection = String(firstQueryValue(router.query?.section) || '').trim().toLowerCase();
    if (rawSection !== 'card-time') return;
    const rawRange = String(firstQueryValue(router.query?.range) || '').trim().toLowerCase();
    const rawStart = String(firstQueryValue(router.query?.start) || firstQueryValue(router.query?.start_date) || '').trim();
    const rawEnd = String(firstQueryValue(router.query?.end) || firstQueryValue(router.query?.end_date) || '').trim();
    const sig = `${rawRange}|${rawStart}|${rawEnd}`;
    if (!rawRange || appliedQueryRangeRef.current === sig) return;
    appliedQueryRangeRef.current = sig;

    if (rawRange === '7d' || rawRange === 'week') {
      setCustomWindow(null);
      setRangeMode('7d');
    } else if (rawRange === '30d' || rawRange === 'month' || rawRange === '90d' || rawRange === 'quarter') {
      setCustomWindow(null);
      setRangeMode('30d');
    } else if (rawRange === 'custom' && isDateKey(rawStart) && isDateKey(rawEnd) && rawStart <= rawEnd) {
      setCustomWindow({ start: rawStart, end: rawEnd });
      setRangeMode('custom');
    } else if (rawRange === 'today') {
      setCustomWindow(null);
      setRangeMode('day');
    }
  }, [router.isReady, router.query?.section, router.query?.range, router.query?.start, router.query?.start_date, router.query?.end, router.query?.end_date]);

  // If the manager steps the Daily Summary date picker, return to Selected Day view.
  useEffect(() => {
    if (prevDatePropRef.current === date) return;
    prevDatePropRef.current = date;
    setRangeMode('day');
    setCustomWindow(null);
  }, [date]);

  // Deep-link scroll: wait until initial load finishes and sibling panels settle before scrolling.
  useEffect(() => {
    if (!router.isReady) return;
    const rawSection = firstQueryValue(router.query?.section);
    if (String(rawSection || '').trim().toLowerCase() !== 'card-time') {
      scrolledRef.current = false;
      return;
    }
    if (loading || scrolledRef.current) return;

    let rafId = null;
    let settleTimer = null;
    const scrollToSection = () => {
      if (scrolledRef.current) return;
      if (sectionRef.current && typeof sectionRef.current.scrollIntoView === 'function') {
        scrolledRef.current = true;
        sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => {
        settleTimer = setTimeout(scrollToSection, 180);
      });
    } else {
      settleTimer = setTimeout(scrollToSection, 180);
    }

    return () => {
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
      }
    };
  }, [router.isReady, router.query?.section, loading]);

  const buildQueryParams = useCallback(({ forExport = false } = {}) => {
    const params = new URLSearchParams({
      venue_id: String(venueId),
      kind,
    });
    if (rangeMode === '7d' || rangeMode === '30d') {
      params.set('range', rangeMode);
    } else if (rangeMode === 'custom' && customWindow?.start && customWindow?.end) {
      params.set('range', 'custom');
      params.set('start_date', customWindow.start);
      params.set('end_date', customWindow.end);
    } else {
      params.set('date', date || 'today');
    }

    if (selectedStaff) {
      if (selectedStaff.actor_id) {
        params.set('actor_id', String(selectedStaff.actor_id));
      } else {
        params.set('actor_id', '__null__');
        params.set('actor_name', selectedStaff.actor_name);
      }
    } else if (debouncedActor) {
      params.set('actor', debouncedActor);
    }

    if (forExport) {
      params.set('export', '1');
    }
    return params;
  }, [venueId, date, rangeMode, customWindow, kind, selectedStaff, debouncedActor]);

  const fetchAdjustments = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const isInitialLoad = !hasLoadedRef.current;
    if (isInitialLoad) {
      setLoading(true);
    } else {
      setRefreshing(true);
    }

    try {
      const params = buildQueryParams();
      const res = await commanderFetch(`/api/commander/reports/card-time-adjustments?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Manual Time Adjustments'));
        if (isInitialLoad) setReportData(null);
        return;
      }
      hasLoadedRef.current = true;
      setReportData(asObject(apiData(json)));
      setLoadError('');
      setExportError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Manual Time Adjustments');
      if (isInitialLoad) setReportData(null);
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [venueId, buildQueryParams]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdjustments(controller.signal);
    return () => controller.abort();
  }, [fetchAdjustments, refreshKey, reloadTick]);

  const summary = asObject(reportData?.summary);
  const byStaff = asArray(reportData?.by_staff);
  const availableStaff = asArray(
    Array.isArray(reportData?.available_staff) ? reportData.available_staff : reportData?.by_staff,
  );
  const receipts = asArray(reportData?.receipts);
  const effectiveTimeZone = reportData?.date_range?.timezone || venueTimeZone || '';
  const startDateLabel = reportData?.date_range?.start_date || (date && date !== 'today' ? date : 'today');
  const endDateLabel = reportData?.date_range?.end_date || startDateLabel;
  const fileDateLabel = startDateLabel !== endDateLabel
    ? `${startDateLabel}-to-${endDateLabel}`
    : startDateLabel;

  const manualAddCount = asNumber(summary.manual_add_count, 0);
  const manualAddMinutes = asNumber(summary.manual_add_minutes, 0);
  const manualDeductCount = asNumber(summary.manual_deduct_count, 0);
  const manualDeductMinutes = asNumber(summary.manual_deduct_minutes, 0);
  const reversalCount = asNumber(summary.reversal_count, 0);
  const reversalMinutes = asNumber(summary.reversal_minutes, 0);
  const reversalNetMinutes = asNumber(summary.reversal_net_minutes, 0);
  const netManualMinutes = asNumber(summary.net_manual_minutes, 0);
  const systemAdjustmentCount = asNumber(summary.system_adjustment_count, 0);
  const systemAddedMinutes = asNumber(summary.system_added_minutes, 0);
  const systemDeductedMinutes = asNumber(summary.system_deducted_minutes, 0);
  const systemNetMinutes = asNumber(summary.system_net_minutes, 0);
  const totalNetMinutes = asNumber(summary.total_net_minutes, netManualMinutes + systemNetMinutes);
  const totalCount = asNumber(summary.total_count, receipts.length);
  const rawHourlyRate = Number(summary.hourly_rate);
  const hourlyRate = Number.isFinite(rawHourlyRate) && rawHourlyRate > 0 ? rawHourlyRate : null;
  const managerThresholdMinutes = asNumber(summary.manager_threshold_minutes, 240);
  const estimatedValueAdded = hourlyRate ? asNumber(summary.estimated_value_added, 0) : null;
  const estimatedValueDeducted = hourlyRate ? asNumber(summary.estimated_value_deducted, 0) : null;
  const estimatedValueNet = hourlyRate ? asNumber(summary.estimated_value_net, 0) : null;
  const highValueCount = asNumber(summary.high_value_count, 0);
  const totalMatching = asNumber(reportData?.total_matching, receipts.length);
  const isLimitTruncated = Boolean(reportData?.truncated) && receipts.length < totalMatching;
  const isScanCapped = Boolean(reportData?.scan_capped);
  const scanLimit = asNumber(reportData?.scan_limit, 10000);

  const staffNameCounts = availableStaff.reduce((acc, item) => {
    const name = String(item?.actor_name || 'System');
    acc[name] = (acc[name] || 0) + 1;
    return acc;
  }, {});

  const handleExportCsv = async () => {
    if (loading || exporting || receipts.length === 0) return;
    let exportReceipts = receipts;
    let exportTimeZone = effectiveTimeZone;

    if (reportData?.truncated) {
      setExporting(true);
      setExportError('');
      try {
        const params = buildQueryParams({ forExport: true });
        const res = await commanderFetch(`/api/commander/reports/card-time-adjustments?${params.toString()}`);
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          setExportError(apiError(res, json, 'Export Manual Time Adjustments'));
          return;
        }
        const fullData = asObject(apiData(json));
        exportReceipts = asArray(fullData.receipts);
        exportTimeZone = fullData.date_range?.timezone || effectiveTimeZone;
      } catch {
        setExportError('Could Not Export Full Manual Time Adjustments');
        return;
      } finally {
        setExporting(false);
      }
    }

    const csv = buildCardTimeAdjustmentsCsv(exportReceipts, exportTimeZone);
    downloadCsv({
      filename: `manual-time-adjustments-${fileDateLabel}-${kind}.csv`,
      csv,
    });
  };

  const handleStaffChipClick = (staffEntry) => {
    const nextKey = staffEntryKey(staffEntry);
    if (selectedStaff && selectedStaff.key === nextKey) {
      setSelectedStaff(null);
      return;
    }
    setSelectedStaff({
      key: nextKey,
      actor_id: staffEntry.actor_id || null,
      actor_name: staffEntry.actor_name || 'System',
    });
    if (actorInput) {
      setActorInput('');
      setDebouncedActor('');
    }
  };

  const handleClearStaffFilter = () => {
    setSelectedStaff(null);
    setActorInput('');
    setDebouncedActor('');
  };

  const handlePrintReport = async () => {
    if (loading || printing || exporting || receipts.length === 0) return;
    let printSummary = summary;
    let printByStaff = byStaff;
    let printReceipts = receipts;
    let printTimeZone = effectiveTimeZone;

    setPrinting(true);
    setExportError('');
    try {
      if (reportData?.truncated) {
        const params = buildQueryParams({ forExport: true });
        const res = await commanderFetch(`/api/commander/reports/card-time-adjustments?${params.toString()}`);
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          setExportError(apiError(res, json, 'Print Manual Time Adjustments'));
          return;
        }
        const fullData = asObject(apiData(json));
        printSummary = asObject(fullData.summary);
        printByStaff = asArray(fullData.by_staff);
        printReceipts = asArray(fullData.receipts);
        printTimeZone = fullData.date_range?.timezone || effectiveTimeZone;
      }

      const effectiveVenueName = venueName || getStaffData()?.venue_name || 'Poker Room';
      const dateDisplay = startDateLabel !== endDateLabel
        ? `${startDateLabel} To ${endDateLabel}`
        : startDateLabel;
      const activeKind = KIND_FILTERS.find((opt) => opt.value === kind);
      const rangeLabel = kind !== 'all' && activeKind
        ? `${dateDisplay} (${activeKind.label})`
        : dateDisplay;

      const html = buildCardTimeReportPrintHtml({
        venueName: effectiveVenueName,
        rangeLabel,
        summary: printSummary,
        byStaff: printByStaff,
        adjustments: printReceipts,
        timeZone: printTimeZone,
      });
      const printRes = await printCardTimeReportHtml(html);
      if (!printRes?.printed) {
        setExportError('Could Not Print Manual Time Adjustments');
      }
    } catch {
      setExportError('Could Not Print Manual Time Adjustments');
    } finally {
      setPrinting(false);
    }
  };

  const isSystemKindView = kind === 'adjustment';
  const showInitialSpinner = loading && !hasLoadedRef.current;

  return (
    <SatinPanel
      as="section"
      depth="raised"
      ref={sectionRef}
      id="card-time-adjustments"
      aria-labelledby="card-time-adjustments-heading"
      className="rounded-xl p-4 space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Clock className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <h2
            id="card-time-adjustments-heading"
            className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider"
          >
            Manual Time Adjustments
          </h2>
          {shiftLabel && rangeMode === 'day' && (
            <span className="text-xs text-[#93A9C0]">
              (Full Business Day)
            </span>
          )}
          {!showInitialSpinner && (!loadError || reportData) && (
            <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold">
              {totalCount}
            </span>
          )}
          {!showInitialSpinner && (!loadError || reportData) && highValueCount > 0 && (
            <span
              data-testid="card-time-high-value-badge"
              className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] font-semibold"
            >
              <AlertTriangle className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
              {highValueCount} High Value
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handlePrintReport}
            disabled={showInitialSpinner || printing || exporting || Boolean(loadError && !reportData) || receipts.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {printing ? (
              <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            ) : (
              <Printer className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            )}
            {printing ? 'Preparing Print...' : 'Print Report'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleExportCsv}
            disabled={showInitialSpinner || exporting || printing || Boolean(loadError && !reportData) || receipts.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {exporting ? (
              <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            )}
            {exporting ? 'Exporting...' : 'Export CSV'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setReloadTick((n) => n + 1)}
            disabled={showInitialSpinner || refreshing}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Manual Time Adjustments"
          >
            <RefreshCw
              className={`w-4 h-4 text-[#BDD0E2] ${showInitialSpinner || refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
          </SatinButton>
        </div>
      </div>

      {/* Filter Controls: Date Range + Kind Pills + Staff Search */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Date Range Filter">
          {RANGE_OPTIONS.map((opt) => (
            <SatinChip
              key={opt.value}
              selected={rangeMode === opt.value}
              onClick={() => {
                setCustomWindow(null);
                setRangeMode(opt.value);
              }}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold whitespace-nowrap"
            >
              {opt.label}
            </SatinChip>
          ))}
          {rangeMode === 'custom' && customWindow && (
            <SatinChip
              selected={true}
              onClick={() => {
                setCustomWindow(null);
                setRangeMode('day');
              }}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold whitespace-nowrap"
            >
              Custom Range ({customWindow.start} To {customWindow.end})
            </SatinChip>
          )}
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Adjustment Kind Filter">
            {KIND_FILTERS.map((opt) => (
              <SatinChip
                key={opt.value}
                selected={kind === opt.value}
                onClick={() => setKind(opt.value)}
                className="min-h-[44px] px-3 py-2 text-xs font-semibold whitespace-nowrap"
              >
                {opt.label}
              </SatinChip>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full md:w-72">
            <div className="relative flex-1">
              <Search
                className="w-4 h-4 text-[#93A9C0] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <SatinInput
                type="text"
                value={actorInput}
                onChange={(e) => {
                  if (selectedStaff) setSelectedStaff(null);
                  setActorInput(e.target.value);
                }}
                placeholder="Filter By Staff Name..."
                aria-label="Filter By Staff Name"
                className="w-full min-h-[44px] pl-9 pr-3 py-2 text-xs text-[#F2F7FF]"
              />
            </div>
            {(actorInput || selectedStaff) && (
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={handleClearStaffFilter}
                className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
                aria-label="Clear Staff Filter"
              >
                <X className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
              </SatinButton>
            )}
          </div>
        </div>
      </div>

      {/* Non-destructive error banner when background refresh or CSV export fails */}
      {((loadError && reportData) || exportError) && (
        <div
          role="alert"
          className="bg-[#040D18] border border-[#EF4444]/40 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 text-xs text-[#F2F7FF]">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{exportError || loadError}</span>
          </div>
          {loadError && reportData && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setReloadTick((n) => n + 1)}
              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold shrink-0"
            >
              Retry
            </SatinButton>
          )}
        </div>
      )}

      {/* Body States */}
      {showInitialSpinner ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#BDD0E2]">
          <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          <span>Loading Manual Time Adjustments...</span>
        </div>
      ) : loadError && !reportData ? (
        <div
          role="alert"
          className="bg-[#040D18] border border-[#EF4444]/40 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-xs text-[#F2F7FF]">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setReloadTick((n) => n + 1)}
            className="min-h-[44px] px-3.5 py-2 text-xs font-semibold shrink-0"
          >
            Retry
          </SatinButton>
        </div>
      ) : (
        <>
          {/* Reconciled Summary Metric Tiles (+ Estimated Dollar Impact when hourly rate configured) */}
          {isSystemKindView ? (
            <div className={`grid grid-cols-2 ${hourlyRate > 0 ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-3`}>
              <CommanderMetricCard
                label="Cashier / System Added"
                value={systemAddedMinutes > 0 ? `+${systemAddedMinutes}m` : '0m'}
                color="#F2F7FF"
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    Cashier &amp; System Credits
                  </p>
                }
              />
              <CommanderMetricCard
                label="Cashier / System Deducted"
                value={systemDeductedMinutes > 0 ? `-${systemDeductedMinutes}m` : '0m'}
                color={systemDeductedMinutes > 0 ? '#EF4444' : '#F2F7FF'}
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    Cashier &amp; System Debits
                  </p>
                }
              />
              <CommanderMetricCard
                label="Cashier / System Entries"
                value={String(systemAdjustmentCount)}
                color="#F2F7FF"
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {systemAdjustmentCount === 1 ? 'System Entry' : 'System Entries'}
                  </p>
                }
              />
              <CommanderMetricCard
                label="Net Cashier / System Change"
                value={formatSignedMinutes(systemNetMinutes)}
                color={systemNetMinutes < 0 ? '#EF4444' : '#F2F7FF'}
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {totalCount} {totalCount === 1 ? 'Total Entry' : 'Total Entries'}
                  </p>
                }
              />
              {hourlyRate > 0 && (
                <CommanderMetricCard
                  data-testid="card-time-dollar-impact-kpi"
                  label="Estimated Dollar Impact"
                  value={formatSignedMoney(estimatedValueNet)}
                  color={estimatedValueNet < 0 ? '#EF4444' : '#F2F7FF'}
                  className="p-3.5 text-xl col-span-2 md:col-span-1"
                  footer={
                    <p className="text-xs text-[#93A9C0] mt-0.5">
                      @ ${hourlyRate.toFixed(2)}/Hr
                      {highValueCount > 0 ? ` · ${highValueCount} High Value` : ''}
                    </p>
                  }
                />
              )}
            </div>
          ) : (
            <div className={`grid grid-cols-2 ${hourlyRate > 0 ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-3`}>
              <CommanderMetricCard
                label="Manual Added"
                value={manualAddMinutes > 0 ? `+${manualAddMinutes}m` : '0m'}
                color="#F2F7FF"
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {manualAddCount} {manualAddCount === 1 ? 'Addition' : 'Additions'}
                    {kind === 'all' && systemAddedMinutes > 0 ? ` · +${systemAddedMinutes}m System` : ''}
                  </p>
                }
              />
              <CommanderMetricCard
                label="Manual Deducted"
                value={manualDeductMinutes > 0 ? `-${manualDeductMinutes}m` : '0m'}
                color={manualDeductMinutes > 0 ? '#EF4444' : '#F2F7FF'}
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {manualDeductCount} {manualDeductCount === 1 ? 'Deduction' : 'Deductions'}
                    {kind === 'all' && systemDeductedMinutes > 0 ? ` · -${systemDeductedMinutes}m System` : ''}
                  </p>
                }
              />
              <CommanderMetricCard
                label="Reversed"
                value={`${reversalMinutes}m`}
                color="#F2F7FF"
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {reversalCount} {reversalCount === 1 ? 'Reversal' : 'Reversals'}
                    {reversalCount > 0 ? ` (${formatSignedMinutes(reversalNetMinutes)})` : ''}
                  </p>
                }
              />
              <CommanderMetricCard
                label="Net Manual Change"
                value={formatSignedMinutes(netManualMinutes)}
                color={netManualMinutes < 0 ? '#EF4444' : '#F2F7FF'}
                className="p-3.5 text-xl"
                footer={
                  <p className="text-xs text-[#93A9C0] mt-0.5">
                    {kind === 'all' && systemAdjustmentCount > 0
                      ? `Total Net ${formatSignedMinutes(totalNetMinutes)} · ${totalCount} ${totalCount === 1 ? 'Entry' : 'Entries'}`
                      : `${totalCount} ${totalCount === 1 ? 'Total Entry' : 'Total Entries'}`}
                  </p>
                }
              />
              {hourlyRate > 0 && (
                <CommanderMetricCard
                  data-testid="card-time-dollar-impact-kpi"
                  label="Estimated Dollar Impact"
                  value={formatSignedMoney(estimatedValueNet)}
                  color={estimatedValueNet < 0 ? '#EF4444' : '#F2F7FF'}
                  className="p-3.5 text-xl col-span-2 md:col-span-1"
                  footer={
                    <p className="text-xs text-[#93A9C0] mt-0.5">
                      @ ${hourlyRate.toFixed(2)}/Hr
                      {highValueCount > 0
                        ? ` · ${highValueCount} High Value`
                        : ` · +$${estimatedValueAdded.toFixed(2)} / -$${estimatedValueDeducted.toFixed(2)}`}
                    </p>
                  }
                />
              )}
            </div>
          )}

          {/* Staff Breakdown (persistent chips from available_staff + reconciled mini-table from by_staff) */}
          {(availableStaff.length > 0 || byStaff.length > 0) && (
            <div className="bg-[#040D18] rounded-xl border border-[#445E77]/60 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  Staff Breakdown
                </h3>
                <span className="text-xs text-[#93A9C0]">
                  {selectedStaff || debouncedActor
                    ? `Showing ${byStaff.length} Of ${availableStaff.length} ${availableStaff.length === 1 ? 'Staff Member' : 'Staff Members'}`
                    : `${availableStaff.length} ${availableStaff.length === 1 ? 'Staff Member' : 'Staff Members'}`}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {availableStaff.map((s) => {
                  const key = staffEntryKey(s);
                  const isActive = Boolean(selectedStaff && selectedStaff.key === key);
                  const hasDupName = (staffNameCounts[s.actor_name] || 0) > 1 && s.actor_id;
                  const shortId = hasDupName ? ` (${String(s.actor_id).slice(0, 6)})` : '';
                  return (
                    <SatinChip
                      key={key}
                      selected={isActive}
                      onClick={() => handleStaffChipClick(s)}
                      className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-2"
                    >
                      <span className="text-[#F2F7FF]">{s.actor_name}{shortId}</span>
                      <span className="text-[#BDD0E2]">({s.count})</span>
                      <span className={s.net_minutes < 0 ? 'text-[#EF4444] font-bold' : 'text-[#F2F7FF] font-bold'}>
                        {formatSignedMinutes(s.net_minutes)}
                      </span>
                    </SatinChip>
                  );
                })}
              </div>
              {byStaff.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#445E77]/60 text-[#93A9C0] uppercase">
                        <th className="py-1.5 pr-3 font-semibold">Staff</th>
                        <th className="py-1.5 px-2 font-semibold text-right">Actions</th>
                        <th className="py-1.5 px-2 font-semibold text-right">Added</th>
                        <th className="py-1.5 px-2 font-semibold text-right">Deducted</th>
                        <th className="py-1.5 px-2 font-semibold text-right">Reversed</th>
                        <th className="py-1.5 pl-2 font-semibold text-right">Net Minutes</th>
                        {hourlyRate > 0 && (
                          <th className="py-1.5 pl-2 font-semibold text-right">Est. Value</th>
                        )}
                        {highValueCount > 0 && (
                          <th className="py-1.5 pl-2 font-semibold text-right">High Value</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {byStaff.map((s) => {
                        const key = staffEntryKey(s);
                        const hasDupName = (staffNameCounts[s.actor_name] || 0) > 1 && s.actor_id;
                        const shortId = hasDupName ? ` (${String(s.actor_id).slice(0, 6)})` : '';
                        const staffHighValue = asNumber(s.high_value_count, 0);
                        return (
                          <tr key={key} className="border-b border-[#445E77]/30 last:border-0">
                            <td className="py-1.5 pr-3 font-semibold text-[#F2F7FF]">
                              {s.actor_name}{shortId}
                            </td>
                            <td className="py-1.5 px-2 text-right text-[#BDD0E2]">{s.count}</td>
                            <td className="py-1.5 px-2 text-right text-[#F2F7FF]">
                              {s.added_minutes > 0 ? `+${s.added_minutes}m` : '0m'}
                            </td>
                            <td className="py-1.5 px-2 text-right text-[#EF4444]">
                              {s.deducted_minutes > 0 ? `-${s.deducted_minutes}m` : '0m'}
                            </td>
                            <td className="py-1.5 px-2 text-right text-[#BDD0E2]">{s.reversed_minutes}m</td>
                            <td
                              className={`py-1.5 pl-2 text-right font-bold ${
                                s.net_minutes < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                              }`}
                            >
                              {formatSignedMinutes(s.net_minutes)}
                            </td>
                            {hourlyRate > 0 && (
                              <td
                                className={`py-1.5 pl-2 text-right font-semibold ${
                                  Number(s.estimated_value_net) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                                }`}
                              >
                                {s.estimated_value_net !== null && s.estimated_value_net !== undefined
                                  ? formatSignedMoney(s.estimated_value_net)
                                  : '--'}
                              </td>
                            )}
                            {highValueCount > 0 && (
                              <td
                                className={`py-1.5 pl-2 text-right font-semibold ${
                                  staffHighValue > 0 ? 'text-[#FCA5A5]' : 'text-[#93A9C0]'
                                }`}
                              >
                                {staffHighValue}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Scrollable Adjustments Ledger */}
          {receipts.length === 0 ? (
            <div className="bg-[#040D18] rounded-xl border border-[#445E77]/60 py-8 px-4 text-center">
              <p className="text-sm font-semibold text-[#F2F7FF]">No Card Time Adjustments Found</p>
              <p className="text-xs text-[#93A9C0] mt-1">
                {rangeMode === 'day'
                  ? 'No Matching Card Time Receipts Were Recorded For This Business Day And Filter.'
                  : 'No Matching Card Time Receipts Were Recorded For This Date Window And Filter.'}
              </p>
            </div>
          ) : (
            <div className="bg-[#040D18] rounded-xl border border-[#445E77]/60 overflow-hidden">
              <div className="max-h-96 overflow-y-auto overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] text-[#93A9C0] uppercase z-10">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Time</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Member</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Card #</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Before -&gt; After</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Change</th>
                      {hourlyRate > 0 && (
                        <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Est. Value</th>
                      )}
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Kind</th>
                      <th className="py-2.5 px-3 font-semibold">Reason</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Staff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => {
                      const delta = asNumber(r.delta_minutes, asNumber(r.after_minutes) - asNumber(r.before_minutes));
                      const isPositive = delta > 0;
                      const isNegative = delta < 0;
                      const kindLabel = formatKindLabel(r.kind);
                      const kindBadgeClass = r.kind === 'manual'
                        ? 'bg-[#1054AE]/20 border-[#1054AE]/50 text-[#F2F7FF]'
                        : r.kind === 'reversal'
                          ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                          : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]';
                      return (
                        <tr
                          key={r.id}
                          className="border-b border-[#445E77]/40 last:border-0 hover:bg-[#0A1829]/60"
                        >
                          <td className="py-2.5 px-3 text-[#BDD0E2] whitespace-nowrap">
                            {formatReceiptTimestamp(r.created_at, effectiveTimeZone)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {r.member_id ? (
                                <Link
                                  href={`/commander/members/${r.member_id}?expand=card-time&receipt=${encodeURIComponent(String(r.id ?? ''))}`}
                                  className="font-semibold text-[#F2F7FF] underline decoration-[#445E77] hover:decoration-[#F2F7FF]"
                                >
                                  {r.member_name || 'Unknown Member'}
                                </Link>
                              ) : (
                                <span className="font-semibold text-[#F2F7FF]">
                                  {r.member_name || 'Unknown Member'}
                                </span>
                              )}
                              {r.is_high_value && (
                                <span
                                  data-testid="card-time-high-value-pill"
                                  title={`High Value Adjustment (>= ${managerThresholdMinutes}m)`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/50 text-[#FCA5A5] font-semibold"
                                >
                                  <AlertTriangle className="w-3 h-3 text-[#EF4444]" aria-hidden="true" />
                                  High Value
                                </span>
                              )}
                              {r.is_reversed && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] font-semibold">
                                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                  Reversed
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[#BDD0E2] font-mono whitespace-nowrap">
                            {r.member_number || '--'}
                          </td>
                          <td className="py-2.5 px-3 text-[#BDD0E2] whitespace-nowrap">
                            {asNumber(r.before_minutes, 0)}m -&gt; {asNumber(r.after_minutes, 0)}m
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded border font-bold ${
                                isNegative
                                  ? 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40'
                                  : isPositive
                                    ? 'bg-[#1054AE]/25 text-[#F2F7FF] border-[#1054AE]/60'
                                    : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]'
                              }`}
                            >
                              {formatSignedMinutes(delta)}
                            </span>
                          </td>
                          {hourlyRate > 0 && (
                            <td
                              className={`py-2.5 px-3 font-semibold whitespace-nowrap ${
                                Number(r.estimated_value) < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                              }`}
                            >
                              {r.estimated_value !== null && r.estimated_value !== undefined
                                ? formatSignedMoney(r.estimated_value)
                                : '--'}
                            </td>
                          )}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded border font-semibold ${kindBadgeClass}`}>
                              {kindLabel}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-[#F2F7FF] max-w-xs truncate" title={r.reason || ''}>
                            {r.reason || '--'}
                          </td>
                          <td className="py-2.5 px-3 text-[#BDD0E2] whitespace-nowrap">
                            {r.actor_name || 'System'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {(isLimitTruncated || isScanCapped) && (
                <div className="px-3 py-2 text-xs text-[#93A9C0] border-t border-[#445E77]/60 bg-[#0A1829] space-y-1">
                  {isLimitTruncated && (
                    <p>
                      Showing Latest {receipts.length.toLocaleString()} Of {totalMatching.toLocaleString()} Matching Adjustments. Export CSV And Print Report Include All Matching Rows.
                    </p>
                  )}
                  {isScanCapped && (
                    <p>
                      Scan Cap Reached At The Latest {scanLimit.toLocaleString()} Records In This Date Window. Narrow The Date Range Or Kind Filter To Inspect Older Entries.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </SatinPanel>
  );
}
