/**
 * Manual Card Time Adjustments & Reversals Section
 * Mounted inside Daily Summary (/commander/reports/daily-summary) for managers/owners.
 * Deep-link target: /commander/reports/daily-summary?section=card-time
 *
 * Fetches GET /api/commander/reports/card-time-adjustments and renders:
 *  - Kind filter pills (All, Manual, Reversals, Cashier / System), staff filter, and CSV export
 *  - 4 summary KPI tiles (Manual Added, Manual Deducted, Reversed, Net Manual Change)
 *  - Per-staff breakdown chips & mini-table
 *  - Scrollable receipt ledger with clickable member links, Before -> After, delta badges, and Reversed tags
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  Clock, Download, Loader2, RefreshCw, Search, AlertTriangle, RotateCcw, Users, X,
} from 'lucide-react';
import CommanderMetricCard from '../shared/CommanderMetricCard';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { buildCsvString, downloadCsv, escapeCsvCell } from '../../../lib/commander/reportExport';
import useVenueTimeZone from '../../../hooks/useVenueTimeZone';

const KIND_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'manual', label: 'Manual' },
  { value: 'reversal', label: 'Reversals' },
  { value: 'adjustment', label: 'Cashier / System' },
];

export function formatSignedMinutes(value) {
  const n = Math.round(Number(value) || 0);
  if (n > 0) return `+${n}m`;
  if (n < 0) return `${n}m`;
  return '0m';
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

export const CARD_TIME_CSV_HEADERS = [
  'Timestamp',
  'Member',
  'Card Number',
  'Before Minutes',
  'After Minutes',
  'Delta Minutes',
  'Kind',
  'Reason',
  'Staff',
  'Status',
];

/**
 * Build RFC 4180 CSV string with formula-injection neutralization (=, +, -, @, tab, CR)
 * for card time adjustment receipts.
 */
export function buildCardTimeAdjustmentsCsv(receipts, timeZone = '') {
  const list = Array.isArray(receipts) ? receipts : [];
  const rows = list.map((r) => {
    const delta = asNumber(r.delta_minutes, asNumber(r.after_minutes) - asNumber(r.before_minutes));
    const statusLabel = r.is_reversed
      ? 'Reversed'
      : (r.kind === 'reversal' ? 'Reversal Entry' : 'Active');
    return [
      formatReceiptTimestamp(r.created_at, timeZone),
      r.member_name || 'Unknown Member',
      r.member_number || '',
      String(asNumber(r.before_minutes, 0)),
      String(asNumber(r.after_minutes, 0)),
      formatSignedMinutes(delta),
      formatKindLabel(r.kind),
      r.reason || '',
      r.actor_name || 'System',
      statusLabel,
    ];
  });
  return buildCsvString({ headers: CARD_TIME_CSV_HEADERS, rows });
}

export { escapeCsvCell };

