/**
 * Waitlist Player View - TV Display
 * /commander/displays/waitlist
 * Full-screen read-only waitlist board with Live High Hand banner,
 * Bad Beat Jackpot ticker, Estimated Wait Time, 10ft scale mode,
 * Burn-In Pixel Shift, and Scan-To-Join Mobile Waitlist QR corner badge.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';

const RoomBoardTickerStrip = dynamic(
  () => import('../../../src/components/commander/displays/RoomBoardTickerStrip'),
  { ssr: false }
);
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import useCommanderSync from '../../../src/lib/commander/useCommanderSync';
import {
  Loader2, Users, ArrowLeft, CheckCircle, AlertTriangle, Trophy,
  Smartphone, QrCode, Maximize2, RefreshCw
} from 'lucide-react';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import useWakeLock from '../../../src/hooks/useWakeLock';
import { busEmit } from '../../../src/engine/EventBus';
import { getVenueId, getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import { titleCase } from '../../../src/lib/commander/formatters';
import { lighten, darken } from '../../../src/lib/commander/colorUtils';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../src/lib/commander/sdPalette';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import useClientNow from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import { stripPaidTag } from '../../../src/lib/commander/handScore';
import { entrySource } from '../../../src/lib/commander/remoteHold';
import { displayPlayerName, displayRefreshMs } from '../../../src/lib/commander/displayPrivacy';
import { groupWaitMinutes } from '../../../src/lib/commander/waitEstimate';

const TvTakeoverOverlay = dynamic(
  () => import('../../../src/components/commander/displays/TvTakeoverOverlay'),
  { ssr: false }
);

const GAMES_PER_PAGE = 4;
const ROTATE_INTERVAL = 10000;
const CALL_EXPIRY_MINUTES = 10;

const DEFAULT_CUSTOM = {
  headerColor: '#3A8FC0',
  accentColor: '#86DAFF',
  bgColor: '#000000',
  cardBgColor: '#040D18',
  textColor: '#F2F7FF',
  borderColor: '#445E77',
  logoUrl: '',
  tickerMessage: '',
  gameTypes: [],
  playerFontSize: 28,
};

export default function WaitlistDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-waitlist'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const isLargeScale = router.query.scale === 'large';

  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState([]);
  const [highHand, setHighHand] = useState(null);
  const [badBeatJackpot, setBadBeatJackpot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  const [venueName, setVenueName] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [custom, setCustom] = useState(DEFAULT_CUSTOM);
  const [pixelShift, setPixelShift] = useState({ x: 0, y: 0 });
  const [now] = useClientNow({ intervalMs: 30000 });
  useWakeLock();
  useDisplayHeartbeat({ venueId, currentScreen: 'waitlist' });

  // Resolve venueId & venueName on mount / router ready
  useEffect(() => {
    try {
      const staff = getStaffData();
      const qVid = router.query.venue_id || router.query.venue;
      const resolvedVid = qVid || staff?.venue_id || getVenueId() || null;
      if (resolvedVid) setVenueId(resolvedVid);
      if (staff?.venue_name) setVenueName(staff.venue_name);
    } catch {
      const qVid = router.query.venue_id || router.query.venue;
      if (qVid) setVenueId(qVid);
    }
  }, [router.query.venue_id, router.query.venue]);

  // Subtle 2px OLED/LED burn-in prevention shift every 5 minutes
  useEffect(() => {
    const offsets = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ];
    let idx = 0;
    const t = setInterval(() => {
      idx = (idx + 1) % offsets.length;
      setPixelShift(offsets[idx]);
    }, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, []);

  const [showNames, setShowNames] = useState(true);
  const [refreshMs, setRefreshMs] = useState(30000);

  // Fetch customization settings
  const fetchSettings = useCallback(async (signal) => {
    try {
      const opts = signal ? { signal } : {};
      const json = await commanderFetchJSON('/api/commander/settings', opts);
      if (json?.success && apiData(json).desk_customization) {
        setCustom(prev => ({ ...prev, ...normalizeSdColors(apiData(json).desk_customization, DESK_COLOR_KEYS) }));
      }
      if (json?.success) {
        // Settings: Show Player Names On Display, Auto Refresh Interval (D-8).
        setShowNames(apiData(json).show_player_names_on_display !== false);
        setRefreshMs(displayRefreshMs(apiData(json).auto_refresh_interval));
      }
    } catch (err) {
      if (err?.name !== 'AbortError') { /* non-fatal */ }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal);
    const settingsInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchSettings(controller.signal);
    }, 30000);
    return () => { controller.abort(); clearInterval(settingsInterval); };
  }, [fetchSettings]);

  const fetchData = useCallback(async (signal) => {
    const vid = venueId;
    if (!vid) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    try {
      const [tabRes, wlRes, hhRes, promoRes, bbjRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${vid}`, opts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${vid}`, opts).catch(() => null),
        commanderFetch(`/api/commander/high-hands?venue_id=${vid}&limit=5`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&status=active`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&resource=jackpots`, opts).catch(() => null),
      ]);

      let anyCoreOk = false;

      if (tabRes?.ok) {
        const tabJson = await tabRes.json().catch(() => null);
        if (tabJson?.success) {
          const d = apiData(tabJson);
          setTables(asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tabJson.data));
          anyCoreOk = true;
        }
      }

      if (wlRes?.ok) {
        const wlJson = await wlRes.json().catch(() => null);
        if (wlJson?.success) {
          const d = apiData(wlJson);
          const entries = asArray(d.waitlist).length > 0
            ? asArray(d.waitlist)
            : asArray(d.entries).length > 0
              ? asArray(d.entries)
              : asArray(wlJson.data);
          setWaitlists(entries);
          anyCoreOk = true;
        }
      }

      if (hhRes?.ok) {
        const hhJson = await hhRes.json().catch(() => null);
        const current = hhJson?.current_high || apiData(hhJson).current_high || null;
        if (current) {
          setHighHand(current);
        } else {
          const list = asArray(hhJson?.high_hands).length > 0 ? asArray(hhJson?.high_hands) : asArray(apiData(hhJson).high_hands);
          setHighHand(list[0] || null);
        }
      }

      let resolvedBbj = null;
      if (bbjRes?.ok) {
        const bbjJson = await bbjRes.json().catch(() => null);
        const bd = apiData(bbjJson);
        const jackpots = asArray(bd.jackpots).length > 0 ? asArray(bd.jackpots) : asArray(bbjJson?.jackpots);
        const activeJackpot = jackpots.find(j => j && (j.status === 'active' || !j.status) && Number(j.current_amount) > 0) || jackpots[0];
        if (activeJackpot) {
          resolvedBbj = {
            name: activeJackpot.name || 'Bad Beat Jackpot',
            prize_value: Number(activeJackpot.current_amount ?? activeJackpot.seed_amount ?? 0),
            prize_description: activeJackpot.qualifying_hand || '',
          };
        }
      }

      if (!resolvedBbj && promoRes?.ok) {
        const promoJson = await promoRes.json().catch(() => null);
        const d = apiData(promoJson);
        const promos = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(promoJson?.data);
        resolvedBbj = promos.find(p => p.promotion_type === 'bad_beat' && p.status === 'active') || null;
      }

      setBadBeatJackpot(resolvedBbj);

      if (!anyCoreOk) {
        setFetchError('Live Waitlist Feed Temporarily Unavailable - Retrying Automatically');
      } else {
        setFetchError('');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/waitlist]', err);
        setFetchError('Connection Interrupted - Retrying Automatically');
      }
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchData(controller.signal);
    }, refreshMs);
    return () => { controller.abort(); clearInterval(interval); };
  }, [venueId, fetchData, refreshMs]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['waitlist', 'tables', 'games', 'settings'] });

  // Group & Sort Waitlist
  const waitlistByGame = useMemo(() => {
    const grouped = {};
    if (Array.isArray(custom.gameTypes) && custom.gameTypes.length > 0) {
      custom.gameTypes.forEach(label => {
        if (!grouped[label]) grouped[label] = [];
      });
    }
    tables.forEach(t => {
      if (t.is_active === false || t.status === 'maintenance') return;
      const games = Array.isArray(t.commander_games) ? t.commander_games : [];
      const activeGame = games.find(g => g.status !== 'closed') || games[0];
      const gameType = (t.game_type || activeGame?.game_type || '').toUpperCase();
      const stakes = (t.stakes || activeGame?.stakes || '').trim();
      if (!gameType) return;
      const key = stakes ? `${gameType} ${stakes}` : gameType;
      if (!grouped[key]) grouped[key] = [];
    });
    waitlists.filter(w => w.status === 'waiting' || w.status === 'called').forEach(w => {
      const key = w.stakes ? `${(w.game_type || 'NLH').toUpperCase()} ${w.stakes}` : (w.game_type || 'Open').toUpperCase();
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(w);
    });
    Object.values(grouped).forEach(entries => {
      entries.sort((a, b) => {
        if (a.status === 'called' && b.status !== 'called') return -1;
        if (b.status === 'called' && a.status !== 'called') return 1;
        const posA = a.position ?? 9999;
        const posB = b.position ?? 9999;
        if (posA !== posB) return posA - posB;
        return new Date(a.created_at) - new Date(b.created_at);
      });
    });
    return grouped;
  }, [custom.gameTypes, tables, waitlists]);

  const getTableNums = (gameLabel) => {
    const parts = gameLabel.split(' ');
    const gameType = parts[0];
    const stakes = parts.slice(1).join(' ');
    const cleanStakes = stakes.replace(/\$/g, '');
    const cleanLabel = gameLabel.replace(/\$/g, '');
    return tables
      .filter(t => {
        if (t.is_active === false || t.status === 'maintenance') return false;
        const games = Array.isArray(t.commander_games) ? t.commander_games : [];
        const activeGame = games.find(g => g.status !== 'closed') || games[0];
        const tGame = (t.game_type || activeGame?.game_type || '').toUpperCase();
        const tStakes = (t.stakes || activeGame?.stakes || '').trim();
        const cleanTStakes = tStakes.replace(/\$/g, '');
        if (tGame === gameType && cleanTStakes === cleanStakes) return true;
        if (tGame === gameType && !cleanTStakes && !cleanStakes) return true;
        return `${tGame} ${cleanTStakes}`.trim() === cleanLabel;
      })
      .map(t => t.table_number)
      .sort((a, b) => a - b);
  };

  // Detect breaking tables using real commander_tables / commander_games states
  const breakTables = tables
    .filter(t => {
      if (t.is_breaking === true || t.status === 'reserved' || t.status === 'break' || t.status === 'dealer_break') return true;
      const games = Array.isArray(t.commander_games) ? t.commander_games : [];
      return games.some(g => g.status === 'breaking');
    })
    .map(t => t.table_number)
    .sort((a, b) => a - b);

  const totalWaiting = waitlists.filter(w => w.status === 'waiting').length;
  const gameEntries = Object.entries(waitlistByGame);

  const totalPages = Math.max(1, Math.ceil(gameEntries.length / GAMES_PER_PAGE));
  const visibleGames = gameEntries.slice(
    currentPage * GAMES_PER_PAGE,
    (currentPage + 1) * GAMES_PER_PAGE
  );

  useEffect(() => {
    if (totalPages <= 1) return;
    const timer = setInterval(() => {
      setCurrentPage(prev => (prev + 1) % totalPages);
    }, ROTATE_INTERVAL);
    return () => clearInterval(timer);
  }, [totalPages]);

  useEffect(() => {
    if (currentPage >= totalPages) setCurrentPage(0);
  }, [totalPages, currentPage]);

  const goFullscreen = () => {
    try {
      const p = document.documentElement?.requestFullscreen?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore unsupported browsers */ }
  };

  const handleBack = (e) => {
    e.stopPropagation();
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push('/commander/displays');
    }
  };

  // Ticker message with Bad Beat Jackpot & High Hand
  const tickerParts = [];
  if (breakTables.length > 0) tickerParts.push(`TABLE BREAK: ${breakTables.map(n => `T${n}`).join(', ')}`);
  if (badBeatJackpot) {
    const bbjAmt = Number(badBeatJackpot.prize_value) > 0
      ? `$${Number(badBeatJackpot.prize_value).toLocaleString()}`
      : (badBeatJackpot.prize_description || '');
    tickerParts.push(`BAD BEAT JACKPOT${bbjAmt ? `: ${bbjAmt}` : ''}`);
  }
  if (highHand) {
    const hhDesc = highHand.notes || highHand.hand_description || highHand.hand_rank || 'Qualifying Hand';
    const hhPrize = Number(highHand.prize_amount) > 0 ? ` - $${Number(highHand.prize_amount).toLocaleString()}` : '';
    tickerParts.push(`CURRENT HIGH HAND: ${hhDesc}${hhPrize}`);
  }
  if (custom.tickerMessage) tickerParts.push(custom.tickerMessage);
  else tickerParts.push('Scan The QR Code Or Download Smarter Poker For Live Waitlist Updates');
  tickerParts.push(`${totalWaiting} Players Currently Waiting`);
  const tickerMessage = tickerParts.join('   \u00A0\u00A0\u00A0-\u00A0\u00A0\u00A0   ');

  const c = custom;
  const headerGradient = `linear-gradient(180deg, ${lighten(c.headerColor, 15)}, ${c.headerColor}, ${darken(c.headerColor, 25)})`;
  const headerBorderBottom = `2px solid ${darken(c.headerColor, 30)}`;
  const fontScale = isLargeScale ? 1.25 : 1;
  const playerFontPx = Math.round((c.playerFontSize || 28) * fontScale);
  const nowMs = now ? now.getTime() : 0;

  const joinQrTarget = venueId
    ? `https://smarter.poker/hub/commander/check-in/${venueId}`
    : '';
  const joinQrSrc = joinQrTarget
    ? `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(joinQrTarget)}&bgcolor=ffffff&color=040D18`
    : '';

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: c.bgColor, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Loader2 className="animate-spin" size={36} color={c.accentColor} />
      </div>
    );
  }

  return (
    <>
      <SEOHead title="Poker Waiting List - TV Display" noindex={true} />
      <div
        onClick={goFullscreen}
        style={{
          minHeight: '100vh',
          background: c.bgColor,
          color: c.textColor,
          fontFamily: "var(--font-inter), 'Segoe UI', sans-serif",
          display: 'flex',
          flexDirection: 'column',
          transform: `translate(${pixelShift.x}px, ${pixelShift.y}px)`,
          transition: 'transform 1s ease',
          position: 'relative',
          cursor: 'pointer',
        }}
      >
        {/* TOP BAR */}
        {venueId && <RoomBoardTickerStrip venueId={venueId} />}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 18px', borderBottom: `2px solid ${c.borderColor}44`, background: c.cardBgColor, gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '0 0 auto' }}>
            {isPreview && (
              <button
                onClick={handleBack}
                aria-label="Back"
                style={{ background: '#132A42', border: '1px solid #445E77', borderRadius: '8px', cursor: 'pointer', padding: '6px', display: 'flex', alignItems: 'center' }}
              >
                <ArrowLeft size={16} color={c.accentColor} />
              </button>
            )}
            {c.logoUrl && <img src={c.logoUrl} alt={venueName || 'Club Logo'} style={{ height: '56px', width: 'auto', borderRadius: '6px', objectFit: 'contain' }} loading="lazy" />}
            <span style={{ fontSize: `${Math.round(22 * fontScale)}px`, fontWeight: 800, color: c.accentColor, letterSpacing: '0.5px', textTransform: 'uppercase', maxWidth: '280px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {venueName || 'Poker Room'}
            </span>
          </div>

          <div style={{ flex: 1, textAlign: 'center' }}>
            <span style={{ fontSize: `${Math.round(36 * fontScale)}px`, fontWeight: 900, color: c.accentColor, letterSpacing: '4px', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
              POKER WAITING LIST
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '0 0 auto' }}>
            {highHand && (
              <div style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '6px 14px', borderRadius: '10px',
                background: 'rgba(34, 211, 238, 0.14)', border: '1px solid rgba(34, 211, 238, 0.45)',
              }}>
                <Trophy size={18} color="#22D3EE" />
                <div style={{ lineHeight: 1.2 }}>
                  <div style={{ fontSize: '11px', fontWeight: 800, color: '#22D3EE', letterSpacing: '1px', textTransform: 'uppercase' }}>
                    Live High Hand
                  </div>
                  <div style={{ fontSize: '15px', fontWeight: 800, color: '#F2F7FF' }}>
                    {stripPaidTag(highHand.hand_description || highHand.notes || '') || highHand.hand_rank}
                    {Number(highHand.prize_amount) > 0 ? ` · $${Number(highHand.prize_amount).toLocaleString()}` : ''}
                  </div>
                </div>
              </div>
            )}
            <span style={{ fontSize: '12px', color: `${c.textColor}88`, textAlign: 'right', lineHeight: '1.3', letterSpacing: '0.3px', textTransform: 'uppercase' }}>
              Powered By<br /><strong>Club Commander</strong>
            </span>
          </div>
        </div>

        {/* STATUS BAR */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 18px', borderBottom: `1px solid ${c.borderColor}33`, background: c.cardBgColor }}>
          <span style={{ fontSize: '18px', color: `${c.textColor}99`, fontWeight: 700 }}>
            {totalWaiting} Waiting &bull; {gameEntries.length} {gameEntries.length === 1 ? 'Game' : 'Games'}
            {totalPages > 1 && <span style={{ marginLeft: '10px', color: c.accentColor }}>Page {currentPage + 1}/{totalPages}</span>}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {badBeatJackpot && (
              <span style={{
                fontSize: '14px', fontWeight: 800, color: '#EF4444',
                background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)',
                padding: '2px 10px', borderRadius: '6px', letterSpacing: '0.5px',
              }}>
                BBJ: {Number(badBeatJackpot.prize_value) > 0 ? `$${Number(badBeatJackpot.prize_value).toLocaleString()}` : (badBeatJackpot.prize_description || 'Active')}
              </span>
            )}
            {isPreview && (
              <button
                onClick={(e) => { e.stopPropagation(); goFullscreen(); }}
                style={{
                  display: 'flex', alignItems: 'center', gap: '4px',
                  fontSize: '12px', fontWeight: 700, color: '#86DAFF',
                  background: '#132A42', border: '1px solid #445E77',
                  borderRadius: '6px', padding: '4px 10px', cursor: 'pointer',
                }}
              >
                <Maximize2 size={13} /> Fullscreen
              </button>
            )}
          </div>
        </div>

        {/* ERROR BANNER */}
        {fetchError && (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px',
            padding: '10px 18px', background: 'rgba(239, 68, 68, 0.16)', borderBottom: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#F2F7FF', fontSize: '15px', fontWeight: 700,
          }}>
            <AlertTriangle size={18} color="#EF4444" />
            <span>{fetchError}</span>
            <button
              onClick={(e) => { e.stopPropagation(); fetchData(); }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '4px',
                background: '#DC2626', color: '#FFFFFF', border: 'none',
                borderRadius: '6px', padding: '4px 10px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
              }}
            >
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        )}

        {/* BRAVO GRID */}
        {gameEntries.length === 0 ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '80px 20px' }}>
            <Users size={48} color={`${c.textColor}44`} />
            <p style={{ color: `${c.textColor}88`, marginTop: '12px', fontSize: '20px', fontWeight: 700 }}>
              {fetchError ? 'Waiting For Live Connection' : 'No Games Currently Running'}
            </p>
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', padding: '12px 16px', gap: '6px', alignItems: 'stretch' }}>
            {visibleGames.map(([gameLabel, entries]) => {
              const tableNums = getTableNums(gameLabel);
              const waitingCount = entries.filter(e => e.status === 'waiting').length;
              // The room's measured pace, the same figure players see (waitEstimate.withLiveWaits).
              const estWaitMin = waitingCount > 0 ? groupWaitMinutes(entries.filter(e => e.status === 'waiting')) : 0;
              return (
                <div key={gameLabel} style={{ flex: '1 1 25%', maxWidth: 'calc(25% - 4px)', minWidth: '140px', border: `3px solid ${c.borderColor}`, borderRadius: '6px', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                  {/* Header */}
                  <div
                    style={{ padding: '14px 10px', textAlign: 'center', fontWeight: 800, fontSize: `${Math.round(26 * fontScale)}px`, color: '#fff', textTransform: 'uppercase', letterSpacing: '1px', background: headerGradient, textShadow: '0 2px 4px rgba(0,0,0,0.5)', borderBottom: headerBorderBottom }}
                  >
                    {gameLabel}
                  </div>
                  {/* Table Numbers + Estimated Wait */}
                  <div style={{ padding: '6px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '14px', color: `${c.textColor}99`, borderBottom: `1px solid ${c.borderColor}55`, background: c.cardBgColor, fontWeight: 700, letterSpacing: '0.4px' }}>
                    <span>
                      {tableNums.length > 0 ? tableNums.map((tn, i) => (
                        <span key={tn}>
                          {i > 0 && ' · '}
                          <span style={{ color: i === 0 ? c.accentColor : `${c.textColor}88` }}>
                            T{tn}
                          </span>
                        </span>
                      )) : 'Interest List'}
                    </span>
                    {estWaitMin > 0 && (
                      <span style={{ color: '#22D3EE', fontSize: '12px', fontWeight: 800 }}>
                        ~{estWaitMin} Min Wait
                      </span>
                    )}
                  </div>
                  {/* Player Names */}
                  <div style={{ flex: 1, background: c.bgColor }}>
                    {entries.map((entry) => {
                      const isCalled = entry.status === 'called';
                      const hasApp = entry.signup_method === 'app';
                      // Remote sign-ups (web, call-in, phone) hold their place
                      // until hold_expires_at, set and enforced by the server.
                      const isWeb = Boolean(entry.hold_expires_at) || entry.signup_method === 'web';
                      const isCheckedIn = !!entry.checked_in_at;
                      const webMinutesLeft = isWeb && !isCheckedIn && entry.hold_expires_at && nowMs > 0
                        ? Math.max(0, Math.ceil((new Date(entry.hold_expires_at).getTime() - nowMs) / 60000))
                        : null;
                      const isExpired = webMinutesLeft !== null && webMinutesLeft <= 0;
                      const calledMinutesLeft = isCalled && entry.last_called_at && nowMs > 0
                        ? Math.max(0, Math.ceil((new Date(entry.last_called_at).getTime() + CALL_EXPIRY_MINUTES * 60 * 1000 - nowMs) / 60000))
                        : null;
                      return (
                        <div
                          key={entry.id}
                          style={{
                            padding: '8px 12px',
                            borderBottom: `1px solid ${c.bgColor === '#000000' ? '#1a1a1a' : c.borderColor + '22'}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            backgroundColor: isCalled ? `${c.accentColor}18` : isExpired ? 'rgba(239,68,68,0.10)' : 'transparent',
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            {hasApp && <Smartphone size={16} color={c.accentColor} aria-hidden="true" />}
                            {isWeb && !isCheckedIn && (
                              <span style={{ fontSize: '12px', fontWeight: 800, color: '#fff', background: isExpired ? '#EF4444' : '#3B82F6', padding: '1px 6px', borderRadius: '4px', letterSpacing: '0.5px', lineHeight: '16px' }}>
                                {isExpired ? 'EXPIRED' : ({ call_in: 'CALL-IN', phone: 'PHONE' }[entrySource(entry)] || 'WEB')}
                              </span>
                            )}
                            {isWeb && isCheckedIn && (
                              <CheckCircle size={15} style={{ color: '#10B981' }} aria-hidden="true" />
                            )}
                            <span style={{ fontSize: `${playerFontPx}px`, fontWeight: 700, letterSpacing: '0.3px', color: isCalled ? c.accentColor : isExpired ? '#EF4444' : c.textColor }}>
                              {titleCase(displayPlayerName(entry.player_name, showNames))}
                            </span>
                            {isWeb && !isCheckedIn && webMinutesLeft !== null && !isExpired && (
                              <span style={{ fontSize: '13px', color: webMinutesLeft <= 10 ? '#22D3EE' : '#9FB3C8', fontWeight: 700 }}>
                                {webMinutesLeft} Min
                              </span>
                            )}
                          </span>
                          {isCalled && (
                            <span style={{ fontSize: '12px', fontWeight: 800, color: c.bgColor, background: calledMinutesLeft !== null && calledMinutesLeft <= 3 ? '#EF4444' : c.accentColor, padding: '2px 8px', borderRadius: '4px', letterSpacing: '0.5px' }}>
                              CALLED{calledMinutesLeft !== null ? ` ${calledMinutesLeft}m` : ''}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {/* Count footer */}
                  <div style={{ padding: '8px', background: c.cardBgColor, borderTop: `1px solid ${c.borderColor}44`, marginTop: 'auto', textAlign: 'center' }}>
                    <span style={{ fontSize: '16px', fontWeight: 800, color: `${c.textColor}88`, letterSpacing: '1px', textTransform: 'uppercase' }}>
                      {entries.length} {entries.length === 1 ? 'Player' : 'Players'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* SCAN-TO-JOIN MOBILE WAITLIST QR CORNER BADGE */}
        {joinQrSrc && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              bottom: '136px',
              right: '18px',
              zIndex: 30,
              background: '#0A1829',
              border: '2px solid #22D3EE',
              borderRadius: '14px',
              padding: '8px',
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              boxShadow: '0 8px 28px rgba(0, 0, 0, 0.7)',
            }}
          >
            <div style={{ background: '#FFFFFF', padding: '5px', borderRadius: '8px', lineHeight: 0 }}>
              <img src={joinQrSrc} alt="Scan To Join Waitlist QR Code" style={{ width: '68px', height: '68px', display: 'block' }} loading="lazy" />
            </div>
            <div style={{ paddingRight: '4px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', color: '#22D3EE', fontSize: '12px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                <QrCode size={13} /> Scan To Join
              </div>
              <div style={{ color: '#F2F7FF', fontSize: '13px', fontWeight: 700, marginTop: '2px' }}>
                Mobile Waitlist
              </div>
              <div style={{ color: '#BDD0E2', fontSize: '11px', marginTop: '1px' }}>
                Check In From Phone
              </div>
            </div>
          </div>
        )}

        {/* PAGE DOTS */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: '8px', padding: '6px 0', background: c.cardBgColor }}>
            {Array.from({ length: totalPages }, (_, i) => (
              <span
                key={i}
                onClick={(e) => { e.stopPropagation(); setCurrentPage(i); }}
                style={{
                  width: '10px', height: '10px', borderRadius: '50%',
                  cursor: 'pointer', transition: 'all 0.2s',
                  background: i === currentPage ? c.accentColor : `${c.textColor}33`,
                  transform: i === currentPage ? 'scale(1.25)' : 'scale(1)',
                }}
              />
            ))}
          </div>
        )}

        {/* SCROLLING TICKER */}
        <div style={{ padding: '16px 0', borderTop: `2px solid ${c.borderColor}55`, background: c.cardBgColor, overflow: 'hidden', whiteSpace: 'nowrap', position: 'relative' }}>
          <div style={{ display: 'inline-flex', animation: 'tickerScroll 32s linear infinite' }}>
            <span style={{ fontSize: '34px', color: c.accentColor, fontWeight: 700, letterSpacing: '1px', paddingRight: '140px', whiteSpace: 'nowrap' }}>{tickerMessage}</span>
            <span style={{ fontSize: '34px', color: c.accentColor, fontWeight: 700, letterSpacing: '1px', paddingRight: '140px', whiteSpace: 'nowrap' }}>{tickerMessage}</span>
          </div>
        </div>

        {/* DEALER PUSH & BREAK TICKER */}
        <DealerTicker
          accentColor={c.accentColor}
          bgColor={c.cardBgColor}
          fontSize={24}
          borderColor={c.borderColor}
          speed={20}
          showBorder={true}
        />
      </div>

      <TvTakeoverOverlay venueId={venueId} />

      <InlineStyle css={`
        @keyframes tickerScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
      `} />
    </>
  );
}
