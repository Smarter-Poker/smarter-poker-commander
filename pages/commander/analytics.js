/**
 * Staff Analytics Dashboard
 * /commander/analytics
 * View venue performance metrics, period-over-period comparisons, daily rollup, and top players.
 */
import CommanderMetricCard from '../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  BarChart3, Users, DollarSign, Clock, TrendingUp, Trophy, Loader2, RefreshCw,
  Download, Printer, Play, Calendar,
} from 'lucide-react';
import CommanderLayout from '../../src/components/commander/shared/CommanderLayout';
import CobaltWorkspace, { CobaltSection } from '../../src/components/commander/shared/CobaltWorkspace';
import PageBar from '../../src/components/commander/shared/PageBar';
import LoadError from '../../src/components/commander/shared/LoadError';
import { SatinButton, SatinChip } from '../../src/components/commander/shared/Satin';
import ReportEmptyState from '../../src/components/commander/reports/ReportEmptyState';
import ReportFreshnessBar from '../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../src/components/commander/reports/ReportPresetsBar';
import useVenueTimeZone from '../../src/hooks/useVenueTimeZone';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import {
  apiData, apiError, apiFailed, asArray, asObject, readJson,
} from '../../src/lib/commander/apiShape';
import {
  addDaysToKey, businessDateKey, diffDaysKeys, formatDateKey, isDateKey,
} from '../../src/lib/commander/businessDate';

const RoomEconomicsWinBackPanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomEconomicsWinBackPanel'),
  { ssr: false }
);
const RoomIntelligencePanel = dynamic(
  () => import('../../src/components/commander/analytics/RoomIntelligencePanel'),
  { ssr: false }
);
const MultiVenueRollupPanel = dynamic(
  () => import('../../src/components/commander/analytics/MultiVenueRollupPanel'),
  { ssr: false }
);
const KpiDrillDownDialog = dynamic(
  () => import('../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  let safe = str;
  if (/^[=+\-@\t\r]/.test(safe)) safe = `'${safe}`;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe !== str) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractErrorMsg(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

/**
 * Partition daily analytics rows strictly by venue business date keys (NEVER by array index)
 * so sparse days never bleed prior-period rows into the current period.
 */
export function partitionAnalyticsPeriods(allDays, currentStartKey, currentEndKey, prevStartKey, prevEndKey) {
  const rows = Array.isArray(allDays) ? allDays : [];
  const currentPeriod = [];
  const previousPeriod = [];
  for (const row of rows) {
    const key = String(row?.date || '').slice(0, 10);
    if (!isDateKey(key)) continue;
    if (key >= currentStartKey && key <= currentEndKey) {
      currentPeriod.push(row);
    } else if (key >= prevStartKey && key <= prevEndKey) {
      previousPeriod.push(row);
    }
  }
  return { currentPeriod, previousPeriod };
}

/**
 * Scale chart buckets to the active range:
 * - week (<= 14d): daily weekday/short date labels
 * - month / quarter (15-95d): daily or weekly buckets (up to 16 points)
 * - year (> 95d): monthly buckets (MMM YYYY)
 */
export function buildPeriodChartData(currentPeriod, periodMode) {
  const asc = [...(currentPeriod || [])].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  if (asc.length === 0) return [];

  if (periodMode === 'year' || asc.length > 62) {
    const byMonth = new Map();
    for (const d of asc) {
      const monthKey = String(d.date || '').slice(0, 7);
      if (!monthKey) continue;
      const prev = byMonth.get(monthKey) || { key: monthKey, label: formatDateKey(`${monthKey}-15`, { month: 'short' }), value: 0, revenue: 0 };
      prev.value += Number(d.total_sessions) || 0;
      prev.revenue += (parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0);
      byMonth.set(monthKey, prev);
    }
    return [...byMonth.values()];
  }

  if (periodMode === 'month' || periodMode === 'quarter' || asc.length > 14) {
    // Group into weekly buckets when more than 16 days exist so every bar/label stays legible
    if (asc.length > 16) {
      const buckets = [];
      for (let i = 0; i < asc.length; i += 7) {
        const chunk = asc.slice(i, i + 7);
        const startLabel = formatDateKey(chunk[0].date, { month: 'short', day: 'numeric' });
        const sessions = chunk.reduce((s, d) => s + (Number(d.total_sessions) || 0), 0);
        const revenue = chunk.reduce((s, d) => s + (parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0), 0);
        buckets.push({ label: startLabel, value: sessions, revenue });
      }
      return buckets;
    }
    return asc.map(d => ({
      label: formatDateKey(d.date, { month: 'short', day: 'numeric' }),
      value: Number(d.total_sessions) || 0,
      revenue: (parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0),
    }));
  }

  return asc.map(d => ({
    label: formatDateKey(d.date, { weekday: 'short' }),
    value: Number(d.total_sessions) || 0,
    revenue: (parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0),
  }));
}

function PeakHoursGrid({ analytics }) {
  const hourCounts = new Array(24).fill(0);
  (analytics || []).forEach(day => {
    if (day.peak_hour != null && day.peak_hour >= 0 && day.peak_hour < 24) {
      hourCounts[day.peak_hour] += (Number(day.total_sessions) || 1);
    }
  });
  const totalWeighted = hourCounts.reduce((s, c) => s + c, 0);
  const maxCount = Math.max(...hourCounts, 1);

  return (
    <div className="cmd-panel p-5">
      <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
        <Clock className="w-5 h-5 text-[#F2F7FF]" />
        Peak Hours Heatmap
      </h2>
      {totalWeighted === 0 ? (
        <p className="text-sm text-[#BDD0E2] py-6 text-center">
          No Peak Hour Data Recorded For This Period. Run Daily Rollup To Populate.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-12 gap-1.5">
            {hourCounts.map((count, hour) => {
              const intensity = count / maxCount;
              const h = hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`;
              return (
                <div key={hour} className="flex flex-col items-center gap-1">
                  <div
                    className="w-full aspect-square rounded-sm transition-colors"
                    style={{
                      backgroundColor: intensity > 0
                        ? `rgba(16, 84, 174, ${0.18 + intensity * 0.82})`
                        : '#2A4560',
                    }}
                    title={`${h}: ${count} Sessions`}
                  />
                  {hour % 3 === 0 && (
                    <span className="text-xs text-[#BDD0E2]">{h}</span>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-2 mt-3">
            <span className="text-xs text-[#BDD0E2]">Less</span>
            {[0.18, 0.38, 0.58, 0.78, 1].map((opacity, i) => (
              <div key={i} className="w-3 h-3 rounded-sm" style={{ backgroundColor: `rgba(16, 84, 174, ${opacity})` }} />
            ))}
            <span className="text-xs text-[#BDD0E2]">More</span>
          </div>
        </>
      )}
    </div>
  );
}

function ActivityTrendLine({ dailyData }) {
  const data = dailyData || [];
  if (data.length < 2) {
    return (
      <div className="cmd-panel p-5">
        <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
          Activity Trend
        </h2>
        <p className="text-sm text-[#BDD0E2] py-6 text-center">Not Enough Data For Trend Visualization</p>
      </div>
    );
  }

  const maxVal = Math.max(...data.map(d => d.value), 1);
  const width = 400;
  const height = 120;
  const padding = 10;
  const usableW = width - padding * 2;
  const usableH = height - padding * 2;

  const points = data.map((d, i) => {
    const x = padding + (i / (data.length - 1)) * usableW;
    const y = padding + usableH - (d.value / maxVal) * usableH;
    return `${x},${y}`;
  });

  const areaPoints = [...points, `${padding + usableW},${padding + usableH}`, `${padding},${padding + usableH}`];
  const labelStride = Math.max(1, Math.ceil(data.length / 7));

  return (
    <div className="cmd-panel p-5">
      <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
        <TrendingUp className="w-5 h-5 text-[#F2F7FF]" />
        Activity Trend
      </h2>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ maxHeight: 140 }}>
        <defs>
          <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1054AE" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#1054AE" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <polygon points={areaPoints.join(' ')} fill="url(#trendGrad)" />
        <polyline points={points.join(' ')} fill="none" stroke="#1054AE" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {data.map((d, i) => {
          const x = padding + (i / (data.length - 1)) * usableW;
          const y = padding + usableH - (d.value / maxVal) * usableH;
          return <circle key={i} cx={x} cy={y} r="3.5" fill="#1054AE" stroke="#040D18" strokeWidth="1.5" />;
        })}
      </svg>
      <div className="flex justify-between mt-2 gap-1">
        {data.map((d, i) => (
          i % labelStride === 0 || i === data.length - 1 ? (
            <span key={i} className="text-xs text-[#BDD0E2]">{d.label}</span>
          ) : null
        ))}
      </div>
    </div>
  );
}

function StatCard({ title, value, subtitle, change, href }) {
  const hasChange = change !== undefined && change !== null;
  const isPositive = hasChange && change >= 0;

  const content = (
    <CommanderMetricCard
      label={title} value={value}
      className="text-2xl p-4 h-full transition-colors hover:border-[#5A7590]"
      footer={
        <>
          {subtitle && <p className="text-xs text-[#93A9C0] mt-0.5">{subtitle}</p>}
          {change === null ? (
            <p className="text-xs font-medium text-[#93A9C0] mt-1">No Prior Period Data</p>
          ) : hasChange ? (
            <p className={`text-xs font-semibold mt-1 ${isPositive ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
              {isPositive ? 'Up' : 'Down'} {Math.abs(change)}% Vs Prior Period
            </p>
          ) : null}
        </>
      }
    />
  );

  if (href) {
    return <Link href={href} className="block" aria-label={`${title}: Open Report`}>{content}</Link>;
  }
  return content;
}

function SimpleBarChart({ data, emptyMessage, unit = '' }) {
  const items = Array.isArray(data) ? data : [];
  if (items.length === 0) {
    return (
      <p className="text-sm text-[#BDD0E2] py-6 text-center">
        {emptyMessage || 'No Data Available For This Period'}
      </p>
    );
  }
  const maxValue = Math.max(...items.map(d => d.value), 1);

  return (
    <div className="space-y-2.5">
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`} className="flex items-center gap-3">
          <span className="text-xs text-[#BDD0E2] w-20 shrink-0 truncate" title={item.label}>{item.label}</span>
          <div className="flex-1 h-6 bg-[#132A42] rounded overflow-hidden">
            <div
              className="h-full bg-[#0C55C0] rounded transition-all duration-500"
              style={{ width: `${(item.value / maxValue) * 100}%` }}
            />
          </div>
          <span className="text-sm font-medium text-white w-16 text-right shrink-0">
            {item.value}{unit}
          </span>
        </div>
      ))}
    </div>
  );
}

function TopPlayersTable({ players }) {
  if (!Array.isArray(players) || players.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-[#BDD0E2]">
        No Player Activity Recorded Yet
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead>
          <tr className="border-b border-[#445E77]">
            <th className="text-left py-3 px-4 text-sm font-medium text-[#BDD0E2]">Player</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Sessions</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Hours</th>
            <th className="text-right py-3 px-4 text-sm font-medium text-[#BDD0E2]">Buy-Ins</th>
          </tr>
        </thead>
        <tbody>
          {players.map((player, index) => (
            <tr key={player.id || index} className="border-b border-[#445E77] last:border-b-0">
              <td className="py-3 px-4">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-[#0C55C0]/20 flex items-center justify-center">
                    <span className="text-sm font-medium text-[#F2F7FF]">{index + 1}</span>
                  </div>
                  <span className="font-medium text-white">{player.name}</span>
                </div>
              </td>
              <td className="text-right py-3 px-4 text-sm text-white">{player.sessions}</td>
              <td className="text-right py-3 px-4 text-sm text-white">{player.hours}h</td>
              <td className="text-right py-3 px-4 text-sm font-medium text-[#F2F7FF]">
                {player.buyins === null ? 'Not Tracked' : `$${player.buyins.toLocaleString()}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function currentStartKeyFor(period, customStart, today, spanDays) {
  return period === 'custom' ? customStart : addDaysToKey(today, -(spanDays - 1));
}

/** Business days of the period, newest first, that have no rollup row. */
export function missingRollupDays(range, rows, cap = 20) {
  if (!range || !isDateKey(range.start) || !isDateKey(range.end) || range.start > range.end) return [];
  const have = new Set((Array.isArray(rows) ? rows : []).map(d => String(d?.date || '').slice(0, 10)));
  const out = [];
  for (let key = range.end; key >= range.start && out.length < cap; key = addDaysToKey(key, -1)) {
    if (!have.has(key)) out.push(key);
  }
  return out;
}

const PERIOD_OPTIONS = [
  { key: 'week', label: '7 Days', days: 7 },
  { key: 'month', label: '30 Days', days: 30 },
  { key: 'quarter', label: '90 Days', days: 90 },
  { key: 'year', label: 'Year', days: 365 },
  { key: 'custom', label: 'Custom', days: 30 },
];

const SORT_OPTIONS = [
  { key: 'total_hours', label: 'Hours' },
  { key: 'total_visits', label: 'Visits' },
  { key: 'total_buyin', label: 'Buy-Ins' },
];

export default function AnalyticsPage() {
  useEffect(() => { busEmit.sessionStart('commander-analytics'); }, []);
  const router = useRouter();
  const venueTimeZone = useVenueTimeZone();

  const [staff, setStaff] = useState(null);
  const [venueId, setVenueId] = useState(null);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);
  const [period, setPeriod] = useState('week');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [playerSort, setPlayerSort] = useState('total_hours');
  const [loading, setLoading] = useState(true);
  const [rollingUp, setRollingUp] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [playersError, setPlayersError] = useState('');
  const [periodRange, setPeriodRange] = useState(null);
  const [toast, setToast] = useState(null);
  const [showRoomEconomics, setShowRoomEconomics] = useState(false);
  const [venueToday, setVenueToday] = useState('');
  const [currentPeriodDays, setCurrentPeriodDays] = useState([]);
  const analyticsSeqRef = useRef(0);
  const [stats, setStats] = useState({
    periodPlayerDays: 0,
    allTimeRoster: 0,
    totalSessions: 0,
    totalHours: 0,
    totalBuyins: 0,
    roomRevenue: 0,
    avgSessionLength: 0,
    peakHour: '--',
    playersChange: null,
    sessionsChange: null,
    hoursChange: null,
    buyinsChange: null,
    revenueChange: null,
    dailyData: [],
    topPlayers: [],
    gameTypeBreakdown: [],
    periodLabel: '',
  });

  useEffect(() => {
    const storedStaff = getStaffSession();
    if (!storedStaff) {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
      return;
    }
    try {
      const staffData = JSON.parse(storedStaff);
      if (!staffData?.venue_id) {
        router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        return;
      }
      setStaff(staffData);
      setVenueId(staffData.venue_id);
      const todayKey = businessDateKey(new Date());
      setVenueToday(todayKey);
      setCustomEnd(todayKey);
      setCustomStart(addDaysToKey(todayKey, -13));
    } catch {
      router.push('/commander/login').catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
    }
  }, [router]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const fetchAnalytics = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    if (period === 'custom' && (!isDateKey(customStart) || !isDateKey(customEnd) || customStart > customEnd)) {
      setLoadError('Please Select A Valid Custom Date Range');
      setLoading(false);
      return;
    }

    const seq = ++analyticsSeqRef.current;
    const isCurrent = () => !validSignal?.aborted && seq === analyticsSeqRef.current;
    const fetchOpts = validSignal ? { signal: validSignal } : {};
    setLoading(true);
    setLoadError('');

    try {
      const preset = PERIOD_OPTIONS.find(p => p.key === period) || PERIOD_OPTIONS[0];
      let dailyUrl;
      let spanDays = preset.days;
      if (period === 'custom') {
        spanDays = Math.max(1, diffDaysKeys(customStart, customEnd) + 1);
        const queryStart = addDaysToKey(customStart, -spanDays);
        dailyUrl = `/api/commander/analytics/daily?venue_id=${venueId}&start_date=${queryStart}&end_date=${customEnd}`;
      } else {
        dailyUrl = `/api/commander/analytics/daily?venue_id=${venueId}&days=${spanDays * 2}`;
      }

      const [dailyRes, playersRes] = await Promise.all([
        commanderFetch(dailyUrl, fetchOpts).catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
        commanderFetch(`/api/commander/analytics/players?venue_id=${venueId}&sort_by=${playerSort}&limit=10`, fetchOpts).catch((err) => { if (err?.name === 'AbortError') throw err; return null; }),
      ]);
      if (!isCurrent()) return;

      const dailyJson = dailyRes ? await readJson(dailyRes) : null;
      const playersJson = playersRes ? await readJson(playersRes) : null;
      if (!isCurrent()) return;

      if (!dailyRes || apiFailed(dailyRes, dailyJson)) {
        setLoadError(apiError(dailyRes, dailyJson, 'Analytics'));
        return;
      }

      const dailyPayload = apiData(dailyJson);
      const allDays = asArray(dailyPayload.analytics).length > 0
        ? asArray(dailyPayload.analytics)
        : asArray(dailyJson?.analytics);

      const resolvedToday = isDateKey(dailyPayload.today)
        ? dailyPayload.today
        : (isDateKey(dailyJson?.today) ? dailyJson.today : (venueToday || businessDateKey(new Date())));
      setVenueToday(resolvedToday);

      const playersPayload = apiData(playersJson);
      const players = playersRes && !apiFailed(playersRes, playersJson)
        ? (asArray(playersPayload.players).length > 0 ? asArray(playersPayload.players) : asArray(playersJson?.players))
        : [];
      const totalRoster = Number(playersPayload.total ?? playersJson?.total ?? players.length) || 0;
      setPlayersError(!playersRes || apiFailed(playersRes, playersJson) ? apiError(playersRes, playersJson, 'Top Players') : '');
      setPeriodRange({ start: currentStartKeyFor(period, customStart, resolvedToday, spanDays), end: period === 'custom' ? customEnd : resolvedToday });

      // Date-key partitioning (never index slicing!)
      const currentEndKey = period === 'custom' ? customEnd : resolvedToday;
      const currentStartKey = period === 'custom' ? customStart : addDaysToKey(resolvedToday, -(spanDays - 1));
      const prevEndKey = addDaysToKey(currentStartKey, -1);
      const prevStartKey = addDaysToKey(prevEndKey, -(spanDays - 1));

      const { currentPeriod, previousPeriod } = partitionAnalyticsPeriods(
        allDays,
        currentStartKey,
        currentEndKey,
        prevStartKey,
        prevEndKey
      );
      setCurrentPeriodDays(currentPeriod);

      const sumPeriod = (list) => {
        let sessions = 0;
        let playHours = 0;
        let buyin = 0;
        let playerDays = 0;
        let revenue = 0;
        for (const d of list) {
          sessions += Number(d.total_sessions) || 0;
          playHours += parseFloat(d.total_play_hours) || 0;
          buyin += Number(d.total_buyin) || 0;
          playerDays += Number(d.unique_players) || 0;
          revenue += (parseFloat(d.time_revenue) || 0)
            + (parseFloat(d.membership_revenue) || 0)
            + (parseFloat(d.tournament_fees) || 0);
        }
        return { sessions, playHours, buyin, playerDays, revenue };
      };

      const cur = sumPeriod(currentPeriod);
      const prev = sumPeriod(previousPeriod);

      const calcChange = (currentVal, prevVal) => {
        if (!prevVal || prevVal <= 0) return null;
        return Math.round(((currentVal - prevVal) / prevVal) * 100);
      };

      // Peak hour strictly from currentPeriod
      const peakHourWeights = {};
      currentPeriod.forEach(d => {
        if (d.peak_hour != null && d.peak_hour >= 0 && d.peak_hour < 24) {
          peakHourWeights[d.peak_hour] = (peakHourWeights[d.peak_hour] || 0) + (Number(d.total_sessions) || 1);
        }
      });
      let peakHour = '--';
      const peakEntries = Object.entries(peakHourWeights);
      if (peakEntries.length > 0) {
        const [topHourStr] = peakEntries.reduce((a, b) => (a[1] > b[1] ? a : b));
        const h = parseInt(topHourStr, 10);
        peakHour = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
      }

      // Game type breakdown from currentPeriod
      const nlheHours = currentPeriod.reduce((sum, d) => sum + (parseFloat(d.nlhe_hours) || 0), 0);
      const ploHours = currentPeriod.reduce((sum, d) => sum + (parseFloat(d.plo_hours) || 0), 0);
      const otherHours = currentPeriod.reduce((sum, d) => sum + (parseFloat(d.other_hours) || 0), 0);
      const gameTypeBreakdown = [];
      if (nlheHours > 0) gameTypeBreakdown.push({ label: 'NLHE', value: Math.round(nlheHours) });
      if (ploHours > 0) gameTypeBreakdown.push({ label: 'PLO', value: Math.round(ploHours) });
      if (otherHours > 0) gameTypeBreakdown.push({ label: 'Other', value: Math.round(otherHours) });

      const dailyData = buildPeriodChartData(currentPeriod, period);

      setStats({
        periodPlayerDays: cur.playerDays,
        allTimeRoster: totalRoster,
        totalSessions: cur.sessions,
        totalHours: Math.round(cur.playHours),
        totalBuyins: Math.round(cur.buyin),
        roomRevenue: Math.round(cur.revenue),
        avgSessionLength: cur.sessions > 0 ? Math.round((cur.playHours / cur.sessions) * 10) / 10 : 0,
        peakHour,
        playersChange: calcChange(cur.playerDays, prev.playerDays),
        sessionsChange: calcChange(cur.sessions, prev.sessions),
        hoursChange: calcChange(cur.playHours, prev.playHours),
        buyinsChange: calcChange(cur.buyin, prev.buyin),
        revenueChange: calcChange(cur.revenue, prev.revenue),
        dailyData,
        topPlayers: players.map(p => ({
          id: p.id || p.player_id,
          name: asObject(p.profiles).display_name || p.display_name || 'Guest Player',
          sessions: Number(p.total_visits) || 0,
          hours: Math.round(parseFloat(p.total_hours) || 0),
          buyins: p.total_buyin === null || p.total_buyin === undefined ? null : (Number(p.total_buyin) || 0),
        })),
        gameTypeBreakdown,
        periodLabel: `${formatDateKey(currentStartKey, { month: 'short', day: 'numeric' })} - ${formatDateKey(currentEndKey, { month: 'short', day: 'numeric', year: 'numeric' })}`,
      });
      setDataAsOf(new Date().toISOString());
    } catch (error) {
      if (error?.name === 'AbortError' || !isCurrent()) return;
      console.warn('Fetch analytics failed:', error);
      setLoadError('Could Not Load Analytics');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [venueId, period, customStart, customEnd, playerSort, venueToday]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchAnalytics(controller.signal);
    return () => controller.abort();
  }, [venueId, fetchAnalytics]);

  // Wrap callback so entity string from useCommanderSync is never passed as an argument
  useCommanderSync(venueId, () => fetchAnalytics(), { entities: ['tables', 'members', 'waitlist'] });

  // The rollup table is written only when someone asks for it, one business
  // day per request. Rolling up "today" alone left every earlier day of the
  // period blank forever, so this also fills the period's missing days
  // (newest first, 20 per press to stay inside the write rate limit).
  const handleRunDailyRollup = async () => {
    if (!venueId || rollingUp) return;
    setRollingUp(true);
    const todayKey = venueToday || businessDateKey(new Date());
    const targets = [...new Set([todayKey, ...missingRollupDays(periodRange, currentPeriodDays)])]
      .filter(key => key <= todayKey);
    let done = 0;
    let failure = '';
    try {
      for (const targetDate of targets) {
        const res = await commanderFetch('/api/commander/analytics/daily', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venue_id: venueId, date: targetDate }),
        });
        const json = await readJson(res);
        if (!res.ok || json?.success === false) {
          failure = extractErrorMsg(json, 'Failed To Run Daily Rollup');
          break;
        }
        done += 1;
      }
    } catch {
      failure = 'Failed To Run Daily Rollup';
    }
    if (failure) {
      setToast({ type: 'error', text: done > 0 ? `${failure}. ${done} Of ${targets.length} Days Were Updated.` : failure });
    } else {
      setToast({
        type: 'success',
        text: done === 1 ? `Daily Rollup Updated For ${formatDateKey(targets[0])}` : `Daily Rollup Updated For ${done} Days`,
      });
    }
    try {
      if (done > 0) await fetchAnalytics();
    } finally {
      setRollingUp(false);
    }
  };

  const handleExportCSV = () => {
    const header = [
      'Date', 'Sessions', 'Unique Players', 'Play Hours', 'Table Hours',
      'Total Buy-Ins', 'Time Revenue', 'Membership Revenue', 'Tournament Fees', 'Peak Hour',
    ];
    const rows = [...currentPeriodDays]
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
      .map(d => [
        d.date || '',
        d.total_sessions || 0,
        d.unique_players || 0,
        d.total_play_hours || 0,
        d.table_hours || 0,
        d.total_buyin || 0,
        d.time_revenue || 0,
        d.membership_revenue || 0,
        d.tournament_fees || 0,
        d.peak_hour ?? '',
      ].map(csvCell).join(','));

    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `analytics_${period}_${venueToday || businessDateKey(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setToast({ type: 'success', text: 'Analytics CSV Downloaded' });
  };

  const handlePrint = () => {
    const win = window.open('', '_blank', 'width=900,height=720');
    if (!win) {
      setToast({ type: 'error', text: 'Allow Pop-Ups For This Site To Print The Summary' });
      return;
    }
    const sortedRows = [...currentPeriodDays].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const tableRows = sortedRows.map(d => `
      <tr>
        <td>${escapeHtml(d.date)}</td>
        <td style="text-align:right">${escapeHtml(d.total_sessions || 0)}</td>
        <td style="text-align:right">${escapeHtml(d.unique_players || 0)}</td>
        <td style="text-align:right">${escapeHtml(d.total_play_hours || 0)}h</td>
        <td style="text-align:right">$${escapeHtml((Number(d.total_buyin) || 0).toLocaleString())}</td>
        <td style="text-align:right">$${escapeHtml(Math.round((parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0)).toLocaleString())}</td>
      </tr>
    `).join('');

    win.document.open();
    win.document.write(`<!doctype html><html><head><title>Analytics Executive Summary</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, Inter, sans-serif; color: #111827; padding: 24px; }
        h1 { margin: 0 0 4px; font-size: 22px; }
        .meta { color: #4B5563; margin-bottom: 20px; font-size: 13px; }
        .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px; }
        .card { border: 1px solid #D1D5DB; border-radius: 8px; padding: 12px; }
        .val { font-size: 20px; font-weight: 700; }
        .lbl { font-size: 12px; color: #6B7280; }
        table { width: 100%; border-collapse: collapse; font-size: 13px; }
        th, td { border-bottom: 1px solid #E5E7EB; padding: 8px; text-align: left; }
        th { background: #F9FAFB; font-weight: 600; }
      </style></head><body>
      <h1>Analytics Executive Summary</h1>
      <div class="meta">Period: ${escapeHtml(stats.periodLabel || period)}</div>
      <div class="grid">
        <div class="card"><div class="val">${escapeHtml(stats.periodPlayerDays)}</div><div class="lbl">Player-Days</div></div>
        <div class="card"><div class="val">${escapeHtml(stats.totalSessions)}</div><div class="lbl">Total Sessions</div></div>
        <div class="card"><div class="val">${escapeHtml(stats.totalHours)}h</div><div class="lbl">Total Hours</div></div>
        <div class="card"><div class="val">$${escapeHtml(stats.roomRevenue.toLocaleString())}</div><div class="lbl">Room Revenue</div></div>
      </div>
      <table>
        <thead><tr><th>Date</th><th style="text-align:right">Sessions</th><th style="text-align:right">Players</th><th style="text-align:right">Play Hours</th><th style="text-align:right">Buy-Ins</th><th style="text-align:right">Room Revenue</th></tr></thead>
        <tbody>${tableRows || '<tr><td colspan="6">No Daily Rows Recorded</td></tr>'}</tbody>
      </table>
      </body></html>`);
    win.document.close();
    setTimeout(() => { win.focus(); win.print(); }, 200);
  };

  const missingDays = missingRollupDays(periodRange, currentPeriodDays);

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (['week', 'month', 'quarter', 'year', 'custom'].includes(f.period)) setPeriod(f.period);
    if (isDateKey(f.customStart)) setCustomStart(f.customStart);
    if (isDateKey(f.customEnd)) setCustomEnd(f.customEnd);
    if (['total_hours', 'total_visits', 'total_buyin'].includes(f.playerSort)) setPlayerSort(f.playerSort);
  };

  const openQuickStatDrillDown = (label, val) => {
    const descDays = [...currentPeriodDays].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    setDrillDown({
      title: `${label} Daily Breakdown`,
      subtitle: `${stats.periodLabel || 'Selected Period'} (${descDays.length} Rolled-Up Days)`,
      value: String(val),
      columns: ['Date', 'Sessions', 'Player-Days', 'Play Hours', 'Buy-Ins', 'Room Revenue'],
      rows: descDays.slice(0, 45).map((d) => {
        const rev = (parseFloat(d.time_revenue) || 0) + (parseFloat(d.membership_revenue) || 0) + (parseFloat(d.tournament_fees) || 0);
        return [
          formatDateKey(d.date, { weekday: 'short', month: 'short', day: 'numeric' }),
          String(Number(d.total_sessions) || 0),
          String(Number(d.unique_players) || 0),
          `${(parseFloat(d.total_play_hours) || 0).toFixed(1)}h`,
          `$${Math.round(parseFloat(d.total_buyin) || 0).toLocaleString()}`,
          `$${Math.round(rev).toLocaleString()}`,
        ];
      }),
    });
  };

  if (!staff) {
    return (
      <CommanderLayout title="Analytics" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
        <div className="cmd-page flex items-center justify-center py-20">
          <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
        </div>
      </CobaltWorkspace>
    </CommanderLayout>
    );
  }

  return (
    <CommanderLayout title="Analytics" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Analytics"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />

      <div className="cmd-page min-h-screen bg-[#040D18] text-[#F2F7FF]">
        <PageBar
          title="Analytics"
          summary="Executive Performance Metrics, Period Comparisons, Game Breakdown, And Top Player Leaderboards."
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <SatinButton
            variant={showRoomEconomics ? 'primary' : 'secondary'}
            size="sm"
            pressed={showRoomEconomics}
            onClick={() => setShowRoomEconomics((prev) => !prev)}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <DollarSign className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Room Economics &amp; VIP Win-Back
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handleRunDailyRollup}
            disabled={rollingUp}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            {rollingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" aria-hidden="true" />}
            Run Daily Rollup
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handleExportCSV}
            disabled={currentPeriodDays.length === 0}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label="Export CSV"
          >
            <Download className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            CSV
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={handlePrint}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            aria-label="Print Summary"
          >
            <Printer className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            Print
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => fetchAnalytics()}
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
            aria-label="Refresh Analytics"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </PageBar>

        {toast && (
          <div className="max-w-6xl mx-auto px-4 pt-3">
            <div className={`px-4 py-2.5 rounded-xl text-sm font-medium ${
              toast.type === 'success'
                ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/30'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
            }`}>
              {toast.text}
            </div>
          </div>
        )}

        {/* Period selector + custom date range */}
        <CobaltSection title="Reporting Period" className="mx-4 my-3" data-report-filters="">
          <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm text-[#BDD0E2]">
            <Calendar className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <span>{stats.periodLabel || 'Selected Period'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {PERIOD_OPTIONS.map((p) => (
              <SatinChip
                key={p.key}
                selected={period === p.key}
                onClick={() => setPeriod(p.key)}
                className="min-h-[44px] px-3.5 py-2 text-sm font-medium"
              >
                {p.label}
              </SatinChip>
            ))}
          </div>
        </div>
        </CobaltSection>

        {period === 'custom' && (
          <div className="max-w-6xl mx-auto px-4 pt-3">
            <div className="cmd-panel p-3 flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="analytics-custom-start" className="block text-xs text-[#BDD0E2] mb-1">Start Date</label>
                <input
                  id="analytics-custom-start"
                  type="date"
                  value={customStart}
                  onChange={e => setCustomStart(e.target.value)}
                  className="px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white"
                />
              </div>
              <div>
                <label htmlFor="analytics-custom-end" className="block text-xs text-[#BDD0E2] mb-1">End Date</label>
                <input
                  id="analytics-custom-end"
                  type="date"
                  value={customEnd}
                  onChange={e => setCustomEnd(e.target.value)}
                  className="px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-sm text-white"
                />
              </div>
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => fetchAnalytics()}
                className="min-h-[44px] px-4 py-2 text-sm font-semibold"
              >
                Compare Range
              </SatinButton>
            </div>
          </div>
        )}

        <main className="max-w-6xl mx-auto px-4 py-6 space-y-6">
          <div className="space-y-2.5">
            <ReportFreshnessBar
              asOf={dataAsOf}
              timeZone={venueTimeZone || ''}
              onRefresh={() => fetchAnalytics()}
              refreshing={loading || rollingUp}
            />
            <ReportPresetsBar
              venueId={venueId}
              reportKey="analytics"
              currentFilters={{ period, customStart, customEnd, playerSort }}
              onApplyPreset={handleApplyPreset}
              boardPacketParams={{
                range: period === 'year' ? 'quarter' : period,
                start: period === 'custom' ? customStart : undefined,
                end: period === 'custom' ? customEnd : undefined,
              }}
            />
          </div>
          {showRoomEconomics && venueId && (
            <RoomEconomicsWinBackPanel
              venueId={venueId}
              defaultTab="economics"
              onClose={() => setShowRoomEconomics(false)}
              onCampaignQueued={(campaign) => {
                const count = Number(campaign?.total_targeted) || 0;
                setToast({
                  type: 'success',
                  text: `Queued VIP Win-Back Campaign For ${count} Players`,
                });
              }}
            />
          )}
          {venueId && <RoomIntelligencePanel venueId={venueId} />}
          {venueId && <MultiVenueRollupPanel />}
          {loading ? (
            <div className="flex justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF]" />
            </div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchAnalytics()} />
          ) : (
            <>
              {missingDays.length > 0 && (
                <div role="status" className="cmd-panel p-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-[#BDD0E2]">
                    {currentPeriodDays.length === 0
                      ? 'No Day In This Period Has Been Rolled Up Yet, So The Figures Below Read Zero.'
                      : `${missingDays.length}${missingDays.length >= 20 ? '+' : ''} Days In This Period Have Not Been Rolled Up And Are Not In The Figures Below.`}
                  </p>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={handleRunDailyRollup}
                    disabled={rollingUp}
                    className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
                  >
                    {rollingUp && <Loader2 className="w-4 h-4 animate-spin" />}
                    Roll Up Missing Days
                  </SatinButton>
                </div>
              )}

              {!playersError && currentPeriodDays.length === 0 && stats.allTimeRoster === 0 && stats.totalSessions === 0 && (
                <ReportEmptyState
                  id="analytics-empty"
                  icon={BarChart3}
                  title="Analytics Ready For Your Opening Day"
                  description="Executive Trends, Peak-Hour Heatmaps, And Top Player Leaderboards Populate Automatically As Soon As Your First Tables And Members Are Active."
                  steps={[
                    'Open A Cash Table Or Schedule A Tournament From The Dashboard.',
                    'Enroll Players In The Member Directory And Start Timed Sessions.',
                    'Run Daily Rollup After Your First Shift To Lock In Trend Comparisons.',
                  ]}
                  actionLabel="Open Floor Map"
                  actionHref="/commander/floor"
                  secondaryActionLabel="Run Daily Rollup"
                  onSecondaryAction={handleRunDailyRollup}
                />
              )}

              {/* Executive KPI Grid with Deep-Links */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <StatCard
                  title="Player-Days"
                  subtitle={`${stats.allTimeRoster} All-Time Roster`}
                  value={stats.periodPlayerDays.toLocaleString()}
                  change={stats.playersChange}
                  href="/commander/reports/player-activity"
                />
                <StatCard
                  title="Total Sessions"
                  value={stats.totalSessions.toLocaleString()}
                  change={stats.sessionsChange}
                  href="/commander/reports/player-activity"
                />
                <StatCard
                  title="Total Hours"
                  value={`${stats.totalHours.toLocaleString()}h`}
                  change={stats.hoursChange}
                  href="/commander/reports/table-utilization"
                />
                <StatCard
                  title="Total Buy-Ins"
                  value={`$${stats.totalBuyins.toLocaleString()}`}
                  change={stats.buyinsChange}
                  href="/commander/reports/daily-summary"
                />
                <StatCard
                  title="Room Revenue"
                  subtitle="Time, Dues, Fees"
                  value={`$${stats.roomRevenue.toLocaleString()}`}
                  change={stats.revenueChange}
                  href="/commander/reports/revenue"
                />
              </div>

              {/* Charts Row */}
              <div className="grid md:grid-cols-2 gap-6">
                <div className="cmd-panel p-5">
                  <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
                    <BarChart3 className="w-5 h-5 text-[#F2F7FF]" />
                    Sessions By Period
                  </h2>
                  <SimpleBarChart
                    data={stats.dailyData}
                    emptyMessage="No Session Data For Selected Period"
                  />
                </div>

                <div className="cmd-panel p-5">
                  <h2 className="text-base font-semibold text-white mb-4 flex items-center gap-2">
                    <Trophy className="w-5 h-5 text-[#F2F7FF]" />
                    Game Type Breakdown
                  </h2>
                  <SimpleBarChart
                    data={stats.gameTypeBreakdown}
                    unit="h"
                    emptyMessage="No Game Hours Categorized For Selected Period"
                  />
                </div>
              </div>

              {/* Quick Stats (period-consistent math) */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: 'Avg Session', value: `${stats.avgSessionLength}h` },
                  { label: 'Peak Hour', value: stats.peakHour },
                  { label: 'Avg Buy-In', value: `$${stats.totalSessions > 0 ? Math.round(stats.totalBuyins / stats.totalSessions).toLocaleString() : 0}` },
                  { label: 'Sessions Per Player-Day', value: stats.periodPlayerDays > 0 ? (stats.totalSessions / stats.periodPlayerDays).toFixed(1) : '0.0' },
                ].map((tile) => (
                  <div
                    key={tile.label}
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect ${tile.label} Breakdown`}
                    onClick={() => openQuickStatDrillDown(tile.label, tile.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openQuickStatDrillDown(tile.label, tile.value);
                      }
                    }}
                    className="cmd-panel p-4 text-center cursor-pointer hover:border-[#1054AE] transition-colors"
                  >
                    <p className="text-2xl font-bold text-white">{tile.value}</p>
                    <p className="text-sm text-[#BDD0E2]">{tile.label}</p>
                  </div>
                ))}
              </div>

              {/* Top Players with Sort Toggle */}
              <div className="cmd-panel">
                <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Users className="w-5 h-5 text-[#F2F7FF]" />
                    Top Players (All-Time Roster: {stats.allTimeRoster})
                  </h2>
                  <div className="flex items-center gap-1.5">
                    {SORT_OPTIONS.map(opt => (
                      <SatinChip
                        key={opt.key}
                        selected={playerSort === opt.key}
                        onClick={() => setPlayerSort(opt.key)}
                        className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
                      >
                        {opt.label}
                      </SatinChip>
                    ))}
                  </div>
                </div>
                {playersError
                  ? <div className="p-4"><LoadError message={playersError} onRetry={() => fetchAnalytics()} /></div>
                  : <TopPlayersTable players={stats.topPlayers} />}
              </div>

              {/* Peak Hours (currentPeriod ONLY) + Activity Trend */}
              <div className="grid md:grid-cols-2 gap-6">
                <PeakHoursGrid analytics={currentPeriodDays} />
                <ActivityTrendLine dailyData={stats.dailyData} />
              </div>
            </>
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
      </div>
    </CobaltWorkspace>
    </CommanderLayout>
  );
}
