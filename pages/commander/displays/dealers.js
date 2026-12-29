/**
 * Dealer Rotation TV Display (Brush Room Display)
 * /commander/displays/dealers
 * Full-screen 100vh TV display joining commander_dealers (current_status, break_started_at)
 * with live active commander_dealer_rotations and commander_tables game/stakes.
 * Includes 30-Min Down Countdown (Cyan warning at 25m, Pulsing Crimson PUSH DUE at 30m+)
 * and an "Up Next" Dealer Push Order Queue.
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import { Loader2, AlertTriangle, ArrowRight, Coffee, Users, Clock, Monitor } from 'lucide-react';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import CobaltDisplayPreviewTools from '../../../src/components/commander/displays/CobaltDisplayPreviewTools';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../src/lib/commander/tvAudio';
import {
  DEFAULT_DEALER_DOWN_MINUTES,
  classifyDown,
  downCountLabel,
  normalizeDownMinutes,
} from '../../../src/lib/commander/dealerDownAlerts';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';

// Defaults until the room's saved Down Length arrives with the push string
// (push-string `down_minutes`). The TV counts the same down as Dealer Rotation.
const DOWN_DURATION_MIN = DEFAULT_DEALER_DOWN_MINUTES;
const WARN_LEAD_MIN = 5;

export function categorizeDealers(dealers, rotations, tables) {
  const dealerList = asArray(dealers);
  const activeRots = asArray(rotations).filter(r => !r.ended_at);
  const tableList = asArray(tables);

  const dealerById = new Map(dealerList.map(d => [String(d.id), d]));
  const tableById = new Map(tableList.map(t => [String(t.id), t]));
  const tableByNum = new Map(tableList.map(t => [String(t.table_number ?? t.number), t]));

  const activeDealerIds = new Set();
  const dealing = activeRots.map(r => {
    if (r.dealer_id != null) activeDealerIds.add(String(r.dealer_id));
    const dealer = dealerById.get(String(r.dealer_id));
    const tbl = r.commander_tables
      || (r.table_id ? tableById.get(String(r.table_id)) : null)
      || (r.table_number != null ? tableByNum.get(String(r.table_number)) : null);
    const games = asArray(tbl?.commander_games);
    const activeGame = games.find(g => g.status !== 'closed') || games[0];
    const gameType = (tbl?.game_type || activeGame?.game_type || 'NLH').toUpperCase();
    const stakes = (tbl?.stakes || activeGame?.stakes || '').trim();

    return {
      id: r.id || `${r.dealer_id}-${r.table_number}`,
      dealer_id: r.dealer_id,
      name: r.dealer_name || r.commander_dealers?.name || dealer?.name || 'Dealer',
      table_number: r.table_number ?? tbl?.table_number ?? '?',
      game_type: gameType,
      stakes,
      started_at: r.started_at || null,
    };
  }).sort((a, b) => (Number(a.table_number) || 999) - (Number(b.table_number) || 999));

  const onBreak = dealerList
    .filter(d => !activeDealerIds.has(String(d.id)) && d.in_rotation_pool !== false && d.current_status === 'on_break')
    .sort((a, b) => {
      const tA = a.break_started_at ? new Date(a.break_started_at).getTime() : 0;
      const tB = b.break_started_at ? new Date(b.break_started_at).getTime() : 0;
      return tA - tB;
    });

  const standby = dealerList.filter(d =>
    !activeDealerIds.has(String(d.id))
    && d.is_active !== false
    && d.in_rotation_pool !== false
    && d.current_status !== 'on_break'
    && d.current_status !== 'off_duty'
  );

  const onDutyCount = dealing.length + onBreak.length + standby.length;

  return { dealing, onBreak, standby, onDutyCount };
}

export default function DealerRotationDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-dealers'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const isTvMode = router.query.tv === '1' || router.query.tv === 'true';

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [dealers, setDealers] = useState([]);
  const [rotations, setRotations] = useState([]);
  const [pushString, setPushString] = useState(null);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [now, setNow] = useClientNow();
  const wakeLockRef = useRef(null);
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'dealers' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;
  const lastPushDueRef = useRef(null);

  useEffect(() => {
    try {
      const s = getStaffData();
      const vid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId() || null;
      if (vid) setVenueId(vid);
      if (s?.venue_name) setVenueName(s.venue_name);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!venueId) return;
    const cached = loadTvBoardSnapshot(venueId, 'dealers');
    if (cached?.data) {
      if (Array.isArray(cached.data.dealers) && cached.data.dealers.length > 0) {
        setDealers((prev) => (prev.length > 0 ? prev : cached.data.dealers));
      }
      if (Array.isArray(cached.data.rotations) && cached.data.rotations.length > 0) {
        setRotations((prev) => (prev.length > 0 ? prev : cached.data.rotations));
      }
      if (cached.data.pushString) setPushString((prev) => prev || cached.data.pushString);
      if (Array.isArray(cached.data.tables) && cached.data.tables.length > 0) {
        setTables((prev) => (prev.length > 0 ? prev : cached.data.tables));
      }
      setLoading(false);
    }
  }, [venueId]);

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [dealerRes, rotRes, tableRes, pushRes] = await Promise.all([
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/dealers/push-string?venue_id=${venueId}`, opts).catch(() => null),
      ]);

      const [dealerJson, rotJson, pushJson] = await Promise.all(
        [dealerRes, rotRes, pushRes].map(res => res?.ok ? res.json().catch(() => null) : null)
      );
      if (signal?.aborted) return;
      let nextDealers = null;
      let nextRotations = null;
      let nextPushString = null;
      let nextTables = null;
      if (dealerJson?.success) {
        const d = apiData(dealerJson);
        nextDealers = Array.isArray(d.dealers) ? d.dealers : asArray(dealerJson.data);
        setDealers(nextDealers);
      }
      if (rotJson?.success) {
        const d = apiData(rotJson);
        nextRotations = Array.isArray(d.rotations) ? d.rotations : asArray(rotJson.data);
        setRotations(nextRotations);
      }
      // A failed read keeps the last good push string on the TV.
      if (pushJson?.success) {
        nextPushString = apiData(pushJson);
        setPushString(nextPushString);
      }

      if (tableRes?.ok) {
        const tableJson = await tableRes.json().catch(() => null);
        if (tableJson?.success) {
          const d = apiData(tableJson);
          nextTables = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tableJson.data);
          setTables(nextTables);
        }
      }

      const complete = dealerJson?.success && rotJson?.success && pushJson?.success;
      setFetchError(complete ? '' : 'Some Dealer Rotation Data Is Unavailable. Reconnecting.');
      if (complete) {
        markGood();
        setOfflineSnapLabel('');
        saveTvBoardSnapshot(venueId, 'dealers', {
          dealers: nextDealers || [],
          rotations: nextRotations || [],
          pushString: nextPushString,
          ...(nextTables ? { tables: nextTables } : {}),
        });
      } else if (!boardLoadedRef.current && !dealerJson?.success && !rotJson?.success) {
        const snap = loadTvBoardSnapshot(venueId, 'dealers');
        if (snap?.data) {
          if (Array.isArray(snap.data.dealers)) setDealers(snap.data.dealers);
          if (Array.isArray(snap.data.rotations)) setRotations(snap.data.rotations);
          if (snap.data.pushString !== undefined) setPushString(snap.data.pushString);
          if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
          setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/dealers]', err);
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(venueId, 'dealers');
          if (snap?.data) {
            if (Array.isArray(snap.data.dealers)) setDealers(snap.data.dealers);
            if (Array.isArray(snap.data.rotations)) setRotations(snap.data.rotations);
            if (snap.data.pushString !== undefined) setPushString(snap.data.pushString);
            if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Connection Interrupted - Retrying');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
    setNow(new Date());
  }, [venueId, setNow, markGood]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 15000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => { controller.abort(); clearInterval(poll); clearInterval(clock); };
  }, [venueId, fetchData, setNow]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['dealers', 'tables'] });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['dealer_rotation', 'config', 'takeover', 'emergency'],
    enabled: Boolean(venueId),
  });

  // Wake lock with proper cleanup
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

  const { dealing, onBreak, standby, onDutyCount } = useMemo(
    () => categorizeDealers(dealers, rotations, tables),
    [dealers, rotations, tables]
  );

  const nowMs = now ? now.getTime() : 0;
  // The room's saved down length, the same one Dealer Rotation shows.
  const downMin = pushString?.down_minutes != null ? normalizeDownMinutes(pushString.down_minutes) : DOWN_DURATION_MIN;

  // Compute earliest due push across active downs (30-minute standard down)
  const minutesUntilNextPush = useMemo(() => {
    if (!nowMs || dealing.length === 0) return null;
    const elapsedList = dealing
      .filter(d => d.started_at)
      .map(d => Math.max(0, Math.floor((nowMs - new Date(d.started_at).getTime()) / 60000)));
    if (elapsedList.length === 0) return null;
    const longestDown = Math.max(...elapsedList);
    return Math.max(0, downMin - longestDown);
  }, [dealing, nowMs, downMin]);

  useEffect(() => {
    const isDue = minutesUntilNextPush === 0;
    if (lastPushDueRef.current === null) {
      lastPushDueRef.current = isDue;
      return;
    }
    if (isDue && !lastPushDueRef.current) {
      triggerTvAudioAlert('dealer_push', {}, deviceConfig, { timeZone: deviceConfig?.time_zone });
    }
    lastPushDueRef.current = isDue;
  }, [minutesUntilNextPush, deviceConfig]);

  const onDeck = asArray(pushString?.on_deck);
  const pushSlots = asArray(pushString?.string_slots);

  const content = (
    <>
      <SEOHead
        title="Commander - Dealer Rotation Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes pulse-break { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
        .break-pulse { animation: pulse-break 2s ease-in-out infinite; }
        @keyframes push-due { 0%, 100% { box-shadow: 0 0 0 0 rgba(239,68,68,0.5); } 50% { box-shadow: 0 0 24px 4px rgba(239,68,68,0.65); } }
        .push-due { animation: push-due 1.5s ease-in-out infinite; }
      `} />

      <TvDisplayShell
        screenName="Dealer Rotation"
        venueId={venueId}
        venueName={venueName || ''}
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
        {/* Header */}
        <div className="cmd-tv-header-stack bg-[#132A42] px-4 sm:px-8 cmd-tv-desktop-px-8 py-4 flex flex-wrap gap-3 items-center justify-between flex-shrink-0">
          <div className="flex flex-wrap items-center gap-2 sm:gap-6">
            {isPreview && (
              <CobaltDisplayPreviewTools title="Dealer Rotation Display" manageHref="/commander/dealer-rotation" manageLabel="Manage Dealer Rotation">
                <DisplayPreviewBackButton />
              </CobaltDisplayPreviewTools>
            )}
            <h1 className="text-3xl font-black tracking-wide text-[#F2F7FF]">{tr('DEALER ROTATION')}</h1>
            {bilingual.badgeLabel && (
              <span data-tv-bilingual-badge={bilingual.mode} className="text-lg font-extrabold px-2.5 py-0.5 rounded-full bg-[#040D18]/60 border border-[#445E77] text-[#F2F7FF]">
                {bilingual.badgeLabel}
              </span>
            )}
            <span className="text-lg font-bold text-[#BDD0E2]">
              <strong className="text-[#F2F7FF]">{onDutyCount}</strong> {tr('Dealers On Duty')}
            </span>
          </div>
          <div className="flex items-center gap-4 text-right text-[#F2F7FF]">
            {isPreview && !isTvMode && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  const href = venueId
                    ? `/commander/displays/floor-wallboard?preview=1&venue_id=${encodeURIComponent(venueId)}`
                    : '/commander/displays/floor-wallboard?preview=1';
                  router.push(href).catch(() => {});
                }}
                style={{ minHeight: 44, padding: '0 16px', gap: 8, fontSize: 18, fontWeight: 700, color: '#F2F7FF' }}
              >
                <Monitor className="w-5 h-5" aria-hidden="true" /> Pit Boss Wallboard
              </SatinButton>
            )}
            <div>
              <p className="text-2xl sm:text-4xl cmd-tv-desktop-text-4xl font-mono font-black tabular-nums">
                {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </p>
              {minutesUntilNextPush !== null && (
                <p className="text-lg font-extrabold">
                  {minutesUntilNextPush === 0
                    ? tr('PUSH DUE NOW')
                    : tr(`Next Push In ${minutesUntilNextPush} Min`)}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* After the first good board a failed refresh keeps the board and shows the freshness note instead. */}
        {fetchError && !boardLoaded && (
          <div className="bg-[#3A1420] border-b border-[#EF4444]/40 px-6 py-2 flex items-center justify-center gap-2 text-lg font-bold text-white flex-shrink-0">
            <AlertTriangle className="w-4 h-4 text-[#EF4444]" /> {fetchError}
          </div>
        )}

        {(onDeck.length > 0 || pushSlots.length > 0) && (
          <div className="cmd-device-band bg-[#0A1829] border-b border-[#445E77]/60 px-4 sm:px-8 py-3 flex items-center gap-3 overflow-x-auto flex-shrink-0" aria-label="Dealer Push String">
            <span className="text-lg font-extrabold text-[#F2F7FF] shrink-0">{tr('Push String')}</span>
            {onDeck[0] && <span className="px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-lg font-bold whitespace-nowrap">{tr('On Deck')}: {onDeck[0].name}</span>}
            {pushSlots.map(slot => (
              <span key={slot.table_id} className="inline-flex items-center gap-2 shrink-0">
                <ArrowRight className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                <span className="px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-lg font-bold">
                  T{slot.table_number} · {slot.dealer_name || 'Unassigned'}
                </span>
                {slot.is_break_table && <b aria-label="Break" className="mr-6 text-[#BDD0E2]">B</b>}
              </span>
            ))}
          </div>
        )}

        {/* Main Layout */}
        <div className="cmd-tv-split-row cmd-tv-desktop-row flex-1 flex flex-col md:flex-row overflow-y-auto min-h-0">
          {loading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" />
            </div>
          ) : (
            <>
              {/* LEFT: Currently Dealing */}
              <div className="md:flex-1 cmd-tv-desktop-flex-1 cmd-tv-panel m-3 p-4 sm:p-6 cmd-tv-desktop-p-6 md:overflow-y-auto">
                <h2 className="text-lg font-bold text-[#DCE8F5] uppercase tracking-[0.2em] mb-4 flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[#F2F7FF]" /> {tr('At Tables')} ({dealing.length})
                </h2>
                <div className="cmd-tv-dealer-grid grid grid-cols-1 md:grid-cols-2 cmd-tv-desktop-cols-2 gap-4">
                  {dealing.map(d => {
                    const elapsedMin = d.started_at && nowMs > 0
                      ? Math.max(0, Math.floor((nowMs - new Date(d.started_at).getTime()) / 60000))
                      : 0;
                    const isOverdue = elapsedMin >= downMin;
                    const isWarning = !isOverdue && elapsedMin >= downMin - WARN_LEAD_MIN;
                    const minsLeft = Math.max(0, downMin - elapsedMin);
                    const downState = classifyDown(elapsedMin, downMin);
                    const dueLabel = downState.state === 'double'
                      ? downCountLabel(downState.downs).toUpperCase()
                      : downState.state === 'late' ? 'LATE PUSH' : 'PUSH DUE';

                    return (
                      <div
                        key={d.id}
                        className={`rounded-2xl p-4 flex items-center gap-4 border-2 ${
                          isOverdue
                            ? 'bg-[#EF4444]/15 border-[#EF4444] push-due'
                            : isWarning
                              ? 'bg-[#1054AE]/15 border-[#1054AE]'
                              : 'bg-[#0C55C0]/15 border-[#1054AE]/40'
                        }`}
                      >
                        <div className="w-14 h-14 rounded-2xl bg-[#0A1829] border border-[#445E77] flex items-center justify-center shrink-0">
                          <span className="text-2xl font-black text-[#F2F7FF]">T{d.table_number}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-2xl font-bold text-white truncate">{d.name}</p>
                          <p className="text-lg font-semibold text-[#DCE8F5] truncate">
                            {d.game_type}{d.stakes ? ` ${d.stakes}` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          {isOverdue ? (
                            <span className="inline-block px-3 py-1 rounded-lg bg-[#EF4444] text-white text-lg font-black tracking-wide">
                              {tr(dueLabel)}
                            </span>
                          ) : (
                            <p className={`text-2xl font-mono font-black ${isWarning ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                              {elapsedMin}m
                            </p>
                          )}
                          <p className="text-lg text-[#9FB3C8] font-semibold mt-0.5">
                            {isOverdue ? `+${elapsedMin - downMin}m Over` : `${minsLeft}m Left`}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                  {dealing.length === 0 && (
                    <p className="text-2xl text-[#9FB3C8] font-bold col-span-2 text-center py-12">{tr('No Dealers At Tables')}</p>
                  )}
                </div>
              </div>

              {/* RIGHT: Break & Standby */}
              <div className="cmd-tv-side-rail w-96 cmd-tv-panel m-3 md:ml-0 cmd-tv-desktop-ml-0 p-6 overflow-y-auto flex-shrink-0">
                {/* On Break */}
                <div className="mb-8">
                  <h2 className="text-lg font-bold text-[#DCE8F5] uppercase tracking-[0.2em] mb-3 flex items-center gap-2">
                    <Coffee className="w-5 h-5 text-[#F2F7FF]" /> {tr('On Break')} ({onBreak.length})
                  </h2>
                  {onBreak.length === 0 ? (
                    <p className="text-[#DCE8F5] text-lg">{tr('No Dealers On Break')}</p>
                  ) : (
                    <div className="space-y-2.5">
                      {onBreak.map(d => {
                        const breakMin = d.break_started_at && nowMs > 0
                          ? Math.max(0, Math.floor((nowMs - new Date(d.break_started_at).getTime()) / 60000))
                          : null;
                        return (
                          <div key={d.id} className="bg-[#1054AE]/12 border border-[#1054AE]/40 rounded-xl p-3.5 flex items-center gap-3 break-pulse">
                            <div className="w-10 h-10 rounded-full bg-[#1054AE]/20 flex items-center justify-center shrink-0">
                              <span className="text-lg font-black text-[#F2F7FF]">B</span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-lg font-bold text-white truncate">{d.name}</p>
                              <p className="text-lg font-semibold text-[#F2F7FF]">
                                {breakMin !== null ? `On Break · ${breakMin}m` : 'On Break'}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Standby */}
                <div>
                  <h2 className="text-lg font-bold text-[#DCE8F5] uppercase tracking-[0.2em] mb-3 flex items-center gap-2">
                    <Users className="w-5 h-5 text-[#F2F7FF]" /> {tr('Standby')} ({standby.length})
                  </h2>
                  {standby.length === 0 ? (
                    <p className="text-[#DCE8F5] text-lg">{tr('No Dealers On Standby')}</p>
                  ) : (
                    <div className="space-y-2">
                      {standby.map((d, idx) => (
                        <div key={d.id} className="cmd-tv-row rounded-xl p-3.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-2.5 h-2.5 rounded-full bg-[#0C55C0] shrink-0" />
                            <p className="text-lg font-semibold text-white truncate">{d.name}</p>
                          </div>
                          {idx === 0 && (
                            <span className="text-lg font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/20 text-[#F2F7FF] shrink-0">
                              {tr('Next Up')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Dealer Push & Break Ticker */}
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

        {/* Footer */}
        <div className="border-t border-white/10 px-8 py-2 flex items-center justify-between flex-shrink-0">
          <p className="text-lg text-[#BDD0E2]">{tr('Rotation Schedule Managed From Floor Manager Tablet')}</p>
          <p className="text-[#9FB3C8] text-lg tracking-wider">{tr('Powered By Smarter.Poker')}</p>
        </div>
      </main>
      </TvDisplayShell>
    </>
  );

  return content;
}
