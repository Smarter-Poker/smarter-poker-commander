/**
 * Tournament Structure TV Display
 * /commander/tournaments/[id]/structure-display
 *
 * Full-screen blind schedule display for TV via HDMI transmitter, with print-ready
 * structure sheet support, Late Reg / Color-Up badges, auto-scrolling active level,
 * and authenticated commanderFetch with automatic public TV fallback.
 */
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { Maximize2, Printer, RefreshCw } from 'lucide-react';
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
import { getGameVariantLabel } from '../../../../src/components/commander/tournaments/tournamentTemplates';
import { formatTournamentCurrency, simulateTournamentRun, normalizeShotClockConfig } from '../../../../src/lib/commander/tournamentAnalytics';
import { generateQrPath } from '../../../../src/lib/commander/qrSvg';

const parseBlinds = (raw) => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return p;
    } catch (e) {
      console.warn('[App] Handled exception:', e);
    }
  }
  return [];
};

const COLOR_UP_THRESHOLDS = [100, 500, 1000, 5000, 25000];

export function detectColorUpLabel(levels, breakIndex) {
  const row = levels[breakIndex];
  if (!row?.is_break) return null;
  if (row.color_up) {
    const num = Number(row.color_up);
    if (Number.isFinite(num) && num > 0) {
      return num >= 1000 && num % 1000 === 0 ? `Color-Up ${num / 1000}Ks` : `Color-Up ${num}s`;
    }
    return `Color-Up ${row.color_up}`;
  }
  if (typeof row.label === 'string' && /color[\s-]*up/i.test(row.label)) return row.label;

  let prevPlaying = null;
  for (let i = breakIndex - 1; i >= 0; i--) {
    if (!levels[i]?.is_break) { prevPlaying = levels[i]; break; }
  }
  let nextPlaying = null;
  for (let i = breakIndex + 1; i < levels.length; i++) {
    if (!levels[i]?.is_break) { nextPlaying = levels[i]; break; }
  }
  if (!prevPlaying || !nextPlaying) return null;
  const prevSb = Number(prevPlaying.small_blind) || 0;
  const nextSb = Number(nextPlaying.small_blind) || 0;
  for (const denom of COLOR_UP_THRESHOLDS) {
    if (prevSb < denom && nextSb >= denom) {
      const removed = denom === 100 ? 25 : denom === 500 ? 100 : denom === 1000 ? 500 : denom === 5000 ? 1000 : 5000;
      return removed >= 1000 ? `Color-Up ${removed / 1000}Ks` : `Color-Up ${removed}s`;
    }
  }
  return null;
}

