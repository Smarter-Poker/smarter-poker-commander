/**
 * Player Activity Report
 * /commander/reports/player-activity
 * Passes required venue_id to /api/commander/members, reads real columns
 * (last_visit, total_visits, membership_tier), derives true session durations &
 * game preferences, supports pagination, member drill-down, CSV & Print.
 */
import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Star, Loader2, BarChart3, Repeat, ChevronDown, Search, RefreshCw, Download, Printer,
  ExternalLink,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import PageBar from '../../../src/components/commander/shared/PageBar';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../src/lib/commander/apiShape';
import { addDaysToKey, businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import useVenueTimeZone, { useBusinessToday } from '../../../src/hooks/useVenueTimeZone';
import { downloadCsv, openPrintReport } from '../../../src/lib/commander/reportExport';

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

export default function PlayerActivityReport() {
  useEffect(() => { busEmit.sessionStart('commander-reports-player-activity'); }, []);
  const venueTimeZone = useVenueTimeZone();
  const today = useBusinessToday();

  const [players, setPlayers] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [memberTotal, setMemberTotal] = useState(0);
  const [sessionsError, setSessionsError] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [staffChecked, setStaffChecked] = useState(false);

  const [dateRange, setDateRange] = useState('30d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [sortBy, setSortBy] = useState('visits');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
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

      const [membersRes, sessionsRes, gamesRes] = await Promise.all([
        commanderFetch(`/api/commander/members?venue_id=${venueId}&sort=${apiSort}&dir=${apiDir}&limit=500`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/time-billing/sessions?venue_id=${venueId}&limit=200`, { signal }).catch(() => null),
        commanderFetch(`/api/commander/games/venue/${venueId}`, { signal }).catch(() => null),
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
      headers: ['Rank', 'Player', 'Member Number', 'Tier', 'Total Visits', 'Member Since', 'Last Visit', 'Phone', 'Email'],
      rows: sortedFilteredPlayers.map((p, idx) => [
        idx + 1,
        memberFullName(p),
        p.member_number || '',
        p.membership_tier || 'standard',
        asNumber(p.total_visits, 0),
        p.created_at ? businessDateKey(new Date(p.created_at), venueTimeZone) : '',
        p.last_visit ? businessDateKey(new Date(p.last_visit), venueTimeZone) : '',
        p.phone || '',
        p.email || '',
      ]),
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
      <SEOHead
        title="Commander - Player Activity"
        description="Club Commander Poker Room Player Activity Report."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-['Inter']">
        <PageBar
          title="Player Activity"
          summary="How Your Players Are Playing Over The Chosen Range: Total Members, Active Players, Regulars With Five Or More Visits, VIPs, New Players, And Average Session Length. Search, Sort, Drill Into Member Profiles, Or Export CSV."
          status={rangeLabel}
          className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
        >
          <div className="flex items-center gap-2 ml-auto">
            {players.length > 0 && (
              <>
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
                  className="min-h-[40px] px-3 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-semibold hover:bg-[#0A4AA8] flex items-center gap-1.5"
                >
                  <Printer className="w-4 h-4" /> Print
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => fetchData()}
              className="w-10 h-10 rounded-lg bg-[#132A42] border border-[#5A7590] flex items-center justify-center hover:bg-[#1B3753]"
              aria-label="Refresh Player Activity"
            >
              <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </PageBar>

        {/* Date Range Strip */}
        <div className="px-4 py-3 space-y-2">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {RANGES.map((r) => (
              <button
                type="button"
                key={r.value}
                onClick={() => setDateRange(r.value)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap ${
                  dateRange === r.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2] hover:bg-[#1B3753]'
                }`}
              >
                {r.label}
              </button>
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
        </div>

        <main className="px-4 pb-8 space-y-5">
          {loading ? (
            <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin text-[#86DAFF] mx-auto" /></div>
          ) : loadError ? (
            <LoadError message={loadError} onRetry={() => fetchData()} />
          ) : (
            <>
              {/* KPI Cards */}
              <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                {[
                  { label: 'Total Members', value: memberTotal },
                  { label: 'Active (Period)', value: metrics.activeInPeriod },
                  { label: 'Regulars (5+)', value: metrics.regulars },
                  { label: 'VIP Cohort', value: metrics.vips },
                  { label: 'New (30 Days)', value: metrics.newRecent },
                  { label: 'Avg Session', value: avgSessionLabel },
                ].map((kpi) => (
                  <CommanderMetricCard
                    key={kpi.label}
                    className="p-3.5 text-xl"
                    label={kpi.label}
                    value={kpi.value}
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
                    <BarChart3 className="w-4 h-4 text-[#86DAFF]" /> Table & Game Activity ({rangeLabel})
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
                    <Repeat className="w-4 h-4 text-[#22D3EE]" /> Lifetime Visit Frequency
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
                            <div className="bg-[#22D3EE] h-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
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
                        className="pl-9 pr-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#1981EC] w-48"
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
                  <span className="col-span-4">Player</span>
                  <span className="col-span-2 text-center">Visits</span>
                  <span className="col-span-2 text-center">Member Since</span>
                  <span className="col-span-3 text-right">Last Visit</span>
                </div>

                <div className="divide-y divide-[#445E77]">
                  {paginatedPlayers.map((p, idx) => {
                    const rank = (page - 1) * PAGE_SIZE + idx + 1;
                    const name = memberFullName(p);
                    const visits = asNumber(p.total_visits, 0);
                    const tier = p.membership_tier || 'Standard';
                    const isExpanded = expandedPlayer === p.id;
                    const playerSessions = isExpanded ? getPlayerSessions(p.id) : [];

                    return (
                      <div key={p.id}>
                        <button
                          type="button"
                          onClick={() => setExpandedPlayer(isExpanded ? null : p.id)}
                          className="w-full px-4 py-3 grid grid-cols-12 items-center hover:bg-[#040D18]/70 transition-colors text-left"
                        >
                          <span className="col-span-1 text-xs text-[#BDD0E2]">{rank}</span>
                          <span className="col-span-4 text-sm text-[#F2F7FF] font-medium truncate flex items-center gap-2 pr-2">
                            <span className="truncate">{name}</span>
                            {visits >= 20 && <Star className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />}
                          </span>
                          <span className="col-span-2 text-center text-sm font-bold text-white">{visits}</span>
                          <span className="col-span-2 text-center text-xs text-[#BDD0E2]">
                            {fmtVenueDate(p.created_at, { month: 'short', year: 'numeric' })}
                          </span>
                          <span className="col-span-3 text-right text-xs text-[#BDD0E2] flex items-center justify-end gap-1.5">
                            {fmtVenueDate(p.last_visit, { month: 'short', day: 'numeric' })}
                            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                          </span>
                        </button>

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
                                <p className="text-xs font-semibold text-[#86DAFF] capitalize mt-0.5">{tier}</p>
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
                                        <span className="text-[#86DAFF]">{mins > 0 ? `${mins}m` : '--'}</span>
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
                    <div className="py-10 text-center text-[#BDD0E2] text-sm">No Players Found</div>
                  )}
                </div>

                {/* Pagination */}
                {totalPages > 1 && (
                  <div className="px-4 py-3 border-t border-[#445E77] flex items-center justify-between text-xs text-[#BDD0E2]">
                    <span>
                      Page {page} Of {totalPages} ({sortedFilteredPlayers.length} Members)
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] text-white disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="px-3 py-1.5 rounded-lg bg-[#132A42] text-white disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </CommanderLayout>
  );
}