export default function CardTimeAdjustmentsSection({
  venueId,
  date = 'today',
  refreshKey = 0,
}) {
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const sectionRef = useRef(null);
  const scrolledRef = useRef(false);

  const [kind, setKind] = useState('all');
  const [actorInput, setActorInput] = useState('');
  const [debouncedActor, setDebouncedActor] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reportData, setReportData] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedActor(actorInput.trim());
    }, 220);
    return () => clearTimeout(timer);
  }, [actorInput]);

  useEffect(() => {
    if (!router.isReady) return;
    const rawSection = Array.isArray(router.query?.section) ? router.query.section[0] : router.query?.section;
    if (String(rawSection || '').trim().toLowerCase() !== 'card-time') {
      scrolledRef.current = false;
      return;
    }
    if (scrolledRef.current) return;
    if (sectionRef.current && typeof sectionRef.current.scrollIntoView === 'function') {
      scrolledRef.current = true;
      sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [router.isReady, router.query?.section, loading]);

  const fetchAdjustments = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(venueId),
        date: date || 'today',
        kind,
      });
      if (debouncedActor) {
        params.set('actor', debouncedActor);
      }
      const res = await commanderFetch(`/api/commander/reports/card-time-adjustments?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setLoadError(apiError(res, json, 'Manual Time Adjustments'));
        setReportData(null);
        return;
      }
      setReportData(asObject(apiData(json)));
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Manual Time Adjustments');
      setReportData(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, date, kind, debouncedActor]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdjustments(controller.signal);
    return () => controller.abort();
  }, [fetchAdjustments, refreshKey, reloadTick]);

  const summary = asObject(reportData?.summary);
  const byStaff = asArray(reportData?.by_staff);
  const receipts = asArray(reportData?.receipts);
  const effectiveTimeZone = reportData?.date_range?.timezone || venueTimeZone || '';
  const dateLabel = reportData?.date_range?.start_date || (date && date !== 'today' ? date : 'today');

  const manualAddCount = asNumber(summary.manual_add_count, 0);
  const manualAddMinutes = asNumber(summary.manual_add_minutes, 0);
  const manualDeductCount = asNumber(summary.manual_deduct_count, 0);
  const manualDeductMinutes = asNumber(summary.manual_deduct_minutes, 0);
  const reversalCount = asNumber(summary.reversal_count, 0);
  const reversalMinutes = asNumber(summary.reversal_minutes, 0);
  const netManualMinutes = asNumber(summary.net_manual_minutes, 0);
  const totalCount = asNumber(summary.total_count, receipts.length);

  const handleExportCsv = () => {
    if (loading || receipts.length === 0) return;
    const rows = receipts.map((r) => {
      const delta = asNumber(r.delta_minutes, asNumber(r.after_minutes) - asNumber(r.before_minutes));
      const statusLabel = r.is_reversed
        ? 'Reversed'
        : (r.kind === 'reversal' ? 'Reversal Entry' : 'Active');
      return [
        formatReceiptTimestamp(r.created_at, effectiveTimeZone),
        r.member_name || 'Unknown Member',
        r.member_number || '',
        String(asNumber(r.before_minutes, 0)),
        String(asNumber(r.after_minutes, 0)),
        formatSignedMinutes(delta),
        formatKindLabel(r.kind),
        r.reason || '',
        r.actor_name || 'System',
        statusLabel,
      ];
    });
    downloadCsv({
      filename: `manual-time-adjustments-${dateLabel}-${kind}.csv`,
      headers: CARD_TIME_CSV_HEADERS,
      rows,
    });
  };

  const handleStaffChipClick = (staffName) => {
    const next = actorInput.trim().toLowerCase() === staffName.toLowerCase() ? '' : staffName;
    setActorInput(next);
    setDebouncedActor(next);
  };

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
        <div className="flex items-center gap-2 min-w-0">
          <Clock className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <h2
            id="card-time-adjustments-heading"
            className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider"
          >
            Manual Time Adjustments
          </h2>
          {!loading && !loadError && (
            <span className="text-xs px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF] font-semibold">
              {totalCount}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleExportCsv}
            disabled={loading || Boolean(loadError) || receipts.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Export CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setReloadTick((n) => n + 1)}
            disabled={loading}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Manual Time Adjustments"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      {/* Filter Controls: Kind Pills + Staff Search */}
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
              onChange={(e) => setActorInput(e.target.value)}
              placeholder="Filter By Staff Name..."
              aria-label="Filter By Staff Name"
              className="w-full min-h-[44px] pl-9 pr-3 py-2 text-xs text-[#F2F7FF]"
            />
          </div>
          {actorInput && (
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setActorInput('');
                setDebouncedActor('');
              }}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Clear Staff Filter"
            >
              <X className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </div>

      {/* Body States */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#BDD0E2]">
          <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          <span>Loading Manual Time Adjustments...</span>
        </div>
      ) : loadError ? (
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
          {/* 4 Summary Metric Tiles */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <CommanderMetricCard
              label="Manual Added"
              value={manualAddMinutes > 0 ? `+${manualAddMinutes}m` : '0m'}
              color="#F2F7FF"
              className="p-3.5 text-xl"
              footer={
                <p className="text-xs text-[#93A9C0] mt-0.5">
                  {manualAddCount} {manualAddCount === 1 ? 'Addition' : 'Additions'}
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
                  {totalCount} {totalCount === 1 ? 'Total Entry' : 'Total Entries'}
                </p>
              }
            />
          </div>

          {/* Staff Breakdown */}
          {byStaff.length > 0 && (
            <div className="bg-[#040D18] rounded-xl border border-[#445E77]/60 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  Staff Breakdown
                </h3>
                <span className="text-xs text-[#93A9C0]">
                  {byStaff.length} {byStaff.length === 1 ? 'Staff Member' : 'Staff Members'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {byStaff.map((s) => {
                  const isActive = actorInput.trim().toLowerCase() === String(s.actor_name || '').toLowerCase();
                  return (
                    <SatinChip
                      key={s.actor_name}
                      selected={isActive}
                      onClick={() => handleStaffChipClick(s.actor_name)}
                      className="min-h-[44px] px-3 py-1.5 text-xs font-semibold flex items-center gap-2"
                    >
                      <span className="text-[#F2F7FF]">{s.actor_name}</span>
                      <span className="text-[#BDD0E2]">({s.count})</span>
                      <span className={s.net_minutes < 0 ? 'text-[#EF4444] font-bold' : 'text-[#F2F7FF] font-bold'}>
                        {formatSignedMinutes(s.net_minutes)}
                      </span>
                    </SatinChip>
                  );
                })}
              </div>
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
                    </tr>
                  </thead>
                  <tbody>
                    {byStaff.map((s) => (
                      <tr key={s.actor_name} className="border-b border-[#445E77]/30 last:border-0">
                        <td className="py-1.5 pr-3 font-semibold text-[#F2F7FF]">{s.actor_name}</td>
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Scrollable Adjustments Ledger */}
          {receipts.length === 0 ? (
            <div className="bg-[#040D18] rounded-xl border border-[#445E77]/60 py-8 px-4 text-center">
              <p className="text-sm font-semibold text-[#F2F7FF]">No Card Time Adjustments Found</p>
              <p className="text-xs text-[#93A9C0] mt-1">
                No Matching Card Time Receipts Were Recorded For This Business Day And Filter.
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
                      <th className="py-2.5 px-3 font-semibold">Reason</th>
                      <th className="py-2.5 px-3 font-semibold whitespace-nowrap">Staff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => {
                      const delta = asNumber(r.delta_minutes, asNumber(r.after_minutes) - asNumber(r.before_minutes));
                      const isPositive = delta > 0;
                      const isNegative = delta < 0;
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
                                  href={`/commander/members/${r.member_id}`}
                                  className="font-semibold text-[#F2F7FF] underline decoration-[#445E77] hover:decoration-[#F2F7FF]"
                                >
                                  {r.member_name || 'Unknown Member'}
                                </Link>
                              ) : (
                                <span className="font-semibold text-[#F2F7FF]">
                                  {r.member_name || 'Unknown Member'}
                                </span>
                              )}
                              {r.is_reversed && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] font-semibold">
                                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                  Reversed
                                </span>
                              )}
                              {r.kind === 'reversal' && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#132A42] border border-[#5A7590] text-[#BDD0E2] font-semibold">
                                  Reversal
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
              {reportData?.truncated && (
                <p className="px-3 py-2 text-xs text-[#93A9C0] border-t border-[#445E77]/60 bg-[#0A1829]">
                  Showing Latest {receipts.length} Of {reportData.total_matching} Matching Adjustments.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </SatinPanel>
  );
}
