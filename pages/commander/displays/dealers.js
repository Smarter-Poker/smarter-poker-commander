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
import { Loader2, AlertTriangle, ArrowRight, Coffee, Users, Clock } from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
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

const DOWN_DURATION_MIN = 30;
const WARN_DOWN_MIN = 25;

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
    .filter(d => !activeDealerIds.has(String(d.id)) && d.current_status === 'on_break')
    .sort((a, b) => {
      const tA = a.break_started_at ? new Date(a.break_started_at).getTime() : 0;
      const tB = b.break_started_at ? new Date(b.break_started_at).getTime() : 0;
      return tA - tB;
    });

  const standby = dealerList.filter(d =>
    !activeDealerIds.has(String(d.id))
    && d.is_active !== false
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

  const [venueId, setVenueId] = useState(null);
  const [dealers, setDealers] = useState([]);
  const [rotations, setRotations] = useState([]);
  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [now, setNow] = useClientNow();
  const wakeLockRef = useRef(null);
  useDisplayHeartbeat({ venueId, currentScreen: 'dealers' });

  useEffect(() => {
    try {
      const s = getStaffData();
      const vid = router.query.venue_id || router.query.venue || s?.venue_id || getVenueId() || null;
      if (vid) setVenueId(vid);
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [dealerRes, rotRes, tableRes] = await Promise.all([
        commanderFetch(`/api/commander/dealers?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/dealers/rotations?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
      ]);

      let anyOk = false;

      if (dealerRes?.ok) {
        const dealerJson = await dealerRes.json().catch(() => null);
        if (dealerJson?.success) {
          const d = apiData(dealerJson);
          setDealers(asArray(d.dealers).length > 0 ? asArray(d.dealers) : asArray(dealerJson.data));
          anyOk = true;
        }
      }

      let activeRots = [];
      if (rotRes?.ok) {
        const rotJson = await rotRes.json().catch(() => null);
        if (rotJson?.success) {
          const d = apiData(rotJson);
          activeRots = asArray(d.rotations).length > 0 ? asArray(d.rotations) : asArray(rotJson.data);
          anyOk = true;
        }
      } else {
        // Fallback to schedule endpoint only when /rotations fails
        const schedRes = await commanderFetch(`/api/commander/dealers/schedule?venue_id=${venueId}&active_only=true`, opts).catch(() => null);
        if (schedRes?.ok) {
          const schedJson = await schedRes.json().catch(() => null);
          if (schedJson?.success) {
            const d = apiData(schedJson);
            activeRots = asArray(d.rotations).length > 0 ? asArray(d.rotations) : asArray(schedJson.data);
            anyOk = true;
          }
        }
      }
      setRotations(activeRots);

      if (tableRes?.ok) {
        const tableJson = await tableRes.json().catch(() => null);
        if (tableJson?.success) {
          const d = apiData(tableJson);
          setTables(asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tableJson.data));
        }
      }

      setFetchError(anyOk ? '' : 'Dealer Rotation Feed Temporarily Unavailable - Retrying');
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/dealers]', err);
        setFetchError('Connection Interrupted - Retrying');
      }
    } finally {
      setLoading(false);
    }
    setNow(new Date());
  }, [venueId, setNow]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const poll = setInterval(() => fetchData(controller.signal), 15000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => { controller.abort(); clearInterval(poll); clearInterval(clock); };
  }, [venueId, fetchData, setNow]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['dealers', 'tables'] });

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
    try {
      const p = document.documentElement?.requestFullscreen?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
  };

  const { dealing, onBreak, standby, onDutyCount } = useMemo(
    () => categorizeDealers(dealers, rotations, tables),
    [dealers, rotations, tables]
  );

  const nowMs = now ? now.getTime() : 0;

  // Compute earliest due push across active downs (30-minute standard down)
  const minutesUntilNextPush = useMemo(() => {
    if (!nowMs || dealing.length === 0) return null;
    const elapsedList = dealing
      .filter(d => d.started_at)
      .map(d => Math.max(0, Math.floor((nowMs - new Date(d.started_at).getTime()) / 60000)));
    if (elapsedList.length === 0) return null;
    const longestDown = Math.max(...elapsedList);
    return Math.max(0, DOWN_DURATION_MIN - longestDown);
  }, [dealing, nowMs]);

  // "Up Next" Push Queue preview (longest-resting standby or break dealer -> active table string -> Break)
  const nextIncomingDealer = standby[0] || onBreak[0] || null;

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

      <div
        onClick={goFullscreen}
        className={`${isPreview ? 'h-[calc(100vh-56px)]' : 'h-screen'} bg-black text-white font-['Inter'] select-none overflow-hidden flex flex-col`}
      >
        {/* Header */}
        <div className="bg-[#22D3EE] px-8 py-4 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-6">
            <h1 className="text-3xl font-black tracking-wide text-[#040D18]">DEALER ROTATION</h1>
            <span className="text-lg font-bold text-[#040D18]/80">
              <strong className="text-[#040D18]">{onDutyCount}</strong> Dealers On Duty
            </span>
          </div>
          <div className="text-right text-[#040D18]">
            <p className="text-4xl font-mono font-black tabular-nums">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </p>
            {minutesUntilNextPush !== null && (
              <p className="text-sm font-extrabold">
                {minutesUntilNextPush === 0
                  ? 'PUSH DUE NOW'
                  : `Next Push In ${minutesUntilNextPush} Min`}
              </p>
            )}
          </div>
        </div>

        {fetchError && (
          <div className="bg-[#EF4444]/15 border-b border-[#EF4444]/40 px-6 py-2 flex items-center justify-center gap-2 text-sm font-bold text-white flex-shrink-0">
            <AlertTriangle className="w-4 h-4 text-[#EF4444]" /> {fetchError}
          </div>
        )}

        {/* "Up Next" Dealer Push Order Queue Strip */}
        {(nextIncomingDealer || dealing.length > 0) && (
          <div className="cmd-device-band bg-[#0A1829] border-b border-[#445E77]/60 px-8 py-3 flex items-center gap-3 overflow-x-auto flex-shrink-0">
            <span className="text-xs font-extrabold uppercase tracking-widest text-[#22D3EE] shrink-0">
              Up Next Push String:
            </span>
            {nextIncomingDealer && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#5AA9FF]/20 border border-[#5AA9FF]/50 text-[#5AA9FF] text-sm font-bold shrink-0">
                {nextIncomingDealer.name}
              </span>
            )}
            {dealing.map(d => (
              <span key={`q-${d.id}`} className="inline-flex items-center gap-2 shrink-0">
                <ArrowRight className="w-4 h-4 text-[#7F97B0]" />
                <span className="px-3 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-sm font-bold text-white">
                  T{d.table_number} ({d.name})
                </span>
              </span>
            ))}
            {dealing.length > 0 && (
              <span className="inline-flex items-center gap-2 shrink-0">
                <ArrowRight className="w-4 h-4 text-[#7F97B0]" />
                <span className="px-3 py-1 rounded-full bg-[#22D3EE]/15 border border-[#22D3EE]/40 text-sm font-bold text-[#22D3EE]">
                  Break
                </span>
              </span>
            )}
          </div>
        )}

        {/* Main Layout */}
        <div className="flex-1 flex overflow-hidden min-h-0">
          {loading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-12 h-12 text-[#22D3EE] animate-spin" />
            </div>
          ) : (
            <>
              {/* LEFT: Currently Dealing */}
              <div className="flex-1 p-6 border-r border-white/10 overflow-y-auto">
                <h2 className="text-lg font-bold text-[#BDD0E2] uppercase tracking-[0.2em] mb-4 flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[#86DAFF]" /> At Tables ({dealing.length})
                </h2>
                <div className="grid grid-cols-2 gap-4">
                  {dealing.map(d => {
                    const elapsedMin = d.started_at && nowMs > 0
                      ? Math.max(0, Math.floor((nowMs - new Date(d.started_at).getTime()) / 60000))
                      : 0;
                    const isOverdue = elapsedMin >= DOWN_DURATION_MIN;
                    const isWarning = !isOverdue && elapsedMin >= WARN_DOWN_MIN;
                    const minsLeft = Math.max(0, DOWN_DURATION_MIN - elapsedMin);

                    return (
                      <div
                        key={d.id}
                        className={`rounded-2xl p-4 flex items-center gap-4 border-2 ${
                          isOverdue
                            ? 'bg-[#EF4444]/15 border-[#EF4444] push-due'
                            : isWarning
                              ? 'bg-[#22D3EE]/15 border-[#22D3EE]'
                              : 'bg-[#0C55C0]/15 border-[#1981EC]/40'
                        }`}
                      >
                        <div className="w-14 h-14 rounded-2xl bg-[#0A1829] border border-[#445E77] flex items-center justify-center shrink-0">
                          <span className="text-2xl font-black text-[#86DAFF]">T{d.table_number}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-2xl font-bold text-white truncate">{d.name}</p>
                          <p className="text-sm font-semibold text-[#BDD0E2] truncate">
                            {d.game_type}{d.stakes ? ` ${d.stakes}` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          {isOverdue ? (
                            <span className="inline-block px-3 py-1 rounded-lg bg-[#EF4444] text-white text-sm font-black tracking-wide">
                              PUSH DUE
                            </span>
                          ) : (
                            <p className={`text-2xl font-mono font-black ${isWarning ? 'text-[#22D3EE]' : 'text-[#86DAFF]'}`}>
                              {elapsedMin}m
                            </p>
                          )}
                          <p className="text-xs text-[#9FB3C8] font-semibold mt-0.5">
                            {isOverdue ? `+${elapsedMin - DOWN_DURATION_MIN}m Over` : `${minsLeft}m Left`}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                  {dealing.length === 0 && (
                    <p className="text-2xl text-white/25 font-bold col-span-2 text-center py-12">No Dealers At Tables</p>
                  )}
                </div>
              </div>

              {/* RIGHT: Break & Standby */}
              <div className="w-96 p-6 overflow-y-auto flex-shrink-0">
                {/* On Break */}
                <div className="mb-8">
                  <h2 className="text-lg font-bold text-[#BDD0E2] uppercase tracking-[0.2em] mb-3 flex items-center gap-2">
                    <Coffee className="w-5 h-5 text-[#22D3EE]" /> On Break ({onBreak.length})
                  </h2>
                  {onBreak.length === 0 ? (
                    <p className="text-white/30 text-sm">No Dealers On Break</p>
                  ) : (
                    <div className="space-y-2.5">
                      {onBreak.map(d => {
                        const breakMin = d.break_started_at && nowMs > 0
                          ? Math.max(0, Math.floor((nowMs - new Date(d.break_started_at).getTime()) / 60000))
                          : null;
                        return (
                          <div key={d.id} className="bg-[#22D3EE]/12 border border-[#22D3EE]/40 rounded-xl p-3.5 flex items-center gap-3 break-pulse">
                            <div className="w-10 h-10 rounded-full bg-[#22D3EE]/20 flex items-center justify-center shrink-0">
                              <span className="text-base font-black text-[#22D3EE]">B</span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-lg font-bold text-white truncate">{d.name}</p>
                              <p className="text-xs font-semibold text-[#22D3EE]">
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
                  <h2 className="text-lg font-bold text-[#BDD0E2] uppercase tracking-[0.2em] mb-3 flex items-center gap-2">
                    <Users className="w-5 h-5 text-[#5AA9FF]" /> Standby ({standby.length})
                  </h2>
                  {standby.length === 0 ? (
                    <p className="text-white/30 text-sm">No Dealers On Standby</p>
                  ) : (
                    <div className="space-y-2">
                      {standby.map((d, idx) => (
                        <div key={d.id} className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-2.5 h-2.5 rounded-full bg-[#0C55C0] shrink-0" />
                            <p className="text-lg font-semibold text-white/90 truncate">{d.name}</p>
                          </div>
                          {idx === 0 && (
                            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#5AA9FF]/20 text-[#5AA9FF] shrink-0">
                              Next Up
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
            accentColor="#22D3EE"
            bgColor="#000"
            fontSize={18}
            borderColor="rgba(255,255,255,0.1)"
            speed={50}
            showBorder={true}
          />
        </div>

        {/* Footer */}
        <div className="border-t border-white/10 px-8 py-2 flex items-center justify-between flex-shrink-0">
          <p className="text-sm text-white/30">Rotation Schedule Managed From Floor Manager Tablet</p>
          <p className="text-white/25 text-xs tracking-wider">Powered By Smarter.Poker</p>
        </div>
      </div>
    </>
  );

  if (!isPreview) return content;
  return (
    <CommanderLayout title="Dealer Rotation Display" backHref="/commander/dashboard?card=displays">
      {content}
    </CommanderLayout>
  );
}
