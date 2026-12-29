/**
 * Tournament Seating Chart TV Display
 * /commander/tournaments/[id]/seating-display
 *
 * Full-screen display showing tournament tables and alphabetical player lookup
 * with 10ft TV legibility, auto-paging for large multi-table fields, and
 * authenticated commanderFetch with automatic public TV fallback.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { Search, Maximize2, RefreshCw, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import SEOHead from '../../../../src/components/seo/SEOHead';
import DisplayPreviewBackButton from '../../../../src/components/commander/displays/DisplayPreviewBackButton';
import TvDisplayShell from '../../../../src/components/commander/displays/TvDisplayShell';
import DealerTicker from '../../../../src/components/commander/shared/DealerTicker';
import useTournamentRealtime from '../../../../src/hooks/useTournamentRealtime';
import useWakeLock from '../../../../src/hooks/useWakeLock';
import useDisplayHeartbeat from '../../../../src/hooks/useDisplayHeartbeat';
import { busEmit } from '../../../../src/engine/EventBus';
import { commanderFetch } from '../../../../src/lib/commander/commanderFetch';
import { tvCredentialHeaders } from '../../../../src/lib/commander/deviceCredentialClient';
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../../src/hooks/useClientNow';
import { apiData, asArray, asObject } from '../../../../src/lib/commander/apiShape';
import { useTvScreen } from '../../../../src/lib/commander/tvScreen';
import { saveTvBoardSnapshot, loadTvBoardSnapshot } from '../../../../src/lib/commander/tvOfflineCache';
import { requestElementFullscreen } from '../../../../src/lib/commander/tvViewportFit';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';
import { generateQrSvg } from '../../../../src/lib/commander/qrSvg';
import { computeTableBreakingOrder } from '../../../../src/lib/commander/tournamentAnalytics';
import { useTvBurnInShield } from '../../../../src/lib/commander/tvBurnInShield';

const SEATED_LIVE_STATUSES = ['active', 'seated', 'playing', 'registered'];
const TABLES_PER_PAGE = 6;
const PLAYERS_PER_ALPHA_PAGE = 24;

function getPlayerLabel(p) {
  return p?.player_name || p?.profiles?.display_name || p?.alias || `${p?.first_name || ''} ${p?.last_name || ''}`.trim() || 'Player';
}

function getFlightOriginTag(p) {
  const raw = String(
    p?.flight_origin
    || p?.source_flight
    || p?.flight_label
    || p?.day1_flight
    || p?.metadata?.flight_origin
    || p?.metadata?.source_flight
    || p?.metadata?.flight_label
    || ''
  ).trim();
  if (!raw) return '';
  const match = raw.match(/(?:day\s*)?(1[a-z0-9]+|flight\s*[a-z0-9]+)/i);
  if (match) {
    return match[1].replace(/^flight\s*/i, '1').toUpperCase();
  }
  return raw.slice(0, 8).toUpperCase();
}

