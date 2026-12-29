/**
 * Lobby Display
 * /commander/lobby
 *
 * Full-screen TV display for poker room lobby/entrance.
 * Walk-in players see at a glance:
 * - All currently running cash games with stakes & open seats
 * - Waitlist count scoped per Game Type + Stakes
 * - Live High Hand / Jackpot banner
 * - Active tournaments with status
 * - Scrolling active promotions ticker
 * - Scan-To-Join Waitlist QR code
 *
 * Auto-refreshes, wake lock, fullscreen on tap, auto-paginates when > 6 games run.
 */
import { qrImageUrl } from '../../src/lib/commander/qrSymbol';
import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import SEOHead from '../../src/components/seo/SEOHead';
import DisplayPreviewBackButton from '../../src/components/commander/displays/DisplayPreviewBackButton';
import TvDisplayShell from '../../src/components/commander/displays/TvDisplayShell';
import { Trophy, Users, QrCode, AlertTriangle, Loader2, Sparkles } from 'lucide-react';
import useWakeLock from '../../src/hooks/useWakeLock';
import useDisplayHeartbeat from '../../src/hooks/useDisplayHeartbeat';
import { useCommanderSync } from '../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../src/engine/EventBus';
import { getVenueId } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import useClubBranding from '../../src/lib/commander/useClubBranding';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClientNow, { formatClientTime } from '../../src/hooks/useClientNow';
import useVisibilityPolling from '../../src/hooks/useVisibilityPolling';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, t } from '../../src/lib/commander/i18n';
import { displayPlayerName } from '../../src/lib/commander/displayPrivacy';
import { useTvScreen } from '../../src/lib/commander/tvScreen';
import { requestElementFullscreen } from '../../src/lib/commander/tvViewportFit';
import { SatinButton, SatinBadge } from '../../src/components/commander/shared/Satin';

const GAMES_PER_PAGE = 6;

function isLobbyTournamentLateRegOpen(tourney) {
  if (!tourney || typeof tourney !== 'object') return false;
  if (typeof tourney.late_reg_open === 'boolean') return tourney.late_reg_open;
  if (typeof tourney.late_registration_open === 'boolean') return tourney.late_registration_open;
  const cs = tourney.clock_state || tourney.settings?.clock_state || {};
  if (typeof cs.late_reg_open === 'boolean') return cs.late_reg_open;
  const lateLevels = Number(tourney.late_registration_levels) || 0;
  if (lateLevels <= 0) return false;
  const currentIdx = Math.max(0, Number(tourney.current_level) || 0);
  const structure = Array.isArray(tourney.blind_structure) ? tourney.blind_structure : [];
  if (structure.length > 0) {
    let playCount = 0;
    for (let i = 0; i <= currentIdx && i < structure.length; i += 1) {
      if (!structure[i]?.is_break && !structure[i]?.isBreak) playCount += 1;
    }
    return playCount <= lateLevels;
  }
  return currentIdx < lateLevels;
}

function resolveLobbyTournamentStatus(tourney) {
  const status = String(tourney?.status || '').trim().toLowerCase();
  const cs = (tourney?.clock_state && typeof tourney.clock_state === 'object')
    ? tourney.clock_state
    : ((tourney?.settings?.clock_state && typeof tourney.settings.clock_state === 'object') ? tourney.settings.clock_state : {});
  const onBreak = status === 'break' || Boolean(cs.on_break || tourney?.on_break);
  const isPaused = status === 'paused' || Boolean(cs.status === 'paused' || cs.isPaused || tourney?.is_paused);
  const pauseReason = cs.pause_reason || cs.pauseReason || tourney?.pause_reason || tourney?.pauseReason || null;
  if (onBreak) return { label: 'On Break', tone: 'default' };
  if (isPaused) return { label: pauseReason ? `Paused · ${pauseReason}` : 'Paused', tone: 'danger' };
  if (status === 'final_table') return { label: 'Final Table', tone: 'default' };
  if (status === 'registering' || status === 'registration') return { label: 'Reg Open', tone: 'default' };
  if (status === 'running' || status === 'hand_for_hand') {
    if (isLobbyTournamentLateRegOpen(tourney)) return { label: 'Late Reg Open', tone: 'default' };
    if (status === 'hand_for_hand' || cs.hand_for_hand) return { label: 'Hand For Hand', tone: 'danger' };
    return { label: 'In Progress', tone: 'default' };
  }
  return { label: 'Upcoming', tone: 'default' };
}

