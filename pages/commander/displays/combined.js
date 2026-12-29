/**
 * Combined Split-Screen TV Display
 * /commander/displays/combined
 * Multi-panel split-screen display for TV via wireless HDMI transmitter.
 * Supports: clock, waitlist, high_hand, promotions, tables
 * Flagship Table Captain layout: ?layout=waitlist+high_hand+clock
 */
import { qrImageUrl } from '../../../src/lib/commander/qrSymbol';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { pickDisplayTournament, isTournamentOver } from '../../../src/lib/commander/displayTournament';
import dynamic from 'next/dynamic';

const RoomBoardTickerStrip = dynamic(
  () => import('../../../src/components/commander/displays/RoomBoardTickerStrip'),
  { ssr: false }
);
import { useRouter } from 'next/router';
import { Trophy, Clock, Users, Loader2, QrCode, Pause, AlertTriangle } from 'lucide-react';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { useSponsorAirtime } from '../../../src/lib/commander/useSponsorAirtime';
import usePublicWaitlistAccess from '../../../src/hooks/usePublicWaitlistAccess';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { readDisplayHighHand } from '../../../src/lib/commander/displayHighHand';
import { stripPaidTag } from '../../../src/lib/commander/handScore';
import { displayPlayerName, displayRefreshMs } from '../../../src/lib/commander/displayPrivacy';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import TvSlideRotation, {
  TvRewardsLadderSlide,
  useVenueDisplaySlides,
  useVenueRewardsLadder,
} from '../../../src/components/commander/displays/TvSlideRotation';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../src/lib/commander/tvAudio';
import { waitlistByRoomTitle, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';

function formatClockTime(seconds) {
  if (seconds == null || seconds <= 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function normalizeClockPayload(rawJson) {
  if (!rawJson?.success) return null;
  const d = apiData(rawJson);
  const tournament = d.tournament || null;
  const clock = d.clock || null;
  if (!tournament && !clock) return null;
  const currentBlind = d.currentBlind || null;
  const nextBlind = d.nextBlind || null;
  const timeRemaining = typeof clock?.timeRemaining === 'number'
    ? Math.max(0, Math.floor(clock.timeRemaining))
    : 0;
  return {
    tournament,
    clock: {
      isRunning: Boolean(clock?.isRunning),
      isPaused: Boolean(clock?.isPaused || tournament?.status === 'paused'),
      pauseReason: (clock?.isPaused || tournament?.status === 'paused') ? (clock?.pauseReason || null) : null,
      timeRemaining,
      levelDuration: Number(clock?.levelDuration || currentBlind?.duration || 0),
    },
    currentBlind,
    nextBlind,
    currentMessage: d.currentMessage || null,
    isBreak: Boolean(currentBlind?.isBreak || clock?.onBreak || tournament?.status === 'break'),
  };
}

export function normalizeActivePromotions(rawJson) {
  if (!rawJson?.success) return [];
  const d = apiData(rawJson);
  const list = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(rawJson.data);
  return list.filter(p => p && p.status === 'active');
}

export function groupWaitlistByGameAndStakes(entries, catalog = []) {
  return waitlistByRoomTitle(entries, catalog);
}

export function computeTableOccupied(t) {
  const seatsCount = asArray(t?.seats).filter(s => s.status === 'occupied').length;
  const games = asArray(t?.commander_games);
  const activeGame = games.find(g => g.status !== 'closed') || games[0];
  return Math.max(seatsCount, Number(t?.seated_count || 0), Number(activeGame?.current_players || 0));
}

// Split Clock (2026-12-13) is a mode of this display: ?layout=split.
const SplitClockDisplay = dynamic(() => import('../../../src/components/commander/displays/SplitClockDisplay'), { ssr: false });

export default function CombinedDisplay() {
  const router = useRouter();
  if (router.query.layout === 'split') return <SplitClockDisplay />;
  return <CombinedPanels />;
}

function CombinedPanels() {
  useEffect(() => { busEmit.sessionStart('commander-displays-combined'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const rawLayout = typeof router.query.layout === 'string' ? router.query.layout : 'clock+waitlist';
  const queryTournament = typeof router.query.tournament === 'string' ? router.query.tournament : '';

  const [venueId, setVenueId] = useState(null);
  const [resolvedTournamentId, setResolvedTournamentId] = useState('');
  const [clockData, setClockData] = useState(null);
  const [clockSeconds, setClockSeconds] = useState(null);
  const [waitlists, setWaitlists] = useState([]);
  const [gameCatalog, setGameCatalog] = useState([]);
  const [tables, setTables] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [highHand, setHighHand] = useState(null);
  const [recentHighHands, setRecentHighHands] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [now, setNow] = useClientNow();
  const wakeLockRef = useRef(null);

  const { clubName, logoUrl: clubLogoUrl } = useClubBranding();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: rawLayout === 'clock' ? 'clock' : 'combined', tournamentId: clockData?.tournament?.id || null });
  // Sponsor screen time (Phase 5): paired room TVs only, never a preview.
  useSponsorAirtime({ venueId, deviceId, enabled: !isPreview });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const customSlides = useVenueDisplaySlides(venueId, deviceConfig, {
    isTournamentBreak: Boolean(clockData?.isBreak || clockData?.currentBlind?.isBreak),
    isIdle: !loading && promotions.length === 0,
  });
  const rewardsLadder = useVenueRewardsLadder(venueId);
  const lastHighHandIdRef = useRef(undefined);
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  // Strip any stray query corruption and normalize panel names.
  // Next.js decodes '+' in query strings to spaces, so split on '+', whitespace, or commas.
  const panels = useMemo(() => {
    return rawLayout
      .split(/[+\s,]+/)
      .map(p => p.split('?')[0].trim().toLowerCase())
      .filter(Boolean);
  }, [rawLayout]);

  useEffect(() => {
    try {
      const s = getStaffData();
      const vid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId() || null;
      if (vid) setVenueId(vid);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  useEffect(() => {
    if (queryTournament) {
      setResolvedTournamentId(queryTournament.split('?')[0]);
    }
  }, [queryTournament]);

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'combined');
    if (cached?.data) {
      if (Array.isArray(cached.data.waitlists) && cached.data.waitlists.length > 0) {
        setWaitlists((prev) => (prev.length > 0 ? prev : cached.data.waitlists));
      }
      if (Array.isArray(cached.data.tables) && cached.data.tables.length > 0) {
        setTables((prev) => (prev.length > 0 ? prev : cached.data.tables));
      }
      if (Array.isArray(cached.data.promotions) && cached.data.promotions.length > 0) {
        setPromotions((prev) => (prev.length > 0 ? prev : cached.data.promotions));
      }
      if (cached.data.highHand) setHighHand((prev) => prev || cached.data.highHand);
      if (Array.isArray(cached.data.recentHighHands) && cached.data.recentHighHands.length > 0) {
        setRecentHighHands((prev) => (prev.length > 0 ? prev : cached.data.recentHighHands));
      }
      if (cached.data.clockData && panels.includes('clock')) {
        setClockData((prev) => prev || cached.data.clockData);
        if (Number.isFinite(Number(cached.data.clockData?.clock?.timeRemaining))) {
          setClockSeconds((prev) => (prev > 0 ? prev : Number(cached.data.clockData.clock.timeRemaining)));
        }
      }
      setLoading(false);
    }
  }, [venueId, panels]);

  const fetchData = useCallback(async (signal) => {
    const vid = venueId;
    const opts = signal ? { signal } : {};
    try {
      let tid = resolvedTournamentId || (queryTournament ? queryTournament.split('?')[0] : '');

      // Auto-resolve venue's active tournament when clock panel is requested without ?tournament=
      if (panels.includes('clock') && !tid && vid) {
        try {
          const tRes = await commanderFetch(`/api/commander/tournaments?venue_id=${vid}`, opts);
          if (tRes.ok) {
            const tJson = await tRes.json().catch(() => null);
            if (tJson?.success) {
              const d = apiData(tJson);
              const list = asArray(d.tournaments).length > 0 ? asArray(d.tournaments) : asArray(tJson.data);
              const active = pickDisplayTournament(list);
              if (active?.id) {
                tid = String(active.id);
                setResolvedTournamentId(tid);
              }
            }
          }
        } catch { /* non-fatal */ }
      }

      const tasks = [];
      let anyError = false;
      const snap = {};

      if (panels.includes('clock') && tid) {
        tasks.push(
          commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, opts)
            .catch(() => fetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, opts))
            .then(async (res) => {
              if (!res?.ok) { anyError = true; return; }
              const json = await res.json().catch(() => null);
              const parsed = normalizeClockPayload(json);
              if (parsed) {
                // An auto-picked event that has finished gives the screen back
                // so the next poll can pick tonight's event.
                if (!queryTournament && isTournamentOver(parsed.tournament?.status)) {
                  setResolvedTournamentId('');
                  setClockData(null);
                  return;
                }
                snap.clockData = parsed;
                setClockData(parsed);
                setClockSeconds(parsed.clock.timeRemaining);
              }
            })
            .catch(() => { anyError = true; })
        );
      }

      let nextWaitlists = null;
      let nextTables = null;
      let nextPromos = null;
      let nextHighHand = undefined;
      let nextRecentHh = null;

      if (panels.includes('waitlist') && vid) {
        tasks.push(
          commanderFetch(`/api/commander/waitlist?venue_id=${vid}`, opts)
            .then(async (res) => {
              if (!res.ok) { anyError = true; return; }
              const json = await res.json().catch(() => null);
              if (json?.success) {
                const d = apiData(json);
                const list = asArray(d.waitlist).length > 0
                  ? asArray(d.waitlist)
                  : asArray(d.entries).length > 0
                    ? asArray(d.entries)
                    : asArray(json.data);
                nextWaitlists = list.filter(w => ['waiting', 'called'].includes(w.status));
                setWaitlists(nextWaitlists);
              }
            })
            .catch(() => { anyError = true; })
        );
      }

      // The room's own game names, read with the lists that print them. A failed read keeps the last good names.
      if ((panels.includes('waitlist') || panels.includes('tables')) && vid) {
        tasks.push(
          commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(vid)}&section=game-names`, opts)
            .then(async (res) => {
              const json = res.ok ? await res.json().catch(() => null) : null;
              if (json?.success) setGameCatalog(asArray(apiData(json).game_catalog));
            })
            .catch(() => {})
        );
      }

      if (panels.includes('tables') && vid) {
        tasks.push(
          commanderFetch(`/api/commander/tables?venue_id=${vid}`, opts)
            .then(async (res) => {
              if (!res.ok) { anyError = true; return; }
              const json = await res.json().catch(() => null);
              if (json?.success) {
                const d = apiData(json);
                nextTables = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(json.data);
                setTables(nextTables);
              }
            })
            .catch(() => { anyError = true; })
        );
      }

      if (panels.includes('promotions') && vid) {
        tasks.push(
          commanderFetch(`/api/commander/promotions?venue_id=${vid}&status=active`, opts)
            .then(async (res) => {
              if (!res.ok) { anyError = true; return; }
              const json = await res.json().catch(() => null);
              nextPromos = normalizeActivePromotions(json);
              setPromotions(nextPromos);
            })
            .catch(() => { anyError = true; })
        );
      }

      if (panels.includes('high_hand') && vid) {
        tasks.push(
          commanderFetch(`/api/commander/high-hands?venue_id=${vid}&limit=5`, opts)
            .then(async (res) => {
              // A failed read keeps the last good high hand on the TV.
              if (!res.ok) { anyError = true; return; }
              const json = await res.json().catch(() => null);
              const handFeed = readDisplayHighHand(json);
              if (!handFeed) { anyError = true; return; }
              const nextHh = handFeed.current ?? null;
              nextHighHand = nextHh;
              nextRecentHh = handFeed.recent ?? [];
              const nextHhId = nextHh?.id ? String(nextHh.id) : null;
              if (lastHighHandIdRef.current === undefined) {
                lastHighHandIdRef.current = nextHhId;
              } else if (nextHhId && nextHhId !== lastHighHandIdRef.current) {
                lastHighHandIdRef.current = nextHhId;
                triggerTvAudioAlert('high_hand', {
                  hand: stripPaidTag(nextHh.hand_description || nextHh.notes || '') || nextHh.hand_rank,
                  tableNumber: nextHh.table_number,
                  prizeAmount: nextHh.prize_amount,
                }, deviceConfigRef.current, { timeZone: deviceConfigRef.current?.time_zone });
              }
              snap.highHand = nextHh;
              snap.recentHighHands = handFeed.recent ?? [];
              setHighHand(nextHh);
              setRecentHighHands(nextRecentHh);
            })
            .catch(() => { anyError = true; })
        );
      }

      await Promise.allSettled(tasks);
      if (opts.signal?.aborted) return;
      setFetchError(anyError && tasks.length > 0 ? 'Some Display Panels Are Reconnecting...' : '');
      if (!anyError) {
        markGood();
        setOfflineSnapLabel('');
        if (vid) {
          saveTvBoardSnapshot(vid, 'combined', {
            ...(snap.clockData ? { clockData: snap.clockData } : {}),
            ...(nextWaitlists ? { waitlists: nextWaitlists } : {}),
            ...(nextTables ? { tables: nextTables } : {}),
            ...(nextPromos ? { promotions: nextPromos } : {}),
            ...(nextHighHand !== undefined ? { highHand: nextHighHand } : {}),
            ...(nextRecentHh ? { recentHighHands: nextRecentHh } : {}),
          });
        }
      } else if (!boardLoadedRef.current && vid) {
        const snap = loadTvBoardSnapshot(vid, 'combined');
        if (snap?.data) {
          if (Array.isArray(snap.data.waitlists)) setWaitlists(snap.data.waitlists);
          if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
          if (Array.isArray(snap.data.promotions)) setPromotions(snap.data.promotions);
          if (snap.data.highHand !== undefined) setHighHand(snap.data.highHand);
          if (Array.isArray(snap.data.recentHighHands)) setRecentHighHands(snap.data.recentHighHands);
          setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/combined]', err);
        setFetchError('Display Feed Interrupted - Retrying');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [panels, resolvedTournamentId, queryTournament, venueId, markGood]);

  // Settings: Show Player Names On Display, Auto Refresh Interval, Public Waitlist Profile (D-8).
  const [showNames, setShowNames] = useState(true);
  const [refreshMs, setRefreshMs] = useState(30000);
  const [publicProfile, setPublicProfile] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    commanderFetch('/api/commander/settings', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json().catch(() => null);
        const d = apiData(json);
        setShowNames(d.show_player_names_on_display !== false);
        setRefreshMs(displayRefreshMs(d.auto_refresh_interval));
        const profile = d.venue_profile;
        const matches = json?.success && profile?.id != null && (!venueId || String(profile.id) === String(venueId));
        setPublicProfile(matches ? profile : null);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [venueId]);
  const publicWaitlistMode = usePublicWaitlistAccess(venueId, publicProfile);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchData(controller.signal);
    }, refreshMs);
    return () => { controller.abort(); clearInterval(poll); };
  }, [fetchData, refreshMs]);

  // 1s wall clock + tournament countdown (ONLY ticks when clock is running and NOT paused!)
  useEffect(() => {
    const isTicking = Boolean(clockData?.clock?.isRunning && !clockData?.clock?.isPaused);
    const timer = setInterval(() => {
      setNow(new Date());
      if (isTicking) {
        setClockSeconds(s => (s !== null && s > 0 ? s - 1 : s));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [clockData?.clock?.isRunning, clockData?.clock?.isPaused, setNow]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['tables', 'waitlist', 'tournaments', 'promotions', 'high_hands', 'settings'] });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['high_hand', 'dealer_rotation', 'config', 'takeover', 'emergency'],
    enabled: Boolean(venueId),
  });

  // Wake lock with proper listener removal
  useEffect(() => {
    const requestWakeLock = async () => {
      try {
        if ('wakeLock' in navigator) wakeLockRef.current = await navigator.wakeLock.request('screen');
      } catch { /* ignore */ }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    };
    requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      wakeLockRef.current?.release?.().catch?.(() => {});
    };
  }, []);

  const goFullscreen = () => {
    requestElementFullscreen(document.documentElement);
  };

  const gridClass = panels.length <= 1
    ? 'grid-cols-1 grid-rows-1'
    : panels.length === 2
      ? 'grid-cols-1 grid-rows-2 md:grid-cols-2 md:grid-rows-1 cmd-tv-desktop-cols-2 cmd-tv-desktop-rows-1'
      : panels.length === 3
        ? 'grid-cols-1 grid-rows-3 md:grid-cols-3 md:grid-rows-1 cmd-tv-desktop-cols-3 cmd-tv-desktop-rows-1'
        : 'grid-cols-1 auto-rows-[minmax(16rem,1fr)] md:grid-cols-2 cmd-tv-desktop-cols-2';

  const content = (
    <>
      <SEOHead
        title="Commander - Combined Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes pulse-called { 0%, 100% { background-color: rgba(12, 85, 192, 0.45); } 50% { background-color: rgba(12, 85, 192, 0.2); } }
        .called { animation: pulse-called 1.5s ease-in-out infinite; }
      `} />

      <TvDisplayShell
        screenName="Combined"
        venueId={venueId}
        venueName={clubName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(staleLabel) || offlineSnapLabel}
        isPreview={isPreview}
      >
      <main
        onClick={goFullscreen}
        className="h-screen bg-black text-white font-sans select-none overflow-hidden flex flex-col"
      >
        {/* Branded Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-5 py-2.5 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isPreview && (
              <CobaltDisplayPreviewTools title="Combined Display" manageHref="/commander/displays#display-combined" manageLabel="Configure Layout">
                <DisplayPreviewBackButton />
              </CobaltDisplayPreviewTools>
            )}
            {clubLogoUrl && (
              <img src={clubLogoUrl} alt={clubName || 'Club Logo'} className="w-7 h-7 rounded-md object-cover bg-white/10" />
            )}
            <span className="text-lg font-extrabold tracking-wider uppercase truncate">
              {clubName || 'Club Commander'}
            </span>
            {bilingual.badgeLabel && (
              <span data-tv-bilingual-badge={bilingual.mode} className="text-lg font-extrabold bg-[#040D18]/45 border border-white/25 px-2.5 py-0.5 rounded-full text-[#F2F7FF]">
                {bilingual.badgeLabel}
              </span>
            )}
            {fetchError && !boardLoaded && (
              <span className="inline-flex items-center gap-1.5 text-lg font-bold bg-black/30 px-2.5 py-0.5 rounded-full text-[#F2F7FF]">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F2F7FF]" /> {fetchError}
              </span>
            )}
          </div>
          <span className="text-lg sm:text-xl font-mono font-bold tabular-nums whitespace-nowrap">
            {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
          </span>
        </div>

        {venueId && <RoomBoardTickerStrip venueId={venueId} />}

        {/* Panel Grid */}
        <div className={`flex-1 grid ${gridClass} cmd-tv-grid gap-px bg-[#445E77] overflow-hidden min-h-0`}>
          {loading ? (
            <div className="col-span-full bg-black flex items-center justify-center">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" />
            </div>
          ) : (
            panels.map(panel => {
              switch (panel) {
                case 'clock':
                  return <ClockPanel key="clock" data={clockData} seconds={clockSeconds} tr={tr} />;
                case 'waitlist':
                  return <WaitlistPanel key="waitlist" entries={waitlists} gameCatalog={gameCatalog} venueId={venueId} showNames={showNames} publicMode={publicWaitlistMode} tr={tr} />;
                case 'tables':
                  return <TablesPanel key="tables" tables={tables} gameCatalog={gameCatalog} tr={tr} />;
                case 'promotions':
                  return <PromotionsPanel key="promotions" promotions={promotions} customSlides={customSlides} rewardsLadder={rewardsLadder} deviceId={deviceId} venueId={venueId} isPreview={isPreview} tr={tr} />;
                case 'high_hand':
                  return <HighHandPanel key="high_hand" highHand={highHand} recent={recentHighHands} tr={tr} />;
                default:
                  return (
                    <div key={panel} className="cmd-tv-panel flex items-center justify-center">
                      <p className="text-[#9FB3C8] uppercase tracking-widest text-lg">{panel}</p>
                    </div>
                  );
              }
            })
          )}
        </div>

        {/* Dealer Push/Break + Promo Ticker */}
        <div className="flex-shrink-0">
          <DealerTicker
            accentColor="#1054AE"
            bgColor="#000"
            fontSize={22}
            borderColor="rgba(255,255,255,0.1)"
            speed={50}
            showBorder={true}
          />
        </div>
      </main>
      </TvDisplayShell>
    </>
  );

  return content;
}

function ClockPanel({ data, seconds, tr = (s) => s }) {
  if (!data) {
    return (
      <div className="cmd-tv-panel flex flex-col items-center justify-center p-6 text-center">
        <Clock className="w-12 h-12 text-[#BDD0E2] mb-3" />
        <p className="text-2xl text-[#BDD0E2] font-bold">{tr('No Active Tournament')}</p>
      </div>
    );
  }

  const { tournament, clock, currentBlind, nextBlind, currentMessage, isBreak } = data;
  const displaySeconds = seconds ?? clock.timeRemaining ?? 0;
  const timeColor = clock.isPaused ? '#1054AE' : displaySeconds < 60 ? '#EF4444' : displaySeconds < 120 ? '#1054AE' : '#FFFFFF';
  const levelNum = currentBlind?.level ?? ((tournament?.current_level ?? 0) + 1);

  return (
    <div className="cmd-tv-panel flex flex-col items-center justify-center p-6 text-center overflow-hidden">
      <p className="text-lg font-bold text-[#F2F7FF] uppercase tracking-[0.2em] mb-1 truncate max-w-full">
        {tournament?.name || tr('Tournament Clock')}
      </p>
      <p className="text-lg text-[#BDD0E2] uppercase tracking-wider mb-1 font-bold">
        {isBreak ? (currentBlind?.label || tr('Break')) : tr(`Level ${levelNum}`)}
      </p>

      {!isBreak && currentBlind && (
        <p className="text-2xl font-extrabold text-white mb-2">
          {Number(currentBlind.smallBlind || 0).toLocaleString()} / {Number(currentBlind.bigBlind || 0).toLocaleString()}
          {Number(currentBlind.ante || 0) > 0 && (
            <span className="text-[#F2F7FF] text-lg"> (Ante {Number(currentBlind.ante).toLocaleString()})</span>
          )}
        </p>
      )}

      <p className="font-mono font-black tabular-nums leading-none my-2" style={{ fontSize: 'clamp(56px, calc(var(--tv-stage-w, 100vw) * 0.07), 96px)', color: timeColor }}>
        {formatClockTime(displaySeconds)}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
        {clock.isPaused && !isBreak && (
          <span className="inline-flex items-center gap-1.5 px-4 py-1 bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF] rounded-full text-lg font-extrabold">
            <Pause className="w-4 h-4" /> {tr('PAUSED')}
            {clock.pauseReason ? ` · ${clock.pauseReason}` : ''}
          </span>
        )}
        {isBreak && (
          <span className="px-4 py-1 bg-[#1054AE] rounded-full text-lg font-extrabold text-white animate-pulse">
            {tr('BREAK')}
          </span>
        )}
      </div>

      {currentMessage?.text && (!currentMessage.expires_at || new Date(currentMessage.expires_at).getTime() > Date.now()) && (
        <div className="mt-3 px-4 py-1.5 rounded-lg bg-[#EF4444]/20 border border-[#EF4444]/50 text-lg font-bold text-white max-w-full truncate">
          {currentMessage.text}
        </div>
      )}

      {nextBlind && (
        <p className="mt-3 text-lg text-[#BDD0E2]">
          Next: {nextBlind.isBreak
            ? (nextBlind.label || 'Break')
            : `${Number(nextBlind.smallBlind || 0).toLocaleString()}/${Number(nextBlind.bigBlind || 0).toLocaleString()}${Number(nextBlind.ante || 0) > 0 ? ` (${Number(nextBlind.ante).toLocaleString()})` : ''}`}
        </p>
      )}

      <div className="mt-4 flex flex-wrap justify-center gap-5 text-lg text-[#BDD0E2]">
        <span>{tr('Players')}: <strong className="text-white">{Number(tournament?.players_remaining || 0).toLocaleString()}</strong>{tournament?.current_entries ? ` / ${Number(tournament.current_entries).toLocaleString()}` : ''}</span>
        {Number(tournament?.average_stack || 0) > 0 && (
          <span>{tr('Avg Stack')}: <strong className="text-white">{Number(tournament.average_stack).toLocaleString()}</strong></span>
        )}
      </div>
    </div>
  );
}

function WaitlistPanel({ entries, gameCatalog = [], venueId, showNames = true, publicMode = 'desk', tr = (s) => s }) {
  const byGame = useMemo(() => groupWaitlistByGameAndStakes(entries, gameCatalog), [entries, gameCatalog]);
  const gameList = useMemo(() => Object.entries(byGame), [byGame]);
  const [page, setPage] = useState(0);

  const GAMES_PER_SLICE = 3;
  const totalPages = Math.max(1, Math.ceil(gameList.length / GAMES_PER_SLICE));

  useEffect(() => {
    if (totalPages <= 1) {
      setPage(0);
      return;
    }
    const t = setInterval(() => setPage(p => (p + 1) % totalPages), 12000);
    return () => clearInterval(t);
  }, [totalPages]);

  const visibleGames = gameList.slice(page * GAMES_PER_SLICE, (page + 1) * GAMES_PER_SLICE);
  const joinQrTarget = venueId && publicMode === 'join'
    ? `https://smarter.poker/hub/commander/waitlist/${encodeURIComponent(venueId)}`
    : venueId && publicMode === 'view'
      ? `https://smarter.poker/hub/venues/${encodeURIComponent(venueId)}`
      : '';
  const qrSrc = useMemo(() => qrImageUrl(joinQrTarget), [joinQrTarget]);

  return (
    <div className="cmd-tv-panel p-5 overflow-hidden flex flex-col relative">
      <div className="flex items-center justify-between mb-3 flex-shrink-0">
        <div className="flex items-center gap-2">
          <Users className="w-5 h-5 text-[#F2F7FF]" />
          <h2 className="text-lg font-extrabold text-[#F2F7FF] uppercase tracking-[0.2em]">{tr('Waitlist')}</h2>
        </div>
        {totalPages > 1 && (
          <span className="text-lg font-bold text-[#BDD0E2]">{tr(`Page ${page + 1}/${totalPages}`)}</span>
        )}
      </div>

      {gameList.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <p className="text-2xl text-[#BDD0E2] font-bold">{tr('No Waitlist Players')}</p>
        </div>
      ) : (
        <div className="space-y-4 flex-1 overflow-hidden">
          {visibleGames.map(([game, players]) => {
            const overflow = Math.max(0, players.length - 8);
            return (
              <div key={game}>
                <div className="flex items-center justify-between mb-1.5 border-b border-[#445E77]/40 pb-1">
                  <span className="text-lg font-extrabold text-white">{game}</span>
                  <span className="text-lg font-bold px-2 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF]">
                    {tr(`${players.length} Waiting`)}
                  </span>
                </div>
                <div className="space-y-1">
                  {players.slice(0, 8).map((p, i) => (
                    <div
                      key={p.id || i}
                      className={`flex items-center gap-2 px-2.5 py-1 rounded-lg ${p.status === 'called' ? 'bg-[#0C55C0]/45 called' : 'bg-white/[0.03]'}`}
                    >
                      <span className="text-lg font-mono text-[#DCE8F5] w-5">{i + 1}</span>
                      <span className={`text-lg font-semibold truncate ${p.status === 'called' ? 'text-white' : 'text-[#DCE8F5]'}`}>
                        {displayPlayerName(p.player_name, showNames)}
                      </span>
                      {p.status === 'called' && (
                        <span className="ml-auto text-lg text-[#F2F7FF] font-extrabold">{tr('SEAT OPEN')}</span>
                      )}
                    </div>
                  ))}
                  {overflow > 0 && (
                    <p className="text-lg font-bold text-[#F2F7FF] pl-2 pt-0.5">{tr(`+${overflow} More Waiting`)}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {qrSrc ? (
        <div className="mt-3 pt-2 border-t border-[#445E77]/40 flex items-center gap-2.5 flex-shrink-0">
          <div className="bg-white p-1 rounded-md shrink-0">
            <img src={qrSrc} alt={publicMode === 'join' ? 'Scan To Join Waitlist' : 'Scan To View Room'} className="w-11 h-11 block" loading="lazy" />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-extrabold text-[#F2F7FF] uppercase flex items-center gap-1">
              <QrCode className="w-3.5 h-3.5" /> {tr(publicMode === 'join' ? 'Scan To Join' : 'Scan To View')}
            </p>
            <p className="text-lg text-[#BDD0E2] truncate">
              {tr(publicMode === 'join' ? 'Join Mobile Waitlist' : 'View Live Room Page')}
            </p>
          </div>
        </div>
      ) : (
        <div className="mt-3 pt-2 border-t border-[#445E77]/40 flex items-center justify-between flex-shrink-0">
          <p className="text-lg font-bold text-[#BDD0E2]">{tr('Join At The Desk')}</p>
        </div>
      )}
    </div>
  );
}

function TablesPanel({ tables, gameCatalog = [], tr = (s) => s }) {
  const active = useMemo(() => asArray(tables).filter(t => t.is_active !== false && t.status !== 'maintenance'), [tables]);
  const [page, setPage] = useState(0);
  const PER_SLICE = 12;
  const totalPages = Math.max(1, Math.ceil(active.length / PER_SLICE));

  useEffect(() => {
    if (totalPages <= 1) {
      setPage(0);
      return;
    }
    const t = setInterval(() => setPage(p => (p + 1) % totalPages), 12000);
    return () => clearInterval(t);
  }, [totalPages]);

  const visible = active.slice(page * PER_SLICE, (page + 1) * PER_SLICE);

  return (
    <div className="cmd-tv-panel p-5 overflow-hidden flex flex-col">
      <div className="flex items-center justify-between mb-3 flex-shrink-0">
        <h2 className="text-lg font-extrabold text-[#F2F7FF] uppercase tracking-[0.2em]">{tr('Tables')}</h2>
        {totalPages > 1 && (
          <span className="text-lg font-bold text-[#BDD0E2]">{tr(`Page ${page + 1}/${totalPages}`)}</span>
        )}
      </div>

      {active.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          <p className="text-2xl text-[#BDD0E2] font-bold">{tr('No Active Tables')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2.5 flex-1 content-start">
          {visible.map(t => {
            const max = t.max_seats || 9;
            const seated = computeTableOccupied(t);
            const open = Math.max(0, max - seated);
            const games = asArray(t.commander_games);
            const activeGame = games.find(g => g.status !== 'closed') || games[0];
            const gType = (activeGame?.game_type || t.game_type || 'NLH').toUpperCase();
            const gStakes = activeGame?.stakes || t.stakes || '';
            return (
              <div
                key={t.id || t.table_number}
                className={`rounded-xl p-2.5 text-center border ${
                  open > 0 && t.status === 'in_use'
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40'
                    : seated > 0
                      ? 'bg-[#0C55C0]/15 border-[#1054AE]/40'
                      : 'bg-white/5 border-white/10'
                }`}
              >
                <p className="text-lg font-extrabold text-white">T{t.table_number}</p>
                <p className="text-lg text-[#BDD0E2] truncate">{roomGameTitle(gameCatalog, gType, gStakes)}</p>
                <p className="text-lg font-bold text-[#DCE8F5] mt-0.5">{seated}/{max}</p>
                {t.status === 'in_use' && open > 0 && <p className="text-lg text-[#F2F7FF] font-extrabold">{tr(`${open} OPEN`)}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PromotionsPanel({ promotions, customSlides = [], rewardsLadder = null, deviceId = null, venueId = null, isPreview = false, tr = (s) => s }) {
  const deck = useMemo(() => {
    const items = asArray(promotions).map((promo, i) => ({
      kind: 'promo',
      id: promo?.id || `p-${i}`,
      promo,
      durationMs: 6000,
    }));
    asArray(customSlides).forEach((slide, i) => {
      items.push({
        kind: 'custom_slide',
        // A weighted sponsor can appear more than once per cycle; each turn keeps its own key.
        id: `${slide?.id || 'c'}-${i}`,
        slide,
        durationMs: Math.max(5000, Math.min(120000, (Number(slide?.duration_seconds) || 10) * 1000)),
      });
    });
    if (rewardsLadder && Array.isArray(rewardsLadder.tiers) && rewardsLadder.tiers.length > 0) {
      items.push({
        kind: 'rewards_ladder',
        id: `rewards-ladder-${rewardsLadder.venue_id || 'venue'}`,
        ladder: rewardsLadder,
        durationMs: 10000,
      });
    }
    return items;
  }, [promotions, customSlides, rewardsLadder]);

  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(prev => (deck.length === 0 ? 0 : prev >= deck.length ? 0 : prev));
  }, [deck.length]);

  const activeItem = deck[idx] || null;
  const activeDurationMs = activeItem?.durationMs || 6000;

  useEffect(() => {
    if (deck.length <= 1) return undefined;
    const t = setTimeout(() => setIdx(prev => (prev + 1) % deck.length), activeDurationMs);
    return () => clearTimeout(t);
  }, [deck.length, idx, activeDurationMs]);

  if (activeItem?.kind === 'custom_slide') {
    return (
      <div className="cmd-tv-panel p-4 flex flex-col items-center justify-center overflow-hidden text-center">
        <TvSlideRotation key={activeItem.id} slide={activeItem.slide} compact deviceId={deviceId} venueId={venueId} isPreview={isPreview} />
      </div>
    );
  }
  if (activeItem?.kind === 'rewards_ladder') {
    return (
      <div className="cmd-tv-panel p-4 flex flex-col items-center justify-center overflow-hidden text-center">
        <TvRewardsLadderSlide ladder={activeItem.ladder} compact />
      </div>
    );
  }

  const promo = activeItem?.promo || null;
  const typeLabel = promo?.promotion_type
    ? String(promo.promotion_type).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
    : 'Promotion';
  const prizeValue = Number(promo?.prize_value || 0);
  const prizeDisplay = prizeValue > 0
    ? `$${prizeValue.toLocaleString()}`
    : (promo?.prize_description || '');

  return (
    <div className="cmd-tv-panel p-6 flex flex-col items-center justify-center overflow-hidden text-center">
      <h2 className="text-lg font-extrabold text-[#F2F7FF] uppercase tracking-[0.2em] mb-4">{tr('Promotions')}</h2>
      {!promo ? (
        <p className="text-2xl text-[#BDD0E2] font-bold">{tr('No Active Promotions')}</p>
      ) : (
        <div className="max-w-md">
          <p className="text-lg text-[#F2F7FF] font-extrabold uppercase tracking-widest mb-2">
            {tr(typeLabel)}
          </p>
          <p className="text-3xl font-black text-white mb-3 leading-tight">{promo.name}</p>
          {prizeDisplay && (
            <p className="text-5xl font-black text-[#F2F7FF] my-2">
              {prizeDisplay}
            </p>
          )}
          {promo.description && (
            <p className="text-lg text-[#BDD0E2] mt-3 leading-relaxed">{promo.description}</p>
          )}
        </div>
      )}
    </div>
  );
}

function HighHandPanel({ highHand, recent, tr = (s) => s }) {
  const handTitle = stripPaidTag(highHand?.hand_description || highHand?.notes || '') || highHand?.hand_rank || '';
  const cards = Array.isArray(highHand?.cards || highHand?.hand_cards)
    ? (highHand.cards || highHand.hand_cards).join(' ')
    : (highHand?.cards || highHand?.hand_cards || '');

  return (
    <div className="cmd-tv-panel p-6 flex flex-col items-center justify-center overflow-hidden text-center">
      <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/50 mb-4">
        <Trophy className="w-5 h-5 text-[#F2F7FF]" />
        <h2 className="text-lg font-extrabold text-[#F2F7FF] uppercase tracking-[0.2em]">{tr('Live High Hand')}</h2>
      </div>

      {!highHand ? (
        <p className="text-2xl text-[#BDD0E2] font-bold">{tr('No High Hand Posted Yet')}</p>
      ) : (
        <div className="w-full max-w-md">
          <p className="text-4xl font-black text-white leading-tight mb-2">{handTitle || tr('Qualifying Hand')}</p>
          {Number(highHand.prize_amount) > 0 && (
            <p className="text-5xl font-black text-[#F2F7FF] mb-3">
              ${Number(highHand.prize_amount).toLocaleString()}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 text-lg font-bold text-[#F2F7FF]">
            <span>{highHand.player_name || tr('Player')}</span>
            {highHand.table_number && (
              <span className="px-3 py-0.5 rounded-full bg-[#132A42] text-[#F2F7FF] text-lg">
                {tr(`Table ${highHand.table_number}`)}
              </span>
            )}
          </div>
          {cards && (
            <div className="mt-3 inline-block px-4 py-1.5 rounded-lg bg-[#0A1829] border border-[#445E77] font-mono text-lg font-bold text-[#F2F7FF]">
              {cards}
            </div>
          )}

          {asArray(recent).length > 0 && (
            <div className="mt-5 pt-3 border-t border-[#445E77]/40 text-left space-y-1.5">
              <p className="text-lg font-bold uppercase tracking-wider text-[#BDD0E2]">{tr('Recent Today')}</p>
              {recent.slice(0, 3).map((h, i) => (
                <div key={h.id || i} className="flex items-center justify-between text-lg text-[#BDD0E2]">
                  <span className="truncate pr-2">{stripPaidTag(h.hand_description || h.notes || '') || h.hand_rank} · {h.player_name || 'Player'}</span>
                  <span className="font-bold text-[#F2F7FF] shrink-0">
                    {Number(h.prize_amount) > 0 ? `$${Number(h.prize_amount).toLocaleString()}` : (h.table_number ? `T${h.table_number}` : '')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
