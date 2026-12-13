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
import InlineStyle from '../../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../../src/hooks/useClientNow';
import { apiData, asArray, asObject } from '../../../../src/lib/commander/apiShape';
import { useTvScreen } from '../../../../src/lib/commander/tvScreen';
import { saveTvBoardSnapshot, loadTvBoardSnapshot } from '../../../../src/lib/commander/tvOfflineCache';
import { requestElementFullscreen } from '../../../../src/lib/commander/tvViewportFit';
import { getVenueId } from '../../../../src/lib/commander/clientAuth';
import { SatinButton } from '../../../../src/components/commander/shared/Satin';

const SEATED_LIVE_STATUSES = ['active', 'seated', 'playing', 'registered'];
const TABLES_PER_PAGE = 6;
const PLAYERS_PER_ALPHA_PAGE = 24;

function getPlayerLabel(p) {
  return p?.player_name || p?.profiles?.display_name || p?.alias || `${p?.first_name || ''} ${p?.last_name || ''}`.trim() || 'Player';
}

export default function SeatingDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-seating-display'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const isPreview = router.query.preview === '1' || router.query.preview === 'true';
  const [tournament, setTournament] = useState(null);
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [viewMode, setViewMode] = useState('tables'); // 'tables' | 'alpha' | 'split'
  const [searchQuery, setSearchQuery] = useState('');
  const [autoPage, setAutoPage] = useState(true);
  const [currentPage, setCurrentPage] = useState(0);
  const [now, setNow] = useClientNow();
  const venueId = tournament?.venue_id || router.query.venue_id || router.query.venue || getVenueId() || null;
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'seating', tournamentId: id || null, disabled: isPreview });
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
    const opts = signal ? { signal } : {};
    try {
      // Primary: authenticated staff floor-view via commanderFetch (handles PIN + Bearer + 401 self-heal)
      const fvRes = await commanderFetch(
        `/api/commander/tournaments/${id}/floor-view?include=tournament,tables,entries,stats`,
        opts
      );

      if (fvRes.ok) {
        const fvJson = await fvRes.json().catch(() => null);
        if (fvJson?.success) {
          const payload = apiData(fvJson);
          const tourneyObj = asObject(payload.tournament);
          setTournament(tourneyObj);
          const fvEntries = asArray(payload.entries);
          let resolvedEntries = fvEntries;
          if (fvEntries.length > 0) {
            setEntries(fvEntries);
          } else {
            // Reconstruct seated rows from floor-view tables if entries list was omitted
            const flattened = [];
            for (const tbl of asArray(payload.tables)) {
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
          fetch(`/api/commander/tournaments/${id}`, opts).then(r => r.json()).catch(() => ({ success: false })),
          fetch(`/api/commander/tournaments/${id}/entries`, opts).then(r => r.json()).catch(() => ({ success: false })),
        ]);
        const tData = apiData(tRes);
        const eData = apiData(eRes);
        if (tRes?.success && tData.tournament) {
          const pubEntries = asArray(eData.entries).length > 0 ? asArray(eData.entries) : asArray(tData.tournament?.entries);
          setTournament(tData.tournament);
          setEntries(pubEntries);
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
  }, [id, router.isReady, setNow]);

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

  // Pagination for 10ft TV legibility on large multi-table fields
  const totalPages = useMemo(() => {
    if (viewMode === 'alpha') {
      return Math.max(1, Math.ceil(alphaPlayers.length / PLAYERS_PER_ALPHA_PAGE));
    }
    const perPage = viewMode === 'split' ? 4 : TABLES_PER_PAGE;
    return Math.max(1, Math.ceil(tableNumbers.length / perPage));
  }, [viewMode, alphaPlayers.length, tableNumbers.length]);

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
      <div className="h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none flex flex-col">

        {/* Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-6 py-3 flex items-center justify-between gap-4 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isPreview && <DisplayPreviewBackButton fallbackHref={id ? `/commander/tournaments/${id}/clock` : '/commander/displays'} />}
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
                <button
                  type="button"
                  aria-label="Previous Page"
                  onClick={() => setCurrentPage((p) => (p - 1 + totalPages) % totalPages)}
                  className="p-1 text-white hover:text-[#F2F7FF]"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setAutoPage((prev) => !prev)}
                  className="px-2 py-0.5 text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1"
                >
                  {autoPage ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {autoPage ? 'Auto' : 'Hold'}
                </button>
                <button
                  type="button"
                  aria-label="Next Page"
                  onClick={() => setCurrentPage((p) => (p + 1) % totalPages)}
                  className="p-1 text-white hover:text-[#F2F7FF]"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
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
          ) : viewMode === 'alpha' ? (
            /* ALPHABETICAL PLAYER DIRECTORY (10ft TV LEGIBLE) */
            <div className="grid grid-cols-2 lg:grid-cols-3 cmd-tv-desktop-cols-3 gap-3">
              {visibleAlphaPlayers.map((p, idx) => (
                <div
                  key={p.id || p.entry_id || idx}
                  className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#0A1829] border border-[#445E77]"
                >
                  <span className="text-lg font-bold text-white truncate">{getPlayerLabel(p)}</span>
                  <span className="px-3 py-1 rounded-lg bg-[#0C55C0]/30 border border-[#1054AE] text-[#F2F7FF] text-base font-extrabold whitespace-nowrap">
                    {p.table_number ? `T${p.table_number} · S${p.seat_number || '-'}` : 'Unassigned'}
                  </span>
                </div>
              ))}
            </div>
          ) : viewMode === 'split' ? (
            /* SPLIT VIEW: TABLES + ALPHABETICAL DIRECTORY */
            <div className="grid grid-cols-1 lg:grid-cols-[2fr_1fr] cmd-tv-desktop-split-2-1 gap-5 h-full">
              <div className="grid grid-cols-2 gap-4 content-start">
                {visibleTables.map((tableNum) => {
                  const players = byTable[tableNum];
                  const isUnassigned = tableNum === 'Unassigned';
                  return (
                    <TableCard key={tableNum} tableNum={tableNum} players={players} isUnassigned={isUnassigned} />
                  );
                })}
              </div>
              <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex flex-col overflow-hidden">
                <h2 className="text-lg font-bold text-[#F2F7FF] uppercase tracking-wider mb-3 border-b border-[#445E77] pb-2">
                  Player Index (A-Z)
                </h2>
                <div className="space-y-1.5 overflow-y-auto flex-1 pr-1">
                  {alphaPlayers.map((p, idx) => (
                    <div key={p.id || p.entry_id || idx} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#132A42]/60">
                      <span className="text-base font-semibold text-white truncate">{getPlayerLabel(p)}</span>
                      <span className="text-sm font-bold text-[#F2F7FF] whitespace-nowrap">
                        {p.table_number ? `T${p.table_number}-S${p.seat_number || '-'}` : 'Unassigned'}
                      </span>
                    </div>
                  ))}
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
                return (
                  <TableCard key={tableNum} tableNum={tableNum} players={players} isUnassigned={isUnassigned} />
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

        {/* Footer */}
        <div className="cmd-device-band border-t border-[#445E77]/60 px-6 py-2 flex items-center justify-between flex-shrink-0 bg-[#0A1829]">
          <p className="text-sm text-[#BDD0E2]">Find Your Name Above For Your Table And Seat Assignment</p>
          <p className="text-[#9FB3C8] text-xs tracking-wider">Powered By Smarter.Poker</p>
        </div>
      </div>
      </TvDisplayShell>
    </>
  );
}

function TableCard({ tableNum, players, isUnassigned }) {
  return (
    <div
      className={`rounded-xl p-4 border ${
        isUnassigned ? 'bg-[#1054AE]/10 border-[#1054AE]/40' : 'bg-[#0A1829] border-[#445E77]'
      }`}
    >
      <div className="flex items-center justify-between mb-3 pb-2 border-b border-white/10">
        <h3 className={`text-xl font-extrabold ${isUnassigned ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
          {isUnassigned ? 'Unassigned' : `Table ${tableNum}`}
        </h3>
        <span className="text-sm font-semibold text-[#BDD0E2]">{players.length} Players</span>
      </div>
      <div className="space-y-1.5">
        {players.map((p, idx) => (
          <div key={p.id || p.entry_id || idx} className="flex items-center gap-3 px-3 py-1.5 rounded-lg bg-[#132A42]/60">
            <span className="text-sm font-bold text-[#F2F7FF] w-7 text-right">S{p.seat_number || '-'}</span>
            <span className="text-base font-semibold text-white flex-1 truncate">
              {getPlayerLabel(p)}
            </span>
            {Number(p.current_chips) > 0 && (
              <span className="text-sm font-bold text-[#F2F7FF] tabular-nums">
                {Number(p.current_chips).toLocaleString()}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