function formatStakesLabel(stakes) {
  const s = String(stakes || '').trim();
  if (!s) return '';
  if (s.includes('$')) return s;
  if (s.includes('/')) return s.split('/').map(p => `$${p.trim()}`).join('/');
  return s;
}

function buildGameStakesKey(gameType, stakes) {
  const g = String(gameType || 'NLH').trim().toUpperCase();
  const s = formatStakesLabel(stakes);
  return s ? `${s} ${g}` : g;
}

/**
 * Live occupied-seat count for one commander_tables row.
 */
function tableOccupancy(t) {
  const seatedCount = Number(t?.seated_count);
  if (Number.isFinite(seatedCount) && seatedCount > 0) return seatedCount;
  if (Array.isArray(t?.seats) && t.seats.length > 0) return t.seats.length;
  const games = Array.isArray(t?.commander_games) ? t.commander_games : [];
  const live = games.find(g => g && g.status !== 'closed');
  return Number(live?.current_players) || 0;
}

const GAME_COLORS = {
  NLH: '#1054AE',
  PLO: '#1054AE',
  MIXED: '#1054AE',
  OMAHA: '#EF4444',
  STUD: '#1054AE',
  CASH: '#BDD0E2'
};

function getGameColor(name) {
  const upper = String(name || '').toUpperCase();
  for (const [key, color] of Object.entries(GAME_COLORS)) {
    if (upper.includes(key)) return color;
  }
  return '#1054AE';
}

