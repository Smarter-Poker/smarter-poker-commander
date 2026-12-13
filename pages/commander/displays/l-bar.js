/**
 * Sports & Live-TV "L-Bar" Overlay Display
 * /commander/displays/l-bar?venue_id=...&bg=transparent|chroma
 *
 * Full 1920x1080 wall TV overlay layout:
 *  - Top-Left (76% width x 78% height): 16:9 transparent or chroma-key (#0000FF)
 *    cutout for live sports / broadcast HDMI video feeds.
 *  - Right Poker Rail (24% width x 78% height): Live Cash Waiting Lists,
 *    Current High Hand Leader, and Bad Beat Jackpot.
 *  - Bottom Ticker Strip (100% width x 22% height): Active Seat Calls,
 *    Room Announcements, Scan-To-Join QR, and Powered By Smarter.Poker lockup.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/router';
import { Trophy, Users, Megaphone, Sparkles, Maximize2, Radio, Clock } from 'lucide-react';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import useWakeLock from '../../../src/hooks/useWakeLock';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useCommanderSync } from '../../../src/lib/commander/useCommanderSync';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { getVenueId, getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import { readDisplayHighHand } from '../../../src/lib/commander/displayHighHand';
import { stripPaidTag } from '../../../src/lib/commander/handScore';
import { displayPlayerName } from '../../../src/lib/commander/displayPrivacy';
import { normalizeWaitStakes } from '../../../src/lib/commander/waitEstimate';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { busEmit } from '../../../src/engine/EventBus';
import { SatinButton } from '../../../src/components/commander/shared/Satin';

function formatMoney(amount) {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  return `$${n.toLocaleString('en-US')}`;
}

function firstParam(val) {
  if (Array.isArray(val)) return String(val[0] || '').trim();
  return String(val || '').trim();
}

export default function SportsLBarDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-l-bar'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const bgMode = firstParam(router.query.bg).toLowerCase() === 'chroma' ? 'chroma' : 'transparent';

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [tables, setTables] = useState([]);
  const [waitlist, setWaitlist] = useState([]);
  const [highHand, setHighHand] = useState(null);
  const [jackpot, setJackpot] = useState(null);
  const [announcements, setAnnouncements] = useState([]);
  const [announcementIdx, setAnnouncementIdx] = useState(0);
  const [now] = useClientNow({ intervalMs: 15000 });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    try {
      const qVenue = firstParam(router.query.venue_id || router.query.venue);
      const staff = getStaffData();
      const resolved = qVenue || getVenueId() || (staff?.venue_id ? String(staff.venue_id) : '');
      if (resolved) setVenueId(resolved);
      if (staff?.venue_name) setVenueName(String(staff.venue_name));
    } catch { /* ignore */ }
  }, [router.query.venue_id, router.query.venue]);

  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({
    venueId,
    currentScreen: 'l_bar',
  });
  const { staleLabel, markGood } = useTvScreen();

  const fetchBoard = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    try {
      const [boardRes, roomBoardRes, annRes] = await Promise.all([
        commanderFetch(`/api/commander/waitlist/board?venue_id=${encodeURIComponent(venueId)}`, opts).catch(() => null),
        commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}`, opts).catch(() => null),
        commanderFetch(`/api/commander/announcements?venue_id=${encodeURIComponent(venueId)}&status=active`, opts).catch(() => null),
      ]);
      if (signal?.aborted || !mountedRef.current) return;

      let gotAny = false;
      if (boardRes?.ok) {
        const json = await boardRes.json().catch(() => null);
        if (json?.success) {
          const d = apiData(json);
          setTables(asArray(d.tables));
          setWaitlist(asArray(d.waitlist || d.entries));
          if (d.venue_name) setVenueName(String(d.venue_name));
          gotAny = true;
        }
      }

      if (roomBoardRes?.ok) {
        const rbJson = await roomBoardRes.json().catch(() => null);
        if (rbJson?.success) {
          const rb = apiData(rbJson);
          if (rb.high_hand_leader) {
            setHighHand(rb.high_hand_leader);
          } else {
            const hhRes = await commanderFetch(`/api/commander/high-hands?venue_id=${encodeURIComponent(venueId)}&limit=3`, opts).catch(() => null);
            if (hhRes?.ok) {
              const hhFeed = readDisplayHighHand(await hhRes.json().catch(() => null));
              if (hhFeed?.current) setHighHand(hhFeed.current);
            }
          }
          const jpList = asArray(rb.jackpots);
          if (jpList.length > 0) setJackpot(jpList[0]);
          gotAny = true;
        }
      }

      if (annRes?.ok) {
        const aJson = await annRes.json().catch(() => null);
        if (aJson?.success) {
          const ad = apiData(aJson);
          const list = asArray(ad.announcements).length > 0 ? asArray(ad.announcements) : asArray(aJson.data);
          setAnnouncements(list.filter((a) => a && (a.title || a.message)));
          gotAny = true;
        }
      }

      if (gotAny) markGood();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[displays/l-bar]', err?.message || err);
      }
    }
  }, [venueId, markGood]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    fetchBoard(ctrl.signal);
    const poll = setInterval(() => fetchBoard(ctrl.signal), 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [venueId, fetchBoard]);

  useCommanderSync(venueId || '', () => fetchBoard(), {
    entities: ['waitlist', 'tables', 'high_hands', 'promotions', 'announcements'],
  });
  useTvRealtime(venueId, () => fetchBoard(), {
    events: ['high_hand', 'config'],
    enabled: Boolean(venueId),
  });

  useEffect(() => {
    if (announcements.length < 2) return undefined;
    const t = setInterval(() => setAnnouncementIdx((i) => (i + 1) % announcements.length), 8000);
    return () => clearInterval(t);
  }, [announcements.length]);

  const gameSummaries = useMemo(() => {
    const map = new Map();
    for (const tbl of tables) {
      if (!tbl || String(tbl.status || '').toLowerCase() === 'maintenance') continue;
      const gType = String(tbl.game_type || 'NLH').toUpperCase();
      const stakes = normalizeWaitStakes(tbl.stakes || '');
      const key = `${gType} ${stakes}`.trim();
      const cur = map.get(key) || { label: key, runningTables: 0, openSeats: 0, waiting: 0 };
      if (String(tbl.status || '').toLowerCase() === 'in_use') {
        cur.runningTables += 1;
        const maxSeats = Number(tbl.max_seats) || 9;
        const seated = Number(tbl.current_players) || 0;
        cur.openSeats += Math.max(0, maxSeats - seated);
      }
      map.set(key, cur);
    }
    for (const entry of waitlist) {
      if (!entry || !['waiting', 'called'].includes(String(entry.status || 'waiting').toLowerCase())) continue;
      const gType = String(entry.game_type || 'NLH').toUpperCase();
      const stakes = normalizeWaitStakes(entry.stakes || '');
      const key = `${gType} ${stakes}`.trim();
      const cur = map.get(key) || { label: key, runningTables: 0, openSeats: 0, waiting: 0 };
      cur.waiting += 1;
      map.set(key, cur);
    }
    return Array.from(map.values())
      .sort((a, b) => (b.waiting - a.waiting) || (b.runningTables - a.runningTables))
      .slice(0, 6);
  }, [tables, waitlist]);

  const seatCalls = useMemo(
    () => waitlist.filter((w) => String(w?.status || '').toLowerCase() === 'called').slice(0, 4),
    [waitlist]
  );

  const currentAnnouncement = announcements.length > 0
    ? announcements[announcementIdx % announcements.length]
    : null;

  const joinUrl = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://commander.smarter.poker';
    return venueId
      ? `${origin}/commander/kiosk?venue_id=${encodeURIComponent(venueId)}`
      : `${origin}/commander/kiosk`;
  }, [venueId]);

  const isChroma = bgMode === 'chroma';
  const cutoutBg = isChroma ? '#0000FF' : 'transparent';

  const overlayCss = `
    html, body, #__next,
    [data-tv-stage-viewport], [data-tv-stage-canvas],
    .commander-public-screen {
      background: ${cutoutBg} !important;
      overflow: hidden !important;
    }
    ${!isChroma ? 'body.cmd-sd::before { display: none !important; }' : ''}
  `;

  const highHandTitle = highHand
    ? (highHand.hand_label || stripPaidTag(highHand.hand_description || highHand.notes || '') || highHand.hand_rank || 'High Hand Leader')
    : '';
  const highHandPlayer = highHand
    ? (highHand.player_display || displayPlayerName(highHand.player_name || 'Player', false))
    : '';

  return (
    <TvDisplayShell
      screenName="l_bar"
      venueId={venueId}
      venueName={venueName}
      deviceId={deviceId}
      deviceConfig={deviceConfig}
      queryOrientation={router.query.orientation}
      staleLabel={staleLabel}
      isPreview={isPreview}
    >
      <SEOHead
        title="Commander - Sports L-Bar Overlay"
        description="Live Sports 16:9 Cutout With Poker Room Waitlist Rail And Seat Call Ticker."
        noindex={true}
      />
      <InlineStyle css={overlayCss} />

      <div
        data-tv-lbar-root="1"
        data-bg-mode={bgMode}
        className="w-screen h-screen flex flex-col overflow-hidden select-none font-sans"
        style={{
          width: '100%',
          height: 'var(--commander-public-viewport, 100vh)',
          background: cutoutBg,
        }}
      >
        {/* Top Row: 78% height = 76% Sports Cutout + 24% Right Poker Rail */}
        <div style={{ display: 'flex', width: '100%', height: '78%', minHeight: 0, overflow: 'hidden' }}>
          {/* Top-Left 16:9 Live Sports Cutout (76% width x 78% height) */}
          <div
            data-tv-lbar-cutout="1"
            aria-label="Live Sports Video Window"
            style={{
              width: '76%',
              height: '100%',
              background: cutoutBg,
              position: 'relative',
              flexShrink: 0,
            }}
          >
            {isPreview && (
              <div
                style={{
                  position: 'absolute',
                  inset: 16,
                  border: '2px dashed #445E77',
                  borderRadius: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  background: isChroma ? '#0000FF' : 'rgba(4, 13, 24, 0.45)',
                  color: '#F2F7FF',
                  pointerEvents: 'none',
                }}
              >
                <Radio className="w-10 h-10 text-[#F2F7FF]" aria-hidden="true" />
                <p className="text-2xl font-black uppercase tracking-wider text-[#FFFFFF]">
                  16:9 Live Sports Cutout ({isChroma ? 'Chroma Blue' : 'Transparent'})
                </p>
                <p className="text-sm font-semibold text-[#DCE8F5]">
                  76% Width By 78% Height Broadcast Window
                </p>
              </div>
            )}
            {isPreview && (
              <div style={{ position: 'absolute', top: 20, left: 20, zIndex: 20, display: 'flex', gap: 10 }}>
                <DisplayPreviewBackButton />
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-tv-fullscreen-trigger="1"
                  onClick={() => requestElementFullscreen(document.documentElement)}
                  className="min-h-[40px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Fullscreen
                </SatinButton>
              </div>
            )}
          </div>

          {/* Right Poker Rail (24% width x 78% height) */}
          <aside
            data-tv-lbar-rail="1"
            aria-label="Live Poker Room Rail"
            style={{
              width: '24%',
              height: '100%',
              background: '#0A1829',
              borderLeft: '3px solid #1054AE',
              display: 'flex',
              flexDirection: 'column',
              padding: '20px 22px',
              gap: 16,
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {/* Venue & Live Pulse Header */}
            <div style={{ borderBottom: '2px solid #2A4560', paddingBottom: 12, flexShrink: 0 }}>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#1054AE] text-[#FFFFFF] text-xs font-extrabold uppercase tracking-widest">
                  Live Room
                </span>
                <span className="text-base font-bold text-[#BDD0E2] tabular-nums inline-flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  {formatClientTime(now)}
                </span>
              </div>
              <h1 className="text-2xl font-black text-[#FFFFFF] truncate mt-2 leading-tight">
                {venueName || 'Club Commander Room'}
              </h1>
            </div>

            {/* Live Cash Waiting Lists */}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, overflow: 'hidden' }}>
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold uppercase tracking-wider text-[#BDD0E2] inline-flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  Cash Waiting Lists
                </span>
                <span className="text-xs font-bold text-[#9FB3C8]">
                  {tables.filter((t) => String(t.status || '').toLowerCase() === 'in_use').length} Tables
                </span>
              </div>

              {gameSummaries.length === 0 ? (
                <div className="rounded-xl border border-[#2A4560] bg-[#040D18] p-4 text-center">
                  <p className="text-base font-bold text-[#F2F7FF]">Open Seating Available</p>
                  <p className="text-xs text-[#9FB3C8] mt-1">Scan Below To Join Any Cash Game</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflow: 'hidden' }}>
                  {gameSummaries.map((g) => (
                    <div
                      key={g.label}
                      data-tv-proof-item="1"
                      className="rounded-xl border border-[#445E77]/80 bg-[#040D18] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xl font-black text-[#FFFFFF] truncate leading-tight">{g.label}</p>
                        <p className="text-xs font-semibold text-[#BDD0E2]">
                          {g.runningTables} Running · {g.openSeats} Open
                        </p>
                      </div>
                      <div className="px-3 py-1 rounded-lg bg-[#132A42] border border-[#1054AE] text-center shrink-0">
                        <p className="text-xl font-black text-[#FFFFFF] tabular-nums leading-none">{g.waiting}</p>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#BDD0E2] mt-0.5">Wait</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* High Hand Leader */}
            <div
              data-tv-lbar-highhand="1"
              className="rounded-xl border-2 border-[#1054AE] bg-[#132A42] px-4 py-3 shrink-0"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-[#BDD0E2] inline-flex items-center gap-1.5">
                  <Trophy className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  High Hand Leader
                </span>
                {highHand?.prize_amount ? (
                  <span className="text-lg font-black text-[#FFFFFF] tabular-nums">
                    {formatMoney(highHand.prize_amount)}
                  </span>
                ) : null}
              </div>
              {highHand ? (
                <div className="mt-1.5">
                  <p className="text-xl font-black text-[#FFFFFF] truncate leading-tight">{highHandTitle}</p>
                  <p className="text-sm font-bold text-[#DCE8F5] truncate">
                    {highHandPlayer}
                    {highHand.table_number ? ` · Table ${highHand.table_number}` : ''}
                  </p>
                </div>
              ) : (
                <p className="text-base font-bold text-[#DCE8F5] mt-1">Qualifying Hand In Progress</p>
              )}
            </div>

            {/* Bad Beat Jackpot */}
            <div
              data-tv-lbar-jackpot="1"
              className="rounded-xl border-2 border-[#EF4444]/80 bg-[#2A0A0A] px-4 py-3 shrink-0"
            >
              <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                <Sparkles className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                <span>{jackpot?.name || 'Bad Beat Jackpot'}</span>
              </div>
              <p className="text-3xl font-black text-[#FFFFFF] tabular-nums leading-tight mt-1">
                {jackpot ? formatMoney(jackpot.current_amount ?? jackpot.seed_amount) : 'Live Progressive'}
              </p>
            </div>
          </aside>
        </div>

        {/* Bottom Ticker Strip (100% width x 22% height) */}
        <footer
          data-tv-lbar-ticker="1"
          aria-label="Active Seat Calls And Room Announcements"
          style={{
            width: '100%',
            height: '22%',
            background: '#040D18',
            borderTop: '4px solid #1054AE',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 28px',
            gap: 24,
            boxSizing: 'border-box',
            overflow: 'hidden',
          }}
        >
          {/* Active Seat Calls */}
          <div style={{ flex: '1 1 38%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="text-sm font-extrabold uppercase tracking-[0.18em] text-[#BDD0E2]">
              Active Seat Calls
            </span>
            {seatCalls.length === 0 ? (
              <p className="text-2xl font-black text-[#FFFFFF] truncate">
                No Pending Seat Calls · Check In At The Brush Desk
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2.5">
                {seatCalls.map((call, idx) => (
                  <span
                    key={call.id || idx}
                    data-tv-lbar-seat-call="1"
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1054AE] border border-[#F2F7FF]/40 text-xl font-black text-[#FFFFFF]"
                  >
                    <span>{displayPlayerName(call.player_name || 'Player', false)}</span>
                    <span className="text-sm font-bold text-[#DCE8F5]">
                      {String(call.game_type || 'NLH').toUpperCase()} {normalizeWaitStakes(call.stakes || '')}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Room Announcements */}
          <div
            style={{
              flex: '1 1 40%',
              minWidth: 0,
              borderLeft: '2px solid #2A4560',
              paddingLeft: 24,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <span className="text-sm font-extrabold uppercase tracking-[0.18em] text-[#BDD0E2] inline-flex items-center gap-1.5">
              <Megaphone className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              Room Announcements
            </span>
            {currentAnnouncement ? (
              <>
                <p className="text-2xl font-black text-[#FFFFFF] truncate leading-tight">
                  {currentAnnouncement.title || 'Poker Room Update'}
                </p>
                {currentAnnouncement.message && (
                  <p className="text-base font-semibold text-[#DCE8F5] truncate">
                    {currentAnnouncement.message}
                  </p>
                )}
              </>
            ) : (
              <p className="text-xl font-bold text-[#DCE8F5] truncate">
                Welcome To {venueName || 'The Poker Room'} · Good Luck At The Tables
              </p>
            )}
          </div>

          {/* Scan-To-Join QR + Powered By Smarter.Poker */}
          <div
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              borderLeft: '2px solid #2A4560',
              paddingLeft: 24,
            }}
          >
            <div className="rounded-xl overflow-hidden border-2 border-[#445E77] bg-[#FFFFFF] p-1.5 shrink-0">
              <WaitlistQr target={joinUrl} />
            </div>
            <div className="flex flex-col justify-center">
              <p className="text-lg font-black text-[#FFFFFF] leading-tight">Scan To Join</p>
              <p className="text-sm font-semibold text-[#BDD0E2] mt-0.5">Live Mobile Waitlist</p>
              <p
                data-tv-powered-by="1"
                className="text-xs font-extrabold uppercase tracking-wider text-[#9FB3C8] mt-3"
              >
                Powered By Smarter.Poker
              </p>
            </div>
          </div>
        </footer>
      </div>
    </TvDisplayShell>
  );
}
