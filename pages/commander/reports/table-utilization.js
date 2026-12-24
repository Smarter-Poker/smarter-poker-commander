/**
 * Table Utilization Report
 * /commander/reports/table-utilization
 * Merged table-open hours (no 9x seat-hour inflation), seat hours, seat occupancy %,
 * revenue per table-hour, full 24h & 7x24 venue-timezone heatmap, mode filter, CSV & Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Loader2, RefreshCw, Download, Printer, LayoutGrid,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import useGroupSummary from '../../../src/hooks/useGroupSummary';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import { GroupScopeToggle } from '../../../src/components/commander/reports/GroupScopeToggle';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const GroupComparisonPanel = dynamic(
  () => import('../../../src/components/commander/reports/GroupComparisonPanel'),
  { ssr: false }
);

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 Days' },
  { value: 'month', label: '30 Days' },
  { value: 'quarter', label: '90 Days' },
  { value: 'custom', label: 'Custom' },
];

const MODES = [
  { value: 'all', label: 'All Tables' },
  { value: 'cash', label: 'Cash' },
  { value: 'tournament', label: 'Tournament' },
];

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtHour(h) {
  if (h === null || h === undefined || !Number.isFinite(Number(h))) return '--';
  const n = Number(h);
  return n === 0 ? '12a' : n < 12 ? `${n}a` : n === 12 ? '12p' : `${n - 12}p`;
}

function fmtMoney(v) {
  return '$' + asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function TableUtilization() {
  useEffect(() => { busEmit.sessionStart('commander-reports-table-utilization'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [range, setRange] = useState('week');
  const [mode, setMode] = useState('all');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  useEffect(() => {
    if (!router.isReady) return;
    const qRange = String(router.query.range || '');
    if (RANGES.some((r) => r.value === qRange)) setRange(qRange);
    if (isDateKey(String(router.query.start || ''))) setCustomStart(String(router.query.start));
    if (isDateKey(String(router.query.end || ''))) setCustomEnd(String(router.query.end));
  }, [router.isReady, router.query.range, router.query.start, router.query.end]);

  useEffect(() => {
    if (today) {
      setCustomEnd((prev) => prev || today);
      setCustomStart((prev) => prev || addDaysToKey(today, -6));
    }
  }, [today]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    setStaffChecked(true);
  }, []);

  const fetchData = useCallback(async (signal) => {
    if (!staffChecked) return;
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }
    if (range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) {
      // Stale figures under a new range label are worse than a plain message.
      setData(null);
      setLoading(false);
      setLoadError('Enter A Valid Start And End Date');
      return;
    }

    setLoading(true);
    try {
      const params = new URLSearchParams({ venue_id: String(venueId), range, mode });
      if (range === 'custom') {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await commanderFetch(`/api/commander/reports/table-utilization?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setData(null);
        setLoadError(apiError(res, json, 'Table Utilization'));
        return;
      }
      setData(apiData(json));
      setDataAsOf(new Date().toISOString());
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Table Utilization');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, venueId, range, mode, customStart, customEnd]);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => controller.abort();
  }, [fetchData]);

  useCommanderSync(venueId || '', () => fetchData(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  const invalidCustomRange = range === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd);
  const groupState = useGroupSummary({
    enabled: Boolean(venueId),
    range,
    customStart,
    customEnd,
    rangeError: invalidCustomRange ? 'Invalid Range' : '',
  });

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (RANGES.some((r) => r.value === f.range)) setRange(f.range);
    if (MODES.some((m) => m.value === f.mode)) setMode(f.mode);
    if (isDateKey(String(f.customStart || ''))) setCustomStart(String(f.customStart));
    if (isDateKey(String(f.customEnd || ''))) setCustomEnd(String(f.customEnd));
    if (f.scope === 'group' && groupState.authorizedVenueCount > 1) {
      groupState.setScope('group');
    } else if (f.scope === 'venue') {
      groupState.setScope('venue');
    }
  };

  const summary = asObject(data?.summary);
  const hourlyHeatmap = asArray(data?.hourly_heatmap);
  const weeklyHeatmap = asArray(data?.weekly_heatmap);
  const sortedTables = useMemo(
    () => [...asArray(data?.tables)].sort((a, b) => asNumber(b.total_hours) - asNumber(a.total_hours)),
    [data]
  );

  const maxHourHeat = hourlyHeatmap.reduce((m, v) => Math.max(m, asNumber(v)), 1);
  const maxWeeklyCell = weeklyHeatmap.reduce(
    (m, row) => Math.max(m, ...asArray(row).map((v) => asNumber(v))),
    1
  );

  const rangeLabel = range === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === range)?.label || '7 Days');

  const openKpiDrillDown = (kpi) => {
    setDrillDown({
      title: `${kpi.label} By Table`,
      subtitle: `Period: ${rangeLabel} · Mode: ${MODES.find((m) => m.value === mode)?.label || 'All Tables'}`,
      value: kpi.value,
      columns: ['Table', 'Table Hrs', 'Seat Hrs', 'Occupancy', 'Uptime', 'Rev / Hr'],
      rows: sortedTables.map((t) => [
        t.table_name || `Table ${t.table_number}`,
        `${asNumber(t.total_hours)}h`,
        `${asNumber(t.seat_hours)}h`,
        `${asNumber(t.seat_occupancy_percent)}%`,
        `${asNumber(t.uptime_percent)}%`,
        fmtMoney(t.revenue_per_table_hour),
      ]),
    });
  };

  const handleExportCsv = () => {
    downloadCsv({
      filename: `table-utilization-${range}-${today || 'export'}.csv`,
      sections: [
        {
          title: `Table Utilization Summary (${rangeLabel})`,
          headers: ['Metric', 'Value'],
          rows: [
            ['Table-Open Hours (Merged)', asNumber(summary.total_table_hours)],
            ['Total Seat Hours', asNumber(summary.total_seat_hours)],
            ['Average Uptime %', `${asNumber(summary.avg_uptime_percent)}%`],
            ['Average Seat Occupancy %', `${asNumber(summary.avg_seat_occupancy_percent)}%`],
            ['Active Tables', `${asNumber(summary.active_tables)}/${asNumber(summary.total_tables)}`],
            ['Total Sessions', asNumber(summary.total_sessions)],
            ['Revenue Per Table-Hour', fmtMoney(summary.revenue_per_table_hour)],
          ],
        },
        {
          title: 'Per-Table Utilization',
          headers: ['Table', 'Mode', 'Max Seats', 'Table Hours', 'Seat Hours', 'Hours/Day', 'Avg Players', 'Seat Occupancy %', 'Uptime %', 'Peak Hour', 'Sessions', 'Revenue/Hr'],
          rows: sortedTables.map((t) => [
            t.table_name || `Table ${t.table_number}`,
            t.current_mode,
            t.max_seats,
            t.total_hours,
            t.seat_hours,
            t.hours_per_day,
            t.avg_players,
            `${asNumber(t.seat_occupancy_percent)}%`,
            `${asNumber(t.uptime_percent)}%`,
            fmtHour(t.peak_hour),
            t.session_count,
            fmtMoney(t.revenue_per_table_hour),
          ]),
        },
      ],
    });
  };

  const handlePrint = () => {
    openPrintReport({
      title: 'Table Utilization Report',
      subtitle: `Period: ${rangeLabel} - Mode: ${MODES.find((m) => m.value === mode)?.label || 'All Tables'}`,
      venueName,
      orientation: 'landscape',
      summaryPairs: [
        { label: 'Table-Open Hours', value: `${asNumber(summary.total_table_hours)}h` },
        { label: 'Seat Hours', value: `${asNumber(summary.total_seat_hours)}h` },
        { label: 'Seat Occupancy', value: `${asNumber(summary.avg_seat_occupancy_percent)}%` },
        { label: 'Revenue / Table-Hr', value: fmtMoney(summary.revenue_per_table_hour) },
      ],
      sections: [
        {
          title: 'Per-Table Breakdown',
          headers: ['Table', 'Mode', 'Table Hrs', 'Seat Hrs', 'Avg Players', 'Occupancy', 'Uptime', 'Peak', 'Sessions'],
          rows: sortedTables.map((t) => [
            t.table_name || `Table ${t.table_number}`,
            t.current_mode,
            `${t.total_hours}h`,
            `${t.seat_hours}h`,
            `${t.avg_players}/${t.max_seats}`,
            `${asNumber(t.seat_occupancy_percent)}%`,
            `${asNumber(t.uptime_percent)}%`,
            fmtHour(t.peak_hour),
            String(t.session_count),
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Table Utilization" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Table Utilization"
        description="Club Commander Table Utilization And 7x24 Venue Heatmap."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Table Utilization"
          summary="True Merged Table-Open Hours, Seat Hours, Seat Occupancy Percentage, Average Seated Players, Revenue Per Table-Hour, And A Full 7x24 Venue-Timezone Heatmap. Filter By Date Range Or Table Mode."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {data && (
              <>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleExportCsv}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> CSV
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handlePrint}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" aria-hidden="true" /> Print
                </SatinButton>
              </>
            )}
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchData()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Table Utilization"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Range & Mode Controls */}
        <CobaltSection title="Reporting Period & Table Mode" className="mx-4 my-3" data-report-filters="">
          <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2 overflow-x-auto pb-1">
              {RANGES.map((r) => (
                <SatinChip
                  key={r.value}
                  selected={range === r.value}
                  onClick={() => setRange(r.value)}
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
                >
                  {r.label}
                </SatinChip>
              ))}
            </div>
            <div className="flex gap-1.5">
              {MODES.map((m) => (
                <SatinChip
                  key={m.value}
                  selected={mode === m.value}
                  onClick={() => setMode(m.value)}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold"
                >
                  {m.label}
                </SatinChip>
              ))}
            </div>
          </div>

          {range === 'custom' && (
            <div className="flex flex-wrap items-center gap-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>Start Date</span>
                <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
              </label>
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>End Date</span>
                <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
              </label>
            </div>
          )}

          <GroupScopeToggle
            scope={groupState.scope}
            onChangeScope={groupState.setScope}
            authorizedVenueCount={groupState.authorizedVenueCount}
          />

          <ReportFreshnessBar
            asOf={groupState.scope === 'group' ? (groupState.groupData?.generated_at || dataAsOf) : dataAsOf}
            timeZone={data?.range?.timezone || groupState.primaryTimeZone || venueTimeZone || ''}
            rolloverHour={groupState.rolloverHour}
            onRefresh={() => (groupState.scope === 'group' ? groupState.refreshGroup() : fetchData())}
            refreshing={groupState.scope === 'group' ? groupState.groupLoading : loading}
          />

          <ReportPresetsBar
            venueId={venueId}
            reportKey="table_utilization"
            currentFilters={{ range, mode, customStart, customEnd, scope: groupState.scope }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range, start: customStart, end: customEnd, disabled: invalidCustomRange }}
          />
        </div>
        </CobaltSection>

        {groupState.scope === 'group' ? (
          <div className="px-4 pb-8">
            <GroupComparisonPanel
              groupData={groupState.groupData}
              loading={groupState.groupLoading}
              error={groupState.groupError}
              focus="utilization"
              onDownloadJournalCsv={groupState.downloadGroupJournalCsv}
              downloadingCsv={groupState.downloadingCsv}
            />
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>
        ) : loadError ? (
          <LoadError message={loadError} onRetry={() => fetchData()} />
        ) : (
          <div className="px-4 pb-8 space-y-4">
            {/* Summary KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
              {[
                { label: 'Table-Open Hours', value: `${asNumber(summary.total_table_hours)}h` },
                { label: 'Seat Hours', value: `${asNumber(summary.total_seat_hours)}h` },
                { label: 'Seat Occupancy', value: `${asNumber(summary.avg_seat_occupancy_percent)}%` },
                { label: 'Avg Uptime', value: `${asNumber(summary.avg_uptime_percent)}%` },
                { label: 'Active Tables', value: `${asNumber(summary.active_tables)}/${asNumber(summary.total_tables)}` },
                { label: 'Revenue / Table-Hr', value: fmtMoney(summary.revenue_per_table_hour) },
              ].map((c) => (
                <CommanderMetricCard
                  key={c.label}
                  className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                  label={c.label}
                  value={c.value}
                  labelFirst
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${c.label} Breakdown`}
                  onClick={() => openKpiDrillDown(c)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openKpiDrillDown(c);
                    }
                  }}
                />
              ))}
            </div>

            {summary.sessions_truncated === true && (
              <p role="status" className="cmd-panel px-4 py-3 text-xs text-[#BDD0E2]">
                This Range Holds More Than 50,000 Sessions, Games Or Time Purchases. Figures Cover The First 50,000. Choose A Shorter Range For Exact Totals.
              </p>
            )}

            {/* 7x24 Venue-Timezone Heatmap */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-white">7x24 Traffic Heatmap (Venue Timezone)</h2>
                <span className="text-xs text-[#93A9C0]">
                  {data?.range?.timezone || 'Venue Time'} - Full 24 Hours (12 AM - 11 PM)
                </span>
              </div>
              {weeklyHeatmap.length === 7 && weeklyHeatmap.some((row) => asArray(row).some((v) => v > 0)) ? (
                <div className="overflow-x-auto">
                  <div className="min-w-[740px] space-y-1">
                    <div className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 text-center">
                      <span className="text-xs text-[#93A9C0]" />
                      {Array.from({ length: 24 }, (_, h) => (
                        <span key={h} className="text-xs text-[#93A9C0]">
                          {h % 3 === 0 ? fmtHour(h) : ''}
                        </span>
                      ))}
                    </div>
                    {weeklyHeatmap.map((row, dow) => (
                      <div key={DAY_LABELS[dow]} className="grid grid-cols-[44px_repeat(24,minmax(0,1fr))] gap-1 items-center">
                        <span className="text-xs font-semibold text-[#BDD0E2]">{DAY_LABELS[dow]}</span>
                        {asArray(row).map((count, hour) => {
                          const v = asNumber(count);
                          const intensity = v / maxWeeklyCell;
                          const bg = v === 0
                            ? '#132A42'
                            : `rgba(16, 84, 174, ${Math.min(1, 0.22 + intensity * 0.78)})`;
                          return (
                            <div
                              key={hour}
                              title={`${DAY_LABELS[dow]} ${fmtHour(hour)}: ${v} Sessions`}
                              className="h-7 rounded flex items-center justify-center text-xs font-semibold text-white"
                              style={{ background: bg }}
                            >
                              {v > 0 ? v : ''}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#93A9C0] text-center py-6">
                  {asNumber(summary.total_table_hours) > 0
                    ? 'Tables Were Open, But No Timed Seat Sessions Started In This Date Window. Seat Hours And This Heatmap Count Timed Seats Only.'
                    : 'No Sessions Recorded In This Date Window'}
                </p>
              )}
            </div>

            {/* Full 24-Hour Aggregate Strip */}
            {hourlyHeatmap.some((v) => v > 0) && (
              <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
                <h2 className="text-sm font-bold text-white mb-3">24-Hour Session Starts (All Days Combined)</h2>
                <div className="overflow-x-auto">
                  <div className="min-w-[680px] grid gap-1" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
                    {hourlyHeatmap.map((count, hour) => {
                      const v = asNumber(count);
                      const intensity = v / maxHourHeat;
                      const bg = v === 0 ? '#132A42' : `rgba(16, 84, 174, ${Math.min(1, 0.2 + intensity * 0.8)})`;
                      return (
                        <div key={hour} className="flex flex-col items-center gap-1">
                          <div
                            className="w-full h-10 rounded flex items-center justify-center text-xs font-bold text-white"
                            style={{ background: bg }}
                            title={`${fmtHour(hour)}: ${v} Sessions`}
                          >
                            {v || ''}
                          </div>
                          <span className="text-xs text-[#93A9C0]">{hour % 2 === 0 ? fmtHour(hour) : ''}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Per-Table Breakdown */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4">
              <h2 className="text-sm font-bold text-white mb-3">Per-Table Utilization ({sortedTables.length})</h2>
              <div className="space-y-3">
                {sortedTables.map((t) => {
                  const uptimeColor = t.uptime_percent >= 60 ? '#1054AE' : t.uptime_percent >= 30 ? '#1054AE' : '#EF4444';
                  return (
                    <div key={t.table_number} className="bg-[#132A42]/40 rounded-xl p-3.5 border border-[#445E77]/60">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2.5">
                          <div className="w-10 h-10 rounded-full bg-[#0C55C0]/20 flex items-center justify-center">
                            <span className="text-sm font-bold text-[#F2F7FF]">T{t.table_number}</span>
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-white">{t.table_name || `Table ${t.table_number}`}</p>
                            <p className="text-xs text-[#BDD0E2] capitalize">{t.max_seats} Seats - {t.current_mode}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-lg font-bold" style={{ color: uptimeColor }}>{t.uptime_percent}%</p>
                          <p className="text-xs text-[#BDD0E2]">Table Uptime</p>
                        </div>
                      </div>
                      <div className="h-2 bg-[#040D18] rounded-full overflow-hidden mb-3">
                        <div className="h-full rounded-full" style={{ width: `${t.uptime_percent}%`, background: uptimeColor }} />
                      </div>
                      <div className="grid grid-cols-3 md:grid-cols-6 gap-2 text-center">
                        <div><p className="text-sm font-bold text-white">{t.total_hours}h</p><p className="text-xs text-[#93A9C0]">Table Hrs</p></div>
                        <div><p className="text-sm font-bold text-[#F2F7FF]">{t.seat_hours}h</p><p className="text-xs text-[#93A9C0]">Seat Hrs</p></div>
                        <div><p className="text-sm font-bold text-[#F2F7FF]">{t.seat_occupancy_percent}%</p><p className="text-xs text-[#93A9C0]">Occupancy</p></div>
                        <div><p className="text-sm font-bold text-white">{t.avg_players}</p><p className="text-xs text-[#93A9C0]">Avg Players</p></div>
                        <div><p className="text-sm font-bold text-white">{t.session_count}</p><p className="text-xs text-[#93A9C0]">Sessions</p></div>
                        <div><p className="text-sm font-bold text-[#F2F7FF]">{fmtHour(t.peak_hour)}</p><p className="text-xs text-[#93A9C0]">Peak Hour</p></div>
                      </div>
                    </div>
                  );
                })}
                {sortedTables.length === 0 && (
                  <ReportEmptyState
                    id="table-utilization-empty"
                    icon={LayoutGrid}
                    headingAs="h3"
                    compact
                    title="No Table Data For This Period"
                    description="Once Tables Are Configured And Cash Or Tournament Games Run, Uptime, Seat Occupancy, And Hourly Heatmaps Will Populate Here."
                    steps={[
                      'Add Your Poker Tables And Seat Counts In Table Management.',
                      'Open A Cash Game Or Tournament Table From The Floor Map.',
                      'Seat Players To Track Merged Table-Open Hours And Revenue Per Table-Hour.',
                    ]}
                    actionLabel="Manage Tables"
                    actionHref="/commander/tables"
                    secondaryActionLabel="Open Floor Map"
                    secondaryActionHref="/commander/floor"
                  />
                )}
              </div>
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
