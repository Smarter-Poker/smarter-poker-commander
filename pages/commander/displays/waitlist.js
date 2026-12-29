import { isSmarterDesignWaitlistColors } from '../../../src/lib/commander/waitlistBoardPreset';
import { cashWaitlistProjection } from '../../../src/lib/commander/cashWaitlist';
import VenueBrandMark from '../../../src/components/commander/displays/VenueBrandMark';
import useVenueDisplayBrand from '../../../src/hooks/useVenueDisplayBrand';
/**
 * Waitlist Player View - TV Display
 * /commander/displays/waitlist
 * Full-screen read-only waitlist board with Live High Hand banner,
 * seat calls, estimated wait times, large-type mode, burn-in prevention,
 * a stationary mobile waitlist QR and a room announcement ticker.
 */
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const RoomBoardTickerStrip = dynamic(
  () => import('../../../src/components/commander/displays/RoomBoardTickerStrip'),
  { ssr: false }
);
const ActiveFreerollTicker = dynamic(
  () => import('../../../src/components/commander/freerolls/ActiveFreerollTicker'),
  { ssr: false }
);
const FloorPaController = dynamic(
  () => import('../../../src/components/commander/FloorPaController'),
  { ssr: false }
);
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import useCommanderSync from '../../../src/lib/commander/useCommanderSync';
import {
  Clock, ChevronsRight, Megaphone, Loader2, Users, ArrowLeft, ArrowRight, AlertTriangle, Maximize2, RefreshCw
} from 'lucide-react';
import styles from '../../../styles/WaitlistDisplay.module.css';
import WaitlistQr from '../../../src/components/commander/displays/WaitlistQr';
import usePublicWaitlistAccess from '../../../src/hooks/usePublicWaitlistAccess';
import useWakeLock from '../../../src/hooks/useWakeLock';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffData } from '../../../src/lib/commander/clientAuth';
import { commanderFetch, commanderFetchJSON } from '../../../src/lib/commander/commanderFetch';
import { titleCase } from '../../../src/lib/commander/formatters';
import { normalizeSdColors, DESK_COLOR_KEYS } from '../../../src/lib/commander/sdPalette';
import { apiData, asArray } from '../../../src/lib/commander/apiShape';
import FloorStatusStrip from '../../../src/components/commander/displays/FloorStatusStrip';
import WaitlistAnnouncementTicker from '../../../src/components/commander/displays/WaitlistAnnouncementTicker';
import TvDisplayShell from '../../../src/components/commander/displays/TvDisplayShell';
import { getSyncedServerNowMs } from '../../../src/lib/commander/tvClockSync';
import { useTvScreen } from '../../../src/lib/commander/tvScreen';
import {
  requestElementFullscreen,
  resolveWaitlistColumnCount,
  resolveWaitlistCrowdDensity,
} from '../../../src/lib/commander/tvViewportFit';
import {
  DEVICE_CREDENTIAL_HEADER,
  deviceCredentialHeaders,
  getDeviceCredential,
  getTvCredential,
} from '../../../src/lib/commander/deviceCredentialClient';
import { readDisplayHighHand } from '../../../src/lib/commander/displayHighHand';
import useClientNow from '../../../src/hooks/useClientNow';
import useDisplayHeartbeat, { buildScreenUrl } from '../../../src/hooks/useDisplayHeartbeat';
import { stripPaidTag } from '../../../src/lib/commander/handScore';
import { entrySource } from '../../../src/lib/commander/remoteHold';
import { displayPlayerName, displayRefreshMs } from '../../../src/lib/commander/displayPrivacy';
import { groupWaitMinutes } from '../../../src/lib/commander/waitEstimateClient';
import {
  saveTvBoardSnapshot,
  loadTvBoardSnapshot,
  clearTvBoardSnapshot,
  formatSnapshotAgeLabel,
} from '../../../src/lib/commander/tvOfflineSnapshot';
import {
  setCachedVenueMeta,
  clearTvSessionCache,
  getPrefetchedScreenData,
} from '../../../src/lib/commander/tvSessionCache';
import {
  resolveWaitlistThemeColors,
  resolveTvOrientation,
  normalizeWallSlice,
  partitionItemsForWallSlice,
  normalizeFallbackScreen,
} from '../../../src/lib/commander/displayPrefs';
import { useTvRealtime, broadcastTvSignal } from '../../../src/lib/commander/tvRealtime';
import { triggerTvAudioAlert } from '../../../src/lib/commander/tvAudio';
import { resolveSmartTvQr } from '../../../src/lib/commander/tvSmartQr';
import { useVenueBilingualMode } from '../../../src/lib/commander/tvBilingual';
import { isWithinOffPeakWindow } from '../../../src/lib/commander/freerollOperations';
import { boardGameColumns, roomGameKey, roomGameTitle } from '../../../src/lib/commander/roomGameNames';
import { withFeederRows } from '../../../src/lib/commander/feederDisplay';


const ROTATE_INTERVAL = 10000;
const waitDuration = new Intl.NumberFormat('en-US', { style: 'unit', unit: 'minute', unitDisplay: 'short' });
// Access loss clears the board for privacy and is always announced, even after a good load.
const ACCESS_LOST = 'Waitlist Access Unavailable';
function useSlideIndex(count) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (count < 2) return;
    const timer = setInterval(() => setIndex(previous => (previous + 1) % count), ROTATE_INTERVAL);
    return () => clearInterval(timer);
  }, [count]);
  return count ? index % count : 0;
}

export function resolveWaitlistFreerollBadge(gameHeading, freerolls, nowIso = new Date().toISOString()) {
  if (!gameHeading || !Array.isArray(freerolls) || freerolls.length === 0) return '';
  const headingNorm = String(gameHeading).trim().toLowerCase();
  const headingCompact = headingNorm.replace(/\$/g, '').replace(/\s+/g, ' ');
  let bestMult = 1;
  let bestUnit = 'Hours Active';

  for (const fr of freerolls) {
    if (!fr || typeof fr !== 'object') continue;
    const status = String(fr.status || 'qualifying').toLowerCase();
    if (status === 'completed' || status === 'cancelled') continue;

    const eligibleTypes = Array.isArray(fr.qualification_game_types) ? fr.qualification_game_types : [];
    if (eligibleTypes.length > 0) {
      const matchesType = eligibleTypes.some((gt) => headingNorm.includes(String(gt || '').trim().toLowerCase()));
      if (!matchesType) continue;
    }

    const qType = String(fr.qualification_type || 'cash_hours').toLowerCase();
    const unitText = qType === 'tournament_points' ? 'Points' : 'Hours Active';

    const stakeMults = fr.stake_multipliers || fr.settings?.stake_multipliers;
    if (stakeMults && typeof stakeMults === 'object' && !Array.isArray(stakeMults)) {
      for (const [k, v] of Object.entries(stakeMults)) {
        const mult = Number(v) || 0;
        if (mult <= 1) continue;
        const keyCompact = String(k || '').trim().toLowerCase().replace(/\$/g, '').replace(/\s+/g, ' ');
        if (keyCompact && headingCompact.includes(keyCompact) && mult > bestMult) {
          bestMult = mult;
          bestUnit = unitText;
        }
      }
    }

    const offPeakMult = Math.max(
      Number(fr.off_peak_multiplier) || 0,
      Number(fr.settings?.off_peak_multiplier) || 0,
      fr.off_peak_bonus?.enabled ? Number(fr.off_peak_bonus?.multiplier) || 0 : 0,
      fr.settings?.off_peak_bonus?.enabled ? Number(fr.settings?.off_peak_bonus?.multiplier) || 0 : 0
    );
    const offPeakSchedule = fr.settings?.off_peak_schedule || fr.off_peak_schedule || '';
    if (offPeakMult > bestMult && isWithinOffPeakWindow(nowIso, offPeakSchedule, fr.venue_time_zone)) {
      bestMult = offPeakMult;
      bestUnit = unitText;
    }
  }

  if (bestMult <= 1) return '';
  const formattedMult = Number.isInteger(bestMult) ? String(bestMult) : String(Number(bestMult.toFixed(2)));
  return `${formattedMult}x Freeroll ${bestUnit}`;
}

