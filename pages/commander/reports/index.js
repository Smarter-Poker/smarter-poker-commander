/**
 * Reports Hub
 * /commander/reports
 * Unified intelligence hub linking all 15 reporting & analytics screens with
 * real house revenue, custom range, and a Shift Packet export with period comparisons.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import {
  BarChart3, Users, Trophy, Clock, DollarSign, FileText, Activity,
  ChevronRight, TrendingUp, RefreshCw, Download, Printer, ShieldAlert,
  Radio, Database, LayoutGrid, Loader2, ClipboardList, History
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import SEOHead from '../../../src/components/seo/SEOHead';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import useGroupSummary from '../../../src/hooks/useGroupSummary';
import { comparisonRows, headlineFigures } from '../../../src/lib/commander/periodComparison';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import { GroupScopeToggle } from '../../../src/components/commander/reports/GroupScopeToggle';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);
const GroupComparisonPanel = dynamic(
  () => import('../../../src/components/commander/reports/GroupComparisonPanel'),
  { ssr: false }
);
const MembershipRewardsPanel = dynamic(
  () => import('../../../src/components/commander/reports/MembershipRewardsPanel'),
  { ssr: false }
);
const AnomalyRadarPanel = dynamic(
  () => import('../../../src/components/commander/reports/AnomalyRadarPanel'),
  { ssr: false }
);

const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 Days' },
  { value: 'month', label: '30 Days' },
  { value: 'quarter', label: '90 Days' },
  { value: 'custom', label: 'Custom' },
];

const CORE_REPORTS = [
  {
    id: 'daily-summary',
    href: '/commander/reports/daily-summary',
    icon: BarChart3,
    title: 'Daily Summary (Z-Report)',
    description: 'Cashier Drop, Cash-Outs, Floor Ops, Comps, And Voids',
    color: '#F2F7FF',
    supportsRange: false,
  },
  {
    id: 'card-time-adjustments',
    href: '/commander/reports/daily-summary?section=card-time',
    icon: History,
    title: 'Manual Time Adjustments',
    description: 'Manual Card Time Additions, Deductions, Reversals, And Staff Breakdown',
    color: '#F2F7FF',
    supportsRange: true,
  },
  {
    id: 'revenue',
    href: '/commander/reports/revenue',
    icon: DollarSign,
    title: 'Revenue Report',
    description: 'Time Sales, Memberships, Tournament Fees, Payment Split, Comps',
    color: '#F2F7FF',
    supportsRange: true,
  },
  {
    id: 'table-utilization',
    href: '/commander/reports/table-utilization',
    icon: LayoutGrid,
    title: 'Table Utilization',
    description: 'Merged Table Hours, Seat Occupancy, 7x24 Venue Heatmap',
    color: '#F2F7FF',
    supportsRange: true,
  },
  {
    id: 'waitlist-metrics',
    href: '/commander/reports/waitlist-metrics',
    icon: Clock,
    title: 'Waitlist Metrics',
    description: 'Wait Times, Conversion, Abandonment, Pass Rate, Signup Channels',
    color: '#F2F7FF',
    supportsRange: true,
  },
  {
    id: 'player-activity',
    href: '/commander/reports/player-activity',
    icon: Users,
    title: 'Player Activity',
    description: 'Active Cohorts, Visit Frequency, Session Length, Member Roster',
    color: '#F2F7FF',
    supportsRange: false,
  },
  {
    id: 'tournament-results',
    href: '/commander/reports/tournament-results',
    icon: Trophy,
    title: 'Tournament Results',
    description: 'Completed Events, Prize Pools, Payouts, Hendon Mob Export',
    color: '#F2F7FF',
    supportsRange: false,
  },
  {
    id: 'staff-activity',
    href: '/commander/reports/staff-activity',
    icon: Activity,
    title: 'Staff Activity & Audit Log',
    description: 'Incidents, Venue Audit Trail, Shifts & Cashier Accountability',
    color: '#F2F7FF',
    supportsRange: false,
  },
  {
    // A tab of Staff Activity (2026-12-11): it opens on the Floor Shift Report.
    id: 'floor-shift',
    href: '/commander/reports/staff-activity?tab=floor',
    icon: ClipboardList,
    title: 'End-Of-Shift Floor Report',
    description: 'Floor Call Claim Times, Dealer Pushes On Time, Must-Move Fills, Occupancy By Hour',
    color: '#F2F7FF',
    supportsRange: false,
  },
  {
    id: 'tax-compliance',
    href: '/commander/reports/tax-compliance',
    icon: FileText,
    title: 'Tax Compliance / W-2G',
    description: 'Reportable Wins, W-2G Filing, Payer EIN, YTD 1096 Summary',
    color: '#EF4444',
    supportsRange: false,
  },
  {
    id: 'analytics-daily',
    href: '/commander/reports/analytics-daily',
    icon: TrendingUp,
    title: 'Analytics Daily',
    description: 'Daily Rollup Trends, Day-Of-Week Averages, On-Demand Refresh',
    color: '#F2F7FF',
    supportsRange: false,
  },
];

const INTELLIGENCE_REPORTS = [
  {
    id: 'analytics',
    href: '/commander/analytics',
    icon: BarChart3,
    title: 'Analytics Dashboard',
    description: 'Executive Trends, Peak Hours, Top Players, And Room Growth',
    color: '#F2F7FF',
  },
  {
    id: 'activity',
    href: '/commander/activity',
    icon: Radio,
    title: 'Live Activity Feed',
    description: 'Real-Time Room Events, Waitlist Joins, And Table Updates',
    color: '#F2F7FF',
  },
  {
    id: 'churn-prediction',
    href: '/commander/churn-prediction',
    icon: ShieldAlert,
    title: 'Churn Prediction',
    description: 'At-Risk Regulars, Retention Risk Scores, And Win-Back Outreach',
    color: '#EF4444',
  },
  {
    id: 'exports',
    href: '/commander/exports',
    icon: Database,
    title: 'Bulk Data Exports',
    description: 'Download Venue Tables, Members, Ledger, And Tournament Data',
    color: '#F2F7FF',
  },
];

const TOTAL_REPORTS = CORE_REPORTS.length + INTELLIGENCE_REPORTS.length;

function fmtMoney(v) {
  return '$' + asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function ReportsHubPage() {
  useEffect(() => { busEmit.sessionStart('commander-reports-index'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [dateRange, setDateRange] = useState('today');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);
  const anomalySectionRef = useRef(null);

  const rawPanelQuery = Array.isArray(router.query?.panel) ? router.query.panel[0] : router.query?.panel;
  const rawAlertQuery = Array.isArray(router.query?.alert) ? router.query.alert[0] : router.query?.alert;
  const anomalyPanelRequested = String(rawPanelQuery || '').trim().toLowerCase() === 'anomaly-radar';
  const highlightedAlert = String(rawAlertQuery || '').trim();
  const anomalyRange = ['today', 'week', 'month'].includes(dateRange) ? dateRange : 'month';

  useEffect(() => {
    if (!router.isReady || !anomalyPanelRequested) return;
    if (anomalySectionRef.current && typeof anomalySectionRef.current.scrollIntoView === 'function') {
      anomalySectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [router.isReady, anomalyPanelRequested, highlightedAlert]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (today) {
      setCustomEnd((prev) => prev || today);
      setCustomStart((prev) => prev || addDaysToKey(today, -6));
    }
  }, [today]);

  // A custom range is only sent once both dates are real and in order. The
  // early return used to leave `loading` true after an aborted request, so
  // clearing a date mid-load left the spinner up for good.
  const rangeError = dateRange !== 'custom'
    ? ''
    : (!isDateKey(customStart) || !isDateKey(customEnd))
      ? 'Choose A Start Date And An End Date'
      : customStart > customEnd
        ? 'Start Date Must Be On Or Before End Date'
        : '';

  const fetchSummary = useCallback(async (signal) => {
    if (rangeError) {
      setSummary(null);
      setLoadError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams({ range: dateRange });
      if (dateRange === 'custom') {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await commanderFetch(`/api/commander/reports/summary?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setSummary(null);
        setLoadError(apiError(res, json, 'Reports Summary'));
        return;
      }
      setSummary(apiData(json));
      setDataAsOf(new Date().toISOString());
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setSummary(null);
      setLoadError('Could Not Load Reports Summary');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [dateRange, customStart, customEnd, rangeError]);

  useEffect(() => {
    const controller = new AbortController();
    fetchSummary(controller.signal);
    return () => controller.abort();
  }, [fetchSummary]);

  const groupState = useGroupSummary({
    enabled: Boolean(venueId),
    range: dateRange,
    customStart,
    customEnd,
    rangeError,
  });

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (RANGES.some((r) => r.value === f.range)) setDateRange(f.range);
    if (isDateKey(String(f.customStart || ''))) setCustomStart(String(f.customStart));
    if (isDateKey(String(f.customEnd || ''))) setCustomEnd(String(f.customEnd));
    if (f.scope === 'group' && groupState.authorizedVenueCount > 1) {
      groupState.setScope('group');
    } else if (f.scope === 'venue') {
      groupState.setScope('venue');
    }
  };

  const openKpiDrillDown = (kind) => {
    if (!summary) return;
    const prevBk = asObject(prev.revenue_breakdown);
    if (kind === 'players') {
      setDrillDown({
        title: 'Total Players Breakdown',
        subtitle: `Period: ${rangeLabel} · Compared With ${prevLabel}`,
        value: asNumber(summary.total_players).toLocaleString(),
        columns: ['Segment', 'Current Period', 'Previous Period'],
        rows: [
          ['Total Unique Players', asNumber(summary.total_players).toLocaleString(), asNumber(prev.total_players).toLocaleString()],
          ['Cash Game Players', asNumber(summary.cash_players).toLocaleString(), asNumber(prev.cash_players).toLocaleString()],
          ['Tournament Entries', asNumber(summary.tournament_entries).toLocaleString(), asNumber(prev.tournament_entries).toLocaleString()],
        ],
      });
    } else if (kind === 'hours') {
      setDrillDown({
        title: 'Table-Open & Seat Hours',
        subtitle: `Period: ${rangeLabel} · Compared With ${prevLabel}`,
        value: `${asNumber(summary.table_hours).toLocaleString()}h`,
        columns: ['Metric', 'Current Period', 'Previous Period'],
        rows: [
          ['Merged Table-Open Hours', `${asNumber(summary.table_hours).toLocaleString()}h`, `${asNumber(prev.table_hours).toLocaleString()}h`],
          ['Total Seat Hours', `${asNumber(summary.seat_hours).toLocaleString()}h`, `${asNumber(prev.seat_hours).toLocaleString()}h`],
          ['Avg Seated Players / Open Hr', asNumber(summary.table_hours) > 0 ? (asNumber(summary.seat_hours) / asNumber(summary.table_hours)).toFixed(1) : '0.0', asNumber(prev.table_hours) > 0 ? (asNumber(prev.seat_hours) / asNumber(prev.table_hours)).toFixed(1) : '0.0'],
        ],
      });
    } else if (kind === 'tournaments') {
      setDrillDown({
        title: 'Tournaments Summary Breakdown',
        subtitle: `Period: ${rangeLabel} · Compared With ${prevLabel}`,
        value: asNumber(summary.tournaments_run).toLocaleString(),
        columns: ['Metric', 'Current Period', 'Previous Period'],
        rows: [
          ['Tournaments Run', asNumber(summary.tournaments_run).toLocaleString(), asNumber(prev.tournaments_run).toLocaleString()],
          ['Total Entries', asNumber(summary.tournament_entries).toLocaleString(), asNumber(prev.tournament_entries).toLocaleString()],
          ['Tournament House Fees', fmtMoney(breakdown.tournament_fees), fmtMoney(prevBk.tournament_fees)],
          ['Prize Pools (Player Funds)', fmtMoney(breakdown.tournament_prize_pools), fmtMoney(prevBk.tournament_prize_pools)],
        ],
      });
    } else if (kind === 'revenue') {
      setDrillDown({
        title: 'House Revenue Breakdown',
        subtitle: `Period: ${rangeLabel} · Compared With ${prevLabel}`,
        value: fmtMoney(summary.revenue),
        columns: ['Revenue Stream', 'Current Period', 'Previous Period'],
        rows: [
          ['Time Billing Sales', fmtMoney(breakdown.time_revenue), fmtMoney(prevBk.time_revenue)],
          ['Membership Sales', fmtMoney(breakdown.membership_revenue), fmtMoney(prevBk.membership_revenue)],
          ['Tournament House Fees', fmtMoney(breakdown.tournament_fees), fmtMoney(prevBk.tournament_fees)],
          ['Total House Revenue', fmtMoney(summary.revenue), fmtMoney(prev.revenue)],
        ],
        footnote: 'House Revenue Excludes Pass-Through Player Chip Buy-Ins And Tournament Prize Pools.',
      });
    }
  };

  const breakdown = asObject(summary?.revenue_breakdown);
  const prev = asObject(summary?.prev_period);
  const prevRange = asObject(prev.date_range);
  const rangeLabel = dateRange === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === dateRange)?.label || 'Today');
  // The previous equal period: the same number of business days just before
  // (the route computes it; src/lib/commander/periodComparison.js).
  const prevLabel = isDateKey(prevRange.start_key) && isDateKey(prevRange.end_key)
    ? (prevRange.start_key === prevRange.end_key ? prevRange.start_key : `${prevRange.start_key} To ${prevRange.end_key}`)
    : 'Previous Period';

  // The packet is only offered for the period on screen: while a new period
  // loads, `summary` still holds the previous one under the new label.
  const canExport = Boolean(summary) && !loading && !loadError && !rangeError;

  // Every headline figure against the previous equal period, with the change.
  // Comparisons live in the packet only; the hub boxes stay plain (owner, 2026-12-11).
  const comparison = () => comparisonRows(headlineFigures(summary, prev));

  const handleExportPacketCsv = async () => {
    if (!canExport) return;
    const { downloadCsv } = await import('../../../src/lib/commander/reportExport');
    downloadCsv({
      filename: `shift-summary-${dateRange}-${today || 'report'}.csv`,
      sections: [
        {
          title: `Reports Hub Summary (${rangeLabel} Compared With ${prevLabel})`,
          headers: ['Metric', 'Current Period', 'Previous Period', 'Change'],
          rows: comparison(),
        },
      ],
    });
  };

  const handlePrintPacket = async () => {
    if (!canExport) return;
    const { openPrintReport } = await import('../../../src/lib/commander/reportExport');
    openPrintReport({
      title: 'Executive Shift Summary Packet',
      subtitle: `Period: ${rangeLabel}. Compared With: ${prevLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Total Players', value: String(asNumber(summary.total_players)) },
        { label: 'Table-Open Hours', value: `${asNumber(summary.table_hours)}h` },
        { label: 'Tournaments Run', value: String(asNumber(summary.tournaments_run)) },
        { label: 'House Revenue', value: fmtMoney(summary.revenue) },
      ],
      sections: [
        {
          title: 'Compared With The Previous Equal Period',
          headers: ['Metric', 'Current', 'Previous', 'Change'],
          rows: comparison(),
        },
      ],
    });
  };

  const navigateToReport = (report) => {
    if (report.supportsRange) {
      const qs = new URLSearchParams({ range: dateRange });
      if (dateRange === 'custom' && isDateKey(customStart) && isDateKey(customEnd)) {
        qs.set('start', customStart);
        qs.set('end', customEnd);
      }
      const sep = report.href.includes('?') ? '&' : '?';
      router.push(`${report.href}${sep}${qs.toString()}`);
      return;
    }
    router.push(report.href);
  };

  return (
    <CommanderLayout title="Reports" backHref="/commander/dashboard">
      <SEOHead
        title="Commander - Reports"
        description="Club Commander Poker Room Reporting And Analytics Hub."
        noindex={true}
      />
      <main className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Reports Hub"
          summary={`All ${TOTAL_REPORTS} Club Commander Reports, Live Intelligence Feeds, And Data Exports In One Place. Pick A Period To Compare Performance Against The Previous Window Or Export A Shift Summary Packet.`}
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {summary && (
              <>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleExportPacketCsv}
                  disabled={!canExport}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> Shift Packet CSV
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handlePrintPacket}
                  disabled={!canExport}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> Print
                </SatinButton>
              </>
            )}
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchSummary()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Summary"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Date Range Filter */}
        <div className="px-4 py-3 space-y-2">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <SatinChip
                key={r.value}
                selected={dateRange === r.value}
                onClick={() => setDateRange(r.value)}
                className="min-h-[44px] px-4 py-2 text-xs font-semibold whitespace-nowrap"
              >
                {r.label}
              </SatinChip>
            ))}
          </div>

          {dateRange === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>Start</span>
                <input
                  type="date"
                  value={customStart}
                  max={customEnd || today || undefined}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </label>
              <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                <span>End</span>
                <input
                  type="date"
                  value={customEnd}
                  min={customStart || undefined}
                  max={today || undefined}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
              </label>
              {rangeError && <p role="alert" className="w-full text-xs font-semibold text-[#FCA5A5]">{rangeError}</p>}
            </div>
          )}

          <GroupScopeToggle
            scope={groupState.scope}
            onChangeScope={groupState.setScope}
            authorizedVenueCount={groupState.authorizedVenueCount}
          />

          <ReportFreshnessBar
            asOf={groupState.scope === 'group' ? (groupState.groupData?.generated_at || dataAsOf) : dataAsOf}
            timeZone={summary?.date_range?.timezone || groupState.primaryTimeZone || venueTimeZone || ''}
            rolloverHour={groupState.rolloverHour}
            onRefresh={() => (groupState.scope === 'group' ? groupState.refreshGroup() : fetchSummary())}
            refreshing={groupState.scope === 'group' ? groupState.groupLoading : loading}
          />

          <ReportPresetsBar
            venueId={venueId}
            reportKey="reports_hub"
            currentFilters={{ range: dateRange, customStart, customEnd, scope: groupState.scope }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{ range: dateRange, start: customStart, end: customEnd, disabled: Boolean(rangeError) }}
          />
        </div>

        {/* Multi-Venue Consolidated Group Comparison OR Single-Venue Quick Stats */}
        {groupState.scope === 'group' ? (
          <div className="px-4 pb-2">
            <GroupComparisonPanel
              groupData={groupState.groupData}
              loading={groupState.groupLoading}
              error={groupState.groupError}
              focus="summary"
              onDownloadJournalCsv={groupState.downloadGroupJournalCsv}
              downloadingCsv={groupState.downloadingCsv}
            />
          </div>
        ) : (
        <div className="px-4 pb-2">
          {loading ? (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl py-8 flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchSummary()} />
          ) : summary ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <QuickStat
                  label="Total Players"
                  value={asNumber(summary.total_players).toLocaleString()}
                  sub={`${asNumber(summary.cash_players)} Cash / ${asNumber(summary.tournament_entries)} Entries`}
                  onClick={() => openKpiDrillDown('players')}
                />
                <QuickStat
                  label="Table-Open Hours"
                  value={`${asNumber(summary.table_hours).toLocaleString()}h`}
                  sub={`${asNumber(summary.seat_hours).toLocaleString()} Seat Hrs`}
                  onClick={() => openKpiDrillDown('hours')}
                />
                <QuickStat
                  label="Tournaments Run"
                  value={asNumber(summary.tournaments_run).toLocaleString()}
                  sub={asNumber(breakdown.tournament_prize_pools) > 0
                    ? `${fmtMoney(breakdown.tournament_prize_pools)} Pools`
                    : `${asNumber(summary.tournament_entries).toLocaleString()} Entries`}
                  onClick={() => openKpiDrillDown('tournaments')}
                />
                <QuickStat
                  label="House Revenue"
                  value={fmtMoney(summary.revenue)}
                  sub={`Time ${fmtMoney(breakdown.time_revenue)} + Fees ${fmtMoney(breakdown.tournament_fees)}`}
                  onClick={() => openKpiDrillDown('revenue')}
                />
              </div>
            </div>
          ) : null}
        </div>
        )}

        {/* Floor & Cage Anomaly Radar (deep-linked via ?panel=anomaly-radar&alert=...) */}
        {(venueId || anomalyPanelRequested) && (
          <div
            ref={anomalySectionRef}
            id="anomaly-radar-panel"
            data-anomaly-radar-host="true"
            className="px-4 pt-2 pb-1"
          >
            <AnomalyRadarPanel
              venueId={venueId}
              range={anomalyRange}
              defaultExpanded={anomalyPanelRequested}
              highlightAlert={highlightedAlert}
            />
          </div>
        )}

        {/* Rewards Economics & Membership, with the Rewards Anomalies card (manager only) */}
        {venueId && (
          <div id="membership-rewards-panel" className="px-4 pt-2 pb-1">
            <MembershipRewardsPanel
              venueId={venueId}
              range={dateRange}
              customStart={customStart}
              customEnd={customEnd}
              rangeError={rangeError}
            />
          </div>
        )}

        {/* Core Financial & Operational Reports */}
        <div className="px-4 py-3 space-y-4">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] mb-2">
              Core Operations & Compliance Reports ({CORE_REPORTS.length})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {CORE_REPORTS.map((report) => {
                const Icon = report.icon;
                return (
                  <SatinButton
                    variant="card"
                    key={report.id}
                    onClick={() => navigateToReport(report)}
                    className="w-full p-4 flex items-center gap-4 text-left"
                  >
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${report.color}18` }}
                    >
                      <Icon className="w-6 h-6" style={{ color: report.color }} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-white">{report.title}</p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">{report.description}</p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />
                  </SatinButton>
                );
              })}
            </div>
          </div>

          {/* Intelligence, Churn & Bulk Exports */}
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF] mb-2">
              Intelligence, Retention & Bulk Exports ({INTELLIGENCE_REPORTS.length})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {INTELLIGENCE_REPORTS.map((report) => {
                const Icon = report.icon;
                return (
                  <SatinButton
                    variant="card"
                    key={report.id}
                    onClick={() => router.push(report.href)}
                    className="w-full p-4 flex items-center gap-4 text-left"
                  >
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${report.color}18` }}
                    >
                      <Icon className="w-6 h-6" style={{ color: report.color }} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-white">{report.title}</p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">{report.description}</p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-[#BDD0E2] shrink-0" aria-hidden="true" />
                  </SatinButton>
                );
              })}
            </div>
          </div>
        </div>
        {drillDown && (
          <KpiDrillDownDialog
            open={Boolean(drillDown)}
            onClose={() => setDrillDown(null)}
            title={drillDown?.title}
            subtitle={drillDown?.subtitle}
            value={drillDown?.value}
            columns={drillDown?.columns}
            rows={drillDown?.rows}
            footnote={drillDown?.footnote}
          />
        )}
      </main>
    </CommanderLayout>
  );
}

function QuickStat({ label, value, sub, onClick }) {
  const handleKeyDown = (e) => {
    if (onClick && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onClick();
    }
  };
  return (
    <CommanderMetricCard
      label={label} value={value}
      className={`text-xl p-3.5 ${onClick ? 'cursor-pointer hover:border-[#1054AE] transition-colors' : ''}`}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? `Inspect ${label} Breakdown` : undefined}
      onClick={onClick}
      onKeyDown={onClick ? handleKeyDown : undefined}
      footer={sub && <p className="text-xs text-[#93A9C0] mt-0.5">{sub}</p>}
    />
  );
}