export default function LobbyDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-lobby'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const { clubName, logoUrl } = useClubBranding();
  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState({});
  const [tournaments, setTournaments] = useState([]);
  const [highHand, setHighHand] = useState(null);
  const [promotions, setPromotions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState(null);
  const [gamePage, setGamePage] = useState(0);
  const [origin, setOrigin] = useState('');
  const [lang, setLang] = useState('en');
  const [now, setNow] = useClientNow();
  const [venueId, setVenueId] = useState(() => getVenueId());
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'lobby', disabled: isPreview });
  const { staleLabel, markGood } = useTvScreen();

  useEffect(() => {
    const vid = router.query.venue_id || router.query.venue || deviceConfig?.venue_id || getVenueId();
    if (vid && String(vid) !== String(venueId || '')) setVenueId(vid);
  }, [router.query.venue_id, router.query.venue, deviceConfig?.venue_id, venueId]);

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
    setLang(getCommanderLang());
  }, []);

  const handleLangChange = (nextLang, e) => {
    if (e) e.stopPropagation();
    setLang(setCommanderLang(nextLang));
  };

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    try {
      const opts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
      const [tablesRes, waitlistRes, tournamentsRes, highHandsRes, promosRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/tournaments?venue_id=${venueId}`, opts),
        commanderFetch(`/api/commander/high-hands?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${venueId}&status=active`, opts).catch(() => null)
      ]);

      if (!tablesRes.ok && !waitlistRes.ok) {
        setFetchError(`Connection Issue (${tablesRes.status}) - Retrying Automatically`);
        setLoading(false);
        return;
      }

      const [tablesJson, waitlistJson, tournamentsJson, highHandsJson, promosJson] = await Promise.all([
        tablesRes.ok ? tablesRes.json().catch(() => ({})) : Promise.resolve({}),
        waitlistRes.ok ? waitlistRes.json().catch(() => ({})) : Promise.resolve({}),
        tournamentsRes.ok ? tournamentsRes.json().catch(() => ({})) : Promise.resolve({}),
        highHandsRes && highHandsRes.ok ? highHandsRes.json().catch(() => ({})) : Promise.resolve({}),
        promosRes && promosRes.ok ? promosRes.json().catch(() => ({})) : Promise.resolve({})
      ]);

      setFetchError(null);
      markGood();

      // Tables
      const tablesPayload = apiData(tablesJson);
      const tablesArr = Array.isArray(tablesJson?.data)
        ? tablesJson.data
        : asArray(tablesPayload.tables);
      setTables(tablesArr);

      // Waitlists grouped by BOTH Game Type AND normalized Stakes
      const grouped = {};
      const waitlistArr = asArray(waitlistJson?.data);
      waitlistArr.filter(w => w && w.status === 'waiting').forEach(w => {
        const key = buildGameStakesKey(w.game_type, w.stakes);
        grouped[key] = (grouped[key] || 0) + 1;
      });
      setWaitlists(grouped);

      // Tournaments
      const tournPayload = apiData(tournamentsJson);
      const tournamentsArr = Array.isArray(tournamentsJson?.data)
        ? tournamentsJson.data
        : asArray(tournPayload.tournaments);
      setTournaments(tournamentsArr.filter(t =>
        ['scheduled', 'registering', 'registration', 'running', 'paused', 'break', 'final_table', 'hand_for_hand'].includes(t.status)
      ).slice(0, 4));

      // Current High Hand (supports both top-level and data-wrapped responses)
      const hhData = apiData(highHandsJson);
      const currentHigh = highHandsJson?.current_high || hhData.current_high || null;
      setHighHand(currentHigh);

      // Active Promotions
      const promoPayload = apiData(promosJson);
      const promoArr = Array.isArray(promosJson?.data)
        ? promosJson.data
        : asArray(promoPayload.promotions);
      setPromotions(promoArr.filter(p => !p.status || p.status === 'active'));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[lobby.js]', err);
        setFetchError('Connection Lost - Retrying Automatically');
      }
    } finally {
      setLoading(false);
      setNow(new Date());
    }
  }, [venueId, setNow, markGood]);

  useEffect(() => {
    const controller = new AbortController();
    fetchData(controller.signal);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      controller.abort();
      clearInterval(clock);
    };
  }, [fetchData, setNow]);

  useVisibilityPolling(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    fetchData();
  }, 30000);

  useCommanderSync(venueId, () => fetchData(), {
    entities: ['tables', 'waitlist', 'games', 'tournaments', 'high_hands', 'promotions']
  });

  const goFullscreen = () => {
    requestElementFullscreen(document.documentElement);
  };

  const activeTables = useMemo(() => tables.filter(t =>
    t.mode === 'cash' && ['in_use', 'reserved'].includes(t.status)
  ), [tables]);

  const gameGroupEntries = useMemo(() => {
    const groups = {};
    activeTables.forEach(t => {
      const key = buildGameStakesKey(t.game_type || 'Cash', t.stakes);
      if (!groups[key]) groups[key] = { tables: [], totalSeats: 0, openSeats: 0 };
      groups[key].tables.push(t);
      const max = t.max_seats || 9;
      const occupied = tableOccupancy(t);
      groups[key].totalSeats += max;
      groups[key].openSeats += Math.max(0, max - occupied);
    });
    return Object.entries(groups);
  }, [activeTables]);

  const totalPages = Math.max(1, Math.ceil(gameGroupEntries.length / GAMES_PER_PAGE));

  useEffect(() => {
    if (totalPages <= 1) {
      setGamePage(0);
      return;
    }
    const timer = setInterval(() => {
      setGamePage(p => (p + 1) % totalPages);
    }, 15000);
    return () => clearInterval(timer);
  }, [totalPages]);

  const visibleGameGroups = gameGroupEntries.slice(
    gamePage * GAMES_PER_PAGE,
    gamePage * GAMES_PER_PAGE + GAMES_PER_PAGE
  );

  const totalWaiting = Object.values(waitlists).reduce((s, n) => s + n, 0);
  const tickerItems = useMemo(() => {
    const items = [];
    if (highHand) {
      const prize = highHand.prize_amount ? ` - $${Number(highHand.prize_amount).toLocaleString()}` : '';
      const maskedWinner = highHand.player_name ? displayPlayerName(highHand.player_name, false) : '';
      items.push(`Current High Hand: ${highHand.notes || highHand.cards || 'Active'}${maskedWinner ? ` (${maskedWinner})` : ''}${prize}`);
    }
    promotions.forEach(p => {
      const title = p.title || p.name || 'Room Promotion';
      const prize = p.prize_value ? ` - $${Number(p.prize_value).toLocaleString()}` : (p.prize_description ? ` - ${p.prize_description}` : '');
      items.push(`${title}${prize}`);
    });
    if (items.length === 0) {
      items.push(`Welcome To ${clubName || 'The Poker Room'} · Scan Your Member QR Code At The Kiosk To Check In`);
    }
    return items;
  }, [highHand, promotions, clubName]);

  const joinQrTarget = origin && venueId ? `${origin}/commander/kiosk?venue=${venueId}` : '';
  const joinQrSrc = useMemo(() => qrImageUrl(joinQrTarget), [joinQrTarget]);

  return (
    <>
      <SEOHead
        title={`${clubName || 'Poker Room'} - Lobby Display | Club Commander`}
        description="Live Poker Room Lobby Display Showing Running Games, Waitlist, High Hand And Promotions."
        noindex={true}
      />
      <InlineStyle css={`
        ${isPreview ? '' : '* { cursor: none !important; }'}
        body { overflow: hidden; }
        @keyframes scroll-left { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }
        .ticker { animation: scroll-left 35s linear infinite; }
      `} />

      <TvDisplayShell
        screenName="Lobby"
        venueId={venueId}
        venueName={clubName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={staleLabel}
        isPreview={isPreview}
      >
      <div
        role={isPreview ? undefined : 'button'}
        tabIndex={isPreview ? undefined : 0}
        aria-label={isPreview ? undefined : 'Enter Fullscreen Lobby Display'}
        onClick={isPreview ? undefined : goFullscreen}
        onKeyDown={isPreview ? undefined : (e) => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            goFullscreen();
          }
        }}
        className="h-screen bg-[#040D18] text-[#F2F7FF] font-sans select-none flex flex-col">

        {/* Header */}
        <div className="cmd-device-band bg-[#0C55C0] px-3 py-3 md:px-8 md:py-4 flex flex-col md:flex-row md:items-center gap-2 justify-between flex-shrink-0">
          <div className="flex items-center gap-4">
            {isPreview && <DisplayPreviewBackButton />}
            {logoUrl && (
              <img src={logoUrl} alt={clubName || 'Club Logo'} className="w-12 h-12 rounded-xl object-contain bg-white/10 p-1" />
            )}
            <div>
              <h1 className="text-xl md:text-3xl font-bold tracking-tight text-white break-words">
                {clubName && clubName !== 'Poker Room'
                  ? `${clubName} - ${t(lang, 'nowPlaying', 'Now Playing')}`
                  : t(lang, 'liveLobby', 'Live Lobby')}
              </h1>
              <p className="text-sm text-white/85">
                {loading
                  ? t(lang, 'loadingLiveGames', 'Loading Live Games...')
                  : (
                    <>
                      {activeTables.length} {activeTables.length === 1 ? t(lang, 'tableRunning', 'Table Running') : t(lang, 'tablesRunning', 'Tables Running')} · {totalWaiting > 0 ? `${totalWaiting} ${t(lang, 'onWaitlist', 'On Waitlist')}` : t(lang, 'noWaitlist', 'No Waitlist')}
                      {totalPages > 1 ? ` · Page ${gamePage + 1}/${totalPages}` : ''}
                    </>
                  )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4 justify-between">
            <div
              role="group"
              aria-label="Language Selector"
              onClick={e => e.stopPropagation()}
              className="inline-flex items-center rounded-xl bg-[#040D18]/45 border border-white/25 p-1"
            >
              {['en', 'es'].map(c => (
                <SatinButton variant={lang === c ? 'primary' : 'secondary'}
                  key={c}
                  type="button"
                  onClick={e => handleLangChange(c, e)}
                  aria-pressed={lang === c}
                  className={`px-3 py-1 rounded-lg text-xs font-bold ${
                    lang === c
                      ? 'text-[#F2F7FF] border border-[#1054AE]'
                      : 'text-white/80 border border-transparent'
                  }`}
                >
                  {c.toUpperCase()}
                </SatinButton>
              ))}
            </div>
            <p className="text-2xl md:text-4xl font-mono font-bold tabular-nums text-white">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
        </div>

        {/* Non-fatal Connection Banner */}
        {fetchError && (
          <div className="bg-[#EF4444]/15 border-b border-[#EF4444]/40 px-8 py-2 flex items-center gap-2 text-sm text-[#EF4444] font-semibold">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{fetchError}</span>
          </div>
        )}

        {/* Main Content */}
        <main className="flex-1 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden">

          {/* Left: Running Games */}
          <div className="shrink-0 md:flex-1 p-3 md:p-6 md:overflow-y-auto" tabIndex={0} role="region" aria-label="Lobby Board">
            {loading ? (
              <div className="h-full flex items-center justify-center">
                <div className="text-center">
                  <Loader2 className="w-10 h-10 text-[#F2F7FF] animate-spin mx-auto mb-3" />
                  <p className="text-lg text-[#BDD0E2]">{t(lang, 'loadingLiveGames', 'Loading Live Games...')}</p>
                </div>
              </div>
            ) : visibleGameGroups.length === 0 ? (
              <div className="h-full flex items-center justify-center">
                <div className="text-center">
                  <p className="text-xl md:text-4xl font-bold text-[#A9BDD1] mb-2">{t(lang, 'noGamesRunning', 'No Games Running')}</p>
                  <p className="text-lg text-[#BDD0E2]/60">{t(lang, 'checkBackSoon', 'Check Back Soon Or Join The Waitlist At The Kiosk')}</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {visibleGameGroups.map(([gameName, group]) => {
                  const color = getGameColor(gameName);
                  const waitingForGame = waitlists[gameName] || 0;
                  return (
                    <div key={gameName} className="rounded-xl border border-[#445E77]/60 bg-[#0A1829] overflow-hidden">
                      {/* Game Header */}
                      <div className="px-3 md:px-6 py-3 flex flex-wrap items-center justify-between"
                        style={{ backgroundColor: `${color}22` }}>
                        <div className="flex items-center gap-3">
                          <div className="w-4 h-4 rounded-full" style={{ backgroundColor: color }} />
                          <h2 className="text-xl font-bold text-white">{gameName}</h2>
                          {waitingForGame > 0 && (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                              {waitingForGame} {t(lang, 'waiting', 'Waiting')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-4">
                          <span className="text-sm text-[#BDD0E2]">{group.tables.length} {group.tables.length === 1 ? 'Table' : 'Tables'}</span>
                          {group.openSeats > 0 ? (
                            <span className="px-3 py-1 rounded-full text-sm font-bold" style={{ backgroundColor: `${color}30`, color }}>
                              {group.openSeats} {group.openSeats === 1 ? t(lang, 'openSeat', 'Open Seat') : t(lang, 'openSeats', 'Open Seats')}
                            </span>
                          ) : (
                            <span className="px-3 py-1 rounded-full text-sm font-bold bg-white/10 text-[#BDD0E2]">
                              {t(lang, 'full', 'Full')}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Individual Tables */}
                      <div className="divide-y divide-white/10">
                        {group.tables.map(t => {
                          const tNum = t.table_number || t.number;
                          const max = t.max_seats || 9;
                          const occupied = tableOccupancy(t);
                          const open = Math.max(0, max - occupied);
                          return (
                            <div key={t.id || tNum} className="px-6 py-3 flex items-center justify-between">
                              <div className="flex items-center gap-4">
                                <span className="text-lg font-bold text-white w-24">Table {tNum}</span>
                                <div className="flex gap-1.5">
                                  {Array.from({ length: max }).map((_, i) => (
                                    <div key={i} className={`w-3.5 h-3.5 rounded-full ${i < occupied ? 'bg-[#1054AE]' : 'bg-white/15'}`} />
                                  ))}
                                </div>
                              </div>
                              <span className={`text-sm font-semibold tabular-nums ${open > 0 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]/60'}`}>
                                {occupied}/{max}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Sidebar: High Hand + Waitlist + Tournaments + Scan-To-Join QR */}
          <div className="shrink-0 w-full md:w-[340px] md:border-l border-[#445E77]/60 bg-[#0A1829]/80 flex flex-col justify-between md:overflow-y-auto">
            <div>
              {/* Live High Hand Banner */}
              <div className="p-4 border-b border-[#445E77]/60 bg-[#0C55C0]/15">
                <div className="flex items-center gap-2 mb-2">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" />
                  <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">{t(lang, 'currentHighHand', 'Current High Hand')}</h3>
                </div>
                {loading ? (
                  <p className="text-xs text-[#BDD0E2]/70">{t(lang, 'loading', 'Loading...')}</p>
                ) : highHand ? (
                  <div className="rounded-xl bg-[#040D18] border border-[#1054AE]/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-base font-bold text-white truncate">{highHand.notes || highHand.cards || 'Qualifying Hand'}</p>
                      {highHand.prize_amount && (
                        <span className="text-base font-bold text-[#F2F7FF] flex-shrink-0">
                          ${Number(highHand.prize_amount).toLocaleString()}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#BDD0E2] mt-1 truncate">
                      {highHand.player_name || 'Player'}{highHand.table_number ? ` · Table ${highHand.table_number}` : ''}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-[#BDD0E2]/70">{t(lang, 'noHighHandYet', 'No High Hand Posted Yet Today')}</p>
                )}
              </div>

              {/* Waitlist Depth (Scoped By Game + Stakes) */}
              <div className="p-4 border-b border-[#445E77]/60">
                <div className="flex items-center gap-2 mb-3">
                  <Users className="w-4 h-4 text-[#F2F7FF]" />
                  <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">{t(lang, 'waitlist', 'Waitlist')}</h3>
                </div>
                {loading ? (
                  <p className="text-sm text-[#BDD0E2]/60">{t(lang, 'loading', 'Loading...')}</p>
                ) : Object.keys(waitlists).length === 0 ? (
                  <p className="text-sm text-[#BDD0E2]/60">{t(lang, 'noOneWaiting', 'No One Waiting')}</p>
                ) : (
                  <div className="space-y-2">
                    {Object.entries(waitlists).map(([game, count]) => (
                      <div key={game} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#040D18] border border-[#445E77]/50">
                        <span className="text-sm font-semibold text-white">{game}</span>
                        <span className="text-lg font-bold text-[#F2F7FF] tabular-nums">{count}</span>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-xs text-[#BDD0E2]/60 mt-3">{t(lang, 'signUpAtKiosk', 'Sign Up At The Front Desk Or Kiosk')}</p>
              </div>

              {/* Tournaments */}
              {tournaments.length > 0 && (
                <div className="p-4 border-b border-[#445E77]/60">
                  <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider mb-3">{t(lang, 'tournaments', 'Tournaments')}</h3>
                  <div className="space-y-2">
                    {tournaments.map(item => {
                      const badge = resolveLobbyTournamentStatus(item);
                      return (
                        <div key={item.id} className="bg-[#040D18] border border-[#445E77]/40 rounded-lg p-3" data-testid={`lobby-tournament-${item.id}`}>
                          <p className="text-sm font-semibold text-white truncate">{item.name}</p>
                          <div className="flex items-center justify-between gap-2 mt-1.5 flex-wrap">
                            <SatinBadge tone={badge.tone} className="min-h-[26px] px-2.5 py-0.5 text-[11px] font-bold pointer-events-none">
                              {badge.label}
                            </SatinBadge>
                            {item.buyin_amount && (
                              <span className="text-xs text-[#BDD0E2]">${item.buyin_amount}+${item.buyin_fee || 0}</span>
                            )}
                          </div>
                          {item.scheduled_start && item.status === 'scheduled' && (
                            <p className="text-xs text-[#BDD0E2]/70 mt-1">
                              {new Date(item.scheduled_start).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Scan-To-Join QR Card & Player Rewards Link */}
            <div className="p-4 space-y-3 bg-[#040D18]/80">
              {joinQrSrc && (
                <div className="flex items-center gap-3">
                  <div className="bg-white p-1.5 rounded-lg flex-shrink-0">
                    <img src={joinQrSrc} alt="Scan To Join Waitlist QR Code" className="w-20 h-20 block" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[#F2F7FF] mb-1">
                      <QrCode className="w-4 h-4 flex-shrink-0" />
                      <span className="text-xs font-bold uppercase tracking-wider">{t(lang, 'scanToJoin', 'Scan To Join')}</span>
                    </div>
                    <p className="text-xs text-[#BDD0E2] leading-snug">
                      {t(lang, 'scanToJoinHint', 'Scan With Your Phone Camera To Check In Or Join The Waitlist')}
                    </p>
                  </div>
                </div>
              )}
              <div onClick={(e) => e.stopPropagation()}>
                <Link
                  href="/commander/my-promos"
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-[#445E77] text-xs font-semibold text-[#F2F7FF] hover:border-[#1054AE] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>My Promos &amp; Comps</span>
                </Link>
              </div>
            </div>
          </div>
        </main>

        {/* Scrolling Promotions & High Hand Ticker */}
        <div className="cmd-device-band border-t border-[#445E77]/60 bg-[#0A1829] h-11 flex items-center overflow-hidden flex-shrink-0">
          <div className="px-4 h-full bg-[#0C55C0] flex items-center gap-1.5 flex-shrink-0 z-10">
            <Sparkles className="w-4 h-4 text-white" />
            <span className="text-xs font-bold uppercase tracking-wider text-white">{t(lang, 'roomNews', 'Room News')}</span>
          </div>
          <div className="flex-1 overflow-hidden whitespace-nowrap">
            <div className="inline-flex ticker">
              {[...tickerItems, ...tickerItems, ...tickerItems, ...tickerItems].map((item, idx) => (
                <span key={idx} className="inline-block px-8 text-sm font-semibold text-[#F2F7FF]">
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
      </TvDisplayShell>
    </>
  );
}
