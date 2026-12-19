/**
 * Analytics Daily Report
 * /commander/reports/analytics-daily
 * Dark #SmarterDesign daily rollup console:
 *  - On-demand calculation via POST /api/commander/analytics/daily (with blue info toast!)
 *  - Accurate "Player-Days" labeling (never falsely summing daily unique counts across days)
 *  - Full-range Sessions & Revenue charts (no silent 14-day clipping)
 *  - Custom Date Range picker, Day-of-Week Average Comparison, CSV & Print, LoadError
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Users, DollarSign, Clock, TrendingUp, Loader2, RefreshCw, Trophy,
  CreditCard, AlertTriangle, Download, Printer, Play
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../../src/components/commander/shared/Satin';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, asNumber, asObject, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, dayOfWeekOfKey, formatDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);

const RANGES = [
  { v: 7, l: '7 Days' },
  { v: 14, l: '14 Days' },
  { v: 30, l: '30 Days' },
  { v: 90, l: '90 Days' },
  { v: 'custom', l: 'Custom' },
];

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtMoney(v) {
  const n = asNumber(v, 0);
  return `${n < 0 ? '-$' : '$'}${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export default function AnalyticsDailyReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-analytics-daily'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [staff, setStaff] = useState(null);
  const [staffChecked, setStaffChecked] = useState(false);
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  const [range, setRange] = useState(14);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [toast, setToast] = useState(null);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (today) {
      setCustomEnd((prev) => prev || today);
      setCustomStart((prev) => prev || addDaysToKey(today, -13));
    }
  }, [today]);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) {
        setStaff(s);
      } else {
        router.push('/commander/login').catch(() => {});
      }
    } catch {
      router.push('/commander/login').catch(() => {});
    }
    setStaffChecked(true);
  }, [router]);

  const fetchAnalytics = useCallback(async (signal) => {
    if (!staffChecked || !today) return;
    if (!staff?.venue_id) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }

    const endDate = range === 'custom' ? customEnd : today;
    const startDate = range === 'custom' ? customStart : addDaysToKey(today, -(Number(range) - 1));
    if (!isDateKey(startDate) || !isDateKey(endDate)) {
      setLoading(false);
      return;
    }
    if (startDate > endDate) {
      setData([]);
      setLoadError('Start Date Must Be On Or Before End Date.');
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const params = new URLSearchParams({
        venue_id: String(staff.venue_id),
        start_date: startDate,
        end_date: endDate,
      });
      if (range !== 'custom') params.set('days', String(range));

      const res = await commanderFetch(`/api/commander/analytics/daily?${params.toString()}`, { signal });
      const json = await readJson(res);
      if (signal?.aborted) return;

      // /api/commander/analytics/daily returns { analytics: [...] } or { success: true, data: ... }
      if (!res.ok || (json && json.error) || !json) {
        setData([]);
        setLoadError(apiError(res, json, 'Daily Analytics'));
        return;
      }

      let rows = [];
      if (Array.isArray(json.analytics)) rows = json.analytics;
      else if (Array.isArray(json.data)) rows = json.data;
      else if (Array.isArray(apiData(json).analytics)) rows = apiData(json).analytics;
      else if (json.analytics && typeof json.analytics === 'object') rows = [json.analytics];

      setData(rows);
      setLoadError('');
      setDataAsOf(new Date().toISOString());
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Daily Analytics');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, staff, today, range, customStart, customEnd]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAnalytics(controller.signal);
    return () => controller.abort();
  }, [fetchAnalytics]);

  useCommanderSync(staff?.venue_id || '', () => fetchAnalytics(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  const handleRunAnalyticsNow = async () => {
    if (!staff?.venue_id || !today || running || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setToast({ type: 'info', msg: 'Calculating Daily Analytics Rollup...' });
    try {
      const yesterday = addDaysToKey(today, -1);
      const [todayRes, yestRes] = await Promise.all([
        commanderFetch('/api/commander/analytics/daily', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: staff.venue_id, date: today }),
        }),
        commanderFetch('/api/commander/analytics/daily', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: staff.venue_id, date: yesterday }),
        }),
      ]);

      const todayJson = await readJson(todayRes);
      if (!todayRes.ok || todayJson?.error) {
        const msg = typeof todayJson?.error === 'string'
          ? todayJson.error
          : (todayJson?.error?.message || `Analytics Calculation Failed (${todayRes.status})`);
        setToast({ type: 'error', msg });
      } else {
        const yestOk = yestRes.ok;
        setToast({
          type: 'success',
          msg: yestOk ? 'Daily Analytics Refreshed For Today & Yesterday' : 'Daily Analytics Refreshed For Today',
        });
      }
      await fetchAnalytics();
    } catch {
      setToast({ type: 'error', msg: 'Could Not Calculate Daily Analytics' });
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const totals = useMemo(() => data.reduce((acc, d) => {
    const playHours = asNumber(d.total_play_hours, 0);
    const tableHours = asNumber(d.table_hours, playHours);
    const timeRev = asNumber(d.time_revenue, 0);
    const tourneyFees = asNumber(d.tournament_fees, 0);
    const netDrop = asNumber(d.net_drop, asNumber(d.total_buyin, 0) - asNumber(d.total_cashout, 0));
    return {
      sessions: acc.sessions + asNumber(d.total_sessions, 0),
      playerDays: acc.playerDays + asNumber(d.unique_players, 0),
      playHours: acc.playHours + playHours,
      tableHours: acc.tableHours + tableHours,
      timeRevenue: acc.timeRevenue + timeRev,
      tournamentFees: acc.tournamentFees + tourneyFees,
      totalBuyin: acc.totalBuyin + asNumber(d.total_buyin, 0),
      netDrop: acc.netDrop + netDrop,
      waitlistEntries: acc.waitlistEntries + asNumber(d.waitlist_entries, 0),
      waitlistSeated: acc.waitlistSeated + asNumber(d.waitlist_seated, 0),
      noShows: acc.noShows + asNumber(d.waitlist_no_shows, 0),
      incidents: acc.incidents + asNumber(d.incidents_count, 0),
      promoValue: acc.promoValue + asNumber(d.promotion_value_awarded, 0),
      days: acc.days + 1,
    };
  }, {
    sessions: 0, playerDays: 0, playHours: 0, tableHours: 0,
    timeRevenue: 0, tournamentFees: 0, totalBuyin: 0, netDrop: 0,
    waitlistEntries: 0, waitlistSeated: 0, noShows: 0, incidents: 0,
    promoValue: 0, days: 0,
  }), [data]);

  const sortedAsc = useMemo(() => [...data].sort((a, b) => (a.date > b.date ? 1 : -1)), [data]);
  const sortedDesc = useMemo(() => [...data].sort((a, b) => (a.date > b.date ? -1 : 1)), [data]);

  const maxSessions = sortedAsc.reduce((m, d) => Math.max(m, asNumber(d.total_sessions)), 1);
  const maxRevenue = sortedAsc.reduce(
    (m, d) => Math.max(m, asNumber(d.time_revenue) + asNumber(d.tournament_fees)),
    1
  );

  // Day-of-Week Average Performance Comparison (Sun-Sat)
  const dowAverages = useMemo(() => {
    const buckets = Array.from({ length: 7 }, (_, i) => ({
      day: DAY_NAMES[i],
      count: 0,
      sessions: 0,
      players: 0,
      revenue: 0,
    }));
    data.forEach((d) => {
      const dow = dayOfWeekOfKey(d.date);
      if (!Number.isInteger(dow) || dow < 0 || dow > 6) return;
      buckets[dow].count++;
      buckets[dow].sessions += asNumber(d.total_sessions, 0);
      buckets[dow].players += asNumber(d.unique_players, 0);
      buckets[dow].revenue += asNumber(d.time_revenue, 0) + asNumber(d.tournament_fees, 0);
    });
    return buckets.map((b) => ({
      day: b.day,
      days: b.count,
      avgSessions: b.count > 0 ? Math.round((b.sessions / b.count) * 10) / 10 : 0,
      avgPlayers: b.count > 0 ? Math.round((b.players / b.count) * 10) / 10 : 0,
      avgRevenue: b.count > 0 ? Math.round(b.revenue / b.count) : 0,
    }));
  }, [data]);

  const avg = (v) => (totals.days > 0 ? (v / totals.days).toFixed(1) : '0');
  const rangeLabel = range === 'custom'
    ? `${customStart || '--'} To ${customEnd || '--'}`
    : (RANGES.find((r) => r.v === range)?.l || '14 Days');

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (f.range === 'custom' || [7, 14, 30, 90].includes(Number(f.range))) {
      setRange(f.range === 'custom' ? 'custom' : Number(f.range));
    }
    if (isDateKey(f.customStart)) setCustomStart(f.customStart);
    if (isDateKey(f.customEnd)) setCustomEnd(f.customEnd);
  };

  const openMetricDrillDown = (metricKey, label, formattedVal) => {
    const columns = ['Date', label, 'Sessions', 'Players', 'House Revenue'];
    const rows = sortedDesc.slice(0, 45).map((d) => {
      const rev = asNumber(d.time_revenue) + asNumber(d.tournament_fees);
      const netDrop = asNumber(d.net_drop, asNumber(d.total_buyin) - asNumber(d.total_cashout));
      let metricVal = '--';
      if (metricKey === 'sessions') metricVal = String(asNumber(d.total_sessions));
      else if (metricKey === 'playerDays') metricVal = String(asNumber(d.unique_players));
      else if (metricKey === 'tableHours') metricVal = `${asNumber(d.table_hours, asNumber(d.total_play_hours)).toFixed(1)}h`;
      else if (metricKey === 'timeRevenue') metricVal = fmtMoney(d.time_revenue);
      else if (metricKey === 'tournamentFees') metricVal = fmtMoney(d.tournament_fees);
      else if (metricKey === 'netDrop') metricVal = fmtMoney(netDrop);
      else if (metricKey === 'waitlist') metricVal = `${asNumber(d.waitlist_seated)}/${asNumber(d.waitlist_entries)}`;
      else if (metricKey === 'incidents') metricVal = String(asNumber(d.incidents_count));
      return [
        formatDateKey(d.date, { weekday: 'short', month: 'short', day: 'numeric' }),
        metricVal,
        String(asNumber(d.total_sessions)),
        String(asNumber(d.unique_players)),
        fmtMoney(rev),
      ];
    });
    setDrillDown({
      title: `${label} Daily Breakdown`,
      subtitle: `${rangeLabel} (${sortedDesc.length} Recorded Days)`,
      value: String(formattedVal),
      columns,
      rows,
    });
  };

  const handleExportCsv = () => {
    downloadCsv({
      filename: `analytics-daily-${range}-${today || 'export'}.csv`,
      headers: ['Date', 'Sessions', 'Daily Players', 'Play Hours', 'Table Hours', 'Time Revenue', 'Tournament Fees', 'Total Buy-In', 'Waitlist Seated', 'No-Shows', 'Incidents'],
      rows: sortedDesc.map((d) => [
        d.date,
        asNumber(d.total_sessions),
        asNumber(d.unique_players),
        asNumber(d.total_play_hours).toFixed(1),
        asNumber(d.table_hours, asNumber(d.total_play_hours)).toFixed(1),
        fmtMoney(d.time_revenue),
        fmtMoney(d.tournament_fees),
        fmtMoney(d.total_buyin),
        asNumber(d.waitlist_seated),
        asNumber(d.waitlist_no_shows),
        asNumber(d.incidents_count),
      ]),
    });
  };

  const handlePrint = () => {
    openPrintReport({
      title: 'Analytics Daily Report',
      subtitle: `Period: ${rangeLabel} (${totals.days} Recorded Days)`,
      venueName: staff?.venue_name || '',
      orientation: 'landscape',
      summaryPairs: [
        { label: 'Total Sessions', value: String(totals.sessions) },
        { label: 'Player-Days', value: String(totals.playerDays) },
        { label: 'Table / Play Hours', value: `${totals.tableHours.toFixed(1)}h` },
        { label: 'House Revenue', value: fmtMoney(totals.timeRevenue + totals.tournamentFees) },
      ],
      sections: [
        {
          title: 'Day-Of-Week Averages',
          headers: ['Day', 'Sample Days', 'Avg Sessions', 'Avg Players', 'Avg Revenue'],
          rows: dowAverages.map((b) => [
            b.day, String(b.days), String(b.avgSessions), String(b.avgPlayers), fmtMoney(b.avgRevenue),
          ]),
        },
        {
          title: 'Day-By-Day Detail',
          headers: ['Date', 'Sessions', 'Players', 'Hours', 'Revenue', 'WL Seated', 'No-Shows'],
          rows: sortedDesc.map((d) => [
            d.date,
            String(asNumber(d.total_sessions)),
            String(asNumber(d.unique_players)),
            asNumber(d.table_hours, asNumber(d.total_play_hours)).toFixed(1),
            fmtMoney(asNumber(d.time_revenue) + asNumber(d.tournament_fees)),
            String(asNumber(d.waitlist_seated)),
            String(asNumber(d.waitlist_no_shows)),
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Analytics Daily" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Analytics Daily"
        description="Club Commander Daily Rollup Analytics And Day-Of-Week Trends."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Analytics Daily"
          summary="View Daily Rollup Metrics, Compare Day-Of-Week Averages, Inspect Full-Range Session And Revenue Trends, Run On-Demand Analytics Calculations, Or Export CSV."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleRunAnalyticsNow}
              disabled={running}
              className="min-h-[44px] px-3 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              {running ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Play className="w-3.5 h-3.5" aria-hidden="true" />}
              Run Analytics Now
            </SatinButton>
            {data.length > 0 && (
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
                  variant="secondary"
                  size="sm"
                  onClick={handlePrint}
                  className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" /> Print
                </SatinButton>
              </>
            )}
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => fetchAnalytics()}
              className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
              aria-label="Refresh Analytics Daily"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {toast && (
          <div
            role="status"
            className={`mx-4 mt-3 px-4 py-2.5 rounded-xl border text-xs font-semibold ${
              toast.type === 'success'
                ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                : toast.type === 'info'
                  ? 'bg-[#0C55C0]/20 border-[#1054AE]/50 text-[#F2F7FF]'
                  : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]'
            }`}
          >
            {toast.msg}
          </div>
        )}

        <main className="p-4 space-y-4">
          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            onRefresh={() => fetchAnalytics()}
            refreshing={loading || running}
          />

          <ReportPresetsBar
            venueId={staff?.venue_id}
            reportKey="analytics_daily"
            currentFilters={{ range, customStart, customEnd }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{
              range: range === 'custom' ? 'custom' : range <= 7 ? 'week' : range <= 30 ? 'month' : 'quarter',
              start: range === 'custom' ? customStart : undefined,
              end: range === 'custom' ? customEnd : undefined,
            }}
          />

          {/* Range Selector */}
          <CobaltSection title="Reporting Period" data-report-filters="">
          <div className="space-y-3">
            <div className="flex gap-2 overflow-x-auto pb-1">
              {RANGES.map((r) => (
                <SatinChip
                  key={String(r.v)}
                  selected={range === r.v}
                  onClick={() => setRange(r.v)}
                  className="flex-1 min-w-[74px] min-h-[44px] py-2.5 px-3 text-xs font-semibold whitespace-nowrap justify-center"
                >
                  {r.l}
                </SatinChip>
              ))}
            </div>
            {range === 'custom' && (
              <div className="flex flex-wrap items-center gap-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-3">
                <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                  <span>Start Date</span>
                  <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} className="min-h-[44px] bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
                </label>
                <label className="text-xs text-[#BDD0E2] flex items-center gap-2">
                  <span>End Date</span>
                  <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} className="min-h-[44px] bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-white" />
                </label>
              </div>
            )}
          </div>
        </CobaltSection>

          {loading ? (
            <div className="text-center py-20"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto" /></div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchAnalytics()} />
          ) : data.length === 0 ? (
            <ReportEmptyState
              id="analytics-daily-empty"
              icon={TrendingUp}
              title="No Analytics Data For This Period"
              description="Daily Rollup Snapshots Summarize Sessions, Table Hours, Time Revenue, Tournament Fees, And Waitlist Conversion."
              steps={[
                'Select A Date Window Or Run An On-Demand Analytics Rollup Below.',
                'Verify Active Table Sessions, Cashier Buy-Ins, Or Tournament Entries Are Recorded.',
                'Export CSV Or Print Once Daily Snapshots Populate.',
              ]}
              actionLabel={running ? 'Running Rollup...' : 'Run Analytics Now'}
              onAction={handleRunAnalyticsNow}
            />
          ) : (
            <>
              {/* Period Summary KPIs */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { key: 'sessions', label: 'Total Sessions', val: totals.sessions.toLocaleString(), avg: `${avg(totals.sessions)}/Day`, icon: Users, color: '#F2F7FF' },
                  { key: 'playerDays', label: 'Player-Days', val: totals.playerDays.toLocaleString(), avg: `${avg(totals.playerDays)} Players/Day`, icon: Users, color: '#F2F7FF' },
                  { key: 'tableHours', label: 'Table / Play Hours', val: `${totals.tableHours.toFixed(1)}h`, avg: `${avg(totals.tableHours)}h/Day`, icon: Clock, color: '#F2F7FF' },
                  { key: 'timeRevenue', label: 'Time Revenue', val: fmtMoney(totals.timeRevenue), avg: `${fmtMoney(totals.timeRevenue / Math.max(totals.days, 1))}/Day`, icon: DollarSign, color: '#F2F7FF' },
                  { key: 'tournamentFees', label: 'Tournament Fees', val: fmtMoney(totals.tournamentFees), avg: '', icon: Trophy, color: '#F2F7FF' },
                  { key: 'netDrop', label: 'Net Drop', val: fmtMoney(totals.netDrop), avg: '', icon: CreditCard, color: totals.netDrop >= 0 ? '#F2F7FF' : '#EF4444' },
                  { key: 'waitlist', label: 'Waitlist Seated', val: `${totals.waitlistSeated}/${totals.waitlistEntries}`, avg: totals.waitlistEntries > 0 ? `${Math.round((totals.waitlistSeated / totals.waitlistEntries) * 100)}% Conv` : '', icon: TrendingUp, color: '#F2F7FF' },
                  { key: 'incidents', label: 'Incidents', val: totals.incidents, avg: '', icon: AlertTriangle, color: '#EF4444' },
                ].map((c) => (
                  <CommanderMetricCard
                    key={c.label}
                    className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                    label={c.label}
                    value={c.val}
                    labelFirst
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect ${c.label} Breakdown`}
                    onClick={() => openMetricDrillDown(c.key, c.label, c.val)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openMetricDrillDown(c.key, c.label, c.val);
                      }
                    }}
                    footer={c.avg && <div className="text-xs text-[#93A9C0] mt-0.5">{c.avg}</div>}
                  />
                ))}
              </div>

              {/* Day-of-Week Average Comparison */}
              <div className="bg-[#0A1829] rounded-2xl p-4 border border-[#445E77]">
                <h2 className="text-sm font-bold text-white mb-3">Day-Of-Week Average Performance</h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
                  {dowAverages.map((b) => (
                    <div key={b.day} className="bg-[#040D18] border border-[#445E77]/60 rounded-xl p-2.5 text-center">
                      <p className="text-xs font-bold text-[#F2F7FF]">{b.day}</p>
                      <p className="text-base font-bold text-white mt-1">{b.avgSessions}</p>
                      <p className="text-xs text-[#93A9C0]">Sessions</p>
                      <p className="text-xs text-[#F2F7FF] font-semibold mt-1">{fmtMoney(b.avgRevenue)}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Full-Range Sessions & Revenue Trends (No Silent 14-Day Clip) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-[#0A1829] rounded-2xl p-4 border border-[#445E77]">
                  <h2 className="text-sm font-bold text-white mb-3">Sessions Per Day ({sortedAsc.length} Days)</h2>
                  <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                    {sortedAsc.map((d) => {
                      const val = asNumber(d.total_sessions);
                      const pct = (val / maxSessions) * 100;
                      const dateLabel = formatDateKey(d.date, { month: 'short', day: 'numeric' });
                      return (
                        <div key={d.date} className="flex items-center gap-2">
                          <div className="text-xs text-[#BDD0E2] w-14 text-right shrink-0">{dateLabel}</div>
                          <div className="flex-1 h-5 bg-[#132A42] rounded overflow-hidden">
                            <div className="h-full bg-[#0C55C0] rounded flex items-center justify-end pr-2" style={{ width: `${Math.max(pct, val > 0 ? 4 : 0)}%` }}>
                              {pct > 18 && <span className="text-xs text-white font-bold">{val}</span>}
                            </div>
                          </div>
                          {pct <= 18 && <span className="text-xs text-[#BDD0E2] w-8 shrink-0">{val}</span>}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="bg-[#0A1829] rounded-2xl p-4 border border-[#445E77]">
                  <h2 className="text-sm font-bold text-white mb-3">House Revenue Per Day ({sortedAsc.length} Days)</h2>
                  <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                    {sortedAsc.map((d) => {
                      const rev = asNumber(d.time_revenue) + asNumber(d.tournament_fees);
                      const pct = (rev / maxRevenue) * 100;
                      const dateLabel = formatDateKey(d.date, { month: 'short', day: 'numeric' });
                      return (
                        <div key={d.date} className="flex items-center gap-2">
                          <div className="text-xs text-[#BDD0E2] w-14 text-right shrink-0">{dateLabel}</div>
                          <div className="flex-1 h-5 bg-[#132A42] rounded overflow-hidden">
                            <div className="h-full bg-[#0C55C0] rounded flex items-center justify-end pr-2" style={{ width: `${Math.max(pct, rev > 0 ? 4 : 0)}%` }}>
                              {pct > 24 && <span className="text-xs text-white font-bold">{fmtMoney(rev)}</span>}
                            </div>
                          </div>
                          {pct <= 24 && <span className="text-xs text-[#BDD0E2] w-16 text-right shrink-0">{fmtMoney(rev)}</span>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Day-by-Day Detail Table */}
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                <div className="p-4 border-b border-[#445E77]">
                  <h2 className="text-sm font-bold text-white">Day-By-Day Detail ({sortedDesc.length} Days)</h2>
                </div>
                <div className="overflow-x-auto" tabIndex={0} role="group" aria-label="Daily Totals">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#132A42] text-[#BDD0E2] uppercase">
                        <th className="p-3 text-left">Date</th>
                        <th className="p-3 text-right">Sessions</th>
                        <th className="p-3 text-right">Players</th>
                        <th className="p-3 text-right">Hours</th>
                        <th className="p-3 text-right">Revenue</th>
                        <th className="p-3 text-right">WL Seated</th>
                        <th className="p-3 text-right">No-Shows</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#445E77]/60">
                      {sortedDesc.map((d) => (
                        <tr key={d.date} className="hover:bg-[#132A42]/30">
                          <td className="p-3 font-semibold text-white whitespace-nowrap">
                            {formatDateKey(d.date, { weekday: 'short', month: 'short', day: 'numeric' })}
                          </td>
                          <td className="p-3 text-right text-[#F2F7FF]">{asNumber(d.total_sessions)}</td>
                          <td className="p-3 text-right text-[#F2F7FF]">{asNumber(d.unique_players)}</td>
                          <td className="p-3 text-right text-[#F2F7FF]">{asNumber(d.table_hours, asNumber(d.total_play_hours)).toFixed(1)}</td>
                          <td className="p-3 text-right font-semibold text-[#F2F7FF]">
                            {fmtMoney(asNumber(d.time_revenue) + asNumber(d.tournament_fees))}
                          </td>
                          <td className="p-3 text-right text-[#F2F7FF]">{asNumber(d.waitlist_seated)}</td>
                          <td className={`p-3 text-right ${asNumber(d.waitlist_no_shows) > 0 ? 'text-[#FCA5A5] font-semibold' : 'text-[#93A9C0]'}`}>
                            {asNumber(d.waitlist_no_shows)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </main>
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
      </div>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
