/**
 * Reports Hub
 * /commander/reports
 * Unified intelligence hub linking all 13 reporting & analytics screens with
 * real house revenue, custom range, and a Shift Packet export with period comparisons.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
  BarChart3, Users, Trophy, Clock, DollarSign, FileText, Activity,
  ChevronRight, TrendingUp, RefreshCw, Download, Printer, ShieldAlert,
  Radio, Database, LayoutGrid, Loader2, ClipboardList
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import SEOHead from '../../../src/components/seo/SEOHead';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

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
    color: '#1981EC',
    supportsRange: false,
  },
  {
    id: 'revenue',
    href: '/commander/reports/revenue',
    icon: DollarSign,
    title: 'Revenue Report',
    description: 'Time Sales, Memberships, Tournament Fees, Payment Split, Comps',
    color: '#5AA9FF',
    supportsRange: true,
  },
  {
    id: 'table-utilization',
    href: '/commander/reports/table-utilization',
    icon: LayoutGrid,
    title: 'Table Utilization',
    description: 'Merged Table Hours, Seat Occupancy, 7x24 Venue Heatmap',
    color: '#1981EC',
    supportsRange: true,
  },
  {
    id: 'waitlist-metrics',
    href: '/commander/reports/waitlist-metrics',
    icon: Clock,
    title: 'Waitlist Metrics',
    description: 'Wait Times, Conversion, Abandonment, Pass Rate, Signup Channels',
    color: '#22D3EE',
    supportsRange: true,
  },
  {
    id: 'player-activity',
    href: '/commander/reports/player-activity',
    icon: Users,
    title: 'Player Activity',
    description: 'Active Cohorts, Visit Frequency, Session Length, Member Roster',
    color: '#38BDF8',
    supportsRange: false,
  },
  {
    id: 'tournament-results',
    href: '/commander/reports/tournament-results',
    icon: Trophy,
    title: 'Tournament Results',
    description: 'Completed Events, Prize Pools, Payouts, Hendon Mob Export',
    color: '#5AA9FF',
    supportsRange: false,
  },
  {
    id: 'staff-activity',
    href: '/commander/reports/staff-activity',
    icon: Activity,
    title: 'Staff Activity & Audit Log',
    description: 'Incidents, Venue Audit Trail, Shifts & Cashier Accountability',
    color: '#5AA9FF',
    supportsRange: false,
  },
  {
    // A tab of Staff Activity (2026-12-11): it opens on the Floor Shift Report.
    id: 'floor-shift',
    href: '/commander/reports/staff-activity?tab=floor',
    icon: ClipboardList,
    title: 'End-Of-Shift Floor Report',
    description: 'Floor Call Claim Times, Dealer Pushes On Time, Must-Move Fills, Occupancy By Hour',
    color: '#22D3EE',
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
    color: '#3B82F6',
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
    color: '#22D3EE',
  },
  {
    id: 'activity',
    href: '/commander/activity',
    icon: Radio,
    title: 'Live Activity Feed',
    description: 'Real-Time Room Events, Waitlist Joins, And Table Updates',
    color: '#1981EC',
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
    color: '#5AA9FF',
  },
];

function fmtMoney(v) {
  return '$' + asNumber(v, 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function ReportsHubPage() {
  useEffect(() => { busEmit.sessionStart('commander-reports-index'); }, []);
  const router = useRouter();
  const today = useBusinessToday();

  const [dateRange, setDateRange] = useState('today');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [venueName, setVenueName] = useState('');

  useEffect(() => {
    try {
      const s = getStaffData();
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

  const breakdown = asObject(summary?.revenue_breakdown);
  const deltas = asObject(summary?.deltas);
  const prev = asObject(summary?.prev_period);
  const rangeLabel = dateRange === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.value === dateRange)?.label || 'Today');

  // The packet is only offered for the period on screen: while a new period
  // loads, `summary` still holds the previous one under the new label.
  const canExport = Boolean(summary) && !loading && !loadError && !rangeError;

  const handleExportPacketCsv = () => {
    if (!canExport) return;
    downloadCsv({
      filename: `shift-summary-${dateRange}-${today || 'report'}.csv`,
      sections: [
        {
          title: `Reports Hub Summary (${rangeLabel})`,
          headers: ['Metric', 'Current Period', 'Previous Period', 'Change %'],
          rows: [
            ['Total Players', asNumber(summary.total_players), asNumber(prev.total_players), `${asNumber(deltas.players_pct)}%`],
            ['Cash Game Players', asNumber(summary.cash_players), '', ''],
            ['Tournament Entries', asNumber(summary.tournament_entries), '', ''],
            ['Table-Open Hours', asNumber(summary.table_hours), asNumber(prev.table_hours), `${asNumber(deltas.table_hours_pct)}%`],
            ['Seat Hours', asNumber(summary.seat_hours), '', ''],
            ['Tournaments Run', asNumber(summary.tournaments_run), asNumber(prev.tournaments_run), `${asNumber(deltas.tournaments_pct)}%`],
            ['House Revenue', fmtMoney(summary.revenue), fmtMoney(prev.revenue), `${asNumber(deltas.revenue_pct)}%`],
          ],
        },
        {
          title: 'House Revenue Breakdown',
          headers: ['Stream', 'Amount'],
          rows: [
            ['Time Sales', fmtMoney(breakdown.time_revenue)],
            ['Membership Sales', fmtMoney(breakdown.membership_revenue)],
            ['Tournament House Fees', fmtMoney(breakdown.tournament_fees)],
            ['Tournament Prize Pools (Pass-Through)', fmtMoney(breakdown.tournament_prize_pools)],
          ],
        },
      ],
    });
  };

  const handlePrintPacket = () => {
    if (!canExport) return;
    openPrintReport({
      title: 'Executive Shift Summary Packet',
      subtitle: `Period: ${rangeLabel}`,
      venueName,
      summaryPairs: [
        { label: 'Total Players', value: String(asNumber(summary.total_players)) },
        { label: 'Table-Open Hours', value: `${asNumber(summary.table_hours)}h` },
        { label: 'Tournaments Run', value: String(asNumber(summary.tournaments_run)) },
        { label: 'House Revenue', value: fmtMoney(summary.revenue) },
      ],
      sections: [
        {
          title: 'Period-Over-Period Comparison',
          headers: ['Metric', 'Current', 'Previous', 'Delta'],
          rows: [
            ['Total Players', String(asNumber(summary.total_players)), String(asNumber(prev.total_players)), `${asNumber(deltas.players_pct) >= 0 ? '+' : ''}${asNumber(deltas.players_pct)}%`],
            ['Table-Open Hours', `${asNumber(summary.table_hours)}h`, `${asNumber(prev.table_hours)}h`, `${asNumber(deltas.table_hours_pct) >= 0 ? '+' : ''}${asNumber(deltas.table_hours_pct)}%`],
            ['Tournaments Run', String(asNumber(summary.tournaments_run)), String(asNumber(prev.tournaments_run)), `${asNumber(deltas.tournaments_pct) >= 0 ? '+' : ''}${asNumber(deltas.tournaments_pct)}%`],
            ['House Revenue', fmtMoney(summary.revenue), fmtMoney(prev.revenue), `${asNumber(deltas.revenue_pct) >= 0 ? '+' : ''}${asNumber(deltas.revenue_pct)}%`],
          ],
        },
        {
          title: 'House Revenue Breakdown',
          headers: ['Stream', 'Amount'],
          rows: [
            ['Time Sales', fmtMoney(breakdown.time_revenue)],
            ['Memberships', fmtMoney(breakdown.membership_revenue)],
            ['Tournament House Fees', fmtMoney(breakdown.tournament_fees)],
            ['Tournament Prize Pools (Player Funds)', fmtMoney(breakdown.tournament_prize_pools)],
          ],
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
      router.push(`${report.href}?${qs.toString()}`);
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
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Reports Hub"
          summary="All 13 Club Commander Reports, Live Intelligence Feeds, And Data Exports In One Place. Pick A Period To Compare Performance Against The Previous Window Or Export A Shift Summary Packet."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {summary && (
              <>
                <button
                  type="button"
                  onClick={handleExportPacketCsv}
                  disabled={!canExport}
                  className="min-h-[40px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-[#F2F7FF] hover:bg-[#1B3753] flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Download className="w-4 h-4 text-[#86DAFF]" /> Shift Packet CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintPacket}
                  disabled={!canExport}
                  className="min-h-[40px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-[#F2F7FF] hover:bg-[#1B3753] flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Printer className="w-4 h-4 text-[#86DAFF]" /> Print
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => fetchSummary()}
              className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
              aria-label="Refresh Summary"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </PageBar>

        {/* Date Range Filter */}
        <div className="px-4 py-3 space-y-2">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <button
                type="button"
                key={r.value}
                onClick={() => setDateRange(r.value)}
                aria-pressed={dateRange === r.value}
                className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                  dateRange === r.value
                    ? 'bg-[#0C55C0] text-white'
                    : 'bg-[#132A42] text-[#BDD0E2] hover:bg-[#1B3753]'
                }`}
              >
                {r.label}
              </button>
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
        </div>

        {/* Quick Stats */}
        <div className="px-4 pb-2">
          {loading ? (
            <div className="bg-[#0A1829] border border-[#445E77] rounded-xl py-8 flex items-center justify-center">
              <Loader2 className="w-6 h-6 text-[#86DAFF] animate-spin" />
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
                />
                <QuickStat
                  label="Table-Open Hours"
                  value={`${asNumber(summary.table_hours).toLocaleString()}h`}
                  sub={`${asNumber(summary.seat_hours).toLocaleString()} Seat Hrs`}
                />
                <QuickStat
                  label="Tournaments Run"
                  value={asNumber(summary.tournaments_run).toLocaleString()}
                  sub={asNumber(breakdown.tournament_prize_pools) > 0
                    ? `${fmtMoney(breakdown.tournament_prize_pools)} Pools`
                    : `${asNumber(summary.tournament_entries).toLocaleString()} Entries`}
                />
                <QuickStat
                  label="House Revenue"
                  value={fmtMoney(summary.revenue)}
                  sub={`Time ${fmtMoney(breakdown.time_revenue)} + Fees ${fmtMoney(breakdown.tournament_fees)}`}
                />
              </div>
            </div>
          ) : null}
        </div>

        {/* Core Financial & Operational Reports */}
        <div className="px-4 py-3 space-y-4">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#86DAFF] mb-2">
              Core Operations & Compliance Reports ({CORE_REPORTS.length})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {CORE_REPORTS.map((report) => {
                const Icon = report.icon;
                return (
                  <button
                    type="button"
                    key={report.id}
                    onClick={() => navigateToReport(report)}
                    className="w-full bg-[#0A1829] rounded-xl border border-[#445E77] p-4 flex items-center gap-4 hover:bg-[#132A42] transition-colors text-left"
                  >
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${report.color}18` }}
                    >
                      <Icon className="w-6 h-6" style={{ color: report.color }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-white">{report.title}</p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">{report.description}</p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-[#BDD0E2] shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Intelligence, Churn & Bulk Exports */}
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[#22D3EE] mb-2">
              Intelligence, Retention & Bulk Exports ({INTELLIGENCE_REPORTS.length})
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {INTELLIGENCE_REPORTS.map((report) => {
                const Icon = report.icon;
                return (
                  <button
                    type="button"
                    key={report.id}
                    onClick={() => router.push(report.href)}
                    className="w-full bg-[#0A1829] rounded-xl border border-[#445E77] p-4 flex items-center gap-4 hover:bg-[#132A42] transition-colors text-left"
                  >
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
                      style={{ backgroundColor: `${report.color}18` }}
                    >
                      <Icon className="w-6 h-6" style={{ color: report.color }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-white">{report.title}</p>
                      <p className="text-xs text-[#BDD0E2] mt-0.5">{report.description}</p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-[#BDD0E2] shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </CommanderLayout>
  );
}

function QuickStat({ label, value, sub }) {
  return (
    <CommanderMetricCard
      label={label} value={value}
      className="text-xl p-3.5"
      footer={sub && <p className="text-xs text-[#93A9C0] mt-0.5">{sub}</p>}
    />
  );
}