function parseBlindStructure(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export default function SeatingDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-seating-display'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const isPreview = router.query.preview === '1' || router.query.preview === 'true';
  const [tournament, setTournament] = useState(null);
  const [entries, setEntries] = useState([]);
  const [tablesMeta, setTablesMeta] = useState([]);
  const [currentBigBlind, setCurrentBigBlind] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [viewMode, setViewMode] = useState('tables'); // 'tables' | 'alpha' | 'split' | 'chips'
  const [searchQuery, setSearchQuery] = useState('');
  const [autoPage, setAutoPage] = useState(true);
  const [currentPage, setCurrentPage] = useState(0);
  const [now, setNow] = useClientNow();
  const [publicOrigin, setPublicOrigin] = useState('https://commander.smarter.poker');
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setPublicOrigin(window.location.origin);
    }
  }, []);
  const venueId = tournament?.venue_id || router.query.venue_id || router.query.venue || getVenueId() || null;
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'seating', tournamentId: id || null, disabled: isPreview });
  const burnInShield = useTvBurnInShield({
    enabled: !isPreview,
    burnInShieldConfig: isPreview ? false : deviceConfig?.config?.burn_in_shield,
  });
  const { staleLabel } = useTvScreen();

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!router.isReady || !id) return;
    const cached = loadTvBoardSnapshot(`seating_${id}`, venueId || 'default');
    if (cached?.payload) {
      if (cached.payload.tournament) setTournament((prev) => prev || cached.payload.tournament);
      if (Array.isArray(cached.payload.entries) && cached.payload.entries.length > 0) {
        setEntries((prev) => (prev.length > 0 ? prev : cached.payload.entries));
      }
      setLoading(false);
    }
  }, [router.isReady, id, venueId]);

  const fetchData = useCallback(async (signal) => {
    if (!router.isReady || !id) return;
    const tvHeaders = tvCredentialHeaders(deviceId, venueId);
    const opts = signal ? { signal, headers: tvHeaders } : { headers: tvHeaders };
    try {
      // Primary: authenticated staff or paired-TV floor-view via commanderFetch + tvCredentialHeaders
      const fvRes = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,tables,entries,stats,clock`,
        opts
      );

      if (fvRes.ok) {
        const fvJson = await fvRes.json().catch(() => null);
        if (fvJson?.success) {
          const payload = apiData(fvJson);
          const tourneyObj = asObject(payload.tournament);
          setTournament(tourneyObj);
          const fvTables = asArray(payload.tables);
          setTablesMeta(fvTables);
          const clockBb = Number(payload.clock?.current_blinds?.big_blind || 0);
          if (clockBb > 0) {
            setCurrentBigBlind(clockBb);
          } else {
            const blinds = parseBlindStructure(tourneyObj.blind_structure);
            const lvlIdx = Math.max(0, Number(payload.clock?.current_level ?? tourneyObj.current_level ?? 0));
            const rowBb = Number(blinds[lvlIdx]?.big_blind || blinds.find((b) => b && !b.is_break)?.big_blind || 0);
            if (rowBb > 0) setCurrentBigBlind(rowBb);
          }
          const fvEntries = asArray(payload.entries);
          let resolvedEntries = fvEntries;
          if (fvEntries.length > 0) {
            setEntries(fvEntries);
          } else {
            // Reconstruct seated rows from floor-view tables if entries list was omitted
            const flattened = [];
            for (const tbl of fvTables) {
              for (const p of asArray(tbl.players)) {
                flattened.push({
                  ...p,
                  id: p.entry_id || p.id,
                  table_number: tbl.table_number,
                  status: p.status || 'seated',
                });
              }
            }
            resolvedEntries = flattened;
            setEntries(flattened);
          }
          saveTvBoardSnapshot(`seating_${id}`, tourneyObj?.venue_id || venueId || 'default', {
            tournament: tourneyObj,
            entries: resolvedEntries,
          });
          setLoadError(null);
          setLoading(false);
          setNow(new Date());
          return;
        }
      }

      // Public fallback for unauthenticated lobby TVs (401/403 on floor-view)
      if (fvRes.status === 401 || fvRes.status === 403) {
        const [tRes, eRes] = await Promise.all([
          commanderFetch(`/api/commander/tournaments/${id}`, opts).then(r => r.json()).catch(() => ({ success: false })),
          commanderFetch(`/api/commander/tournaments/${id}/entries`, opts).then(r => r.json()).catch(() => ({ success: false })),
        ]);
        const tData = apiData(tRes);
        const eData = apiData(eRes);
        if (tRes?.success && tData.tournament) {
          const pubEntries = asArray(eData.entries).length > 0 ? asArray(eData.entries) : asArray(tData.tournament?.entries);
          setTournament(tData.tournament);
          setEntries(pubEntries);
          const blinds = parseBlindStructure(tData.tournament.blind_structure);
          const lvlIdx = Math.max(0, Number(tData.tournament.current_level ?? 0));
          const rowBb = Number(blinds[lvlIdx]?.big_blind || blinds.find((b) => b && !b.is_break)?.big_blind || 0);
          if (rowBb > 0) setCurrentBigBlind(rowBb);
          saveTvBoardSnapshot(`seating_${id}`, tData.tournament?.venue_id || venueId || 'default', {
            tournament: tData.tournament,
            entries: pubEntries,
          });
          setLoadError(null);
        } else {
          const msg = typeof tRes?.error === 'string'
            ? tRes.error
            : (tRes?.error?.message || 'Unable To Load Seating Chart');
          setLoadError(msg);
        }
      } else {
        const errBody = await fvRes.json().catch(() => null);
        const msg = typeof errBody?.error === 'string'
          ? errBody.error
          : (errBody?.error?.message || `Unable To Load Seating Chart (${fvRes.status})`);
        setLoadError(msg);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Connection Error Loading Seating Chart.');
      }
    } finally {
      setLoading(false);
      setNow(new Date());
    }
  }, [id, router.isReady, setNow, deviceId, venueId]);

  useTournamentRealtime(id, () => fetchData(), { poll: true });

  useEffect(() => {
    if (!router.isReady || !id) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(clock);
    };
  }, [router.isReady, id, fetchData, setNow]);

  const active = useMemo(
    () => entries.filter((e) => SEATED_LIVE_STATUSES.includes(e?.status)),
    [entries]
  );

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const filteredActive = useMemo(() => {
    if (!trimmedQuery) return active;
    return active.filter((p) => {
      const name = getPlayerLabel(p).toLowerCase();
      const tbl = p.table_number != null ? `table ${p.table_number}` : 'unassigned';
      return name.includes(trimmedQuery) || tbl.includes(trimmedQuery) || String(p.table_number || '') === trimmedQuery;
    });
  }, [active, trimmedQuery]);

  const { byTable, tableNumbers } = useMemo(() => {
    const grouped = {};
    filteredActive.forEach((e) => {
      const t = e.table_number || 'Unassigned';
      if (!grouped[t]) grouped[t] = [];
      grouped[t].push(e);
    });
    Object.values(grouped).forEach((arr) => arr.sort((a, b) => (a.seat_number || 0) - (b.seat_number || 0)));
    const nums = Object.keys(grouped).sort((a, b) => {
      if (a === 'Unassigned') return 1;
      if (b === 'Unassigned') return -1;
      return parseInt(a, 10) - parseInt(b, 10);
    });
    return { byTable: grouped, tableNumbers: nums };
  }, [filteredActive]);

  const alphaPlayers = useMemo(
    () => [...filteredActive].sort((a, b) => getPlayerLabel(a).localeCompare(getPlayerLabel(b))),
    [filteredActive]
  );

  const chipLeaders = useMemo(
    () => [...filteredActive].sort((a, b) => (Number(b.current_chips) || 0) - (Number(a.current_chips) || 0)),
    [filteredActive]
  );

  const { featureTableSet, nextToBreakTableNum } = useMemo(() => {
    const tSettings = asObject(tournament?.settings);
    const protectedNums = new Set();
    const explicitFeature = Number(tSettings.feature_table_number || tSettings.stream_table_number || tournament?.feature_table_number || 0);
    if (explicitFeature > 0) protectedNums.add(explicitFeature);
    for (const n of asArray(tSettings.protected_tables || tSettings.feature_tables)) {
      const parsed = Number(n);
      if (parsed > 0) protectedNums.add(parsed);
    }
    const metaByTable = new Map();
    for (const tbl of asArray(tablesMeta)) {
      const num = Number(tbl?.table_number ?? tbl?.number ?? 0);
      if (num > 0) {
        metaByTable.set(num, tbl);
        if (tbl.is_feature || tbl.is_stream || tbl.is_tv_table) protectedNums.add(num);
      }
    }
    // Build active table descriptors across ALL active players (not just search-filtered)
    const activeByTable = new Map();
    for (const p of active) {
      const num = Number(p?.table_number || 0);
      if (num > 0) activeByTable.set(num, (activeByTable.get(num) || 0) + 1);
    }
    const descriptors = Array.from(activeByTable.entries()).map(([num, count]) => ({
      table_number: num,
      player_count: count,
      is_feature: protectedNums.has(num),
    }));
    const order = descriptors.length > 1
      ? computeTableBreakingOrder(descriptors, { protectedTableNumbers: Array.from(protectedNums) })
      : [];
    return {
      featureTableSet: protectedNums,
      nextToBreakTableNum: order.length > 0 ? order[0].table_number : null,
    };
  }, [tournament, tablesMeta, active]);

  const publicLookupUrl = id
    ? `${publicOrigin.replace(/\/+$/, '')}/commander/tournaments/${encodeURIComponent(String(id))}/public`
    : '';
  const cornerQrDataUrl = useMemo(() => {
    if (!publicLookupUrl) return '';
    try {
      const svg = generateQrSvg(publicLookupUrl, {
        size: 72,
        quietZone: 3,
        fg: '#0A1829',
        bg: '#FFFFFF',
        title: 'Scan For Mobile Seat Lookup',
      });
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } catch {
      return '';
    }
  }, [publicLookupUrl]);

  // Pagination for 10ft TV legibility on large multi-table fields
  const totalPages = useMemo(() => {
    if (viewMode === 'alpha') {
      return Math.max(1, Math.ceil(alphaPlayers.length / PLAYERS_PER_ALPHA_PAGE));
    }
    if (viewMode === 'chips') {
      return Math.max(1, Math.ceil(chipLeaders.length / PLAYERS_PER_ALPHA_PAGE));
    }
    const perPage = viewMode === 'split' ? 4 : TABLES_PER_PAGE;
    return Math.max(1, Math.ceil(tableNumbers.length / perPage));
  }, [viewMode, alphaPlayers.length, chipLeaders.length, tableNumbers.length]);

  useEffect(() => {
    setCurrentPage(0);
  }, [viewMode, trimmedQuery, totalPages]);

  useEffect(() => {
    if (!autoPage || totalPages <= 1 || trimmedQuery) return;
    const timer = setInterval(() => {
      setCurrentPage((prev) => (prev + 1) % totalPages);
    }, 12000);
    return () => clearInterval(timer);
  }, [autoPage, totalPages, trimmedQuery]);

  const tablesPerPage = viewMode === 'split' ? 4 : TABLES_PER_PAGE;
  const visibleTables = tableNumbers.slice(currentPage * tablesPerPage, (currentPage + 1) * tablesPerPage);
  const visibleAlphaPlayers = alphaPlayers.slice(
    currentPage * PLAYERS_PER_ALPHA_PAGE,
    (currentPage + 1) * PLAYERS_PER_ALPHA_PAGE
  );
  const visibleChipLeaders = chipLeaders.slice(
    currentPage * PLAYERS_PER_ALPHA_PAGE,
    (currentPage + 1) * PLAYERS_PER_ALPHA_PAGE
  );

  const goFullscreen = () => requestElementFullscreen(document.documentElement);

  return (
    <>
      <SEOHead
        title="Commander - Seating Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        body { overflow: hidden; }
      `} />

      <TvDisplayShell
        screenName="Seating Chart"
        venueId={venueId}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={staleLabel}
        isPreview={isPreview}
      >
      <main
        className="h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none flex flex-col"
        data-tv-burn-in-shield={burnInShield.active ? 'active' : 'off'}
        style={burnInShield.orbitStyle}
      >

        {/* Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-6 py-3 flex items-center justify-between gap-4 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isPreview && <DisplayPreviewBackButton fallbackHref={id ? `/commander/td/${id}/clock` : '/commander/displays'} />}
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-white truncate">{tournament?.name || 'Tournament'} - Seating Chart</h1>
              <p className="text-sm text-[#F2F7FF]">
                {active.length} {active.length === 1 ? 'Player' : 'Players'} · {tableNumbers.filter(t => t !== 'Unassigned').length} {tableNumbers.filter(t => t !== 'Unassigned').length === 1 ? 'Table' : 'Tables'}
                {totalPages > 1 ? ` · Page ${currentPage + 1} Of ${totalPages}` : ''}
              </p>
            </div>
          </div>

          {/* Search + View Switcher + Display Links */}
          <div className="flex items-center gap-2 flex-wrap justify-end">
            <div className="relative">
              <Search className="w-4 h-4 text-[#BDD0E2] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Find Player Or Table..."
                aria-label="Find Player Or Table"
                className="pl-9 pr-3 py-1.5 w-52 rounded-lg bg-[#040D18]/80 border border-[#1054AE]/40 text-sm text-white placeholder-[#BDD0E2] focus:border-[#1054AE] focus:outline-none"
              />
            </div>

            <div className="flex rounded-lg overflow-hidden border border-white/25 bg-[#040D18]/40">
              {[
                { key: 'tables', label: 'Tables' },
                { key: 'alpha', label: 'A-Z List' },
                { key: 'split', label: 'Split' },
                { key: 'chips', label: 'Chip Counts' },
              ].map((m) => (
                <SatinButton variant={viewMode === m.key ? 'primary' : 'secondary'}
                  type="button"
                  key={m.key}
                  onClick={() => setViewMode(m.key)}
                  aria-pressed={viewMode === m.key}
                  className={`px-3 py-1.5 text-xs font-bold transition-colors ${
                    viewMode === m.key ? 'text-white' : 'text-[#BDD0E2] hover:text-white'
                  }`}
                >
                  {m.label}
                </SatinButton>
              ))}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center gap-1 bg-[#040D18]/40 rounded-lg px-2 py-1 border border-white/20">
                <SatinButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label="Previous Page"
                  onClick={() => setCurrentPage((p) => (p - 1 + totalPages) % totalPages)}
                  className="p-1 text-white hover:text-[#F2F7FF]"
                >
                  <ChevronLeft className="w-4 h-4" />
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => setAutoPage((prev) => !prev)}
                  className="px-2 py-0.5 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1"
                >
                  {autoPage ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {autoPage ? 'Auto' : 'Hold'}
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label="Next Page"
                  onClick={() => setCurrentPage((p) => (p + 1) % totalPages)}
                  className="p-1 text-white hover:text-[#F2F7FF]"
                >
                  <ChevronRight className="w-4 h-4" />
                </SatinButton>
              </div>
            )}

            {id && (
              <div className="hidden xl:flex cmd-tv-desktop-show-flex items-center gap-1.5">
                <Link
                  href={`/commander/tournaments/${id}/clock-display`}
                  className="px-2.5 py-1.5 rounded-lg bg-[#040D18]/50 border border-white/20 text-xs font-semibold text-white hover:bg-[#040D18]/80"
                >
                  Clock
                </Link>
                <Link
                  href={`/commander/tournaments/${id}/structure-display`}
                  className="px-2.5 py-1.5 rounded-lg bg-[#040D18]/50 border border-white/20 text-xs font-semibold text-white hover:bg-[#040D18]/80"
                >
                  Structure
                </Link>
              </div>
            )}

            <SatinButton variant="secondary"
              type="button"
              onClick={goFullscreen}
              aria-label="Enter Fullscreen"
              className="p-2 rounded-lg border border-white/25 text-white hover:bg-[#040D18]/80"
            >
              <Maximize2 className="w-4 h-4" />
            </SatinButton>

            <p className="text-2xl font-mono font-bold tabular-nums text-white pl-2">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
        </div>

        {/* Main Display Area */}
        <div className="flex-1 p-5 overflow-y-auto">
          {loadError ? (
            <div className="h-full flex flex-col items-center justify-center gap-4 text-center">
              <p className="text-2xl font-bold text-[#EF4444]">Seating Chart Unavailable</p>
              <p className="text-base text-[#BDD0E2] max-w-md">{loadError}</p>
              <SatinButton variant="primary"
                type="button"
                onClick={() => { setLoadError(null); setLoading(true); fetchData(); }}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-base font-bold"
              >
                <RefreshCw className="w-4 h-4" /> Try Again
              </SatinButton>
            </div>
          ) : loading && active.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <p className="text-2xl font-semibold text-[#BDD0E2]">Loading Seating Chart...</p>
            </div>
          ) : filteredActive.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-center">
              <p className="text-2xl font-bold text-[#BDD0E2]">
                {trimmedQuery ? 'No Matching Players Found' : 'No Seated Players Yet'}
              </p>
              <p className="text-base text-[#9FB3C8]">
                {trimmedQuery ? 'Clear The Search Box To View All Tables.' : 'Seat Assignments Will Appear Here Automatically.'}
              </p>
            </div>
          ) : viewMode === 'chips' ? (
            /* CHIP COUNT LEADERBOARD VIEW (SORTED DESCENDING WITH BB COUNTS) */
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 cmd-tv-desktop-cols-3 gap-3" data-testid="seating-chips-leaderboard">
              {visibleChipLeaders.map((p, idx) => {
                const rank = currentPage * PLAYERS_PER_ALPHA_PAGE + idx + 1;
                const chips = Number(p.current_chips) || 0;
                const bbCount = currentBigBlind > 0 && chips > 0 ? Math.round((chips / currentBigBlind) * 10) / 10 : null;
                const flightTag = getFlightOriginTag(p);
                return (
                  <div
                    key={p.id || p.entry_id || rank}
                    className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0A1829] border border-[#445E77]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0 ${
                        rank <= 3 ? 'bg-[#1054AE] text-white' : 'bg-[#0D192E] border border-[#1E3A5F] text-[#A9BDD1]'
                      }`}>
                        {rank}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-lg font-bold text-white truncate">{getPlayerLabel(p)}</span>
                          {flightTag && (
                            <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/30 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF] flex-shrink-0">
                              {flightTag}
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-semibold text-[#A9BDD1]">
                          {p.table_number ? `Table ${p.table_number} · Seat ${p.seat_number || '-'}` : 'Unassigned'}
                        </span>
                      </div>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="text-lg font-black text-[#F2F7FF] tabular-nums">
                        {chips > 0 ? chips.toLocaleString() : '--'}
                      </p>
                      {bbCount != null && (
                        <p className="text-xs font-extrabold text-[#A9BDD1] tabular-nums">
                          {bbCount} BB
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'alpha' ? (
            /* ALPHABETICAL PLAYER DIRECTORY (10ft TV LEGIBLE) */
            <div className="grid grid-cols-2 lg:grid-cols-3 cmd-tv-desktop-cols-3 gap-3">
              {visibleAlphaPlayers.map((p, idx) => {
                const flightTag = getFlightOriginTag(p);
                return (
                  <div
                    key={p.id || p.entry_id || idx}
                    className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0A1829] border border-[#445E77]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-lg font-bold text-white truncate">{getPlayerLabel(p)}</span>
                      {flightTag && (
                        <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/30 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF] flex-shrink-0">
                          {flightTag}
                        </span>
                      )}
                    </div>
                    <span className="px-3 py-1 rounded-lg bg-[#0C55C0]/30 border border-[#1054AE] text-[#F2F7FF] text-base font-extrabold whitespace-nowrap">
                      {p.table_number ? `T${p.table_number} · S${p.seat_number || '-'}` : 'Unassigned'}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'split' ? (
            /* SPLIT VIEW: TABLES + ALPHABETICAL DIRECTORY */
            <div className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] cmd-tv-desktop-split-2-1 gap-5 h-full">
              <div className="grid grid-cols-2 gap-4 content-start">
                {visibleTables.map((tableNum) => {
                  const players = byTable[tableNum];
                  const isUnassigned = tableNum === 'Unassigned';
                  const numericTbl = isUnassigned ? null : parseInt(tableNum, 10);
                  return (
                    <TableCard
                      key={tableNum}
                      tableNum={tableNum}
                      players={players}
                      isUnassigned={isUnassigned}
                      isNextToBreak={numericTbl != null && numericTbl === nextToBreakTableNum}
                      isFeatureTable={numericTbl != null && featureTableSet.has(numericTbl)}
                    />
                  );
                })}
              </div>
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex flex-col overflow-hidden">
                <h2 className="text-lg font-bold text-[#F2F7FF] uppercase tracking-wider mb-3 border-b border-[#445E77] pb-2">
                  Player Index (A-Z)
                </h2>
                <div className="space-y-1.5 overflow-y-auto flex-1 pr-1">
                  {alphaPlayers.map((p, idx) => {
                    const flightTag = getFlightOriginTag(p);
                    return (
                      <div key={p.id || p.entry_id || idx} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#132240]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-base font-semibold text-white truncate">{getPlayerLabel(p)}</span>
                          {flightTag && (
                            <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/30 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF] flex-shrink-0">
                              {flightTag}
                            </span>
                          )}
                        </div>
                        <span className="text-sm font-bold text-[#F2F7FF] whitespace-nowrap">
                          {p.table_number ? `T${p.table_number}-S${p.seat_number || '-'}` : 'Unassigned'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            /* TABLES GRID VIEW (10ft TV LEGIBLE, AUTO-PAGED) */
            <div className={`grid gap-4 ${
              visibleTables.length <= 2 ? 'grid-cols-1 md:grid-cols-2 cmd-tv-desktop-cols-2' :
              visibleTables.length <= 4 ? 'grid-cols-2 cmd-tv-desktop-cols-2' : 'grid-cols-2 lg:grid-cols-3 cmd-tv-desktop-cols-3'
            }`}>
              {visibleTables.map((tableNum) => {
                const players = byTable[tableNum];
                const isUnassigned = tableNum === 'Unassigned';
                const numericTbl = isUnassigned ? null : parseInt(tableNum, 10);
                return (
                  <TableCard
                    key={tableNum}
                    tableNum={tableNum}
                    players={players}
                    isUnassigned={isUnassigned}
                    isNextToBreak={numericTbl != null && numericTbl === nextToBreakTableNum}
                    isFeatureTable={numericTbl != null && featureTableSet.has(numericTbl)}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Dealer Push/Break + Promo Ticker */}
        <DealerTicker
          accentColor="#1054AE"
          bgColor="#040D18"
          fontSize={16}
          borderColor="rgba(255,255,255,0.12)"
          speed={50}
          showBorder={true}
        />

        {/* Footer With Corner Mobile Lookup QR Code */}
        <div className="cmd-device-band border-t border-[#445E77]/60 px-6 py-2 flex items-center justify-between gap-4 flex-shrink-0 bg-[#0A1829]">
          <div>
            <p className="text-sm text-[#BDD0E2]">Find Your Name Above For Your Table And Seat Assignment</p>
            <p className="text-[#A9BDD1] text-xs tracking-wider">Powered By Smarter.Poker</p>
          </div>
          {cornerQrDataUrl && (
            <div
              data-testid="seating-mobile-qr"
              className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl bg-[#0D192E] border border-[#445E77] flex-shrink-0"
            >
              <img
                src={cornerQrDataUrl}
                alt="Scan For Mobile Seat Lookup"
                width={56}
                height={56}
                className="rounded-md bg-white block flex-shrink-0"
              />
              <div className="text-left leading-tight">
                <p className="text-xs font-extrabold text-[#F2F7FF]">Scan For Mobile</p>
                <p className="text-[11px] font-semibold text-[#A9BDD1]">Seat Lookup</p>
              </div>
            </div>
          )}
        </div>
      </main>
      </TvDisplayShell>
    </>
  );
}

function TableCard({ tableNum, players, isUnassigned, isNextToBreak = false, isFeatureTable = false }) {
  return (
    <div
      className={`rounded-xl p-4 border ${
        isUnassigned
          ? 'bg-[#1054AE]/10 border-[#1054AE]/40'
          : isNextToBreak
            ? 'bg-[#0A1829] border-[#EF4444]'
            : isFeatureTable
              ? 'bg-[#0A1829] border-[#1054AE]'
              : 'bg-[#0A1829] border-[#445E77]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-3 pb-2 border-b border-white/10 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-xl font-extrabold text-[#F2F7FF]">
            {isUnassigned ? 'Unassigned' : `Table ${tableNum}`}
          </h3>
          {isNextToBreak && (
            <span
              data-testid={`seating-next-to-break-${tableNum}`}
              className="px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444] text-[#F2F7FF] text-[11px] font-extrabold uppercase tracking-wider"
            >
              Next To Break
            </span>
          )}
          {isFeatureTable && (
            <span
              data-testid={`seating-feature-table-${tableNum}`}
              className="px-2 py-0.5 rounded-full bg-[#1054AE]/30 border border-[#1054AE] text-[#F2F7FF] text-[11px] font-extrabold uppercase tracking-wider"
            >
              Feature Table
            </span>
          )}
        </div>
        <span className="text-sm font-semibold text-[#A9BDD1]">{players.length} Players</span>
      </div>
      <div className="space-y-1.5">
        {players.map((p, idx) => {
          const flightTag = getFlightOriginTag(p);
          return (
            <div key={p.id || p.entry_id || idx} className="flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-[#132240]">
              <span className="text-sm font-bold text-[#F2F7FF] w-7 text-right">S{p.seat_number || '-'}</span>
              <span className="text-base font-semibold text-white flex-1 truncate">
                {getPlayerLabel(p)}
              </span>
              {flightTag && (
                <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/30 border border-[#1054AE] text-[10px] font-extrabold text-[#F2F7FF] flex-shrink-0">
                  {flightTag}
                </span>
              )}
              {Number(p.current_chips) > 0 && (
                <span className="text-sm font-bold text-[#F2F7FF] tabular-nums">
                  {Number(p.current_chips).toLocaleString()}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
