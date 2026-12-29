/**
 * Table Status TV Display - With Click-To-Lock Kiosk Mode
 * /commander/displays/tables
 *
 * Full-screen display for TV / tablet via wireless HDMI transmitter.
 * Shows: all tables, game type color badges, stakes, waitlist counts,
 * players seated, open seats (with open-seat pulse), auto-pagination (>20 tables),
 * optional Table Vibe badges, and PIN-protected locked table kiosk mode.
 */
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import dynamic from 'next/dynamic';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import { useRouter } from 'next/router';
import { Lock, Unlock, Users, Armchair, ScanLine, Camera, Loader2, Delete, AlertTriangle, Sparkles, Monitor } from 'lucide-react';
import { SatinButton } from '../../../src/components/commander/shared/Satin';
import ClubArenaTableFelt, { clubArenaRoomStyle, clubArenaDealerPuckStyle, seatScale, seatClass, SEAT_BOX_CLASS, SEAT_BOX_STYLE } from '../../../src/components/commander/shared/ClubArenaTable';
import DisplayPreviewBackButton from '../../../src/components/commander/displays/DisplayPreviewBackButton';
import DealerTicker from '../../../src/components/commander/shared/DealerTicker';
import useCommanderSync, { broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import SEOHead from '../../../src/components/seo/SEOHead';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import { getStaffData, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import useClientNow, { formatClientTime } from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat from '../../../src/hooks/useDisplayHeartbeat';
import useWakeLock from '../../../src/hooks/useWakeLock';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import { MANAGER_ROLES, hasRole } from '../../../src/lib/commander/roleGuard';
import { STAFF_PIN_ENTRY_MAX } from '../../../src/lib/commander/staffPinRules';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import { useTvRealtime } from '../../../src/lib/commander/tvRealtime';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { requestElementFullscreen } from '../../../src/lib/commander/tvViewportFit';
import { getCachedVenueMeta, setCachedVenueMeta } from '../../../src/lib/commander/tvSessionCache';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';

const sp = seatScale(1100);
const TABLES_PER_PAGE = 20;

const HOUSE_RULE_LABELS = {
  // The dealer and table tablet chips (QA wave 2, 2026-12-07: every chip
  // tap answered 400 because these keys were not accepted).
  straddle: 'Straddle',
  bomb_pots: 'Bomb Pots',
  run_it_twice: 'Run It Twice',
  kill_pot: 'Kill Pot',
  no_chop: 'No Chop',
  mississippi_straddle: 'Mississippi Straddle',
  double_board_bomb_pot: 'Double-Board Bomb Pot',
  seven_two_game: '7-2 Bounty Game',
  ante_rock: 'Button Ante Or Rock',
};

function getTableHouseRuleLabels(rulesByTable, tableNumber) {
  if (!rulesByTable || typeof rulesByTable !== 'object' || tableNumber == null) return [];
  const raw = rulesByTable[String(tableNumber)] || rulesByTable[tableNumber];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((key) => HOUSE_RULE_LABELS[String(key || '').trim().toLowerCase()])
    .filter(Boolean);
}

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error;
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message;
  return fallback;
}

function getGameBadgeStyle(gameType) {
  const g = String(gameType || 'NLH').toUpperCase();
  if (g.includes('PLO') || g.includes('OMAHA')) {
    return { bg: 'rgba(16, 84, 174, 0.25)', border: 'rgba(16, 84, 174, 0.6)', text: '#F2F7FF' };
  }
  if (g.includes('MIX') || g.includes('HORSE') || g.includes('8-GAME') || g.includes('STUD')) {
    return { bg: 'rgba(16, 84, 174, 0.25)', border: 'rgba(16, 84, 174, 0.6)', text: '#F2F7FF' };
  }
  if (g.includes('LIMIT') && !g.includes('NO') && !g.includes('NL')) {
    return { bg: 'rgba(16, 84, 174, 0.25)', border: 'rgba(16, 84, 174, 0.6)', text: '#F2F7FF' };
  }
  return { bg: 'rgba(16, 84, 174, 0.25)', border: 'rgba(16, 84, 174, 0.6)', text: '#F2F7FF' };
}

function computeSeatPositions(maxSeats) {
  const rx = 47, ry = 22, cxE = 50, cyE = 50;
  const STEPS = 360;
  const startAngle = Math.PI / 2;
  const cumArc = [0];
  for (let i = 1; i <= STEPS; i++) {
    const t0 = startAngle + ((i - 1) / STEPS) * 2 * Math.PI;
    const t1 = startAngle + (i / STEPS) * 2 * Math.PI;
    const dx = rx * (Math.cos(t1) - Math.cos(t0));
    const dy = ry * (Math.sin(t1) - Math.sin(t0));
    cumArc.push(cumArc[i - 1] + Math.sqrt(dx * dx + dy * dy));
  }
  const totalArc = cumArc[STEPS];
  const totalSlots = maxSeats + 1;
  const allPos = [];
  for (let p = 0; p < totalSlots; p++) {
    const target = (p / totalSlots) * totalArc;
    let idx = 1;
    while (idx <= STEPS && cumArc[idx] < target) idx++;
    const angle = startAngle + (idx / STEPS) * 2 * Math.PI;
    allPos.push({ top: `${cyE + ry * Math.sin(angle)}%`, left: `${cxE + rx * Math.cos(angle)}%` });
  }
  const dealerPos = allPos[0];
  const seatPositions = allPos.slice(1);
  seatPositions.forEach(p => { const t = parseFloat(p.top); if (t < 30) p.top = '30%'; });
  return { dealerPos, seatPositions };
}

function formatTime(seconds) {
  if (!seconds || seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const OVERLAY_THEMES = Object.freeze({
  smarter_dark: Object.freeze({
    id: 'smarter_dark',
    panelBg: 'rgba(4, 13, 24, 0.90)',
    secondaryBg: 'rgba(10, 24, 41, 0.90)',
    borderColor: 'rgba(16, 84, 174, 0.65)',
    seatBorderColor: 'rgba(68, 94, 119, 0.80)',
    seatBadgeBg: '#0C55C0',
    seatBadgeText: '#FFFFFF',
    accentPillBg: 'rgba(16, 84, 174, 0.22)',
    accentPillBorder: 'rgba(16, 84, 174, 0.65)',
    textPrimary: '#F2F7FF',
    textSecondary: '#BDD0E2',
  }),
  wsop_gold: Object.freeze({
    id: 'wsop_gold',
    panelBg: 'rgba(0, 0, 0, 0.92)',
    secondaryBg: 'rgba(10, 24, 41, 0.94)',
    borderColor: 'rgba(242, 247, 255, 0.72)',
    seatBorderColor: 'rgba(220, 38, 38, 0.78)',
    seatBadgeBg: '#DC2626',
    seatBadgeText: '#FFFFFF',
    accentPillBg: 'rgba(220, 38, 38, 0.24)',
    accentPillBorder: 'rgba(239, 68, 68, 0.75)',
    textPrimary: '#FFFFFF',
    textSecondary: '#DCE8F5',
  }),
  high_roller: Object.freeze({
    id: 'high_roller',
    panelBg: 'rgba(0, 0, 0, 0.94)',
    secondaryBg: 'rgba(4, 13, 24, 0.95)',
    borderColor: '#1054AE',
    seatBorderColor: '#1054AE',
    seatBadgeBg: '#1054AE',
    seatBadgeText: '#FFFFFF',
    accentPillBg: 'rgba(12, 85, 192, 0.32)',
    accentPillBorder: '#1054AE',
    textPrimary: '#FFFFFF',
    textSecondary: '#F2F7FF',
  }),
});

export function resolveOverlayTheme(rawTheme) {
  const key = String(rawTheme || '').trim().toLowerCase();
  if (key === 'wsop_gold') return OVERLAY_THEMES.wsop_gold;
  if (key === 'high_roller' || key === 'high_contrast_tv') return OVERLAY_THEMES.high_roller;
  return OVERLAY_THEMES.smarter_dark;
}

function getTimerColor(seconds) {
  if (seconds <= 0) return '#EF4444';
  if (seconds <= 300) return '#EF4444';
  if (seconds <= 900) return '#DCE8F5';
  return '#F2F7FF';
}

export default function TablesDisplay() {
  useEffect(() => { busEmit.sessionStart('commander-displays-tables'); }, []);
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const isTvMode = router.query.tv === '1' || router.query.tv === 'true';
  const isOverlay = router.query.overlay === '1' || router.query.overlay === 'true';
  const overlayConfig = useMemo(() => ({
    tableNumber: router.query.table ? Number(router.query.table) : null,
    showPot: (router.query.pot ?? router.query.show_pot) !== '0',
    showNames: (router.query.names ?? router.query.show_players) !== '0',
    showChips: (router.query.chips ?? router.query.show_chips) !== '0',
    showBlinds: (router.query.blinds ?? router.query.show_blinds) !== '0',
    showLogo: (router.query.logo ?? router.query.show_logo) !== '0',
    showTicker: (router.query.ticker ?? router.query.show_ticker) === '1',
    rfidEnabled: router.query.rfid === '1',
    delayMinutes: Number.isFinite(Number(router.query.delay)) ? Math.max(0, Number(router.query.delay)) : 0,
  }), [
    router.query.table,
    router.query.pot, router.query.show_pot,
    router.query.names, router.query.show_players,
    router.query.chips, router.query.show_chips,
    router.query.blinds, router.query.show_blinds,
    router.query.logo, router.query.show_logo,
    router.query.ticker, router.query.show_ticker,
    router.query.rfid, router.query.delay,
  ]);

  const [tables, setTables] = useState([]);
  const [waitlists, setWaitlists] = useState([]);
  const [vibesMap, setVibesMap] = useState({});
  const [houseRulesByTable, setHouseRulesByTable] = useState({});
  const [showVibes, setShowVibes] = useState(false);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useClientNow();
  const [dealerMap, setDealerMap] = useState({});
  const [tablePage, setTablePage] = useState(0);
  const [newlyOpenedTables, setNewlyOpenedTables] = useState({});
  const prevOpenCountRef = useRef({});
  const wakeLockRef = useRef(null);
  const lastFetchAt = useRef(0);

  // Lock mode state
  const [lockedTableNum, setLockedTableNum] = useState(null);
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinError, setPinError] = useState('');
  const [pinLoading, setPinLoading] = useState(false);

  // Interactive kiosk state
  const [showScanner, setShowScanner] = useState(null);
  const [scannerUnsupported, setScannerUnsupported] = useState(false);
  const scannerVideoRef = useRef(null);
  const scannerStreamRef = useRef(null);
  const [showPlayerMenu, setShowPlayerMenu] = useState(null);
  const [playerActionLoading, setPlayerActionLoading] = useState(false);
  const [toast, setToast] = useState(null);
  const [movingPlayer, setMovingPlayer] = useState(null);

  const [venueId, setVenueId] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [clubLogoUrl, setClubLogoUrl] = useState('');
  const [offlineSnapshotAt, setOfflineSnapshotAt] = useState(null);
  const [hasStaffSession, setHasStaffSession] = useState(false);
  const [publicOverlayStream, setPublicOverlayStream] = useState(null);
  const isPublicOverlay = isOverlay && !hasStaffSession;
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'tables', disabled: isOverlay });
  const { staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;

  // Single Toast Auto-Dismiss
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Mount: read localStorage for staff session, lock state, and vibe badge
  // synchronously before paint so table-locked displays never flash the full
  // room wallboard header first.
  useIsomorphicLayoutEffect(() => {
    try {
      const saved = localStorage.getItem('display_locked_table');
      if (saved && !isOverlay) {
        const { table_number } = JSON.parse(saved);
        if (table_number) setLockedTableNum(table_number);
      }
      if (router.query.vibes === '1') {
        setShowVibes(true);
      }
    } catch { /* ignore */ }
    try {
      const staff = getStaffData();
      setHasStaffSession(Boolean(staff && (staff.id || staff.venue_id || staff.role)));
      const resolvedVid = router.query.venue_id || router.query.venue || staff?.venue_id || getVenueId() || null;
      if (resolvedVid) {
        setVenueId(resolvedVid);
        const cachedMeta = getCachedVenueMeta(resolvedVid);
        if (cachedMeta?.venueName) setVenueName(cachedMeta.venueName);
        if (cachedMeta?.clubLogoUrl) setClubLogoUrl(cachedMeta.clubLogoUrl);
        if (!isOverlay) {
          const snap = loadTvBoardSnapshot(resolvedVid, 'tables');
          if (snap?.data) {
            if (Array.isArray(snap.data.tables) && snap.data.tables.length > 0) setTables(snap.data.tables);
            if (Array.isArray(snap.data.waitlists)) setWaitlists(snap.data.waitlists);
            if (snap.data.dealerMap && typeof snap.data.dealerMap === 'object') setDealerMap(snap.data.dealerMap);
            if (snap.data.venueName) setVenueName(snap.data.venueName);
            if (snap.data.clubLogoUrl) setClubLogoUrl(snap.data.clubLogoUrl);
            setOfflineSnapshotAt(snap.savedAt);
            setLoading(false);
          }
        }
      }
      if (staff?.venue_name) setVenueName(staff.venue_name);
    } catch {
      setHasStaffSession(false);
    }
  }, [router.query.venue_id, router.query.venue, router.query.vibes, isOverlay]);

  // Read persisted room-wide display settings (including show_vibe_badges, club_logo_url & per-table house rules) from Postgres
  const fetchDisplaySettings = useCallback(async (signal) => {
    if (!venueId || isPublicOverlay) return;
    try {
      const opts = signal ? { signal } : {};
      const [sj, hrj] = await Promise.all([
        commanderFetchJSON(`/api/commander/settings?venue_id=${encodeURIComponent(venueId)}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/tables/house-rules?venue_id=${encodeURIComponent(venueId)}`, opts).catch(() => null),
      ]);
      if (sj?.success) {
        const sd = apiData(sj);
        if (router.query.vibes === '1') {
          setShowVibes(true);
        } else if (typeof sd.show_vibe_badges === 'boolean') {
          setShowVibes(sd.show_vibe_badges);
        }
        if (sd.club_logo_url) {
          setClubLogoUrl(sd.club_logo_url);
          setCachedVenueMeta(venueId, { clubLogoUrl: sd.club_logo_url });
        }
        if (sd.venue_name && !venueName) {
          setVenueName(sd.venue_name);
          setCachedVenueMeta(venueId, { venueName: sd.venue_name });
        }
      }
      if (hrj?.success) {
        const hrd = apiData(hrj);
        if (hrd.rules_by_table && typeof hrd.rules_by_table === 'object') {
          setHouseRulesByTable(hrd.rules_by_table);
        }
      }
    } catch { /* non-fatal */ }
  }, [venueId, isPublicOverlay, router.query.vibes, venueName]);

  useEffect(() => {
    if (!venueId) return undefined;
    const controller = new AbortController();
    fetchDisplaySettings(controller.signal);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchDisplaySettings(controller.signal);
    }, 30000);
    return () => { controller.abort(); clearInterval(interval); };
  }, [venueId, fetchDisplaySettings]);

  // Prevent back navigation while locked
  useEffect(() => {
    if (!lockedTableNum) return;
    const handleBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
    const handlePopState = () => { window.history.pushState(null, '', window.location.href); };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('popstate', handlePopState);
    window.history.pushState(null, '', window.location.href);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [lockedTableNum]);

  /* ─── Data Fetching ──────────────────────────────── */

  const fetchData = useCallback(async (signal) => {
    if (!venueId) {
      setLoading(false);
      return;
    }
    const opts = signal ? { signal } : {};
    if (isPublicOverlay) {
      if (!overlayConfig.tableNumber) {
        setLoading(false);
        return;
      }
      try {
        const pubRes = await fetch(
          `/api/commander/public/stream-table?venue_id=${encodeURIComponent(venueId)}&table=${encodeURIComponent(overlayConfig.tableNumber)}`,
          { ...opts, cache: 'no-store' }
        );
        if (pubRes.ok) {
          const pubJson = await pubRes.json().catch(() => null);
          if (pubJson?.success) {
            const d = apiData(pubJson);
            if (d.venue?.name) setVenueName(d.venue.name);
            if (d.venue?.logo_url) setClubLogoUrl(d.venue.logo_url);
            if (d.stream) setPublicOverlayStream(d.stream);
            if (d.table) {
              const tNum = Number(d.table.table_number);
              const tableSeats = asArray(d.table.seats);
              const normalizedTable = {
                table_number: tNum,
                table_name: d.table.table_name || null,
                max_seats: d.table.max_seats || 9,
                status: d.table.status || 'in_use',
                game_type: d.table.game_type || 'NLH',
                stakes: d.table.stakes || '',
                commander_games: [{
                  game_type: d.table.game_type || 'NLH',
                  stakes: d.table.stakes || '',
                  status: 'running',
                  current_players: tableSeats.length,
                  dealer_name: d.table.dealer_name || '',
                }],
                seats: tableSeats.map(s => ({
                  seat_number: s.seat_number,
                  player_name: s.player_name || `Seat ${s.seat_number}`,
                  status: s.status || 'occupied',
                })),
              };
              setTables([normalizedTable]);
              setDealerMap(d.table.dealer_name ? { [tNum]: d.table.dealer_name } : {});
              setHouseRulesByTable(
                Array.isArray(d.table.house_rules) ? { [String(tNum)]: d.table.house_rules } : {}
              );
              lastFetchAt.current = Date.now();
              markGood();
            }
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') console.warn('[displays/tables public overlay]', err);
      } finally {
        setLoading(false);
      }
      return;
    }
    try {
      const [json, wlJson] = await Promise.all([
        commanderFetchJSON(`/api/commander/tables?venue_id=${venueId}`, opts).catch(() => null),
        commanderFetchJSON(`/api/commander/waitlist?venue_id=${venueId}`, opts).catch(() => null),
      ]);

      let nextWaitlists = null;
      if (wlJson?.success) {
        const d = apiData(wlJson);
        const list = asArray(d.waitlist).length > 0
          ? asArray(d.waitlist)
          : asArray(d.entries).length > 0
            ? asArray(d.entries)
            : asArray(wlJson.data);
        nextWaitlists = list.filter(w => w.status === 'waiting' || w.status === 'called');
        setWaitlists(nextWaitlists);
      }

      if (showVibes) {
        commanderFetchJSON(`/api/commander/table-ratings?venue_id=${venueId}&days=30`, opts)
          .then(vJson => {
            if (vJson?.success) {
              const map = {};
              asArray(apiData(vJson).vibes).forEach(v => {
                if (v.table_number != null && v.vibe) map[v.table_number] = v.vibe;
              });
              setVibesMap(map);
            }
          })
          .catch(() => {});
      }

      if (json?.success) {
        const d = apiData(json);
        let tablesArr = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(json.data);

        // Fetch sessions for active tables with REQUIRED &venue_id= (batch first, fallback per-table)
        const activeTbls = tablesArr.filter(t => t.status === 'in_use');
        if (activeTbls.length > 0) {
          const tableNums = activeTbls.map(t => t.table_number || t.number).filter(Boolean);
          let sessionsByTable = {};
          let batchOk = false;

          try {
            const batchRes = await commanderFetch(
              `/api/commander/dealer/sessions-batch?tables=${encodeURIComponent(tableNums.join(','))}&venue_id=${encodeURIComponent(venueId)}`,
              opts
            );
            if (batchRes.ok) {
              const batchJson = await batchRes.json().catch(() => null);
              if (batchJson?.success) {
                const bd = apiData(batchJson);
                const byTbl = bd.sessions_by_table || bd.by_table || bd;
                if (byTbl && typeof byTbl === 'object') {
                  tableNums.forEach(tn => {
                    const arr = asArray(byTbl[tn] || byTbl[String(tn)]);
                    if (arr.length > 0) sessionsByTable[tn] = arr;
                  });
                  batchOk = true;
                }
              }
            }
          } catch { /* fallback below */ }

          if (!batchOk) {
            await Promise.all(tableNums.map(async (tNum) => {
              try {
                const sRes = await commanderFetch(
                  `/api/commander/dealer/sessions?table=${encodeURIComponent(tNum)}&venue_id=${encodeURIComponent(venueId)}`,
                  opts
                );
                if (!sRes.ok) return;
                const sJson = await sRes.json().catch(() => null);
                if (sJson?.success) {
                  const sd = apiData(sJson);
                  sessionsByTable[tNum] = asArray(sd.sessions).length > 0 ? asArray(sd.sessions) : asArray(sJson.data);
                }
              } catch { /* non-fatal */ }
            }));
          }

          tablesArr = tablesArr.map(t => {
            const tNum = t.table_number || t.number;
            const tableSessions = sessionsByTable[tNum];
            if (!Array.isArray(tableSessions) || tableSessions.length === 0) return t;
            return {
              ...t,
              seats: tableSessions.map(s => ({
                seat_number: s.seat_number,
                player_name: s.player_name,
                member_id: s.member_id,
                membership_tier: s.membership_tier,
                time_remaining: s.time_remaining,
                is_expired: s.is_expired,
                is_critical: s.is_critical,
                missed_blinds: s.missed_blinds || 0,
                session_status: s.session_status || s.status || 'active',
                session_id: s.session_id || s.id,
                status: 'occupied',
              })),
            };
          });
        }

        // Detect newly opened seats to trigger blue pulse
        const nextOpenCounts = {};
        const pulseUpdates = {};
        tablesArr.forEach(t => {
          const tNum = t.table_number || t.number;
          if (t.status !== 'in_use') return;
          const max = t.max_seats || 9;
          const games = asArray(t.commander_games);
          const game = games.find(g => g.status !== 'closed') || games[0];
          const seated = Math.max(
            asArray(t.seats).filter(s => s.status === 'occupied').length,
            Number(t.seated_count || 0),
            Number(game?.current_players || 0)
          );
          const open = Math.max(0, max - seated);
          nextOpenCounts[tNum] = open;
          if (prevOpenCountRef.current[tNum] !== undefined && open > prevOpenCountRef.current[tNum]) {
            pulseUpdates[tNum] = true;
          }
        });
        prevOpenCountRef.current = nextOpenCounts;
        if (Object.keys(pulseUpdates).length > 0) {
          setNewlyOpenedTables(prev => ({ ...prev, ...pulseUpdates }));
          setTimeout(() => {
            setNewlyOpenedTables(prev => {
              const copy = { ...prev };
              Object.keys(pulseUpdates).forEach(k => delete copy[k]);
              return copy;
            });
          }, 12000);
        }

        setTables(tablesArr);
        setOfflineSnapshotAt(null);
        lastFetchAt.current = Date.now();
        if (!isOverlay) {
          const filteredWl = wlJson?.success
            ? (() => {
                const wd = apiData(wlJson);
                const wList = asArray(wd.waitlist).length > 0
                  ? asArray(wd.waitlist)
                  : asArray(wd.entries).length > 0
                    ? asArray(wd.entries)
                    : asArray(wlJson.data);
                return wList.filter(w => w.status === 'waiting' || w.status === 'called');
              })()
            : waitlists;
          saveTvBoardSnapshot(venueId, 'tables', {
            tables: tablesArr,
            waitlists: filteredWl,
            dealerMap,
            venueName,
            clubLogoUrl,
          });
        }
        if (wlJson?.success) markGood();
      }
    } catch (err) {
      if (err?.name !== 'AbortError') console.warn('[displays/tables]', err);
    } finally {
      setLoading(false);
    }
  }, [venueId, isPublicOverlay, overlayConfig.tableNumber, showVibes, markGood]);

  const fetchDealers = useCallback(async (signal) => {
    if (!venueId || isPublicOverlay) return;
    const opts = signal ? { signal } : {};
    try {
      const json = await commanderFetchJSON(`/api/commander/dealers/rotations?venue_id=${venueId}`, opts);
      if (json?.success) {
        const d = apiData(json);
        const rots = asArray(d.rotations).length > 0 ? asArray(d.rotations) : asArray(json.data);
        const map = {};
        rots.forEach(r => {
          if (r.table_number && !r.ended_at) {
            map[r.table_number] = r.dealer_name || r.commander_dealers?.name || 'Dealer';
          }
        });
        setDealerMap(map);
      }
    } catch { /* non-fatal */ }
  }, [venueId, isPublicOverlay]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    fetchDealers(controller.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchData(controller.signal);
      fetchDealers(controller.signal);
    }, 30000);
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => { controller.abort(); clearInterval(poll); clearInterval(clock); };
  }, [venueId, fetchData, fetchDealers, setNow]);

  const handleSync = useCallback(() => {
    fetchData();
    fetchDealers();
    fetchDisplaySettings();
  }, [fetchData, fetchDealers, fetchDisplaySettings]);

  useCommanderSync(venueId, handleSync, { entities: ['tables', 'games', 'dealers', 'waitlist', 'settings'] });
  useTvRealtime(venueId, handleSync, {
    events: ['dealer_rotation', 'config', 'takeover', 'emergency'],
    enabled: Boolean(venueId && !isOverlay),
  });

  // Wake lock with proper listener cleanup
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

  // Auto-pagination for >20 tables
  const totalTablePages = Math.max(1, Math.ceil(tables.length / TABLES_PER_PAGE));
  useEffect(() => {
    if (totalTablePages <= 1) {
      setTablePage(0);
      return;
    }
    const t = setInterval(() => {
      setTablePage(p => (p + 1) % totalTablePages);
    }, 15000);
    return () => clearInterval(t);
  }, [totalTablePages]);

  /* ─── Lock / Unlock ──────────────────────────────── */

  const lockToTable = (tableNumber) => {
    setLockedTableNum(tableNumber);
    try {
      localStorage.setItem('display_locked_table', JSON.stringify({ table_number: tableNumber, venue_id: venueId }));
    } catch { /* ignore */ }
  };

  const handleUnlockAttempt = async () => {
    const cleanPin = String(pinValue || '').replace(/\D/g, '');
    if (cleanPin.length !== STAFF_PIN_ENTRY_MAX) {
      setPinError('Enter A 4-Digit Staff PIN');
      return;
    }
    setPinLoading(true);
    setPinError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin_code: cleanPin, venue_id: venueId, purpose: 'override' }),
      });
      if (res.status >= 500) {
        setPinError('Server Error Checking PIN. Try Again.');
      } else {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          setPinError(extractError(json, 'PIN Verification Failed. Try Again.'));
        } else {
          const payload = apiData(json);
          const staffObj = payload.staff;
          if (!payload.valid || !staffObj?.id) {
            setPinError('Invalid PIN');
          } else if (hasRole(staffObj, MANAGER_ROLES)) {
            setLockedTableNum(null);
            setShowPinModal(false);
            setPinValue('');
            try { localStorage.removeItem('display_locked_table'); } catch { /* ignore */ }
          } else {
            setPinError('Owner, Manager, Or Admin PIN Required');
          }
        }
      }
    } catch {
      setPinError('Network Error - Try Again');
    }
    setPinLoading(false);
  };

  /* ─── Camera Scanner ───────────────────────────────── */

  const closeScanner = () => {
    if (scannerStreamRef.current) {
      scannerStreamRef.current.getTracks().forEach(t => t.stop());
      scannerStreamRef.current = null;
    }
    setShowScanner(null);
    setScannerUnsupported(false);
  };

  const openScanner = (type, seatNumber) => {
    setShowScanner({ type, seatNumber });
    setShowPlayerMenu(null);
    const hasCamera = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
    setScannerUnsupported(!hasCamera);
    setTimeout(async () => {
      if (!hasCamera) return;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        });
        scannerStreamRef.current = stream;
        if (scannerVideoRef.current) {
          scannerVideoRef.current.srcObject = stream;
          scannerVideoRef.current.play();
        }
        const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
          import('../../../src/lib/commander/registerQrFallback'),
          import('../../../src/lib/commander/qrDecode'),
        ]);
        ensureQrFallbackInstalled();
        const scanLoop = async () => {
          if (!scannerStreamRef.current || !scannerVideoRef.current) return;
          try {
            const decoded = await decodeQrFromSource(scannerVideoRef.current);
            if (decoded?.ok && decoded.value) {
              handleScan(decoded.value, type, seatNumber);
              return;
            }
          } catch { /* ignore frame errors */ }
          if (scannerStreamRef.current) setTimeout(scanLoop, 180);
        };
        setTimeout(scanLoop, 300);
      } catch {
        setScannerUnsupported(true);
        setToast({ type: 'error', text: 'Camera Unavailable - Use Manual QR Entry Below' });
      }
    }, 200);
  };

  const handleScan = async (qrData, type, seatNumber) => {
    closeScanner();
    const headers = { 'Content-Type': 'application/json' };

    if (type === 'dealer') {
      try {
        const res = await commanderFetch('/api/commander/dealer/scan-in', {
          method: 'POST',
          headers,
          body: JSON.stringify({ venue_id: venueId, qr_code: qrData, table_number: lockedTableNum }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          const d = apiData(json);
          const dealerName = d.dealer?.name || d.dealer_name || 'Dealer';
          setToast({ type: 'success', text: `${dealerName} Scanned In As Dealer` });
          fetchData();
          fetchDealers();
          broadcastChange('dealers');
        } else {
          setToast({ type: 'error', text: extractError(json, 'Dealer Not Found') });
        }
      } catch {
        setToast({ type: 'error', text: 'Network Error' });
      }
    } else if (type === 'seat') {
      try {
        const seatRes = await commanderFetch('/api/commander/dealer/player-scan-in', {
          method: 'POST',
          headers,
          body: JSON.stringify({ qr_code: qrData, table_number: lockedTableNum, seat_number: seatNumber, venue_id: venueId }),
        });
        const seatJson = await seatRes.json().catch(() => null);
        if (seatRes.ok && seatJson?.success) {
          const d = apiData(seatJson);
          setToast({ type: 'success', text: `${d.player_name || 'Player'} Seated At Seat ${seatNumber}` });
          fetchData();
          broadcastChange('tables');
        } else {
          setToast({ type: 'error', text: extractError(seatJson, 'Could Not Seat Player') });
        }
      } catch {
        setToast({ type: 'error', text: 'Network Error' });
      }
    }
  };

  /* ─── Player Actions ── */

  const callSessionAction = async (seat, action, extra = {}) => {
    setPlayerActionLoading(true);
    try {
      const res = await commanderFetch('/api/commander/dealer/session-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_number: lockedTableNum, seat_number: seat.number, venue_id: venueId, action, ...extra }),
      });
      const json = await res.json().catch(() => null);
      setPlayerActionLoading(false);
      if (res.ok && json?.success) {
        broadcastChange('tables');
        return json;
      }
      return { success: false, error: extractError(json, `Request Failed (${res.status})`) };
    } catch {
      setPlayerActionLoading(false);
      return { success: false, error: 'Network Error' };
    }
  };

  const removePlayer = async (seat) => {
    setPlayerActionLoading(true);
    try {
      const res = await commanderFetch('/api/commander/dealer/player-unseat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_number: lockedTableNum, seat_number: seat.number, venue_id: venueId }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const d = apiData(json);
        setToast({ type: 'success', text: `${d.player_name || 'Player'} Removed · ${d.unused_minutes_returned || 0}m Returned` });
        setShowPlayerMenu(null);
        fetchData();
        broadcastChange('tables');
      } else {
        setToast({ type: 'error', text: extractError(json, 'Failed To Remove Player') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error' });
    }
    setPlayerActionLoading(false);
  };

  const startMovePlayer = (seat) => {
    setMovingPlayer({ seat, player_name: seat.player?.player_name || 'Player' });
    setShowPlayerMenu(null);
    setToast({ type: 'success', text: `Tap An Empty Seat To Move ${seat.player?.player_name || 'Player'}` });
  };

  const completeMove = async (targetSeatNumber) => {
    if (!movingPlayer) return;
    const json = await callSessionAction(movingPlayer.seat, 'move', { target_seat: targetSeatNumber });
    if (json.success) {
      const d = apiData(json);
      setToast({ type: 'success', text: `${d.player_name || 'Player'} Moved From S${d.from_seat} To S${d.to_seat}` });
      fetchData();
    } else {
      setToast({ type: 'error', text: extractError(json, 'Move Failed') });
    }
    setMovingPlayer(null);
  };

  const addMealBreak = async (seat) => {
    const json = await callSessionAction(seat, 'meal_break');
    if (json.success) {
      setToast({ type: 'success', text: `30-Min Meal Break Started For ${apiData(json).player_name || 'Player'}` });
    } else {
      setToast({ type: 'error', text: extractError(json, 'Failed To Set Meal Break') });
    }
    setShowPlayerMenu(null);
    fetchData();
  };

  const markMissedBlinds = async (seat) => {
    const json = await callSessionAction(seat, 'missed_blinds');
    if (json.success) {
      const d = apiData(json);
      const count = d.missed_blinds_count;
      if (count >= 3) {
        setToast({ type: 'error', text: `${d.player_name || 'Player'} Removed - 3 Missed Blinds` });
        await removePlayer(seat);
      } else {
        setToast({ type: 'success', text: `Missed Blind #${count} For ${d.player_name || 'Player'}` });
      }
      fetchData();
    } else {
      setToast({ type: 'error', text: extractError(json, 'Failed To Log Missed Blind') });
    }
    setShowPlayerMenu(null);
  };

  const pausePlayer = async (seat) => {
    const json = await callSessionAction(seat, 'pause');
    if (json.success) {
      setToast({ type: 'success', text: `Timer Paused For ${apiData(json).player_name || 'Player'}` });
    } else {
      setToast({ type: 'error', text: extractError(json, 'Failed To Pause') });
    }
    setShowPlayerMenu(null);
    fetchData();
  };

  /* ─── Computed ────────────────────────────────────── */

  const adjustTime = useCallback((apiTimeRemaining) => {
    if (apiTimeRemaining == null) return null;
    if (!lastFetchAt.current) return Math.max(0, apiTimeRemaining);
    const elapsed = Math.floor((Date.now() - lastFetchAt.current) / 1000);
    return Math.max(0, apiTimeRemaining - elapsed);
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps

  const goFullscreen = () => {
    requestElementFullscreen(document.documentElement);
  };

  // Waitlist count per game+stakes key
  const waitlistCountByKey = useMemo(() => {
    const counts = {};
    waitlists.forEach(w => {
      const g = String(w.game_type || 'NLH').toUpperCase();
      const s = String(w.stakes || '').trim().replace(/\$/g, '');
      const key = s ? `${g}|${s}` : g;
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }, [waitlists]);

  const allTables = tables;
  const visibleTables = useMemo(() => {
    return allTables.slice(tablePage * TABLES_PER_PAGE, (tablePage + 1) * TABLES_PER_PAGE);
  }, [allTables, tablePage]);

  const activeTables = tables.filter(t => t.status === 'in_use');
  const totalSeated = activeTables.reduce((sum, t) => {
    const games = asArray(t.commander_games);
    const game = games.find(g => g.status !== 'closed') || games[0];
    const seated = Math.max(
      asArray(t.seats).filter(s => s.status === 'occupied').length,
      Number(t.seated_count || 0),
      Number(game?.current_players || 0)
    );
    return sum + seated;
  }, 0);
  const totalOpen = activeTables.reduce((sum, t) => {
    const max = t.max_seats || 9;
    const games = asArray(t.commander_games);
    const game = games.find(g => g.status !== 'closed') || games[0];
    const seated = Math.max(
      asArray(t.seats).filter(s => s.status === 'occupied').length,
      Number(t.seated_count || 0),
      Number(game?.current_players || 0)
    );
    return sum + Math.max(0, max - seated);
  }, 0);

  const lockedTable = lockedTableNum ? tables.find(t => (t.table_number || t.number) === lockedTableNum) : null;

  const wrapIfPreview = (content) => content;

  /* ─── LOCKED KIOSK VIEW ──────────────────────────── */

  /* ─── OBS BROWSER SOURCE OVERLAY MODE ──────────────── */

  if (isOverlay) {
    const targetTable = tables.find(
      t => Number(t.table_number || t.number) === Number(overlayConfig.tableNumber)
    ) || tables[0] || null;
    const tNum = targetTable?.table_number || targetTable?.number || overlayConfig.tableNumber || 1;
    const games = targetTable ? asArray(targetTable.commander_games) : [];
    const activeGame = games.find(g => g.status !== 'closed') || games[0] || null;
    const gType = (activeGame?.game_type || targetTable?.game_type || 'NLH').toUpperCase();
    const gStakes = String(activeGame?.stakes || targetTable?.stakes || '').trim();
    const seatedPlayers = asArray(targetTable?.seats).filter(s => s && s.status === 'occupied');
    const maxSeats = targetTable?.max_seats || 9;
    const dealerName = dealerMap[tNum] || activeGame?.dealer_name || '';
    const overlayRuleLabels = getTableHouseRuleLabels(houseRulesByTable, tNum);
    const rawThemeParam = Array.isArray(router.query.theme) ? router.query.theme[0] : router.query.theme;
    const overlayTheme = resolveOverlayTheme(rawThemeParam || publicOverlayStream?.overlay_config?.overlayTheme);
    const effectiveRfidEnabled = overlayConfig.rfidEnabled || Boolean(publicOverlayStream?.overlay_config?.rfidEnabled);
    const effectiveDelayMinutes = router.query.delay !== undefined
      ? overlayConfig.delayMinutes
      : Number(publicOverlayStream?.delay_minutes || 0);
    const overlayGlobalCss = `
      html, body, #__next {
        background: transparent !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        width: 100vw;
        height: 100vh;
      }
      body.cmd-sd::before { display: none !important; }
    `;

    return (
      <>
        <SEOHead
          title={`OBS Overlay - Table ${tNum}`}
          description="Club Commander Feature Table Broadcast Overlay."
          noindex={true}
        />
        <InlineStyle css={overlayGlobalCss} />
        <main
          data-overlay-theme={overlayTheme.id}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'transparent',
            color: overlayTheme.textPrimary,
            fontFamily: "Inter, 'Segoe UI', sans-serif",
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '20px 28px',
          }}
        >
          {/* Top Broadcast Bug: Club Logo + Blinds/Stakes + RFID Security Lock */}
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {overlayConfig.showLogo && (
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  padding: '8px 16px', borderRadius: 12,
                  background: overlayTheme.panelBg, border: `1.5px solid ${overlayTheme.borderColor}`,
                  backdropFilter: 'blur(8px)',
                }}>
                  {clubLogoUrl && (
                    <img src={clubLogoUrl} alt={venueName || 'Club Logo'} style={{ height: 28, width: 'auto', objectFit: 'contain', borderRadius: 4 }} />
                  )}
                  <span style={{ fontSize: 15, fontWeight: 900, letterSpacing: '0.08em', textTransform: 'uppercase', color: overlayTheme.textPrimary }}>
                    {venueName || 'Club Commander'}
                  </span>
                </div>
              )}

              {overlayConfig.showBlinds && (
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 10,
                  padding: '8px 16px', borderRadius: 12,
                  background: overlayTheme.secondaryBg, border: `1.5px solid ${overlayTheme.borderColor}`,
                  backdropFilter: 'blur(8px)',
                }}>
                  <span style={{ fontSize: 14, fontWeight: 800, color: overlayTheme.textPrimary }}>Table {tNum}</span>
                  <span style={{ fontSize: 14, fontWeight: 900, color: '#FFFFFF' }}>
                    {gType}{gStakes ? ` ${gStakes}` : ''}
                  </span>
                  {dealerName && (
                    <span style={{ fontSize: 12, fontWeight: 600, color: overlayTheme.textSecondary }}>Dealer: {dealerName}</span>
                  )}
                  {overlayRuleLabels.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {overlayRuleLabels.map((ruleLabel) => (
                        <span
                          key={ruleLabel}
                          style={{
                            padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 800,
                            background: overlayTheme.accentPillBg, border: `1px solid ${overlayTheme.accentPillBorder}`,
                            color: overlayTheme.textPrimary,
                          }}
                        >
                          {ruleLabel}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {overlayConfig.showPot && (
                <div style={{
                  padding: '8px 16px', borderRadius: 12,
                  background: overlayTheme.panelBg, border: `1.5px solid ${overlayTheme.borderColor}`,
                  fontSize: 14, fontWeight: 800, color: overlayTheme.textPrimary,
                }}>
                  {seatedPlayers.length}/{maxSeats} Seated
                </div>
              )}
              {effectiveRfidEnabled && (
                <div style={{
                  padding: '8px 14px', borderRadius: 12,
                  background: overlayTheme.accentPillBg, border: `1.5px solid ${overlayTheme.accentPillBorder}`,
                  fontSize: 12, fontWeight: 800, color: overlayTheme.textPrimary, textTransform: 'uppercase', letterSpacing: '0.06em',
                }}>
                  RFID Delay {effectiveDelayMinutes}m
                </div>
              )}
            </div>
          </div>

          {/* Bottom Broadcast Strip: Seated Players + Optional Staff Ticker */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {overlayConfig.showNames && seatedPlayers.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
                {seatedPlayers.map((seat) => (
                  <div
                    key={seat.seat_number}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10,
                      padding: '8px 14px', borderRadius: 10,
                      background: overlayTheme.panelBg, border: `1.5px solid ${overlayTheme.seatBorderColor}`,
                      backdropFilter: 'blur(8px)', minWidth: 140,
                    }}
                  >
                    <span style={{
                      width: 24, height: 24, borderRadius: '50%',
                      background: overlayTheme.seatBadgeBg, color: overlayTheme.seatBadgeText,
                      fontSize: 12, fontWeight: 800,
                      display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    }}>
                      {seat.seat_number}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 800, color: overlayTheme.textPrimary, whiteSpace: 'nowrap' }}>
                        {seat.player_name || `Seat ${seat.seat_number}`}
                      </div>
                      {overlayConfig.showChips && seat.membership_tier && (
                        <div style={{ fontSize: 11, fontWeight: 700, color: overlayTheme.textSecondary }}>
                          {seat.membership_tier}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {overlayConfig.showTicker && hasStaffSession && (
              <div style={{ borderRadius: 10, overflow: 'hidden' }}>
                <DealerTicker
                  accentColor="#F2F7FF"
                  bgColor={overlayTheme.panelBg}
                  fontSize={16}
                  borderColor={overlayTheme.borderColor}
                  speed={48}
                  showBorder={true}
                />
              </div>
            )}
          </div>
        </main>
      </>
    );
  }

  if (lockedTableNum) {
    const table = lockedTable;
    const maxSeats = table?.max_seats || 9;
    const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
    const games = table ? asArray(table.commander_games) : [];
    const game = games.find(g => g.status !== 'closed') || games[0] || null;
    const gameType = (game?.game_type || table?.game_type || 'NLH').toUpperCase();
    const stakes = game?.stakes || table?.stakes || '';
    const dealerName = dealerMap[lockedTableNum] || game?.dealer_name || 'No Dealer';
    const seatData = asArray(table?.seats);
    const isActive = table?.status === 'in_use';
    const isTournament = gameType.includes('TOURN') || game?.tournament_id;

    const seatArr = Array.from({ length: maxSeats }, (_, i) => {
      const seatNum = i + 1;
      const seat = seatData.find(s => s.seat_number === seatNum);
      return { number: seatNum, player: seat || null };
    });

    const gamePlayers = game?.current_players || 0;
    const actuallySeated = seatArr.filter(s => s.player).length;
    if (gamePlayers > actuallySeated) {
      let toFill = gamePlayers - actuallySeated;
      let pNum = 1;
      for (let i = 0; i < seatArr.length && toFill > 0; i++) {
        if (!seatArr[i].player) {
          seatArr[i].player = { player_name: `Player ${pNum}`, seat_number: seatArr[i].number };
          pNum++;
          toFill--;
        }
      }
    }
    const occupiedCount = seatArr.filter(s => s.player).length;
    const lockedRuleLabels = getTableHouseRuleLabels(houseRulesByTable, lockedTableNum);

    return wrapIfPreview(
      <>
        <SEOHead
          title={`Commander - Table ${lockedTableNum} Display`}
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />
        <TvDisplayShell
          screenName={`Table ${lockedTableNum}`}
          venueId={venueId}
          venueName={venueName || ''}
          deviceId={deviceId}
          deviceConfig={deviceConfig}
          queryOrientation={router.query.orientation}
          staleLabel={tr(staleLabel) || (offlineSnapshotAt ? formatSnapshotAgeLabel(offlineSnapshotAt) : '')}
          isPreview={isPreview}
        >
        <main style={{
          position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
          background: 'radial-gradient(ellipse at 50% 45%, #081321 0%, #081321 25%, #081321 50%, #050808 75%, #020303 100%)',
          color: '#F2F7FF', fontFamily: 'Inter, sans-serif', overflow: 'hidden', zIndex: 50,
        }}>

          {/* Minimal Top Bar */}
          <div style={{
            position: 'absolute', top: 12, right: 16, zIndex: 60,
            display: 'flex', alignItems: 'center', gap: 12,
          }}>
            <div style={{
              padding: '6px 14px', borderRadius: 20, background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.12)', fontSize: 14, fontWeight: 700, color: 'rgba(255,255,255,0.6)',
              display: 'flex', alignItems: 'center', gap: 6,
            }}>
              <Users size={16} aria-hidden="true" /> {occupiedCount}/{maxSeats}
            </div>
            <div style={{ fontSize: 18, fontWeight: 700, color: 'rgba(255,255,255,0.5)', fontFamily: 'monospace' }}>
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
            </div>
            <SatinButton variant="danger"
              onClick={() => { setShowPinModal(true); setPinValue(''); setPinError(''); }}
              style={{ width: 40, height: 40, padding: 0, borderRadius: 10, border: '1px solid rgba(239,68,68,0.35)', color: '#EF4444', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              aria-label="Unlock Display"
            >
              <Unlock size={18} aria-hidden="true" />
            </SatinButton>
          </div>

          {/* Toast Notification */}
          {toast && (
            <div style={{
              position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 80,
              padding: '12px 24px', borderRadius: 14,
              background: toast.type === 'success' ? 'rgba(16, 84, 174,0.95)' : 'rgba(239,68,68,0.95)',
              color: '#fff', fontSize: 15, fontWeight: 700, boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
            }}>
              {toast.text}
            </div>
          )}

          {/* Move Mode Banner */}
          {movingPlayer && (
            <div style={{
              position: 'absolute', top: 60, left: '50%', transform: 'translateX(-50%)', zIndex: 80,
              padding: '10px 20px', borderRadius: 14, display: 'flex', alignItems: 'center', gap: 12,
              background: 'rgba(16, 84, 174,0.95)', color: '#fff', fontSize: 14, fontWeight: 700,
              boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
            }}>
              <Armchair size={16} aria-hidden="true" /> Moving {movingPlayer.player_name} - Tap An Empty Seat
              <SatinButton variant="ghost"
                onClick={() => { setMovingPlayer(null); setToast({ type: 'success', text: 'Move Cancelled' }); }}
                style={{ padding: '4px 12px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.3)', color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
              >
                Cancel
              </SatinButton>
            </div>
          )}

          {/* Table Visual */}
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '8px 24px', overflow: 'hidden' }}>
            {!table ? (
              <div style={{ textAlign: 'center' }}>
                <div style={{ marginBottom: 16, opacity: 0.4, display: 'flex', justifyContent: 'center' }}><Lock size={48} color="#F2F7FF" aria-hidden="true" /></div>
                <p style={{ fontSize: 20, color: '#9FB3C8', fontWeight: 600 }}>Table {lockedTableNum} - Loading...</p>
              </div>
            ) : (
              <div style={{ width: '100%', maxWidth: 1100, position: 'relative' }}>
                <div style={clubArenaRoomStyle({ position: 'relative', width: '100%', paddingBottom: '56%', overflow: 'hidden', borderRadius: 16 })}>
                  <div className={SEAT_BOX_CLASS} style={{ ...SEAT_BOX_STYLE, position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: '1 / 1', marginTop: '-22%' }}>
                    <ClubArenaTableFelt />

                    <div className="ca-seat-center" style={{ position: 'absolute', top: '48%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 5, textAlign: 'center' }}>
                      <div style={{
                        fontSize: sp(28, 13), fontWeight: 900, color: 'rgba(16, 84, 174,0.85)',
                        textTransform: 'uppercase', letterSpacing: 3, marginBottom: 8,
                        textShadow: '0 2px 12px rgba(16, 84, 174,0.3)',
                      }}>
                        {venueName || 'Poker Room'}
                      </div>
                      <div style={{
                        fontSize: sp(18, 10), fontWeight: 700, color: 'rgba(255,255,255,0.5)',
                        letterSpacing: 2, textTransform: 'uppercase', marginBottom: 4,
                      }}>
                        Table {lockedTableNum}
                      </div>
                      <div style={{ fontSize: sp(36, 15), fontWeight: 900, color: 'rgba(255,255,255,0.85)', textTransform: 'uppercase', letterSpacing: 1 }}>
                        {isTournament ? (game?.tournament_name || 'TOURNAMENT') : gameType}
                      </div>
                      <div style={{ fontSize: sp(22, 11), color: 'rgba(255,255,255,0.6)', marginTop: 4, fontWeight: 700 }}>
                        {isTournament ? (game?.buy_in ? `$${game.buy_in} Buy-In` : '') : stakes}
                      </div>
                      {lockedRuleLabels.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6, marginTop: 8 }}>
                          {lockedRuleLabels.map((ruleLabel) => (
                            <span
                              key={ruleLabel}
                              style={{
                                padding: '3px 10px', borderRadius: 999,
                                fontSize: sp(12, 9), fontWeight: 800,
                                background: 'rgba(16, 84, 174, 0.18)',
                                border: '1px solid rgba(16, 84, 174, 0.55)',
                                color: '#F2F7FF',
                              }}
                            >
                              {ruleLabel}
                            </span>
                          ))}
                        </div>
                      )}
                      {!isActive && (
                        <div style={{ fontSize: sp(14, 9), color: '#F2F7FF', fontWeight: 700, marginTop: 8, textTransform: 'uppercase', letterSpacing: 1 }}>
                          Table Open
                        </div>
                      )}
                    </div>

                    {/* Dealer Badge */}
                    <div
                      className={seatClass(50, 'ca-seat--dealer')}
                      onClick={() => openScanner('dealer')}
                      style={{
                        position: 'absolute', top: dealerPos.top, left: dealerPos.left,
                        transform: 'translate(-50%, -50%)', zIndex: 3, cursor: 'pointer',
                        display: 'flex', flexDirection: 'row', alignItems: 'center', gap: sp(10, 3),
                        background: 'rgba(16, 84, 174,0.15)', borderRadius: sp(14, 6), padding: `${sp(6, 2)} ${sp(12, 4)} ${sp(6, 2)} ${sp(6, 2)}`,
                        border: '2px solid rgba(16, 84, 174,0.6)', backdropFilter: 'blur(8px)', minWidth: sp(90, 30),
                        boxShadow: '0 2px 16px rgba(0,0,0,0.4), 0 0 12px rgba(16, 84, 174,0.15)',
                      }}
                    >
                      <div className="ca-seat__avatar" style={clubArenaDealerPuckStyle(sp(56, 22))}>D</div>
                      <div className="ca-seat__text" style={{ overflow: 'hidden' }}>
                        <div className="ca-seat__name" style={{ fontSize: sp(15, 9), fontWeight: 600, lineHeight: 1.2, color: '#F2F7FF', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: sp(140, 40) }}>
                          {dealerName}
                        </div>
                        <div className="ca-seat__meta" style={{ fontSize: sp(10, 8), color: 'rgba(16, 84, 174,0.8)' }}>Tap To Scan</div>
                      </div>
                    </div>

                    {/* Seat Badges */}
                    {seatArr.slice(0, seatPositions.length).map((seat, idx) => {
                      const pos = seatPositions[idx];
                      const isOccupied = !!seat.player;
                      const firstName = seat.player?.player_name?.split(' ')[0] || '';
                      const fullName = seat.player?.player_name || '';
                      const leftPct = parseFloat(pos.left);
                      const isLeftSide = leftPct < 25;
                      const isRightSide = leftPct > 75;
                      const badgeTransform = isLeftSide ? `translate(calc(-1 * ${sp(17)}), -50%)` : isRightSide ? `translate(calc(-100% + ${sp(17)}), -50%)` : 'translate(-50%, -50%)';
                      const badgeDirection = isRightSide ? 'row-reverse' : 'row';

                      let timerText = null;
                      let timerColor = null;
                      const isPausedOrBreak = seat.player?.session_status === 'paused' || seat.player?.session_status === 'meal_break';
                      if (isOccupied && seat.player?.time_remaining != null) {
                        const rem = isPausedOrBreak ? Math.max(0, seat.player.time_remaining) : adjustTime(seat.player.time_remaining);
                        timerText = rem <= 0 ? 'EXPIRED' : (isPausedOrBreak ? `Paused ${formatTime(rem)}` : formatTime(rem));
                        timerColor = isPausedOrBreak ? '#9FB3C8' : getTimerColor(rem);
                      }
                      const isExpired = seat.player?.is_expired;
                      const borderColor = isOccupied
                        ? (isExpired ? '#EF4444' : 'rgba(16, 84, 174,0.5)')
                        : 'rgba(68,94,119,0.5)';

                      return (
                        <div
                          key={seat.number}
                          className={seatClass(leftPct)}
                          onClick={() => {
                            if (movingPlayer && !isOccupied) { completeMove(seat.number); return; }
                            if (movingPlayer && isOccupied) { setToast({ type: 'error', text: 'Seat Occupied - Pick An Empty Seat' }); return; }
                            if (isOccupied) setShowPlayerMenu(seat);
                            else openScanner('seat', seat.number);
                          }}
                          style={{
                            position: 'absolute', top: pos.top, left: pos.left,
                            transform: badgeTransform, zIndex: 2, cursor: 'pointer',
                            display: 'flex', flexDirection: badgeDirection, alignItems: 'center', gap: sp(10, 3),
                            background: isExpired ? 'rgba(239,68,68,0.15)' : 'rgba(10,24,41,0.92)',
                            borderRadius: sp(14, 6), padding: `${sp(6, 2)} ${sp(12, 4)} ${sp(6, 2)} ${sp(6, 2)}`,
                            border: `2px solid ${borderColor}`, backdropFilter: 'blur(8px)', minWidth: sp(90, 30),
                          }}
                        >
                          <div className="ca-seat__avatar" style={{
                            width: sp(60, 20), height: sp(60, 20), borderRadius: '50%', flexShrink: 0,
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            background: isOccupied ? 'var(--sd-cobalt, #1054AE)' : 'rgba(255,255,255,0.06)',
                            border: `2px solid ${borderColor}`,
                            position: 'relative',
                          }}>
                            {isOccupied ? (
                              <span style={{ fontSize: sp(26, 9), fontWeight: 800, color: '#fff' }}>{firstName.charAt(0).toUpperCase()}</span>
                            ) : (
                              <span style={{ fontSize: sp(20, 8), fontWeight: 600, color: '#7F97B0' }}>{seat.number}</span>
                            )}
                            {isOccupied && (seat.player?.missed_blinds || 0) > 0 && (
                              <div style={{
                                position: 'absolute', top: -4, right: -4,
                                width: sp(22, 10), height: sp(22, 10), borderRadius: '50%',
                                background: (seat.player.missed_blinds >= 2) ? '#DC2626' : '#1054AE',
                                border: '2px solid #040D18',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                fontSize: sp(10, 6), fontWeight: 900, color: seat.player.missed_blinds >= 2 ? '#fff' : '#040D18',
                                zIndex: 3,
                              }}>
                                {seat.player.missed_blinds}
                              </div>
                            )}
                          </div>
                          <div className="ca-seat__text" style={{ overflow: 'hidden', textAlign: isRightSide ? 'right' : 'left' }}>
                            <div className="ca-seat__name" style={{ fontSize: sp(15, 9), fontWeight: 600, lineHeight: 1.2, color: isOccupied ? '#F2F7FF' : (movingPlayer ? '#F2F7FF' : '#7F97B0'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: sp(140, 40) }}>
                              {isOccupied ? fullName : (movingPlayer ? 'Move Here' : 'Open')}
                            </div>
                            {isOccupied && seat.player?.session_status && seat.player.session_status !== 'active' && (
                              <div className="ca-seat__meta" style={{ fontSize: sp(10, 8), fontWeight: 700, color: seat.player.session_status === 'meal_break' ? '#F2F7FF' : '#F2F7FF', lineHeight: 1.2 }}>
                                {seat.player.session_status === 'paused' ? 'Paused' : 'Meal Break'}
                              </div>
                            )}
                            {!isOccupied && (
                              <div className="ca-seat__meta" style={{ fontSize: sp(10, 8), color: movingPlayer ? 'rgba(16, 84, 174,0.8)' : 'rgba(255,255,255,0.35)' }}>
                                {movingPlayer ? 'Tap To Confirm' : 'Tap To Seat'}
                              </div>
                            )}
                            {timerText && (
                              <div className="ca-seat__meta" style={{ fontSize: sp(14, 8), fontWeight: 700, color: timerColor, fontFamily: 'monospace', lineHeight: 1.3 }}>
                                {timerText}
                              </div>
                            )}
                            {isOccupied && seat.player?.membership_tier && (
                              <div className="ca-seat__meta" style={{ fontSize: sp(11, 8), color: '#F2F7FF', fontWeight: 600 }}>
                                {seat.player.membership_tier}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          <DealerTicker accentColor="#F2F7FF" bgColor="#000" fontSize={22} borderColor="rgba(255,255,255,0.1)" speed={50} showBorder={true} />

          <div style={{ borderTop: '1px solid rgba(255,255,255,0.1)', padding: '6px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
            <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.35)', margin: 0 }}>Locked To Table {lockedTableNum} - Manager PIN Required To Unlock</p>
            <p style={{ color: 'rgba(255,255,255,0.25)', fontSize: 12, letterSpacing: 1, margin: 0 }}>Powered By Smarter.Poker</p>
          </div>

          {/* Player Action Menu */}
          {showPlayerMenu && (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setShowPlayerMenu(null)}>
              <div className="cmd-device-sheet cmd-device-form-sheet" onClick={e => e.stopPropagation()} style={{ borderRadius: 20, padding: '24px', width: '90%', maxWidth: 340, border: '2px solid #2A4560' }}>
                <div style={{ textAlign: 'center', marginBottom: 20 }}>
                  <div style={{ width: 64, height: 64, borderRadius: '50%', margin: '0 auto 10px', background: 'var(--sd-cobalt, #1054AE)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, fontWeight: 900, color: '#fff' }}>
                    {(showPlayerMenu.player?.player_name || 'P').charAt(0).toUpperCase()}
                  </div>
                  <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#fff' }}>
                    {showPlayerMenu.player?.player_name || 'Player'}
                  </h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: '#9FB3C8' }}>
                    Seat {showPlayerMenu.number} · Table {lockedTableNum}
                  </p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {[
                    { label: 'Move Player', color: '#F2F7FF', action: () => startMovePlayer(showPlayerMenu) },
                    { label: 'Remove Player', color: '#EF4444', action: () => removePlayer(showPlayerMenu) },
                    ...(showPlayerMenu.player?.session_status === 'paused' || showPlayerMenu.player?.session_status === 'meal_break'
                      ? [{ label: 'Resume Timer', color: '#F2F7FF', action: async () => { const json = await callSessionAction(showPlayerMenu, 'resume'); if (json.success) { setToast({ type: 'success', text: `${apiData(json).player_name || 'Player'} Resumed` }); } else { setToast({ type: 'error', text: extractError(json, 'Resume Failed') }); } setShowPlayerMenu(null); fetchData(); } }]
                      : [{ label: 'Pause Timer', color: '#F2F7FF', action: () => pausePlayer(showPlayerMenu) }]),
                    { label: 'Missed Blinds', color: '#EF4444', action: () => markMissedBlinds(showPlayerMenu) },
                    { label: '30-Min Meal Break', color: '#F2F7FF', action: () => addMealBreak(showPlayerMenu) },
                  ].map((btn, i) => (
                    <SatinButton variant="secondary"
                      key={i}
                      onClick={btn.action}
                      disabled={playerActionLoading}
                      style={{ padding: '14px', borderRadius: 12, border: 'none', cursor: 'pointer', color: btn.color, fontSize: 15, fontWeight: 700, textAlign: 'left', display: 'flex', alignItems: 'center', gap: 10 }}
                    >
                      {btn.label}
                    </SatinButton>
                  ))}
                </div>

                <SatinButton variant="secondary"
                  onClick={() => setShowPlayerMenu(null)}
                  style={{ width: '100%', marginTop: 12, padding: '12px', borderRadius: 12, border: 'none', color: '#BDD0E2', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancel
                </SatinButton>
              </div>
            </div>
          )}

          {/* Camera Scanner Modal */}
          {showScanner && (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.92)', zIndex: 95, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
              <div style={{ textAlign: 'center', marginBottom: 16 }}>
                <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center', color: '#F2F7FF' }}>
                  {showScanner.type === 'dealer' ? <ScanLine size={36} aria-hidden="true" /> : <Camera size={36} aria-hidden="true" />}
                </div>
                <h3 style={{ fontSize: 20, fontWeight: 800, color: '#fff', margin: 0 }}>
                  {showScanner.type === 'dealer' ? 'Scan Dealer QR Code' : `Scan Player For Seat ${showScanner.seatNumber}`}
                </h3>
                <p style={{ fontSize: 13, color: '#9FB3C8', margin: '6px 0 0' }}>
                  {scannerUnsupported ? 'Enter QR Code Or Member ID Manually Below' : 'Hold QR Code In Front Of Camera'}
                </p>
              </div>

              {scannerUnsupported ? (
                <div style={{ width: '90%', maxWidth: 400, padding: 16, borderRadius: 14, background: 'rgba(16, 84, 174, 0.12)', border: '1px solid rgba(16, 84, 174, 0.45)', color: '#F2F7FF', display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, fontWeight: 600 }}>
                  <AlertTriangle size={20} color="#F2F7FF" style={{ flexShrink: 0 }} />
                  <span>Auto Camera QR Scan Is Unavailable On This Browser. Enter The Code Manually Below.</span>
                </div>
              ) : (
                <div style={{ width: '90%', maxWidth: 400, aspectRatio: '4/3', borderRadius: 16, overflow: 'hidden', border: '3px solid #1054AE', position: 'relative' }}>
                  <video ref={scannerVideoRef} style={{ width: '100%', height: '100%', objectFit: 'cover' }} playsInline muted />
                  <div style={{ position: 'absolute', inset: 0, border: '3px solid rgba(16, 84, 174,0.5)', borderRadius: 14, pointerEvents: 'none' }} />
                </div>
              )}

              <form
                onSubmit={(e) => { e.preventDefault(); const val = e.target.elements.qr.value.trim(); if (val) handleScan(val, showScanner.type, showScanner.seatNumber); }}
                style={{ display: 'flex', gap: 8, marginTop: 16, width: '90%', maxWidth: 400 }}
              >
                <input
                  name="qr"
                  type="text"
                  placeholder="Enter QR Code Manually..."
                  style={{ flex: 1, minWidth: 0, padding: '12px 16px', borderRadius: 12, border: '2px solid #2A4560', background: '#040D18', color: '#F2F7FF', fontSize: 14, outline: 'none' }}
                  autoComplete="off"
                />
                <SatinButton variant="primary"
                  type="submit"
                  style={{ padding: '12px 20px', borderRadius: 12, border: 'none', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                >
                  Submit
                </SatinButton>
              </form>
              <SatinButton variant="danger"
                onClick={closeScanner}
                style={{ marginTop: 12, padding: '14px 48px', borderRadius: 12, border: 'none', color: '#fff', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}
              >
                Cancel
              </SatinButton>
            </div>
          )}

          {/* PIN Modal */}
          {showPinModal && (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setShowPinModal(false)}>
              <div onClick={(e) => e.stopPropagation()} style={{ background: '#0A1829', borderRadius: 20, padding: '32px 28px', width: '90%', maxWidth: 360, border: '2px solid #2A4560' }}>
                <div style={{ textAlign: 'center', marginBottom: 20 }}>
                  <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center' }}><Lock size={40} color="#F2F7FF" aria-hidden="true" /></div>
                  <h3 style={{ fontSize: 18, fontWeight: 700, color: '#F2F7FF', margin: 0 }}>Manager Unlock</h3>
                  <p style={{ fontSize: 13, color: '#9FB3C8', marginTop: 6 }}>Enter 4-Digit Owner, Manager, Or Admin PIN</p>
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, marginBottom: 16 }} aria-label={`${pinValue.length} Of 4 Digits Entered`}>
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      style={{
                        width: 44,
                        height: 52,
                        borderRadius: 12,
                        background: pinValue.length > idx ? '#0C55C0' : '#040D18',
                        border: `2px solid ${pinValue.length > idx ? '#1054AE' : '#445E77'}`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {pinValue.length > idx && <div style={{ width: 12, height: 12, borderRadius: '50%', background: '#F2F7FF' }} />}
                    </div>
                  ))}
                </div>
                {pinError && (
                  <div style={{ padding: '8px 12px', borderRadius: 8, marginBottom: 12, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#EF4444', fontSize: 13, fontWeight: 600, textAlign: 'center' }}>
                    {pinError}
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 12 }}>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, 'del'].map((key, i) => {
                    if (key === null) return <div key={i} />;
                    const isDelete = key === 'del';
                    return (
                      <SatinButton variant="secondary"
                        key={i}
                        onClick={() => {
                          if (isDelete) setPinValue(v => v.slice(0, -1));
                          else if (pinValue.length < STAFF_PIN_ENTRY_MAX) setPinValue(v => v + key);
                        }}
                        aria-label={isDelete ? 'Backspace' : `Digit ${key}`}
                        style={{ padding: '14px', borderRadius: 12, fontSize: isDelete ? 14 : 22, fontWeight: 700, cursor: 'pointer', border: '1px solid #445E77', color: '#F2F7FF', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      >
                        {isDelete ? <Delete size={20} aria-hidden="true" /> : key}
                      </SatinButton>
                    );
                  })}
                </div>
                <SatinButton variant={pinValue.length === STAFF_PIN_ENTRY_MAX ? 'primary' : 'secondary'}
                  onClick={handleUnlockAttempt}
                  disabled={pinLoading || pinValue.length !== STAFF_PIN_ENTRY_MAX}
                  style={{ width: '100%', padding: '14px', borderRadius: 12, color: '#fff', border: 'none', fontSize: 16, fontWeight: 700, cursor: pinValue.length === STAFF_PIN_ENTRY_MAX ? 'pointer' : 'default', opacity: pinLoading ? 0.6 : 1 }}
                >
                  {pinLoading ? 'Verifying...' : 'Unlock Display'}
                </SatinButton>
              </div>
            </div>
          )}
        </main>
        </TvDisplayShell>
      </>
    );
  }

  /* Normal All-Tables View */

  return wrapIfPreview(
    <>
      <SEOHead
        title="Commander - Table Status Display"
        description="Club Commander Poker Room Management Tool."
        noindex={true}
      />
      <TvDisplayShell
        screenName="Table Status"
        venueId={venueId}
        venueName={venueName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        staleLabel={tr(staleLabel) || (offlineSnapshotAt ? formatSnapshotAgeLabel(offlineSnapshotAt) : '')}
        isPreview={isPreview}
      >
      <main
        onClick={goFullscreen}
        className="h-screen bg-black text-white font-sans select-none overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="cmd-device-band cmd-table-status bg-[#0C55C0] px-8 py-4 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-6">
            {isPreview && <DisplayPreviewBackButton />}
            <h1 className="text-3xl font-bold tracking-wide">{tr('TABLE STATUS')}</h1>
            {bilingual.badgeLabel && (
              <span data-tv-bilingual-badge={bilingual.mode} className="text-lg font-extrabold px-2.5 py-0.5 rounded-full bg-[#040D18]/60 border border-[#445E77] text-[#F2F7FF]">
                {bilingual.badgeLabel}
              </span>
            )}
            <div className="flex gap-4">
              <span className="text-lg text-[#F2F7FF]">
                <strong>{loading ? '--' : allTables.length}</strong> {tr('Tables')}
              </span>
              <span className="text-lg text-[#F2F7FF]">
                <strong>{loading ? '--' : totalSeated}</strong> {tr('Playing')}
              </span>
              <span className="text-lg text-[#F2F7FF]">
                <strong className={!loading && totalOpen > 0 ? 'text-[#F2F7FF]' : ''}>{loading ? '--' : totalOpen}</strong> {tr('Open')}
              </span>
              {waitlists.length > 0 && (
                <span className="text-lg text-[#F2F7FF]">
                  <strong className="text-[#F2F7FF]">{waitlists.length}</strong> {tr('Waiting')}
                </span>
              )}
              {totalTablePages > 1 && (
                <span className="text-lg font-bold bg-white/15 px-3 py-1 rounded-full">
                  {tr(`Page ${tablePage + 1}/${totalTablePages}`)}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-4">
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
            <p className="text-lg text-[#DCE8F5]">{tr('Tap A Table To Lock Display')}</p>
            <p className="text-3xl font-mono font-bold tabular-nums">
              {formatClientTime(now, { hour: 'numeric', minute: '2-digit' })}
            </p>
          </div>
        </div>

        {/* Table Grid */}
        <div className="flex-1 p-6 overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="w-12 h-12 text-[#F2F7FF] animate-spin" />
            </div>
          ) : visibleTables.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <p className="text-4xl font-bold text-[#9FB3C8]">{tr('No Active Tables')}</p>
            </div>
          ) : (
            <div className={`grid gap-4 h-full ${
              visibleTables.length <= 6 ? 'grid-cols-3 grid-rows-2'
                : visibleTables.length <= 9 ? 'grid-cols-3 grid-rows-3'
                  : visibleTables.length <= 12 ? 'grid-cols-4 grid-rows-3'
                    : visibleTables.length <= 16 ? 'grid-cols-4 grid-rows-4'
                      : 'grid-cols-5 grid-rows-4'
            }`}>
              {visibleTables.map(table => {
                const tNum = table.table_number || table.number;
                const maxSeats = table.max_seats || 9;
                const seats = asArray(table.seats);
                const games = asArray(table.commander_games);
                const game = games.find(g => g.status !== 'closed') || games[0];
                const seated = Math.max(
                  seats.filter(s => s.status === 'occupied').length,
                  Number(table.seated_count || 0),
                  Number(game?.current_players || 0)
                );
                const open = Math.max(0, maxSeats - seated);
                const isFull = open === 0 && seated > 0;
                const isActive = table.status === 'in_use';
                const seatPositions = computeSeatPositions(maxSeats).seatPositions;
                const dealer = dealerMap[tNum];
                const gType = (game?.game_type || table.game_type || 'NLH').toUpperCase();
                const gStakes = String(game?.stakes || table.stakes || '').trim();
                const badgeStyle = getGameBadgeStyle(gType);
                const waitKey = gStakes ? `${gType}|${gStakes.replace(/\$/g, '')}` : gType;
                const waitingForGame = waitlistCountByKey[waitKey] || 0;
                const isPulsingOpen = Boolean(newlyOpenedTables[tNum] && isActive && open > 0);
                const vibeLabel = showVibes ? vibesMap[tNum] : null;
                const tableRuleLabels = getTableHouseRuleLabels(houseRulesByTable, tNum);

                return (
                  <div
                    key={table.id || tNum}
                    onClick={(e) => { e.stopPropagation(); lockToTable(tNum); }}
                    className={`relative rounded-2xl p-3 flex flex-col items-center justify-center border-2 cursor-pointer transition-all duration-200 hover:scale-[1.02] hover:brightness-110 ${
                      isPulsingOpen ? 'animate-pulse bg-[#1054AE]/20 border-[#1054AE]'
                        : !isActive ? 'bg-white/[0.03] border-white/10'
                          : isFull ? 'bg-[#0C55C0]/10 border-[#1054AE]/30'
                            : 'bg-[#1054AE]/10 border-[#1054AE]/30'
                    }`}
                  >
                    {/* Mini seat ring */}
                    <div className="relative w-20 h-16 mb-1">
                      <div className={`absolute inset-[15%] rounded-[50%] border ${!isActive ? 'border-white/10' : isFull ? 'border-[#1054AE]/25' : 'border-[#1054AE]/25'}`} />
                      {seatPositions.map((pos, i) => {
                        const seatData = seats.find(s => s.seat_number === i + 1);
                        const isOccupied = seatData?.status === 'occupied' || (isActive && i < seated);
                        return (
                          <div
                            key={i}
                            className={`absolute w-2.5 h-2.5 rounded-full ${isOccupied ? 'bg-[#0C55C0]' : 'bg-white/15'}`}
                            style={{ left: `${parseFloat(pos.left)}%`, top: `${parseFloat(pos.top)}%`, transform: 'translate(-50%, -50%)' }}
                          />
                        );
                      })}
                    </div>

                    {/* Table number */}
                    <p className="text-2xl font-bold text-white">T{tNum}</p>

                    {/* Color-coded Game + Stakes badge */}
                    <div
                      className="mt-0.5 px-2.5 py-0.5 rounded-full text-lg font-bold truncate max-w-full"
                      style={{ background: badgeStyle.bg, border: `1px solid ${badgeStyle.border}`, color: badgeStyle.text }}
                    >
                      {gType}{gStakes ? ` ${gStakes}` : ''}
                    </div>

                    {/* Dealer */}
                    {dealer && (
                      <p className="text-lg text-[#F2F7FF] font-semibold truncate max-w-full mt-0.5">
                        Dealer: {dealer}
                      </p>
                    )}

                    {/* Optional Table Vibe Badge */}
                    {vibeLabel && (
                      <span className="mt-1 inline-flex items-center gap-1 text-lg font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40">
                        <Sparkles className="w-3 h-3" /> {vibeLabel}
                      </span>
                    )}

                    {/* Active Per-Table House Rules Pills */}
                    {tableRuleLabels.length > 0 && (
                      <div className="mt-1 flex items-center justify-center gap-1 flex-wrap max-w-full" aria-label="Active Table House Rules">
                        {tableRuleLabels.map((ruleLabel) => (
                          <span
                            key={ruleLabel}
                            className="text-lg font-extrabold px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/45 truncate max-w-full"
                          >
                            {ruleLabel}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Seat count + Waitlist */}
                    <div className="mt-1 flex items-center gap-1.5 flex-wrap justify-center">
                      <span className="text-lg font-medium text-[#DCE8F5]">{seated}/{maxSeats}</span>
                      {isActive && open > 0 && (
                        <span className="text-lg font-bold text-[#F2F7FF] bg-[#1054AE]/20 px-2 py-0.5 rounded-full">
                          {open} OPEN
                        </span>
                      )}
                      {isActive && isFull && (
                        <span className="text-lg font-bold text-[#F2F7FF] bg-[#0C55C0]/25 px-2 py-0.5 rounded-full">
                          FULL
                        </span>
                      )}
                      {isActive && waitingForGame > 0 && (
                        <span className="text-lg font-bold text-[#F2F7FF] bg-[#1054AE]/15 px-2 py-0.5 rounded-full">
                          {waitingForGame} WAIT
                        </span>
                      )}
                      {!isActive && (
                        <span className="text-lg font-bold text-[#9FB3C8] bg-white/5 px-2 py-0.5 rounded-full">
                          {table.status === 'reserved' ? 'RSVD' : table.status === 'maintenance' ? 'MAINT' : 'IDLE'}
                        </span>
                      )}
                    </div>

                    {/* Lock hint on hover */}
                    <div className="absolute inset-0 rounded-2xl flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity bg-black/40">
                      <span className="text-white text-lg font-bold bg-black/60 px-4 py-2 rounded-xl">{tr('Tap To Lock')}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Dealer Push/Break + Promo Ticker */}
        <DealerTicker
          accentColor="#1054AE"
          bgColor="#000"
          fontSize={22}
          borderColor="rgba(255,255,255,0.1)"
          speed={50}
          showBorder={true}
        />

        {/* Footer */}
        <div className="border-t border-white/10 px-8 py-2 flex items-center justify-between flex-shrink-0">
          <p className="text-lg text-[#BDD0E2]">{tr('See The Front Desk Or Join The Waitlist For An Open Seat')}</p>
          <p className="text-[#9FB3C8] text-lg tracking-wider">{tr('Powered By Smarter.Poker')}</p>
        </div>
      </main>
      </TvDisplayShell>
    </>
  );
}
