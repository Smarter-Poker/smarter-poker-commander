/**
 * Player Activity Report
 * /commander/reports/player-activity
 * Passes required venue_id to /api/commander/members, reads real columns
 * (last_visit, total_visits, membership_tier), derives true session durations &
 * game preferences, supports pagination, member drill-down, CSV & Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Star, Loader2, BarChart3, Repeat, ChevronDown, Search, RefreshCw, Download, Printer,
  ExternalLink, Users,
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
import { addDaysToKey, businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';
import { computeCompToRevenueRatio } from '../../../src/lib/commander/churnOutreach';
import ReportFreshnessBar from '../../../src/components/commander/reports/ReportFreshnessBar';
import ReportPresetsBar from '../../../src/components/commander/reports/ReportPresetsBar';
import ReportEmptyState from '../../../src/components/commander/reports/ReportEmptyState';
import { HARDWARE_SCAN_EVENT, isMemberCardScan } from '../../../src/lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../src/lib/commander/scanFeedback';

const KpiDrillDownDialog = dynamic(
  () => import('../../../src/components/commander/reports/KpiDrillDownDialog'),
  { ssr: false }
);

const RANGES = [
  { value: '7d', label: '7 Days', days: 7 },
  { value: '30d', label: '30 Days', days: 30 },
  { value: '90d', label: '90 Days', days: 90 },
  { value: '1y', label: '1 Year', days: 365 },
  { value: 'custom', label: 'Custom', days: 30 },
];

const PAGE_SIZE = 50;

function deriveSessionMinutes(session) {
  if (!session) return 0;
  if (session.started_at && session.ended_at) {
    const mins = (new Date(session.ended_at).getTime() - new Date(session.started_at).getTime()) / 60000;
    if (Number.isFinite(mins) && mins > 0) return Math.round(mins);
  }
  const alloc = asNumber(session.time_allocated_minutes, 0) + asNumber(session.time_added_minutes, 0);
  if (alloc > 0) return Math.round(alloc);
  return Math.max(0, Math.round(asNumber(session.duration_minutes, 0)));
}

function memberFullName(p) {
  if (!p) return 'Unknown Player';
  if (p.name && String(p.name).trim()) return String(p.name).trim();
  const combined = `${p.first_name || ''} ${p.last_name || ''}`.trim();
  return combined || 'Unknown Player';
}

const COMP_ROI_STYLES = {
  healthy: {
    label: 'Healthy',
    badgeClass: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40',
  },
  elevated: {
    label: 'Elevated',
    badgeClass: 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40',
  },
  over_comped: {
    label: 'Over-Comped',
    badgeClass: 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40',
  },
};

export default function PlayerActivityReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-player-activity'); }, []);
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [players, setPlayers] = useState([]);
  const [analyticsPlayers, setAnalyticsPlayers] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [memberTotal, setMemberTotal] = useState(0);
  const [sessionsError, setSessionsError] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);
  const [dataAsOf, setDataAsOf] = useState(null);
  const [drillDown, setDrillDown] = useState(null);

  const [dateRange, setDateRange] = useState('30d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [sortBy, setSortBy] = useState('visits');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  // Scan Member Card QR -> Instant Player Activity Filter
  useEffect(() => {
    const vid = venueId || getStaffData()?.venue_id || null;
    if (!vid) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isMemberCardScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: vid, record_visit: false }),
        });
        const json = await readJson(res);
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          return;
        }
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim();
        if (fullName) {
          playScanTone('success');
          setSearch(fullName);
          setPage(1);
          recordScanTelemetry({
            venueId: vid,
            eventType: 'report_qr_filter',
            message: `Player Activity QR Filter: ${fullName}`,
            memberId: member.id,
          });
        }
      } catch {
        playScanTone('error');
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId]);
  const [expandedPlayer, setExpandedPlayer] = useState(null);

  useEffect(() => {
    try {
      const s = getStaffData();
      if (s?.venue_id) setVenueId(s.venue_id);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
    setStaffChecked(true);
  }, []);

  useEffect(() => {
    if (today) {
      setCustomEnd((prev) => prev || today);
      setCustomStart((prev) => prev || addDaysToKey(today, -29));
    }
  }, [today]);

  const fetchData = useCallback(async (signal) => {
    if (!staffChecked) return;
    if (!venueId) {
      setLoading(false);
      setLoadError('Missing Venue Context. Please Sign In Again.');
      return;
    }

    setLoading(true);
    try {
      const apiSort = sortBy === 'name' ? 'name' : sortBy === 'visits' ? 'visits' : 'created_at';
      const apiDir = sortBy === 'name' ? 'asc' : 'desc';

      const [membersRes, sessionsRes, gamesRes, analyticsRes] = await Promise.all([
        commanderFetch(`/api/commander/members?venue_id=${venueId}&sort=${apiSort}&dir=${apiDir}&limit=500`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/time-billing/sessions?venue_id=${venueId}&limit=200`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/games/venue/${venueId}`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/analytics/players?venue_id=${venueId}&limit=500`, { signal }).catch(() => null),
      ]);
      if (signal?.aborted) return;

      const membersJson = membersRes ? await readJson(membersRes) : null;
      if (!membersRes || apiFailed(membersRes, membersJson)) {
        setPlayers([]);
        setSessions([]);
        setLoadError(apiError(membersRes, membersJson, 'Player Activity'));
        return;
      }

      const memberList = asArray(apiData(membersJson).members);
      const loadedMembers = memberList.length > 0 ? memberList : asArray(membersJson?.data);
      setPlayers(loadedMembers);
      setMemberTotal(Math.max(asNumber(apiData(membersJson).total, 0), loadedMembers.length));

      // A failed session read is reported as unavailable. It used to leave the
      // last list (or an empty one) on screen, which printed "0m" as if measured.
      const sessionsJson = sessionsRes ? await readJson(sessionsRes) : null;
      if (!sessionsRes || apiFailed(sessionsRes, sessionsJson)) {
        setSessions([]);
        setSessionsError(apiError(sessionsRes, sessionsJson, 'Player Sessions'));
      } else {
        const list = Array.isArray(sessionsJson?.data)
          ? sessionsJson.data
          : asArray(apiData(sessionsJson).sessions);
        setSessions(list);
        setSessionsError('');
      }

      if (gamesRes && gamesRes.ok) {
        const gamesJson = await readJson(gamesRes);
        const list = asArray(apiData(gamesJson).games);
        setGames(list.length > 0 ? list : asArray(gamesJson?.data));
      }

      if (analyticsRes && analyticsRes.ok) {
        const analyticsJson = await readJson(analyticsRes);
        const list = asArray(apiData(analyticsJson).players);
        setAnalyticsPlayers(list);
      } else {
        setAnalyticsPlayers([]);
      }

      setDataAsOf(new Date().toISOString());
      setLoadError('');
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoadError('Could Not Load Player Activity');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [staffChecked, venueId, sortBy]);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    return () => controller.abort();
  }, [fetchData]);

  useCommanderSync(venueId || '', () => fetchData(), {
    entities: ['tables', 'waitlist', 'cashier', 'tournaments'],
  });

  useEffect(() => {
    setPage(1);
  }, [search, sortBy, dateRange]);

  // Build table_number -> game label map from live venue games
  const tableGameMap = useMemo(() => {
    const map = {};
    games.forEach((g) => {
      const tNum = g.table_number ?? g.commander_tables?.table_number;
      if (tNum !== undefined && tNum !== null) {
        const label = `${String(g.game_type || 'NLHE').toUpperCase()} ${g.stakes || ''}`.trim();
        map[String(tNum)] = label;
      }
    });
    return map;
  }, [games]);

  // Date window keys in venue timezone (hydration-safe via useBusinessToday)
  const windowBounds = useMemo(() => {
    if (!today) return { startKey: '', endKey: '' };
    if (dateRange === 'custom' && isDateKey(customStart) && isDateKey(customEnd)) {
      return { startKey: customStart, endKey: customEnd };
    }
    const cfg = RANGES.find((r) => r.value === dateRange) || RANGES[1];
    return { startKey: addDaysToKey(today, -(cfg.days - 1)), endKey: today };
  }, [today, dateRange, customStart, customEnd]);

  const inRange = useCallback((ts) => {
    if (!ts || !windowBounds.startKey) return false;
    const key = businessDateKey(new Date(ts), venueTimeZone);
    if (!key) return false;
    return key >= windowBounds.startKey && key <= windowBounds.endKey;
  }, [windowBounds, venueTimeZone]);

  const thirtyDaysAgoKey = today ? addDaysToKey(today, -29) : '';

  const metrics = useMemo(() => {
    const activeInPeriod = players.filter((p) => inRange(p.last_visit));
    const regulars = players.filter((p) => asNumber(p.total_visits, 0) >= 5);
    const vips = players.filter((p) => {
      const tier = String(p.membership_tier || '').toLowerCase();
      return tier === 'vip' || tier === 'gold' || tier === 'platinum' || asNumber(p.total_visits, 0) >= 20;
    });
    const newRecent = players.filter((p) => {
      if (!p.created_at || !thirtyDaysAgoKey) return false;
      const key = businessDateKey(new Date(p.created_at), venueTimeZone);
      return Boolean(key && key >= thirtyDaysAgoKey);
    });

    const recentSessions = sessions.filter((s) => inRange(s.started_at));
    const sessionMins = recentSessions.map(deriveSessionMinutes).filter((m) => m > 0);
    const avgSessionMinutes = sessionMins.length > 0
      ? Math.round(sessionMins.reduce((a, b) => a + b, 0) / sessionMins.length)
      : null;

    // Table and game activity for the SAME window as the cards above. It used
    // to count every loaded session regardless of the range, so "0 Active" sat
    // beside dozens of sessions from months earlier.
    const gamePrefs = {};
    recentSessions.forEach((s) => {
      const label = s.game_type
        ? `${String(s.game_type).toUpperCase()} ${s.stakes || ''}`.trim()
        : (tableGameMap[String(s.table_number)] || (s.table_number ? `Table ${s.table_number} Cash` : 'Cash Table'));
      gamePrefs[label] = (gamePrefs[label] || 0) + 1;
    });
    const sortedGames = Object.entries(gamePrefs).sort((a, b) => b[1] - a[1]);
    const totalGameSessions = sortedGames.reduce((sum, [, c]) => sum + c, 0);

    // Visit frequency distribution using REAL column total_visits
    const freqBuckets = { '0-1': 0, '2-5': 0, '6-10': 0, '11-20': 0, '20+': 0 };
    players.forEach((p) => {
      const v = asNumber(p.total_visits, 0);
      if (v <= 1) freqBuckets['0-1']++;
      else if (v <= 5) freqBuckets['2-5']++;
      else if (v <= 10) freqBuckets['6-10']++;
      else if (v <= 20) freqBuckets['11-20']++;
      else freqBuckets['20+']++;
    });

    return {
      activeInPeriod: activeInPeriod.length,
      regulars: regulars.length,
      vips: vips.length,
      newRecent: newRecent.length,
      avgSessionMinutes,
      periodSessions: recentSessions.length,
      sortedGames,
      totalGameSessions,
      freqBuckets,
    };
  }, [players, sessions, inRange, thirtyDaysAgoKey, venueTimeZone, tableGameMap]);

  const sortedFilteredPlayers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = players.filter((p) => {
      if (!q) return true;
      return memberFullName(p).toLowerCase().includes(q)
        || String(p.member_number || '').toLowerCase().includes(q)
        || String(p.phone || '').toLowerCase().includes(q);
    });

    const copy = [...list];
    if (sortBy === 'visits') {
      copy.sort((a, b) => asNumber(b.total_visits, 0) - asNumber(a.total_visits, 0));
    } else if (sortBy === 'recent') {
      copy.sort((a, b) => {
        const ta = a.last_visit ? new Date(a.last_visit).getTime() : 0;
        const tb = b.last_visit ? new Date(b.last_visit).getTime() : 0;
        return tb - ta;
      });
    } else if (sortBy === 'name') {
      copy.sort((a, b) => memberFullName(a).localeCompare(memberFullName(b)));
    }
    return copy;
  }, [players, search, sortBy]);

  const totalPages = Math.max(1, Math.ceil(sortedFilteredPlayers.length / PAGE_SIZE));
  const paginatedPlayers = sortedFilteredPlayers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const getPlayerSessions = useCallback(
    (playerId) => sessions.filter((s) => s.member_id === playerId || s.player_id === playerId).slice(0, 10),
    [sessions]
  );

  // Map comp-to-revenue metrics from /api/commander/analytics/players (with local fallback from member/session totals)
  const analyticsByMember = useMemo(() => {
    const map = new Map();
    for (const row of analyticsPlayers) {
      if (row?.member_id) map.set(String(row.member_id), row);
      if (row?.id && String(row.id).startsWith('member:')) {
        map.set(String(row.id).slice(7), row);
      }
    }
    return map;
  }, [analyticsPlayers]);

  const getPlayerCompRoi = useCallback((p) => {
    const apiRow = p?.id ? analyticsByMember.get(String(p.id)) : null;
    if (apiRow && apiRow.comp_roi_status && Number.isFinite(Number(apiRow.comp_to_revenue_pct))) {
      return {
        comp_to_revenue_pct: Number(apiRow.comp_to_revenue_pct),
        status: apiRow.comp_roi_status,
      };
    }
    const memberTimeRev = sessions
      .filter((s) => s.member_id === p.id || s.player_id === p.id)
      .reduce((sum, s) => sum + asNumber(s.amount_paid ?? s.total_charge, 0), 0);
    return computeCompToRevenueRatio({
      compsIssued: asNumber(p.comp_lifetime_earned, 0),
      timeRevenue: memberTimeRev,
    });
  }, [analyticsByMember, sessions]);

  const handleApplyPreset = (filters) => {
    const f = asObject(filters);
    if (RANGES.some((r) => r.value === f.dateRange)) setDateRange(f.dateRange);
    if (['visits', 'recent', 'name'].includes(f.sortBy)) setSortBy(f.sortBy);
    if (typeof f.search === 'string') setSearch(f.search);
    if (isDateKey(String(f.customStart || ''))) setCustomStart(String(f.customStart));
    if (isDateKey(String(f.customEnd || ''))) setCustomEnd(String(f.customEnd));
  };

  const openKpiDrillDown = (kpiKey, label, value) => {
    let subset = players;
    if (kpiKey === 'active') subset = players.filter((p) => inRange(p.last_visit));
    else if (kpiKey === 'regulars') subset = players.filter((p) => asNumber(p.total_visits, 0) >= 5);
    else if (kpiKey === 'vips') {
      subset = players.filter((p) => {
        const tier = String(p.membership_tier || '').toLowerCase();
        return tier === 'vip' || tier === 'gold' || tier === 'platinum' || asNumber(p.total_visits, 0) >= 20;
      });
    } else if (kpiKey === 'new') {
      subset = players.filter((p) => {
        if (!p.created_at || !thirtyDaysAgoKey) return false;
        const key = businessDateKey(new Date(p.created_at), venueTimeZone);
        return Boolean(key && key >= thirtyDaysAgoKey);
      });
    }
    setDrillDown({
      title: `${label} Drill-Down`,
      subtitle: `Period: ${rangeLabel} · Showing Up To 25 Members`,
      value: String(value),
      columns: ['Player', 'Tier', 'Visits', 'Comp / Rev', 'Last Visit'],
      rows: subset.slice(0, 25).map((p) => {
        const roi = getPlayerCompRoi(p);
        const roiStyle = COMP_ROI_STYLES[roi.status] || COMP_ROI_STYLES.healthy;
        return [
          memberFullName(p),
          String(p.membership_tier || 'Standard'),
          String(asNumber(p.total_visits, 0)),
          `${roi.comp_to_revenue_pct}% (${roiStyle.label})`,
          fmtVenueDate(p.last_visit, { month: 'short', day: 'numeric' }),
        ];
      }),
    });
  };

  const avgSessionLabel = sessionsError
    ? 'Unavailable'
    : metrics.avgSessionMinutes === null ? 'No Sessions' : `${metrics.avgSessionMinutes}m`;
  const fmtVenueDate = (ts, options) => {
    if (!ts) return '--';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '--';
    try {
      return d.toLocaleDateString('en-US', { ...options, timeZone: venueTimeZone || undefined });
    } catch {
      return d.toLocaleDateString('en-US', options);
    }
  };
  // The session feed returns the newest 200. When the oldest of them is still
  // inside the window, older sessions in the window were not loaded.
  const sessionsCapped = sessions.length >= 200 && inRange(sessions[sessions.length - 1]?.started_at);

  const rangeLabel = dateRange === 'custom'
    ? `${windowBounds.startKey || '--'} To ${windowBounds.endKey || '--'}`
    : (RANGES.find((r) => r.value === dateRange)?.label || '30 Days');

  const handleExportCsv = () => {
    downloadCsv({
      filename: `player-activity-${dateRange}-${today || 'export'}.csv`,
      headers: ['Rank', 'Player', 'Member Number', 'Tier', 'Total Visits', 'Comp-To-Revenue %', 'Comp ROI Status', 'Member Since', 'Last Visit', 'Phone', 'Email'],
      rows: sortedFilteredPlayers.map((p, idx) => {
        const roi = getPlayerCompRoi(p);
        return [
          idx + 1,
          memberFullName(p),
          p.member_number || '',
          p.membership_tier || 'standard',
          asNumber(p.total_visits, 0),
          `${roi.comp_to_revenue_pct}%`,
          (COMP_ROI_STYLES[roi.status] || COMP_ROI_STYLES.healthy).label,
          p.created_at ? businessDateKey(new Date(p.created_at), venueTimeZone) : '',
          p.last_visit ? businessDateKey(new Date(p.last_visit), venueTimeZone) : '',
          p.phone || '',
          p.email || '',
        ];
      }),
    });
  };

  const handlePrint = () => {
    openPrintReport({
      title: 'Player Activity Report',
      subtitle: `Period: ${rangeLabel} - Sorted By ${sortBy === 'visits' ? 'Most Visits' : sortBy === 'recent' ? 'Most Recent' : 'Name'}`,
      venueName,
      summaryPairs: [
        { label: 'Total Members', value: String(memberTotal) },
        { label: 'Active In Period', value: String(metrics.activeInPeriod) },
        { label: 'Regulars (5+)', value: String(metrics.regulars) },
        { label: 'Avg Session', value: avgSessionLabel },
      ],
      sections: [
        {
          title: `Player Roster (${sortedFilteredPlayers.length} Shown)`,
          headers: ['#', 'Player', 'Tier', 'Visits', 'Member Since', 'Last Visit'],
          rows: sortedFilteredPlayers.slice(0, 150).map((p, idx) => [
            String(idx + 1),
            memberFullName(p),
            p.membership_tier || 'Standard',
            String(asNumber(p.total_visits, 0)),
            p.created_at ? businessDateKey(new Date(p.created_at), venueTimeZone) : '--',
            p.last_visit ? businessDateKey(new Date(p.last_visit), venueTimeZone) : '--',
          ]),
        },
      ],
    });
  };

  return (
    <CommanderLayout title="Player Activity" backHref="/commander/reports">
      <CobaltWorkspace section="reports">
      <SEOHead
        title="Commander - Player Activity"
        description="Club Commander Poker Room Player Activity Report."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans">
        <PageBar
          title="Player Activity"
          summary="How Your Players Are Playing Over The Chosen Range: Total Members, Active Players, Regulars With Five Or More Visits, VIPs, New Players, And Average Session Length. Search, Sort, Drill Into Member Profiles, Or Export CSV."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {players.length > 0 && (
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
              aria-label="Refresh Player Activity"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          </div>
        </PageBar>

        {/* Date Range Strip */}
        <CobaltSection title="Reporting Period" className="mx-4 my-3" data-report-filters="">
          <div className="space-y-3">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <SatinChip
                key={r.value}
                selected={dateRange === r.value}
                onClick={() => setDateRange(r.value)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold whitespace-nowrap"
              >
                {r.label}
              </SatinChip>
            ))}
          </div>
          {dateRange === 'custom' && (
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

          <ReportFreshnessBar
            asOf={dataAsOf}
            timeZone={venueTimeZone || ''}
            rolloverHour={0}
            onRefresh={() => fetchData()}
            refreshing={loading}
          />

          <ReportPresetsBar
            venueId={venueId}
            reportKey="player_activity"
            currentFilters={{ dateRange, sortBy, search, customStart, customEnd }}
            onApplyPreset={handleApplyPreset}
            boardPacketParams={{
              range: dateRange === '7d' ? 'week' : dateRange === '90d' ? 'quarter' : dateRange === 'custom' ? 'custom' : 'month',
              start: customStart,
              end: customEnd,
            }}
          />
        </div>
        </CobaltSection>

        <main className="px-4 pb-8 space-y-5">
          {loading ? (
            <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin text-[#F2F7FF] mx-auto" /></div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchData()} />
          ) : (
            <>
              {/* KPI Cards */}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                {[
                  { key: 'all', label: 'Total Members', value: memberTotal },
                  { key: 'active', label: 'Active (Period)', value: metrics.activeInPeriod },
                  { key: 'regulars', label: 'Regulars (5+)', value: metrics.regulars },
                  { key: 'vips', label: 'VIP Cohort', value: metrics.vips },
                  { key: 'new', label: 'New (30 Days)', value: metrics.newRecent },
                  { key: 'active', label: 'Avg Session', value: avgSessionLabel },
                ].map((kpi) => (
                  <CommanderMetricCard
                    key={kpi.label}
                    className="p-3.5 text-xl cursor-pointer hover:border-[#1054AE] transition-colors"
                    label={kpi.label}
                    value={kpi.value}
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect ${kpi.label} Breakdown`}
                    onClick={() => openKpiDrillDown(kpi.key, kpi.label, kpi.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openKpiDrillDown(kpi.key, kpi.label, kpi.value);
                      }
                    }}
                  />
                ))}
              </div>

              {(memberTotal > players.length || sessionsError || sessionsCapped) && (
                <div role="status" className="cmd-panel px-4 py-3 text-xs text-[#BDD0E2] space-y-1">
                  {memberTotal > players.length && (
                    <p>Showing The First {players.length} Of {memberTotal} Members. Cohort Counts And The Leaderboard Cover The Loaded Members.</p>
                  )}
                  {sessionsError && (
                    <p className="text-[#FCA5A5] font-semibold">{sessionsError}. Session Length And Table Activity Are Unavailable.</p>
                  )}
                  {!sessionsError && sessionsCapped && (
                    <p>Session Figures Use The Latest 200 Sessions In This Range.</p>
                  )}
                </div>
              )}

              {/* Game Preferences + Visit Frequency */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4">
                  <h2 className="font-semibold text-white text-sm mb-3 flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-[#F2F7FF]" /> Table & Game Activity ({rangeLabel})
                  </h2>
                  {metrics.sortedGames.length === 0 ? (
                    <p className="text-sm text-[#BDD0E2] text-center py-4">
                      {sessionsError ? 'Session Data Is Unavailable' : 'No Sessions In This Period'}
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {metrics.sortedGames.slice(0, 6).map(([game, count]) => {
                        const pct = metrics.totalGameSessions > 0 ? Math.round((count / metrics.totalGameSessions) * 100) : 0;
                        return (
                          <div key={game}>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-[#F2F7FF] font-medium">{game}</span>
                              <span className="text-[#BDD0E2]">{count} Sessions ({pct}%)</span>
                            </div>
                            <div className="w-full bg-[#132A42] rounded-full h-2">
                              <div className="bg-[#0C55C0] h-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] p-4">
                  <h2 className="font-semibold text-white text-sm mb-3 flex items-center gap-2">
                    <Repeat className="w-4 h-4 text-[#F2F7FF]" /> Lifetime Visit Frequency
                  </h2>
                  <div className="space-y-2.5">
                    {Object.entries(metrics.freqBuckets).map(([label, count]) => {
                      const pct = players.length > 0 ? Math.round((count / players.length) * 100) : 0;
                      return (
                        <div key={label}>
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-[#F2F7FF] font-medium">{label} Visits</span>
                            <span className="text-[#BDD0E2]">{count} ({pct}%)</span>
                          </div>
                          <div className="w-full bg-[#132A42] rounded-full h-2">
                            <div className="bg-[#1054AE] h-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Player Leaderboard */}
              <div className="bg-[#0A1829] rounded-2xl border border-[#445E77] overflow-hidden">
                <div className="p-4 border-b border-[#445E77] flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold text-white text-sm">
                    Player Leaderboard ({sortedFilteredPlayers.length})
                  </h2>
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search Player Or ID..."
                        aria-label="Search Players"
                        className="pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] w-48"
                      />
                    </div>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value)}
                      aria-label="Sort Players By"
                      className="px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
                    >
                      <option value="visits">Most Visits</option>
                      <option value="recent">Most Recent</option>
                      <option value="name">Name (A-Z)</option>
                    </select>
                  </div>
                </div>

                <div className="px-4 py-2.5 bg-[#132A42]/50 grid grid-cols-12 text-xs text-[#BDD0E2] font-semibold uppercase">
                  <span className="col-span-1">#</span>
                  <span className="col-span-3">Player</span>
                  <span className="col-span-2 text-center">Visits</span>
                  <span className="col-span-2 text-center">Comp / Rev</span>
                  <span className="col-span-2 text-center">Member Since</span>
                  <span className="col-span-2 text-right">Last Visit</span>
                </div>

                <div className="divide-y divide-[#445E77]">
                  {paginatedPlayers.map((p, idx) => {
                    const rank = (page - 1) * PAGE_SIZE + idx + 1;
                    const name = memberFullName(p);
                    const visits = asNumber(p.total_visits, 0);
                    const tier = p.membership_tier || 'Standard';
                    const roi = getPlayerCompRoi(p);
                    const roiStyle = COMP_ROI_STYLES[roi.status] || COMP_ROI_STYLES.healthy;
                    const isExpanded = expandedPlayer === p.id;
                    const playerSessions = isExpanded ? getPlayerSessions(p.id) : [];

                    return (
                      <div key={p.id}>
                        <SatinButton
                          variant="ghost"
                          onClick={() => setExpandedPlayer(isExpanded ? null : p.id)}
                          aria-expanded={isExpanded}
                          className="w-full px-4 py-3 grid grid-cols-12 items-center text-left rounded-none border-0"
                        >
                          <span className="col-span-1 text-xs text-[#BDD0E2]">{rank}</span>
                          <span className="col-span-3 text-sm text-[#F2F7FF] font-medium truncate flex items-center gap-2 pr-2">
                            <span className="truncate">{name}</span>
                            {visits >= 20 && <Star className="w-3.5 h-3.5 text-[#F2F7FF] shrink-0" aria-hidden="true" />}
                          </span>
                          <span className="col-span-2 text-center text-sm font-bold text-white">{visits}</span>
                          <span className="col-span-2 text-center">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${roiStyle.badgeClass}`}>
                              {roi.comp_to_revenue_pct}% · {roiStyle.label}
                            </span>
                          </span>
                          <span className="col-span-2 text-center text-xs text-[#BDD0E2]">
                            {fmtVenueDate(p.created_at, { month: 'short', year: 'numeric' })}
                          </span>
                          <span className="col-span-2 text-right text-xs text-[#BDD0E2] flex items-center justify-end gap-1.5">
                            {fmtVenueDate(p.last_visit, { month: 'short', day: 'numeric' })}
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                          </span>
                        </SatinButton>

                        {isExpanded && (
                          <div className="px-4 pb-4 pt-2 bg-[#040D18] space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                              <div className="bg-[#0A1829] rounded-lg p-2.5 text-center border border-[#445E77]/60">
                                <p className="text-xs text-[#BDD0E2]">Phone</p>
                                <p className="text-xs font-semibold text-white mt-0.5">{p.phone || '--'}</p>
                              </div>
                              <div className="bg-[#0A1829] rounded-lg p-2.5 text-center border border-[#445E77]/60">
                                <p className="text-xs text-[#BDD0E2]">Email</p>
                                <p className="text-xs font-semibold text-white truncate mt-0.5">{p.email || '--'}</p>
                              </div>
                              <div className="bg-[#0A1829] rounded-lg p-2.5 text-center border border-[#445E77]/60">
                                <p className="text-xs text-[#BDD0E2]">Tier</p>
                                <p className="text-xs font-semibold text-[#F2F7FF] capitalize mt-0.5">{tier}</p>
                              </div>
                              <Link
                                href={`/commander/members/${p.id}`}
                                className="bg-[#0C55C0] hover:bg-[#0A4AA8] rounded-lg p-2.5 flex items-center justify-center gap-1.5 text-xs font-semibold text-white"
                              >
                                Open Profile <ExternalLink className="w-3.5 h-3.5" />
                              </Link>
                            </div>

                            {playerSessions.length > 0 ? (
                              <div>
                                <p className="text-xs text-[#BDD0E2] font-semibold uppercase mb-1.5">Recent Sessions</p>
                                <div className="space-y-1">
                                  {playerSessions.map((s) => {
                                    const mins = deriveSessionMinutes(s);
                                    const gameLabel = s.game_type
                                      ? `${String(s.game_type).toUpperCase()} ${s.stakes || ''}`.trim()
                                      : (tableGameMap[String(s.table_number)] || `Table ${s.table_number || '--'}`);
                                    return (
                                      <div key={s.id} className="flex items-center justify-between bg-[#0A1829] rounded-lg px-3 py-2 text-xs">
                                        <span className="text-white font-medium">{gameLabel}</span>
                                        <span className="text-[#F2F7FF]">{mins > 0 ? `${mins}m` : '--'}</span>
                                        <span className="text-[#BDD0E2]">
                                          {fmtVenueDate(s.started_at, { month: 'short', day: 'numeric' })}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            ) : (
                              <p className="text-xs text-[#BDD0E2] text-center py-2">No Session History Available</p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {paginatedPlayers.length === 0 && (
                    players.length === 0 ? (
                      <div className="p-4">
                        <ReportEmptyState
                          id="player-activity-empty"
                          icon={Users}
                          headingAs="h3"
                          compact
                          title="No Players Found"
                          description="Enroll Members Or Check In Walk-In Players To Unlock Cohort Analytics, Visit Frequency, And Comp-To-Revenue Ratios."
                          steps={[
                            'Register Your First Players In The Member Directory Or Import A CSV Roster.',
                            'Check Players In At The Desk Or Self-Check-In Kiosk When They Arrive.',
                            'Start Timed Seat Sessions To Measure Average Session Length And Game Preferences.',
                          ]}
                          actionLabel="Open Member Directory"
                          actionHref="/commander/members"
                        />
                      </div>
                    ) : (
                      <div className="py-10 text-center text-[#BDD0E2] text-sm">No Players Found</div>
                    )
                  )}
                </div>

                {/* Pagination */}
                {totalPages > 1 && (
                  <div className="px-4 py-3 border-t border-[#445E77] flex items-center justify-between text-xs text-[#BDD0E2]">
                    <span>
                      Page {page} Of {totalPages} ({sortedFilteredPlayers.length} Members)
                    </span>
                    <div className="flex gap-2">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
                      >
                        Previous
                      </SatinButton>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="min-h-[44px] px-3 py-1.5 text-xs font-semibold"
                      >
                        Next
                      </SatinButton>
                    </div>
                  </div>
                )}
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