export default function StructureDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-tournaments-id-structure-display'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const [tournament, setTournament] = useState(null);
  const [clockData, setClockData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [now, setNow] = useClientNow();
  const [publicOrigin, setPublicOrigin] = useState('https://commander.smarter.poker');
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setPublicOrigin(window.location.origin);
    }
  }, []);
  const publicQrUrl = id ? `${publicOrigin.replace(/\/+$/, '')}/commander/tournaments/${encodeURIComponent(String(id))}/public` : '';
  const publicQr = useMemo(() => {
    if (!publicQrUrl) return null;
    try {
      return generateQrPath(publicQrUrl, { quietZone: 3, ecLevel: 'M' });
    } catch {
      return null;
    }
  }, [publicQrUrl]);
  const isPreview = router.query.preview === '1' || router.query.preview === 'true';
  const venueId = tournament?.venue_id || router.query.venue_id || router.query.venue || getVenueId() || null;
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'structure', tournamentId: id || null, disabled: isPreview });
  const { staleLabel } = useTvScreen();
  const currentRef = useRef(null);

  // Hydrate immediately from reboot-resilient offline snapshot during brief Wi-Fi drops.
  useEffect(() => {
    if (!router.isReady || !id) return;
    const cached = loadTvBoardSnapshot(`structure_${id}`, venueId || 'default');
    if (cached?.payload) {
      if (cached.payload.tournament) setTournament((prev) => prev || cached.payload.tournament);
      if (cached.payload.clockData) setClockData((prev) => prev || cached.payload.clockData);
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
        `/api/commander/tournaments/${id}/floor-view?include=tournament,clock,stats`,
        opts
      );

      if (fvRes.ok) {
        const fvJson = await fvRes.json().catch(() => null);
        if (fvJson?.success) {
          const payload = apiData(fvJson);
          const tourney = asObject(payload.tournament);
          const clockObj = asObject(payload.clock);
          const nextClockData = {
            tournament: { current_level: clockObj.current_level ?? -1 },
            blindStructure: parseBlinds(tourney.blind_structure),
          };
          setTournament(tourney);
          setClockData(nextClockData);
          saveTvBoardSnapshot(`structure_${id}`, tourney?.venue_id || venueId || 'default', {
            tournament: tourney,
            clockData: nextClockData,
          });
          setLoadError(null);
          setLoading(false);
          setNow(new Date());
          return;
        }
      }

      // Public fallback for unauthenticated lobby TVs (401/403 on floor-view)
      if (fvRes.status === 401 || fvRes.status === 403) {
        const [tRes, cRes] = await Promise.all([
          commanderFetch(`/api/commander/tournaments/${id}`, opts).then(r => r.json()).catch(() => ({ success: false })),
          commanderFetch(`/api/commander/tournaments/${id}/clock`, opts).then(r => r.json()).catch(() => ({ success: false })),
        ]);
        const tData = apiData(tRes);
        const cData = apiData(cRes);
        if (tRes?.success && tData.tournament) {
          setTournament(tData.tournament);
          if (cRes?.success) setClockData(cData);
          saveTvBoardSnapshot(`structure_${id}`, tData.tournament?.venue_id || venueId || 'default', {
            tournament: tData.tournament,
            clockData: cRes?.success ? cData : null,
          });
          setLoadError(null);
        } else {
          const msg = typeof tRes?.error === 'string'
            ? tRes.error
            : (tRes?.error?.message || 'Unable To Load Blind Structure');
          setLoadError(msg);
        }
      } else {
        const errBody = await fvRes.json().catch(() => null);
        const msg = typeof errBody?.error === 'string'
          ? errBody.error
          : (errBody?.error?.message || `Unable To Load Blind Structure (${fvRes.status})`);
        setLoadError(msg);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn(err);
        setLoadError('Connection Error Loading Blind Structure.');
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

  const currentLevel = clockData?.tournament?.current_level ?? -1;

  // Scroll active blind level into view on long 25+ level structures
  useEffect(() => {
    if (currentLevel >= 0) {
      currentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [currentLevel]);

  // Auto-open print dialog when accessed with ?print=1 once tournament loaded
  const printTriggeredRef = useRef(false);
  useEffect(() => {
    if (!router.isReady || router.query.print !== '1' || printTriggeredRef.current || !tournament) return;
    printTriggeredRef.current = true;
    const timer = setTimeout(() => {
      if (typeof window !== 'undefined') window.print();
    }, 350);
    return () => clearTimeout(timer);
  }, [router.isReady, router.query.print, tournament]);

  const goFullscreen = () => requestElementFullscreen(document.documentElement);
  const handlePrint = () => {
    if (typeof window !== 'undefined') window.print();
  };

  const clockLevels = asArray(clockData?.blindStructure).map(b => ({
    small_blind: b.small_blind ?? b.smallBlind,
    big_blind: b.big_blind ?? b.bigBlind,
    ante: b.ante || 0,
    small_bet: b.small_bet ?? b.smallBet ?? null,
    big_bet: b.big_bet ?? b.bigBet ?? null,
    bring_in: b.bring_in ?? b.bringIn ?? null,
    duration: b.duration ?? b.duration_minutes,
    is_break: b.is_break ?? b.isBreak,
    is_dinner_break: b.is_dinner_break ?? b.isDinnerBreak ?? false,
    is_day_break: b.is_day_break ?? b.isDayBreak ?? false,
    label: b.label,
    color_up: b.color_up ?? b.colorUp ?? null,
  }));
  const parsedBlinds = parseBlinds(tournament?.blind_structure);
  const levels = parsedBlinds.length > 0 ? parsedBlinds : clockLevels;
  const tSettings = asObject(tournament?.settings);
  const gameVariant = tSettings.game_variant || tournament?.variant || 'nlh';
  const currency = tSettings.currency || 'USD';
  const tableMax = tSettings.table_max || 9;
  const redrawLevels = asArray(tSettings.redraw_levels);
  const shotClock = normalizeShotClockConfig(tournament || {});
  const dealerBonus = tSettings.dealer_bonus?.enabled ? tSettings.dealer_bonus : null;
  const flightLabel = tournament?.flight_label || tSettings.flight_label || null;
  const playLevelsOnly = levels.filter(l => !l?.is_break);
  const anteLevels = playLevelsOnly.filter(l => Number(l?.ante) > 0);
  const isBbaStructure = anteLevels.length > 0 && anteLevels.every(l => Number(l.ante) === Number(l.big_blind));
  const firstBigBlind = Number(playLevelsOnly[0]?.big_blind) || 0;
  const startingBB = firstBigBlind > 0 && Number(tournament?.starting_chips) > 0
    ? Math.round(Number(tournament.starting_chips) / firstBigBlind)
    : 0;
  const simSummary = simulateTournamentRun({
    startingChips: Number(tournament?.starting_chips) || 20000,
    expectedEntries: Number(tournament?.current_entries) || 50,
    blindStructure: levels,
    lateRegLevels: Number(tournament?.late_registration_levels) || 0,
  });
  const startingChipsText = tournament?.starting_chips
    ? `${Number(tournament.starting_chips).toLocaleString()} Chips${startingBB > 0 ? ` (${startingBB} BB)` : ''}`
    : '-- Chips';

  let runningLevelNum = 0;
  const annotatedLevels = levels.map((level, idx) => {
    if (!level.is_break) runningLevelNum++;
    return {
      level,
      idx,
      levelNum: level.is_break ? null : runningLevelNum,
      isCurrent: idx === currentLevel,
      isPast: currentLevel >= 0 && idx < currentLevel,
      isLateRegEnd: !level.is_break && Number(tournament?.late_registration_levels) === runningLevelNum,
      isRebuyEnd: !level.is_break && Boolean(tournament?.allows_rebuys) && Number(tournament?.rebuy_end_level) === runningLevelNum,
      isRowBba: !level.is_break && Number(level.ante) > 0 && Number(level.ante) === Number(level.big_blind),
      colorUpTag: level.is_break ? detectColorUpLabel(levels, idx) : null,
    };
  });
  const useTwoColScreen = annotatedLevels.length > 10;
  const splitIndex = useTwoColScreen ? Math.ceil(annotatedLevels.length / 2) : annotatedLevels.length;
  const levelColumns = useTwoColScreen
    ? [annotatedLevels.slice(0, splitIndex), annotatedLevels.slice(splitIndex)]
    : [annotatedLevels];
  const rowPadClass = annotatedLevels.length > 16 ? 'py-1.5' : 'py-2.5';

  return (
    <>
      <SEOHead
        title="Commander - Structure Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <InlineStyle css={`
        body { overflow: hidden; }
        @keyframes pulse-current { 0%, 100% { opacity: 1; } 50% { opacity: 0.78; } }
        .current-level { animation: pulse-current 2s ease-in-out infinite; }
        @media print {
          body { overflow: visible !important; background: #ffffff !important; color: #000000 !important; }
          .no-print { display: none !important; }
          .structure-root { height: auto !important; background: #ffffff !important; color: #000000 !important; }
          .structure-scroll { overflow: visible !important; }
          .structure-columns { display: block !important; }
          .structure-col-header-secondary { display: none !important; }
        }
      `} />

      <TvDisplayShell
        screenName="Structure"
        venueId={venueId}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={staleLabel}
        isPreview={isPreview}
      >
      <main className="structure-root h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none flex flex-col">

        {/* Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-3 sm:px-6 cmd-tv-desktop-px-8 py-3 sm:py-4 flex flex-wrap items-center justify-between gap-3 sm:gap-4 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {isPreview && <DisplayPreviewBackButton fallbackHref={id ? `/commander/td/${id}/clock` : '/commander/displays'} />}
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-2xl font-bold text-white truncate">{tournament?.name || 'Tournament Structure'}</h1>
                <span className="px-2.5 py-0.5 rounded-full bg-[#040D18]/40 border border-white/30 text-[#F2F7FF] text-xs font-extrabold tracking-wide">
                  {getGameVariantLabel(gameVariant)}
                </span>
                {flightLabel && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#1054AE]/40 border border-white/35 text-white text-xs font-extrabold tracking-wide">
                    {flightLabel}
                  </span>
                )}
                {tableMax && tableMax !== 9 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#040D18]/40 border border-white/25 text-[#F2F7FF] text-xs font-bold">
                    {tableMax}-Max
                  </span>
                )}
                {shotClock.enabled && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#0A1829]/70 border border-white/25 text-[#F2F7FF] text-xs font-bold">
                    Table-Tablet Shot Clock: {shotClock.seconds}s
                  </span>
                )}
                {isBbaStructure && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE]/60 text-[#F2F7FF] text-xs font-extrabold tracking-wide">
                    BBA
                  </span>
                )}
              </div>
              <p className="text-sm text-[#F2F7FF]">
                {formatTournamentCurrency(tournament?.buyin_amount ?? 0, currency)}+{formatTournamentCurrency(tournament?.buyin_fee ?? 0, currency)} · {startingChipsText}
                {simSummary.maxLateRegBB > 0 ? ` · Max LR ${simSummary.maxLateRegBB} BB` : ''}
                {dealerBonus ? ` · +${formatTournamentCurrency(dealerBonus.cost, currency)} Bonus (${Number(dealerBonus.chips).toLocaleString()} Chips)` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 no-print">
            {id && (
              <>
                <Link
                  href={`/commander/tournaments/${id}/clock-display`}
                  className="px-3 py-1.5 rounded-lg bg-[#040D18]/50 border border-white/20 text-xs font-semibold text-white hover:bg-[#040D18]/80"
                >
                  Clock
                </Link>
                <Link
                  href={`/commander/tournaments/${id}/seating-display`}
                  className="px-3 py-1.5 rounded-lg bg-[#040D18]/50 border border-white/20 text-xs font-semibold text-white hover:bg-[#040D18]/80"
                >
                  Seating
                </Link>
              </>
            )}
            <SatinButton variant="secondary"
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/25 text-xs font-semibold text-white hover:bg-[#040D18]/80"
            >
              <Printer className="w-3.5 h-3.5" /> Print Structure
            </SatinButton>
            <SatinButton variant="secondary"
              type="button"
              onClick={goFullscreen}
              aria-label="Enter Fullscreen"
              className="p-2 rounded-lg border border-white/25 text-white hover:bg-[#040D18]/80"
            >
              <Maximize2 className="w-4 h-4" />
            </SatinButton>
            <p className="hidden sm:block cmd-tv-desktop-show-block text-3xl font-mono font-bold tabular-nums text-white pl-2">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
        </div>

        {/* Structure Table */}
        <div className="structure-scroll flex-1 overflow-y-auto px-2 sm:px-6 py-4">
          {loadError ? (
            <div className="h-full flex flex-col items-center justify-center gap-4 text-center">
              <p className="text-2xl font-bold text-[#EF4444]">Structure Display Unavailable</p>
              <p className="text-base text-[#BDD0E2] max-w-md">{loadError}</p>
              <SatinButton variant="primary"
                type="button"
                onClick={() => { setLoadError(null); setLoading(true); fetchData(); }}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white text-base font-bold"
              >
                <RefreshCw className="w-4 h-4" /> Try Again
              </SatinButton>
            </div>
          ) : loading && levels.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <p className="text-2xl font-semibold text-[#BDD0E2]">Loading Blind Structure...</p>
            </div>
          ) : levels.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <p className="text-xl font-semibold text-[#BDD0E2]">No Blind Structure Configured</p>
            </div>
          ) : (
            <div className={`structure-columns grid gap-x-6 gap-y-2 ${useTwoColScreen ? 'grid-cols-1 md:grid-cols-2 cmd-tv-desktop-cols-2' : 'grid-cols-1'}`}>
              {levelColumns.map((colItems, colIdx) => (
                <div key={colIdx} className="min-w-0">
                  {/* Column headers */}
                  <div className={`${colIdx > 0 ? 'structure-col-header-secondary ' : ''}grid grid-cols-[36px_1fr_1fr_1fr_52px] sm:grid-cols-[72px_1fr_1fr_1fr_100px] cmd-tv-desktop-structure-row gap-2 sm:gap-4 px-4 py-2 text-sm text-[#BDD0E2] uppercase tracking-wider border-b border-[#445E77] sticky top-0 bg-[#040D18] z-10 font-bold`}>
                    <span>Level</span>
                    <span>Small Blind</span>
                    <span>Big Blind</span>
                    <span>Ante</span>
                    <span className="text-right">Duration</span>
                  </div>

                  <div className="space-y-1 pt-2">
                    {colItems.map(({ level, idx: i, levelNum, isCurrent, isPast, isLateRegEnd, isRebuyEnd, isRowBba, colorUpTag }) => {
                      if (level.is_break) {
                        const isDinnerBreak = Boolean(level.is_dinner_break) || /dinner/i.test(String(level.label || ''));
                        const isDayBreak = Boolean(level.is_day_break) || /bag\s*&\s*tag|end\s+of\s+day/i.test(String(level.label || ''));
                        const badgeCode = isDayBreak ? 'DAY' : (isDinnerBreak ? 'DIN' : 'BRK');
                        return (
                          <div
                            key={i}
                            ref={isCurrent ? currentRef : null}
                            className={`grid grid-cols-[36px_1fr_52px] sm:grid-cols-[72px_1fr_100px] cmd-tv-desktop-break-row gap-2 sm:gap-4 items-center px-4 ${rowPadClass} rounded-lg ${
                              isCurrent ? 'bg-[#1054AE]/25 border-2 border-[#1054AE] current-level' :
                              isPast ? 'opacity-35 bg-[#1054AE]/5' :
                              isDayBreak ? 'bg-[#0C55C0]/25 border border-[#1054AE]' :
                              isDinnerBreak ? 'bg-[#1054AE]/20 border border-[#1054AE]/70' :
                              'bg-[#1054AE]/10 border border-[#1054AE]/30'
                            }`}
                          >
                            <span className="text-[#F2F7FF] font-extrabold">{badgeCode}</span>
                            <div className="flex items-center gap-3 flex-wrap">
                              <span className="text-[#F2F7FF] font-bold text-lg">{level.label || (isDinnerBreak ? 'Dinner Break' : isDayBreak ? 'End Of Day - Bag & Tag' : 'Break')}</span>
                              {isDinnerBreak && (
                                <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/40 border border-white/30 text-white text-xs font-extrabold uppercase tracking-wide">
                                  Dinner Break
                                </span>
                              )}
                              {isDayBreak && (
                                <span className="px-2 py-0.5 rounded-full bg-[#0C55C0] border border-white/40 text-white text-xs font-extrabold uppercase tracking-wide">
                                  Bag &amp; Tag
                                </span>
                              )}
                              {colorUpTag && (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#0C55C0]/40 border border-[#1054AE]/60 text-[#F2F7FF] text-xs font-extrabold tracking-wide">
                                  <span className="w-2 h-2 rounded-full bg-[#1054AE]" aria-hidden="true" />
                                  {colorUpTag}
                                </span>
                              )}
                            </div>
                            <span className="text-right text-[#F2F7FF] font-bold text-lg">{level.duration ?? level.duration_minutes ?? 0}m</span>
                          </div>
                        );
                      }

                      return (
                        <div key={i} className="space-y-1">
                          <div
                            ref={isCurrent ? currentRef : null}
                            className={`grid grid-cols-[36px_1fr_1fr_1fr_52px] sm:grid-cols-[72px_1fr_1fr_1fr_100px] cmd-tv-desktop-structure-row gap-2 sm:gap-4 items-center px-4 ${rowPadClass} rounded-lg ${
                              isCurrent ? 'bg-[#0C55C0]/25 border-2 border-[#1054AE] current-level text-white' :
                              isPast ? 'opacity-35 bg-[#0A1829]/50' :
                              isLateRegEnd ? 'bg-[#0A1829] border border-[#1054AE]/60' : 'bg-[#0A1829] border border-[#445E77]/40'
                            }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className={`text-lg font-extrabold ${isCurrent ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>{levelNum}</span>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`text-xl font-semibold ${isCurrent ? 'text-white font-extrabold' : ''}`}>
                                {level.small_blind?.toLocaleString()}
                              </span>
                              {isLateRegEnd && (
                                <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-xs font-bold">
                                  Late Reg Ends
                                </span>
                              )}
                              {isRebuyEnd && (
                                <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                                  Rebuys End
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`text-xl font-semibold ${isCurrent ? 'text-white font-extrabold' : ''}`}>
                                {level.big_blind?.toLocaleString()}
                              </span>
                              {Number(level.big_bet) > 0 && (
                                <span className="text-xs text-[#BDD0E2] font-mono">
                                  (Limits {Number(level.small_bet || level.big_blind).toLocaleString()}/{Number(level.big_bet).toLocaleString()}{Number(level.bring_in) > 0 ? ` · BI ${Number(level.bring_in).toLocaleString()}` : ''})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className={`text-xl ${level.ante > 0 ? 'text-[#F2F7FF]' : 'text-white/25'} ${isCurrent ? 'font-extrabold' : ''}`}>
                                {level.ante > 0 ? level.ante.toLocaleString() : '-'}
                              </span>
                              {isRowBba && (
                                <span className="px-1.5 py-0.5 rounded bg-[#1054AE]/20 border border-[#1054AE]/50 text-[#F2F7FF] text-[11px] font-extrabold tracking-wide">
                                  BBA
                                </span>
                              )}
                            </div>
                            <span className={`text-right text-lg ${isCurrent ? 'font-extrabold text-white' : 'text-[#BDD0E2]'}`}>
                              {level.duration ?? level.duration_minutes ?? 0}m
                            </span>
                          </div>
                          {isLateRegEnd && (
                            <div className="flex items-center gap-3 px-3 py-0.5">
                              <div className="flex-1 border-t border-dashed border-[#1054AE]/60" />
                              <span className="text-xs font-bold text-[#F2F7FF] tracking-wide">
                                Late Registration Closes After Level {levelNum}
                              </span>
                              <div className="flex-1 border-t border-dashed border-[#1054AE]/60" />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Dealer Push/Break + Promo Ticker */}
        <div className="no-print">
          <DealerTicker
            accentColor="#1054AE"
            bgColor="#040D18"
            fontSize={16}
            borderColor="rgba(255,255,255,0.12)"
            speed={50}
            showBorder={true}
          />
        </div>

        {/* Footer */}
        <div className="cmd-device-band border-t border-[#445E77]/60 px-6 py-3 flex items-center justify-between gap-4 flex-shrink-0 bg-[#0A1829]">
          <div className="flex gap-5 text-sm text-[#A9BDD1] flex-wrap items-center">
            {tournament?.allows_rebuys && <span>Rebuys Thru Level {tournament.rebuy_end_level}</span>}
            {tournament?.allows_addon && <span>Add-On Available At Break</span>}
            {tournament?.late_registration_levels > 0 && <span>Late Reg Thru Level {tournament.late_registration_levels}</span>}
            {redrawLevels.length > 0 && <span>Redraws At {redrawLevels.join(' / ')} Players</span>}
            {shotClock.enabled && <span>Table-Tablet Shot Clock: {shotClock.seconds}s ({shotClock.time_bank_chips} Time Banks)</span>}
            <span>TDA 2024 Rules · {tableMax}-Max</span>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            {publicQr && (
              <div
                data-testid="structure-display-public-qr"
                className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl bg-[#0D192E] border border-[#445E77]"
              >
                <svg
                  width="54"
                  height="54"
                  viewBox={`0 0 ${publicQr.viewSize} ${publicQr.viewSize}`}
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label="Scan For Live Clock And Seat Card"
                  className="rounded flex-shrink-0"
                >
                  <rect width={publicQr.viewSize} height={publicQr.viewSize} fill="#FFFFFF" />
                  <path d={publicQr.path} fill="#0A1829" />
                </svg>
                <div className="text-left leading-tight">
                  <p className="text-xs font-extrabold text-[#F2F7FF]">Scan For Live Clock &amp; Seat Card</p>
                  <p className="text-[10px] text-[#9FB3C8]">Live Blinds, Payouts &amp; Redraw</p>
                </div>
              </div>
            )}
            <p className="text-[#9FB3C8] text-xs tracking-wider hidden sm:block">Powered By Smarter.Poker</p>
          </div>
        </div>
      </main>
      </TvDisplayShell>
    </>
  );
}