function queuePages(entries, columns, rows) {
  const result = [];
  for (let i = 0; i < entries.length; i += columns) {
    const games = entries.slice(i, i + columns);
    const longest = Math.max(1, ...games.map(([, players]) => players.length));
    for (let offset = 0; offset < longest; offset += rows) result.push({ games, offset });
  }
  return result;
}

const DEFAULT_CUSTOM = {
  headerColor: '#1054AE',
  accentColor: '#1054AE',
  bgColor: '#040D18',
  cardBgColor: '#0A1829',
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
  const [session, setSession] = useState(null);
  useEffect(() => {
    const refresh = () => setSession(getStaffData());
    const onStorage = event => { if (!event.key || event.key === 'commander_staff') refresh(); };
    refresh();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const venueId = router.query.venue_id || router.query.venue || session?.venue_id;
  if (!router.isReady || !session) return null;
  const room = venueId ? String(venueId) : '';
  const staffRoomName = String(session.venue_id) === room ? session.venue_name : '';
  return <VenueWaitlistDisplay key={JSON.stringify([room, session.venue_id ?? null])} venueId={room} staffRoomName={staffRoomName} />;
}

function VenueWaitlistDisplay({ venueId, staffRoomName }) {
  const router = useRouter();
  const isPreview = router.query.preview === '1';
  const isLargeScale = router.query.scale === 'large';
  const rawQueryDeviceId = typeof router.query.device_id === 'string' ? router.query.device_id.trim() : '';
  const activeTvCred = getTvCredential(rawQueryDeviceId || null);
  const hasMatchingTvCred = Boolean(
    activeTvCred?.token && (!activeTvCred.venue_id || !venueId || String(activeTvCred.venue_id) === String(venueId))
  );
  const pairedRead = Boolean(hasMatchingTvCred || (rawQueryDeviceId && getDeviceCredential(venueId, null)));
  const getPairedHeaders = useCallback(() => {
    const tvCred = getTvCredential(rawQueryDeviceId || null);
    if (tvCred?.token && (!tvCred.venue_id || !venueId || String(tvCred.venue_id) === String(venueId))) {
      return { [DEVICE_CREDENTIAL_HEADER]: tvCred.token };
    }
    return deviceCredentialHeaders(venueId, null);
  }, [rawQueryDeviceId, venueId]);

  const prefetchedInit = useMemo(
    () => (venueId && !isPreview ? getPrefetchedScreenData('waitlist', venueId) : null),
    [venueId, isPreview]
  );

  const [tables, setTables] = useState(() => {
    const ep = prefetchedInit?.endpoints;
    if (!ep) return [];
    const tabJson = ep[`/api/commander/tables?venue_id=${encodeURIComponent(venueId)}`];
    if (!tabJson?.success) return [];
    const d = apiData(tabJson);
    return asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tabJson.data);
  });
  const [waitlists, setWaitlists] = useState(() => {
    const ep = prefetchedInit?.endpoints;
    if (!ep) return [];
    const wlJson = ep[`/api/commander/waitlist?venue_id=${encodeURIComponent(venueId)}&include_call_tables=1&include_all_active=1`];
    if (!wlJson?.success) return [];
    const d = apiData(wlJson);
    return asArray(d.waitlist).length > 0
      ? asArray(d.waitlist)
      : (asArray(d.entries).length > 0 ? asArray(d.entries) : asArray(wlJson.data));
  });
  const [cashExcludedKeys, setCashExcludedKeys] = useState([]);
  const [showFloorPa, setShowFloorPa] = useState(false);
  // The room's game names and feeder lists: with the lists on a paired TV, one extra read on a staff screen.
  const [gameCatalog, setGameCatalog] = useState([]);
  const [feederLists, setFeederLists] = useState([]);
  const [highHand, setHighHand] = useState(() => {
    const ep = prefetchedInit?.endpoints;
    if (!ep) return null;
    const hhJson = ep[`/api/commander/high-hands?venue_id=${encodeURIComponent(venueId)}&limit=5`];
    const feed = hhJson ? readDisplayHighHand(hhJson) : null;
    return feed?.current ?? null;
  });
  const [badBeatJackpot, setBadBeatJackpot] = useState(null);
  const [announcements, setAnnouncements] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [activeFreerolls, setActiveFreerolls] = useState([]);
  const [loading, setLoading] = useState(Boolean(venueId && !prefetchedInit));
  const latestBoardRequest = useRef(0);
  const [fetchError, setFetchError] = useState(venueId ? '' : 'Open The Waitlist Display From Your Venue');
  const [publicProfile, setPublicProfile] = useState(null);
  const [lastSuccessAt, setLastSuccessAt] = useState(null);
  const latestSettingsRequest = useRef(0);
  const [currentPage, setCurrentPage] = useState(0);
  const pageAnchorRef = useRef(null);
  const pageSnapshotRef = useRef({ pages: [], page: 0 });
  const navigatePage = useCallback((direction) => {
    const snapshot = pageSnapshotRef.current;
    const count = Math.max(1, snapshot.pages.length);
    const next = (snapshot.page + direction + count) % count;
    const target = snapshot.pages[next];
    pageSnapshotRef.current = { ...snapshot, page: next };
    pageAnchorRef.current = target ? { key: target.games[0]?.[0], offset: target.offset } : null;
    setCurrentPage(next);
  }, []);
  const [custom, setCustom] = useState(DEFAULT_CUSTOM);
  const [pixelShift, setPixelShift] = useState({ x: 0, y: 0 });
  const [now] = useClientNow({ intervalMs: 30000 });
  useWakeLock();
  const { deviceId, deviceConfig } = useDisplayHeartbeat({ venueId, currentScreen: 'waitlist' });
  const { loaded: boardLoaded, staleLabel, markGood } = useTvScreen();
  const bilingual = useVenueBilingualMode(venueId, router.query.bilingual || router.query.lang);
  const tr = bilingual.tr;
  const orientation = resolveTvOrientation(router.query.orientation, deviceConfig);
  const isPortrait = orientation === 'portrait';
  const lastHighHandIdRef = useRef(undefined);
  const prevCalledIdsRef = useRef(null);
  const gameTitleRef = useRef((type, stakes) => roomGameTitle([], type, stakes));
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  // Subtle 2px OLED/LED burn-in prevention shift every 5 minutes.
  // Yields whenever TvViewportFitController's GPU orbit (data-tv-burn-in-orbit="1")
  // or prefers-reduced-motion is active so the board never double-shifts past safeInsetPx.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const shouldYield = () => {
      try {
        if (document.documentElement?.dataset?.tvBurnInOrbit === '1') return true;
        if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          return true;
        }
      } catch { /* ignore */ }
      return false;
    };
    if (shouldYield()) {
      setPixelShift({ x: 0, y: 0 });
    }
    const offsets = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ];
    let idx = 0;
    const t = setInterval(() => {
      if (shouldYield()) {
        setPixelShift((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
        return;
      }
      idx = (idx + 1) % offsets.length;
      setPixelShift(offsets[idx]);
    }, 5 * 60 * 1000);
    let observer = null;
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      observer = new MutationObserver(() => {
        if (shouldYield()) {
          setPixelShift((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
        }
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-tv-burn-in-orbit'],
      });
    }
    return () => {
      clearInterval(t);
      if (observer) observer.disconnect();
    };
  }, []);

  const publicBrand = useVenueDisplayBrand(pairedRead ? null : venueId);
  const [showNames, setShowNames] = useState(false);
  const showNamesRef = useRef(false);
  showNamesRef.current = showNames;
  const [refreshMs, setRefreshMs] = useState(30000);
  const [offlineSnapLabel, setOfflineSnapLabel] = useState('');
  const boardLoadedRef = useRef(false);
  boardLoadedRef.current = boardLoaded;

  const notifyWaitlistSeatCalls = useCallback((entries) => {
    const list = Array.isArray(entries) ? entries : [];
    const nextCalledIds = new Set(
      list.filter((w) => w && w.status === 'called' && w.id != null).map((w) => String(w.id))
    );
    if (prevCalledIdsRef.current !== null) {
      const newlyCalled = list.find(
        (w) => w && w.status === 'called' && w.id != null && !prevCalledIdsRef.current.has(String(w.id))
      );
      if (newlyCalled) {
        triggerTvAudioAlert(
          'waitlist_call',
          {
            playerName: displayPlayerName(newlyCalled.player_name, showNamesRef.current),
            gameLabel: gameTitleRef.current(newlyCalled.game_type, newlyCalled.stakes),
            tableNumber: newlyCalled.called_table_number,
          },
          deviceConfigRef.current,
          { timeZone: deviceConfigRef.current?.time_zone }
        );
      }
    }
    prevCalledIdsRef.current = nextCalledIds;
  }, []);

  // Fetch customization settings
  const fetchSettings = useCallback(async (signal) => {
    if (!venueId) return;
    const request = ++latestSettingsRequest.current;
    try {
      const opts = { ...(signal ? { signal } : {}), ...(pairedRead ? { headers: getPairedHeaders() } : {}) };
      const json = await commanderFetchJSON(pairedRead
        ? `/api/commander/displays/room-board?venue_id=${encodeURIComponent(venueId)}&section=waitlist-settings`
        : '/api/commander/settings', opts);
      if (signal?.aborted || request !== latestSettingsRequest.current) return;
      const settings = apiData(json);
      const profile = settings.venue_profile;
      const matches = json?.success && profile?.id != null && String(profile.id) === venueId;
      setPublicProfile(matches ? profile : null);
      setShowNames(Boolean(matches && settings.show_player_names_on_display === true));
      if (matches) {
        const normalizedDesk = normalizeSdColors(apiData(json).desk_customization, DESK_COLOR_KEYS);
        const themeColors = resolveWaitlistThemeColors(normalizedDesk);
        setCustom({ ...DEFAULT_CUSTOM, ...(normalizedDesk || {}), ...themeColors });
        setRefreshMs(displayRefreshMs(settings.auto_refresh_interval));
      }
    } catch {
      if (!signal?.aborted && request === latestSettingsRequest.current) {
        setPublicProfile(null);
        setShowNames(false);
      }
    }
  }, [venueId, pairedRead, getPairedHeaders]);

  useEffect(() => {
    const controller = new AbortController();
    setPublicProfile(null);
    setShowNames(false);
    fetchSettings(controller.signal);
    const settingsInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchSettings(controller.signal);
    }, 30000);
    return () => { latestSettingsRequest.current++; controller.abort(); clearInterval(settingsInterval); };
  }, [fetchSettings]);

  const fetchData = useCallback(async (signal) => {
    const vid = venueId;
    if (!vid) {
      setLoading(false);
      return;
    }
    const request = ++latestBoardRequest.current;
    const isCurrent = () => !signal?.aborted && request === latestBoardRequest.current;
    const opts = signal ? { signal } : {};
    try {
      if (pairedRead) {
        const authHdrs = getPairedHeaders();
        const [response, suppRes] = await Promise.all([
          commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(vid)}&section=waitlist`, {
            ...opts, headers: authHdrs,
          }),
          commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(vid)}&section=supplement`, {
            ...opts, headers: authHdrs,
          }).catch(() => null),
        ]);
        const [json, suppJson] = await Promise.all([
          response.json().catch(() => null),
          suppRes?.ok ? suppRes.json().catch(() => null) : Promise.resolve(null),
        ]);
        if (!isCurrent()) return;
        if ([401, 403].includes(response.status)) {
          setWaitlists([]); setTables([]); setShowNames(false); setPublicProfile(null); setFeederLists([]);
          setAnnouncements([]); setPromotions([]); setHighHand(null); setBadBeatJackpot(null);
          setLastSuccessAt(null); setFetchError(ACCESS_LOST);
          return;
        }
        const payload = apiData(json);
        if (!response.ok || !json?.success || !Array.isArray(payload.waitlist) || !Array.isArray(payload.tables)) {
          throw new Error('Paired TV Waitlist Read Failed');
        }
        if (String(payload.settings?.venue_profile?.id) !== String(vid)) throw new Error('Paired TV Venue Mismatch');
        if (payload.settings?.show_player_names_on_display !== true) setShowNames(false);
        notifyWaitlistSeatCalls(payload.waitlist);
        setWaitlists(payload.waitlist); setTables(payload.tables);
        setCashExcludedKeys(asArray(payload.excluded_game_keys));
        setGameCatalog(asArray(payload.game_catalog)); setFeederLists(asArray(payload.feeder_lists));
        setAnnouncements(asArray(payload.announcements)); setPromotions(asArray(payload.promotions));
        if (suppJson?.success) {
          const sd = apiData(suppJson);
          const leader = sd?.high_hand_leader && typeof sd.high_hand_leader === 'object' ? sd.high_hand_leader : null;
          const nextHhId = leader
            ? String(leader.id || `${leader.hand_label || leader.hand_rank || ''}:${leader.prize_amount || ''}:${leader.table_number || ''}`)
            : null;
          if (lastHighHandIdRef.current === undefined) {
            lastHighHandIdRef.current = nextHhId;
          } else if (nextHhId && nextHhId !== lastHighHandIdRef.current) {
            lastHighHandIdRef.current = nextHhId;
            triggerTvAudioAlert('high_hand', {
              hand: leader.hand_label || leader.hand_rank || 'High Hand',
              tableNumber: leader.table_number,
              prizeAmount: leader.prize_amount,
            }, deviceConfigRef.current, { timeZone: deviceConfigRef.current?.time_zone });
          }
          setHighHand(leader ? {
            id: nextHhId,
            hand_description: leader.hand_label || leader.hand_rank || '',
            hand_rank: leader.hand_rank || '',
            prize_amount: leader.prize_amount,
            table_number: leader.table_number,
          } : null);
          const jackpots = asArray(sd?.jackpots);
          const activeJp = jackpots.find((j) => j && Number(j.current_amount) > 0) || jackpots[0] || null;
          setBadBeatJackpot(activeJp ? {
            name: activeJp.name || 'Bad Beat Jackpot',
            prize_value: Number(activeJp.current_amount ?? activeJp.seed_amount ?? 0),
            prize_description: activeJp.qualifying_hand || '',
          } : null);
        }
        setLastSuccessAt(new Date()); setFetchError(''); markGood();
        return;
      }
      const [tabRes, wlRes, hhRes, promoRes, bbjRes, announcementRes, extrasRes] = await Promise.all([
        commanderFetch(`/api/commander/tables?venue_id=${vid}`, opts).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${vid}&include_call_tables=1&include_all_active=1`, opts).catch(() => null),
        commanderFetch(`/api/commander/high-hands?venue_id=${vid}&limit=5`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&status=active`, opts).catch(() => null),
        commanderFetch(`/api/commander/promotions?venue_id=${vid}&resource=jackpots`, opts).catch(() => null),
        commanderFetch(`/api/commander/announcements?venue_id=${vid}`, opts).catch(() => null),
        commanderFetch(`/api/commander/displays/room-board?venue_id=${encodeURIComponent(vid)}&section=board-extras`, opts).catch(() => null),
      ]);

      const [tabJson, wlJson, hhJson, promoJson, bbjJson, announcementJson, extrasJson] = await Promise.all(
        [tabRes, wlRes, hhRes, promoRes, bbjRes, announcementRes, extrasRes]
          .map(response => response?.ok ? response.json().catch(() => null) : null)
      );
      if (!isCurrent()) return;
      if ([401, 403].includes(wlRes?.status)) {
        setWaitlists([]);
        setTables([]);
        setFeederLists([]);
        setLastSuccessAt(null);
        setOfflineSnapLabel('');
        clearTvBoardSnapshot(vid, 'waitlist');
        clearTvSessionCache(vid);
        setFetchError(ACCESS_LOST);
        return;
      }
      let tablesOk = false;
      let waitlistOk = false;
      let nextTables = null;
      let nextWaitlists = null;
      let nextHighHand = undefined;
      let nextPromos = null;
      let nextAnnouncements = null;
      // A failed read keeps the last good names and feeder lists; only a good read replaces them.
      let nextCatalog = null;
      if (extrasRes?.ok && extrasJson?.success) {
        const extras = apiData(extrasJson);
        nextCatalog = asArray(extras.game_catalog);
        setGameCatalog(nextCatalog);
        setFeederLists(asArray(extras.feeder_lists));
      }

      if (tabRes?.ok) {
        if (tabJson?.success) {
          const d = apiData(tabJson);
          nextTables = asArray(d.tables).length > 0 ? asArray(d.tables) : asArray(tabJson.data);
          setTables(nextTables);
          tablesOk = true;
        }
      }

      if (wlRes?.ok) {
        if (wlJson?.success) {
          const d = apiData(wlJson);
          nextWaitlists = asArray(d.waitlist).length > 0
            ? asArray(d.waitlist)
            : asArray(d.entries).length > 0
              ? asArray(d.entries)
              : asArray(wlJson.data);
          notifyWaitlistSeatCalls(nextWaitlists);
          setWaitlists(nextWaitlists);
          waitlistOk = true;
        }
      }

      // A failed read keeps the last good banner; only a good read replaces it.
      if (hhRes?.ok) {
        const handFeed = readDisplayHighHand(hhJson);
        if (handFeed) {
          const nextHh = handFeed.current ?? null;
          nextHighHand = nextHh;
          const nextHhId = nextHh?.id ? String(nextHh.id) : null;
          if (lastHighHandIdRef.current === undefined) {
            lastHighHandIdRef.current = nextHhId;
          } else if (nextHhId && nextHhId !== lastHighHandIdRef.current) {
            lastHighHandIdRef.current = nextHhId;
            const hhDesc = stripPaidTag(nextHh.hand_description || nextHh.notes || '') || nextHh.hand_rank;
            triggerTvAudioAlert('high_hand', {
              hand: hhDesc,
              tableNumber: nextHh.table_number,
              prizeAmount: nextHh.prize_amount,
            }, deviceConfigRef.current, { timeZone: deviceConfigRef.current?.time_zone });
            const celebPayload = {
              id: nextHhId,
              hand: hhDesc,
              player_name: displayPlayerName(nextHh.player_name, false),
              table_number: nextHh.table_number,
              prize_amount: nextHh.prize_amount,
            };
            broadcastTvSignal(vid, 'high_hand_celebration', celebPayload);
            if (typeof window !== 'undefined') {
              try {
                window.dispatchEvent(new CustomEvent('commander-tv-celebration', {
                  detail: { ...celebPayload, event: 'high_hand_celebration', audioHandled: true },
                }));
              } catch { /* ignore */ }
            }
          }
          setHighHand(nextHh);
        }
      }

      let resolvedBbj = null;
      if (bbjRes?.ok) {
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

      if (promoRes?.ok) {
        const d = apiData(promoJson);
        nextPromos = asArray(d.promotions).length > 0 ? asArray(d.promotions) : asArray(promoJson?.data);
        setPromotions(nextPromos);
        resolvedBbj ??= nextPromos.find(p => p.promotion_type === 'bad_beat' && p.status === 'active') || null;
      }

      if (bbjRes?.ok || promoRes?.ok) setBadBeatJackpot(resolvedBbj);
      if (announcementRes?.ok) {
        if (announcementJson?.success) {
          nextAnnouncements = asArray(announcementJson.data);
          setAnnouncements(nextAnnouncements);
        }
      }

      if (!tablesOk || !waitlistOk) {
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(vid, 'waitlist');
          if (snap?.data) {
            if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
            if (Array.isArray(snap.data.waitlists)) setWaitlists(snap.data.waitlists);
            if (Array.isArray(snap.data.gameCatalog)) setGameCatalog(snap.data.gameCatalog);
            if (snap.data.highHand !== undefined) setHighHand(snap.data.highHand);
            if (Array.isArray(snap.data.promotions)) setPromotions(snap.data.promotions);
            if (snap.data.badBeatJackpot !== undefined) setBadBeatJackpot(snap.data.badBeatJackpot);
            if (Array.isArray(snap.data.announcements)) setAnnouncements(snap.data.announcements);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Reconnecting To The Live Waitlist');
      } else {
        setLastSuccessAt(new Date());
        setFetchError('');
        setOfflineSnapLabel('');
        markGood();
        saveTvBoardSnapshot(vid, 'waitlist', {
          tables: nextTables || [],
          waitlists: nextWaitlists || [],
          ...(nextCatalog ? { gameCatalog: nextCatalog } : {}),
          ...(nextHighHand !== undefined ? { highHand: nextHighHand } : {}),
          ...(nextPromos ? { promotions: nextPromos } : {}),
          ...(bbjRes?.ok || promoRes?.ok ? { badBeatJackpot: resolvedBbj } : {}),
          ...(nextAnnouncements ? { announcements: nextAnnouncements } : {}),
        });
        setCachedVenueMeta(vid, { screen: 'waitlist' });
      }
    } catch (err) {
      if (isCurrent() && err?.name !== 'AbortError') {
        console.warn('[displays/waitlist]', err);
        if (!boardLoadedRef.current) {
          const snap = loadTvBoardSnapshot(vid, 'waitlist');
          if (snap?.data) {
            if (Array.isArray(snap.data.tables)) setTables(snap.data.tables);
            if (Array.isArray(snap.data.waitlists)) setWaitlists(snap.data.waitlists);
            if (Array.isArray(snap.data.gameCatalog)) setGameCatalog(snap.data.gameCatalog);
            if (snap.data.highHand !== undefined) setHighHand(snap.data.highHand);
            if (Array.isArray(snap.data.promotions)) setPromotions(snap.data.promotions);
            if (snap.data.badBeatJackpot !== undefined) setBadBeatJackpot(snap.data.badBeatJackpot);
            if (Array.isArray(snap.data.announcements)) setAnnouncements(snap.data.announcements);
            setOfflineSnapLabel(formatSnapshotAgeLabel(snap.savedAt));
          }
        }
        setFetchError('Reconnecting To The Live Waitlist');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [venueId, markGood, pairedRead, getPairedHeaders, notifyWaitlistSeatCalls]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchData(controller.signal);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchData(controller.signal);
    }, refreshMs);
    return () => { latestBoardRequest.current++; controller.abort(); clearInterval(interval); };
  }, [venueId, fetchData, refreshMs]);

  useCommanderSync(venueId, () => fetchData(), { entities: ['waitlist', 'tables', 'games', 'announcements', 'promotions', 'high_hands'] });
  useTvRealtime(venueId, () => fetchData(), {
    events: ['high_hand', 'dealer_rotation', 'config', 'takeover', 'emergency'],
    enabled: Boolean(venueId),
  });
  // Settings invalidation has its own throttle so queue changes cannot supersede a privacy update.
  useCommanderSync(venueId, () => {
    setShowNames(false);
    setPublicProfile(null);
    fetchSettings();
  }, { entities: ['settings'] });

  // Lightweight fail-silent freeroll multiplier summary for Earn Faster cash-game badges
  useEffect(() => {
    if (!venueId) {
      setActiveFreerolls([]);
      return undefined;
    }
    let alive = true;
    const controller = new AbortController();
    const loadFreerollMultipliers = async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/freerolls/public?venue_id=${encodeURIComponent(String(venueId))}`,
          { signal: controller.signal }
        );
        if (!alive || !res?.ok) return;
        const json = await res.json().catch(() => null);
        if (!alive || !json || json.success === false) return;
        const d = apiData(json);
        const list = asArray(d.freerolls).length > 0
          ? asArray(d.freerolls)
          : (d.freeroll && typeof d.freeroll === 'object' ? [d.freeroll] : asArray(json.data));
        setActiveFreerolls(list.filter((item) => item && typeof item === 'object'));
      } catch {
        // Fail-silent by contract
      }
    };
    loadFreerollMultipliers();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadFreerollMultipliers();
    }, 60000);
    return () => {
      alive = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [venueId]);

  const cashBoard = useMemo(() => cashWaitlistProjection({ tables, waitlist: waitlists, gameTypes: custom.gameTypes, excludedGameKeys: cashExcludedKeys }), [tables, waitlists, custom.gameTypes, cashExcludedKeys]);

  // One column per game, keyed and named the way the desk keys and names its columns.
  const boardColumns = useMemo(() => boardGameColumns({
    gameTypes: cashBoard.gameTypes, tables: cashBoard.tables, waitlist: cashBoard.waitlist, catalog: gameCatalog,
  }), [cashBoard, gameCatalog]);
  const columnByLabel = useMemo(() => new Map(boardColumns.map(column => [column.label, column])), [boardColumns]);
  const gameTitle = useCallback((type, stakes) => {
    const key = roomGameKey({ game_type: type, stakes });
    return boardColumns.find(column => column.key === key)?.title || roomGameTitle(gameCatalog, type, stakes);
  }, [boardColumns, gameCatalog]);
  gameTitleRef.current = gameTitle;

  const [capacity, setCapacity] = useState({ columns: 4, rows: 10 });
  const capacityRows = capacity.rows;
  const totalWaiting = cashBoard.waitlist.filter(w => w.status === 'waiting').length;
  const allGameEntries = useMemo(() => boardColumns.map(column => [column.label, withFeederRows(
    column.entries, feederLists.filter(board => board?.game_key === column.key), capacityRows)]), [boardColumns, feederLists, capacityRows]);
  const rawWallSlice = router.query.wall_slice || deviceConfig?.config?.wall_slice || '';
  const wallSliceResult = useMemo(() => partitionItemsForWallSlice(allGameEntries, rawWallSlice), [allGameEntries, rawWallSlice]);
  const gameEntries = wallSliceResult.items;
  const fallbackScreen = normalizeFallbackScreen(router.query.fallback || deviceConfig?.config?.fallback_screen || '');
  const showEmptyFallback = Boolean(
    !isPreview
    && !loading
    && boardLoaded
    && !fetchError
    && !offlineSnapLabel
    && !staleLabel
    && !cashBoard.waitlist.some(entry => entry.status === 'called')
    && totalWaiting === 0
    && fallbackScreen
    && fallbackScreen !== 'waitlist'
    && venueId
  );
  const fallbackUrl = showEmptyFallback
    ? (() => {
        const base = buildScreenUrl(fallbackScreen, null, venueId);
        return base ? `${base}${base.includes('?') ? '&' : '?'}preview=1&muted=1` : '';
      })()
    : '';

  const boardRef = useRef(null);
  const c = custom;
  const maxEntriesInGame = gameEntries.reduce((max, [, list]) => Math.max(max, list.length), 0);
  const crowdDensity = resolveWaitlistCrowdDensity({
    gameCount: gameEntries.length,
    maxEntries: maxEntriesInGame,
    baseFontPx: Number(c.playerFontSize) || 28,
    isLargeScale,
    isPreview,
  });
  const fontScale = crowdDensity.fontScale;
  const [rowHeight, setRowHeight] = useState(48);
  const [nextExtra, setNextExtra] = useState(0);
  const [boardWidth, setBoardWidth] = useState(1280);
  const preferredPlayerFont = Math.round((Number(c.playerFontSize) || 28) * fontScale * Math.max(1.09, boardWidth / 1280));
  // Keep the line and border inside the shortest measured row.
  const playerFontPx = crowdDensity.crowdMode
    ? crowdDensity.playerFontPx
    : Math.min(preferredPlayerFont, Math.max(18, Math.floor((rowHeight - 1) / 1.08)));
  useIsomorphicLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    function measure() {
      setBoardWidth(board.clientWidth);
      const stageEl = board.closest('[data-tv-stage-canvas]');
      const isDesktopStage = stageEl?.dataset?.tvDesktop === '1'
        || (stageEl?.dataset?.tvStageCanvas === 'scaled' && stageEl?.dataset?.tvStageOrientation !== 'portrait');
      const stageWidth = stageEl?.offsetWidth || 0;
      const columns = resolveWaitlistColumnCount({
        clientWidth: board.clientWidth,
        stageWidth,
        isPortrait,
        isPreview,
        isDesktopStage,
      });
      // offsetHeight stays in CSS layout units when the TV stage is scaled or
      // rotated. Bounding rectangles would mix screen pixels with clientHeight.
      const headerSpace = Math.max(108, ...Array.from(board.querySelectorAll('ol')).map(list => {
        let height = 0;
        for (let header = list.previousElementSibling; header; header = header.previousElementSibling) {
          height += header.offsetHeight;
        }
        return height;
      }));
      // Reserve one enlarged first place per column, even on later pages. This
      // keeps page boundaries stable when a seat is called or a queue turns over.
      const available = Math.max(1, board.clientHeight - headerSpace - 7);
      const desired = crowdDensity.crowdMode ? crowdDensity.rowHeight
        : isLargeScale ? Math.max(56, preferredPlayerFont * 1.4 + 14)
        : Math.max(36, Math.min(45, preferredPlayerFont * 1.22, Math.floor(available / 10)));
      const reserve = Math.min(34, Math.max(0, available - 10 * desired), Math.round(desired * .79));
      const rows = Math.max(1, Math.floor((available - reserve) / desired));
      const height = Math.floor((available - reserve) / rows);
      setRowHeight(height);
      setNextExtra(reserve);
      {
        // A row-capacity change must retain the displayed game/player range.
        // Reusing the numeric page can switch to a different header, making
        // wrapped and short pages repeatedly undo each other's measurement.
        const before = queuePages(gameEntries, capacity.columns, capacity.rows);
        const shown = pageSnapshotRef.current.page;
        const previousPage = before[Math.min(shown, before.length - 1)];
        const anchor = pageAnchorRef.current || (previousPage ? { key: previousPage.games[0]?.[0], offset: previousPage.offset } : null);
        const after = queuePages(gameEntries, columns, rows);
        if (anchor) {
          const matching = after.map((candidate, index) => ({ candidate, index })).filter(({ candidate }) => candidate.games.some(([key]) => key === anchor.key));
          const target = matching.filter(({ candidate }) => candidate.offset <= anchor.offset).at(-1) || matching[0];
          const nextPage = target?.index ?? Math.max(0, Math.min(shown, after.length - 1));
          const next = after[nextPage];
          pageAnchorRef.current = next ? { key: target ? anchor.key : next.games[0]?.[0], offset: Math.max(next.offset, Math.min(anchor.offset, next.offset + rows - 1)) } : null;
          setCurrentPage(nextPage);
        }
      }
      setCapacity(previous => previous.columns === columns && previous.rows === rows ? previous : { columns, rows });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    // Observe the fixed header blocks, not player rows whose height we set.
    // Font loading and wrapped live labels can change them without resizing
    // the grid. Every page is on the board, so turning one changes no size here.
    board.querySelectorAll('ol').forEach(list => {
      for (let header = list.previousElementSibling; header; header = header.previousElementSibling) {
        observer.observe(header);
      }
    });
    return () => observer.disconnect();
  }, [loading, preferredPlayerFont, isLargeScale, isPortrait, isPreview, crowdDensity.crowdMode, crowdDensity.rowHeight, capacity.columns, capacity.rows, allGameEntries]);

  const pages = useMemo(() => queuePages(gameEntries, capacity.columns, capacity.rows), [gameEntries, capacity]);
  const totalPages = Math.max(1, pages.length);
  const page = Math.min(currentPage, totalPages - 1);
  pageSnapshotRef.current = { pages, page };
  useEffect(() => {
    if (totalPages <= 1) return;
    const timer = setInterval(() => navigatePage(1), ROTATE_INTERVAL);
    return () => clearInterval(timer);
  }, [totalPages, navigatePage]);
  useEffect(() => {
    if (typeof window === 'undefined' || totalPages <= 1) return undefined;
    const onRemoteNav = (event) => {
      const dir = event?.detail?.direction;
      if (dir === 'next') navigatePage(1);
      else if (dir === 'prev') navigatePage(-1);
    };
    window.addEventListener('commander-tv-remote-nav', onRemoteNav);
    return () => window.removeEventListener('commander-tv-remote-nav', onRemoteNav);
  }, [totalPages, navigatePage]);

  const goFullscreen = () => {
    requestElementFullscreen(document.documentElement);
  };

  const handleBack = (e) => {
    e.stopPropagation();
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
    } else {
      router.push('/commander/displays');
    }
  };

  const nowMs = now ? getSyncedServerNowMs(now.getTime()) : 0;
  const activeCalls = cashBoard.waitlist.filter(entry => entry.status === 'called')
    .sort((a, b) => String(b.last_called_at || '').localeCompare(String(a.last_called_at || '')));
  const callIndex = useSlideIndex(activeCalls.length);
  const call = activeCalls[callIndex];
  const messages = [
    ...announcements.filter(item => !item.expires_at || !nowMs || Date.parse(item.expires_at) > nowMs)
      .map(item => item.message || item.title || item.content),
    c.tickerMessage,
    ...promotions.filter(p => p.is_active !== false && !['ended', 'expired'].includes(p.status)
      && !(highHand && p.promotion_type === 'high_hand')
      && !(badBeatJackpot && ['bad_beat', 'bad_beat_jackpot'].includes(p.promotion_type)))
      .map(p => [p.name || p.title, Number(p.prize_value) > 0 && '$' + Number(p.prize_value).toLocaleString()].filter(Boolean).join(' · ')),
    highHand && [tr('Live High Hand'), stripPaidTag(highHand.hand_description || highHand.notes || '') || highHand.hand_rank,
      Number(highHand.prize_amount) > 0 && '$' + Number(highHand.prize_amount).toLocaleString()].filter(Boolean).join(' · '),
    badBeatJackpot && [badBeatJackpot.name ? tr(badBeatJackpot.name) : tr('Bad Beat Jackpot'),
      Number(badBeatJackpot.prize_value) > 0 ? '$' + Number(badBeatJackpot.prize_value).toLocaleString()
        : badBeatJackpot.prize_description || tr('Active')].join(' · '),
  ];
  const tickerMessages = [...new Set(messages.map(value => String(value || '').trim()).filter(Boolean))];
  const publicMode = usePublicWaitlistAccess(venueId, publicProfile);
  const smartQr = resolveSmartTvQr({
    venueId,
    publicMode,
    hasActiveWaitlist: totalWaiting > 0 || gameEntries.length > 0,
    hasActiveTournamentReg: false,
    deviceId: isPreview ? '' : deviceId,
    defaultKind: 'waitlist',
  });
  const joinQrTarget = smartQr.url;
  const joinQrLabel = smartQr.label || (publicMode === 'join' ? 'Scan To Join' : 'Scan To View');

  // Every page of queues is drawn ahead of time as its own sheet; turning the page only brings another sheet
  // to the front. Building and painting the next page at the turn held up the announcements on a Fire TV.
  const sheets = useMemo(() => pages.map(({ games: sheetGames, offset }) => sheetGames.map(([label, entries]) => {
            const waiting = entries.filter(e => e.status === 'waiting');
            const listed = entries.filter(e => !e.feeder);
            const estWaitMin = groupWaitMinutes(waiting);
            const column = columnByLabel.get(label);
            const heading = column?.title || label;
            const tableNums = column?.tableNumbers || [];
            const freerollBadge = resolveWaitlistFreerollBadge(
              label,
              activeFreerolls,
              now ? now.toISOString() : new Date().toISOString()
            );
            const firstRow = Math.min(offset, Math.max(0, (Math.ceil(entries.length / capacity.rows) - 1) * capacity.rows));
            const visible = entries.slice(firstRow, firstRow + capacity.rows);
            return <article key={label} aria-label={heading} className={styles.card}>
              <div className={styles.cardHeader}><h2 style={{ fontSize: `max(22px, min(var(--game-heading-size), calc((100cqw - 16px) / ${Math.max(1, heading.length * .62)})))` }}>{heading}</h2></div>
              <div className={styles.tableLine}>
                <span className={styles.tableTab}>{tableNums.length ? tr(tableNums.length === 1 ? 'Table' : 'Tables') + ' ' + tableNums.join(' · ') : tr('Interest List')}</span>
                {freerollBadge && (
                  <span
                    data-testid="waitlist-freeroll-multiplier-badge"
                    className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#1054AE] border border-[#BDD0E2]/50 text-[#FFFFFF] text-[11px] font-extrabold whitespace-nowrap"
                  >
                    {freerollBadge}
                  </span>
                )}
              </div>
              <div className={styles.stats}>
                <div className={styles.stat}>
                  <strong>{waiting.length}</strong>{' '}
                  <span><Users aria-hidden="true" />{tr('Waiting')}</span>
                </div>
                <div className={styles.stat}>
                  <strong>{estWaitMin > 0 ? waitDuration.format(estWaitMin) : tr('N/A')}</strong>{' '}
                  <span><Clock aria-hidden="true" />{tr('Est. Wait')}</span>
                </div>
              </div>
              <div className={styles.columnLabels}><span>#</span><span>{tr('Player')}</span></div>
              <ol className={styles.players}>
                {visible.map((entry, rowIndex) => {
                  if (entry.feeder === 'gap') return <li key={entry.id} aria-hidden="true" />;
                  if (entry.feeder === 'head') return <li key={entry.id} className={styles.feederHead} data-feeder-list={entry.route}>
                    <strong>{tr('Feeder List')}</strong><span>{entry.route}</span>
                  </li>;
                  if (entry.feeder === 'row') return <li key={entry.id} className={styles.feederRow}>
                    <span className={styles.number}>{entry.position}</span>
                    <div className={styles.player}><span>{titleCase(displayPlayerName(entry.player_name, showNames))}</span></div>
                    <small className={styles.feederSeat}>T{entry.table_number} · {tr('Seat')} {entry.seat_number}</small>
                  </li>;
                  const isCalled = entry.status === 'called';
                  const isWeb = Boolean(entry.hold_expires_at) || entry.signup_method === 'web';
                  const webMinutesLeft = isWeb && !entry.checked_in_at && entry.hold_expires_at && nowMs > 0
                    ? Math.max(0, Math.ceil((new Date(entry.hold_expires_at).getTime() - nowMs) / 60000))
                    : null;
                  const callDeadline = Date.parse(entry.call_expires_at);
                  const calledMinutesLeft = isCalled && Number.isFinite(callDeadline) && nowMs > 0
                    ? Math.max(0, Math.ceil((callDeadline - nowMs) / 60000))
                    : null;
                  const rowNumber = entry.place_in_line ?? (firstRow + rowIndex + 1 - (listed.length - waiting.length));
                  // A called player or the first visible name on another page is not next.
                  const isNext = !isCalled && webMinutesLeft !== 0 && entry === waiting[0] && Number(rowNumber) === 1;
                  const source = { call_in: 'Call-in', phone: 'Phone', web: 'Web' }[entrySource(entry)] || 'Remote';
                  const hold = isWeb && (entry.checked_in_at ? tr('Checked In') : webMinutesLeft === 0 ? 'Hold Expired'
                    : source + (webMinutesLeft !== null ? ' · ' + webMinutesLeft + 'm' : ''));
                  return <li key={entry.id} className={isCalled ? styles.calledRow : undefined} data-next-up={isNext ? '1' : undefined}>
                    <span className={styles.number}>{isCalled ? '•' : rowNumber}</span>
                    <div className={hold ? `${styles.player} ${styles.playerWithHold}` : styles.player}>
                      <span>{titleCase(displayPlayerName(entry.player_name, showNames))}</span>
                      {hold && <small>{hold}</small>}
                    </div>
                    {isNext && <span className={styles.nextLabel}><ChevronsRight aria-hidden="true" />{tr('NEXT UP')}</span>}
                    {isCalled && <small className={styles.called}>{tr('Called')}{calledMinutesLeft !== null ? ' · ' + calledMinutesLeft + 'm' : ''}</small>}
                  </li>;
                })}
              </ol>
            </article>;
          })), [pages, capacity.rows, columnByLabel, activeFreerolls, now, nowMs, showNames, tr]);

  if (loading) {
    return (
      <>
        <SEOHead title="Waiting List - TV Display" noindex={true} />
        <TvDisplayShell
          screenName="Waitlist"
          venueId={venueId}
          venueName={publicProfile?.name || staffRoomName || ''}
          deviceId={deviceId}
          deviceConfig={deviceConfig}
          queryOrientation={router.query.orientation}
          queryAmbient={router.query.ambient}
          staleLabel=""
          isPreview={isPreview}
        >
          <div style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: c.bgColor, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Loader2 className="animate-spin" size={36} color={c.accentColor} />
          </div>
        </TvDisplayShell>
      </>
    );
  }

  return (
    <>
      <SEOHead title="Waiting List - TV Display" noindex={true} />
      <TvDisplayShell
        screenName="Waitlist"
        venueId={venueId}
        venueName={publicProfile?.name || staffRoomName || ''}
        deviceId={deviceId}
        deviceConfig={deviceConfig}
        queryOrientation={router.query.orientation}
        queryAmbient={router.query.ambient}
        staleLabel={fetchError === ACCESS_LOST ? '' : offlineSnapLabel}
        isPreview={isPreview}
      >
      <main
        className={styles.board}
        data-tv-crowd-mode={crowdDensity.crowdMode ? '1' : '0'}
        data-tv-density-tier={crowdDensity.densityTier}
        data-tv-wall-slice={wallSliceResult.active ? wallSliceResult.slice : undefined}
        data-reference-palette={c.isDefault || isSmarterDesignWaitlistColors(c) ? 'standard' : undefined}
        onClick={goFullscreen}
        style={{
          '--board-bg': c.bgColor, '--card-bg': c.cardBgColor, '--edge': c.borderColor,
          '--ink': c.textColor, '--accent': c.accentColor, '--header-color': c.headerColor,
          '--next-extra': nextExtra + 'px', '--type-scale': fontScale, '--player-size': playerFontPx + 'px', '--row-height': rowHeight + 'px',
          '--shift-x': pixelShift.x + 'px', '--shift-y': pixelShift.y + 'px',
        }}
      >
        <header className={styles.header}>
          <div className={styles.identity}>
            <VenueBrandMark logo={publicBrand.logo_url || publicProfile?.logo_url} fallbackLogo={c.logoUrl}
              name={publicProfile?.name || publicBrand.name || staffRoomName || 'Club Commander'} className={styles.logo} />
            <span>{publicProfile?.name || publicBrand.name || staffRoomName || 'Club Commander'}</span>
          </div>
          <h1>{tr('Waiting List')}</h1>
          <div className={styles.totals} role={call ? undefined : 'status'} aria-label={call ? undefined : 'Seat Calls'}>
            <span><strong>{totalWaiting}</strong> {tr('Waiting')}</span>
            <span><strong>{gameEntries.length}</strong> {tr(gameEntries.length === 1 ? 'Game' : 'Games')}</span>
          </div>
        </header>
        {(call || isPreview || wallSliceResult.active || bilingual.badgeLabel || totalPages > 1) && (
          <section className={styles.status}>
            {call && <div role="status" aria-label="Seat Calls" className={styles.call}>
              <strong>{tr('Now Calling')}</strong>
              <span>{titleCase(displayPlayerName(call.player_name, showNames))} · {gameTitle(call.game_type, call.stakes)}
                {call.called_table_number != null && ` · ${tr(`Table ${call.called_table_number}`)}`}
              </span>
            </div>}
            {wallSliceResult.active && <span data-tv-wall-slice-badge={wallSliceResult.slice}>
              {`Screen ${wallSliceResult.index} Of ${wallSliceResult.total}`}
            </span>}
            {bilingual.badgeLabel && <span data-tv-bilingual-badge={bilingual.mode}>{bilingual.badgeLabel}</span>}
            <div className={styles.navigation}>
              {isPreview && <button onClick={handleBack} aria-label="Back"><ArrowLeft size={18} /></button>}
              {totalPages > 1 && <>
                <button aria-label="Previous Page" onClick={e => { e.stopPropagation(); navigatePage(-1); }}><ArrowLeft size={16} /></button>
                <span>{tr(`Page ${page + 1}/${totalPages}`)}</span>
                <button aria-label="Next Page" onClick={e => { e.stopPropagation(); navigatePage(1); }}><ArrowRight size={16} /></button>
              </>}
              {isPreview && <button onClick={e => { e.stopPropagation(); goFullscreen(); }} aria-label="Fullscreen"><Maximize2 size={17} /></button>}
            </div>
          </section>
        )}
        {/* Keep the last good queue during a refresh failure; access errors stay visible. */}
        {fetchError && (!boardLoaded || fetchError === ACCESS_LOST) && <div role="alert" className={styles.error}><AlertTriangle size={18} />
          {fetchError} {lastSuccessAt && <span>Last Updated <time dateTime={lastSuccessAt.toISOString()}>{lastSuccessAt.toLocaleTimeString()}</time></span>}
          {router.query.device_id && !isPreview && <span>· Reconnecting Automatically</span>}
          {venueId && <button onClick={e => { e.stopPropagation(); fetchData(); }}><RefreshCw size={15} /> Retry</button>}
        </div>}
        <section className={styles.grid} aria-label="Game Queues" ref={boardRef}>
          {showEmptyFallback && fallbackUrl ? (
            <div
              data-tv-smart-fallback={fallbackScreen}
              style={{ gridColumn: '1 / -1', position: 'relative', width: '100%', height: '100%', minHeight: 360, borderRadius: 16, overflow: 'hidden', border: '1px solid #445E77', background: '#040D18' }}
            >
              <iframe
                src={fallbackUrl}
                title={`Auto-Fallback: ${fallbackScreen}`}
                sandbox="allow-same-origin allow-scripts"
                style={{ width: '100%', height: '100%', border: 0, pointerEvents: 'none' }}
              />
            </div>
          ) : gameEntries.length === 0 && <div className={styles.empty}><Users size={36} />
            <p>{fetchError && !boardLoaded ? 'Waiting For Live Connection' : tr('No Games Currently Running')}</p>
          </div>}
          {!fallbackUrl && pages.map((sheet, index) => <div key={sheet.games[0][0] + ':' + sheet.offset} className={styles.page}
            data-queue-page={index === page ? 'shown' : 'waiting'} aria-hidden={index !== page || undefined} inert={index !== page ? '' : undefined}
            style={{ '--columns': sheet.games.length }}>{sheets[index]}</div>)}
        </section>
        {venueId && <ActiveFreerollTicker venueId={venueId} variant="waitlist" />}
        <footer aria-label="Player Display Footer" className={styles.footer}>
          <div className={styles.noticeRow}>
            <div className={styles.announcements}>
              <div className={styles.announcementTitle}><Megaphone aria-hidden="true" />{tr('Announcements')}</div>
              <WaitlistAnnouncementTicker messages={tickerMessages} fallback={tr('Please Wait For Your Name To Be Called Before Taking A Seat.')}>
                {venueId && <RoomBoardTickerStrip venueId={venueId} displayedHighHand={Boolean(highHand)}
                  displayedJackpot={badBeatJackpot} className={styles.roomTicker} />}
              </WaitlistAnnouncementTicker>
            </div>
            <div className={styles.joinActions} role="group" aria-label="Mobile Waiting List">
              {joinQrTarget ? <a href={joinQrTarget} className={styles.join} onClick={event => event.stopPropagation()}>
                <WaitlistQr target={joinQrTarget} /><span>{tr(joinQrLabel)}</span>
              </a> : <span className={styles.join}>{tr('Join At The Desk')}</span>}
            </div>
          </div>
          <div className={styles.bottomBar} data-tv-bottom-bar="1">
            <FloorStatusStrip venueId={venueId} deviceConfig={deviceConfig} inline />
            <button
              type="button"
              data-testid="waitlist-display-pa-toggle"
              onClick={e => { e.stopPropagation(); setShowFloorPa(v => !v); }}
              style={{
                background: '#132A42',
                color: '#F2F7FF',
                border: '1px solid #445E77',
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {showFloorPa ? 'Hide Floor PA' : 'Floor PA'}
            </button>
            <span className={styles.poweredBy} data-tv-powered-by="1">Powered By Smarter.Poker</span>
          </div>
          {(showFloorPa || router.query.pa === '1') && (
            <div onClick={e => e.stopPropagation()} style={{ padding: '8px 0 0' }} data-testid="waitlist-display-floor-pa">
              <FloorPaController />
            </div>
          )}
        </footer>
      </main>
      </TvDisplayShell>
    </>
  );
}
