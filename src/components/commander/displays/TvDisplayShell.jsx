/**
 * TvDisplayShell
 *
 * Unified wall-TV runtime shell shared by all 13 Club Commander TV display
 * pages. Consolidates:
 *  - Dark-themed TvErrorBoundary (zero permanent white crash screens)
 *  - TvOrientationFrame (landscape 16:9 / portrait 9:16 + ambient day/night curve)
 *  - Universal remote displayPrefs (overscan safe-area, high-contrast, OLED
 *    2px burn-in pixel-shift orbit from deviceConfig.config.display_prefs)
 *  - Outside-frame overlays: TvStaleNote, TvDimOverlay, TvTakeoverOverlay,
 *    TvEmergencyOverlay (never clipped/rotated by portrait transforms)
 *  - 5-second high-contrast "Identify TV" Realtime overlay (`identify` event)
 *  - 6-second cross-wall Seat Ready & Must-Move interrupt banner (`seat_call`, `must_move_call`)
 *  - 8-second automatic Tournament-Moment wall takeover (`tournament_moment`)
 *  - 8-second GPU-light High Hand Leader & Bad Beat Jackpot celebration flash
 *    (`high_hand_celebration`, `jackpot_hit`)
 *  - Client-side freeze / blank-screen self-recovery watchdog (max 2/hour,
 *    disabled in preview and webdriver automation)
 *  - Subtle audio autoplay-suspended pill shown ONLY when opt-in TV audio is
 *    enabled for this device and Web Audio is suspended until a gesture.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import { Volume2, Tv, Megaphone, Trophy, Sparkles, Clock } from 'lucide-react';
import { getTvCredential, isTvReceiver, tvPairingUrl, TV_CREDENTIAL_STORED_EVENT, TV_NEEDS_PAIRING_EVENT } from '../../../lib/commander/deviceCredentialClient';
import { receiverPlatform } from '../../../lib/commander/tvReceiver';
import TvErrorBoundary from './TvErrorBoundary';
import TvOrientationFrame from './TvOrientationFrame';
import TvStaleNote from './TvStaleNote';
import TvDimOverlay from './TvDimOverlay';
import {
  DEFAULT_DISPLAY_PREFS,
  OVERSCAN_OPTIONS,
  buildDisplayContainerStyle,
  resolveTvOrientation,
} from '../../../lib/commander/displayPrefs';
import { armRoomAudio } from '../../../lib/commander/announcementVoices';
import {
  getTvAudioPrefs,
  isTvSecondaryAudioMuted,
  triggerTvAudioAlert,
} from '../../../lib/commander/tvAudio';
import { useTvRealtime, matchesIdentifyTarget } from '../../../lib/commander/tvRealtime';
import { applyTvStageFitToElements } from '../../../lib/commander/tvViewportFit';
import { displayPlayerName } from '../../../lib/commander/displayPrivacy';
import { resolveTvAmbientMode } from '../../../lib/commander/tvAmbientTheme';
import {
  claimWatchdogRecovery,
  evaluateWatchdogHealth,
  hasVisibleTvStageContent,
} from '../../../lib/commander/tvFreezeWatchdog';
import { shouldPreserveTvDocument } from '../../../lib/commander/tvFullscreenPolicy';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const TvTakeoverOverlay = dynamic(() => import('./TvTakeoverOverlay'), { ssr: false });
const TvEmergencyOverlay = dynamic(() => import('./TvEmergencyOverlay'), { ssr: false });
const TvCommissioningOverlay = dynamic(() => import('./TvCommissioningOverlay'), { ssr: false });
const GlobalFloorCallOverlay = dynamic(() => import('../shared/GlobalFloorCallOverlay'), { ssr: false });

const IDENTIFY_DURATION_MS = 5000;
const SEAT_CALL_DURATION_MS = 6000;
const TOURNAMENT_MOMENT_DURATION_MS = 8000;
const CELEBRATION_DURATION_MS = 8000;
const BURN_IN_INTERVAL_MS = 5 * 60 * 1000;
const AMBIENT_REFRESH_MS = 5 * 60 * 1000;
const WATCHDOG_INTERVAL_MS = 5000;

/**
 * Resolve remote display prefs from deviceConfig.config.display_prefs (with
 * optional local overrides from pages like clock-display).
 */
export function resolveRemoteDisplayPrefs(deviceConfig, localPrefs = null) {
  const remote = deviceConfig?.config?.display_prefs;
  const src = remote && typeof remote === 'object' ? remote : null;
  const base = localPrefs && typeof localPrefs === 'object' ? localPrefs : DEFAULT_DISPLAY_PREFS;
  if (!src) return base;
  const overscanRaw = Number(src.overscanPct ?? src.overscan_pct);
  return {
    highContrast: src.highContrast !== undefined ? Boolean(src.highContrast) : (src.high_contrast !== undefined ? Boolean(src.high_contrast) : Boolean(base.highContrast)),
    overscanPct: OVERSCAN_OPTIONS.includes(overscanRaw) ? overscanRaw : (OVERSCAN_OPTIONS.includes(Number(base.overscanPct)) ? Number(base.overscanPct) : 0),
    burnInShift: src.burnInShift !== undefined ? Boolean(src.burnInShift) : (src.burn_in_shift !== undefined ? Boolean(src.burn_in_shift) : Boolean(base.burnInShift)),
  };
}

/** Re-export device target matcher from tvRealtime (breaks circular import with TvCommissioningOverlay). */
export { matchesIdentifyTarget };

/**
 * Format a cross-wall Seat Ready or Must-Move interrupt banner payload.
 * Always enforces First + Last Initial privacy masking on player names.
 */
export function formatSeatCallBannerPayload(event, payload) {
  if (!payload || typeof payload !== 'object') return null;
  const kind = String(event || payload.event || '').trim().toLowerCase();
  const rawName = payload.player_name || payload.playerName || '';
  const maskedName = rawName ? displayPlayerName(rawName, false) : '';
  const gameLabel = String(payload.game_label || payload.gameLabel || '').trim();

  if (kind === 'seat_call') {
    const tableNum = payload.table_number ?? payload.tableNumber ?? null;
    const tableText = tableNum !== null && tableNum !== '' ? `TABLE ${String(tableNum).trim()}` : '';
    const who = maskedName || 'NEXT PLAYER';
    const parts = [];
    if (tableText) parts.push(`${who} → ${tableText}`);
    else parts.push(who);
    if (gameLabel) parts.push(gameLabel);
    return {
      kind: 'seat_call',
      badge: 'NOW CALLING',
      headline: parts.join(' · '),
      playerName: maskedName,
      tableNumber: tableNum,
      gameLabel,
    };
  }

  if (kind === 'must_move_call') {
    const fromTbl = payload.from_table ?? payload.fromTable ?? null;
    const toTbl = payload.to_table ?? payload.toTable ?? null;
    if ((fromTbl === null || fromTbl === '') && (toTbl === null || toTbl === '') && !maskedName) {
      return null;
    }
    const routeText = fromTbl !== null && fromTbl !== '' && toTbl !== null && toTbl !== ''
      ? `TABLE ${String(fromTbl).trim()} → TABLE ${String(toTbl).trim()}`
      : (toTbl !== null && toTbl !== '' ? `MOVE TO TABLE ${String(toTbl).trim()}` : `FROM TABLE ${String(fromTbl).trim()}`);
    const parts = [routeText];
    if (maskedName) parts.push(maskedName);
    if (gameLabel) parts.push(gameLabel);
    return {
      kind: 'must_move_call',
      badge: 'MUST-MOVE',
      headline: parts.join(' · '),
      playerName: maskedName,
      fromTable: fromTbl,
      toTable: toTbl,
      gameLabel,
    };
  }

  return null;
}

const TOURNAMENT_MOMENT_META = Object.freeze({
  break: Object.freeze({
    badge: 'TOURNAMENT BREAK',
    defaultHeadline: 'Break Time',
    defaultDetail: 'Players Please Step Away From Tables Until Play Resumes',
    urgent: false,
  }),
  color_up: Object.freeze({
    badge: 'CHIP COLOR-UP',
    defaultHeadline: 'Chip Race & Color-Up',
    defaultDetail: 'Keep All Qualifying Chips Clearly Visible For Floor Staff',
    urgent: false,
  }),
  bubble: Object.freeze({
    badge: 'MONEY BUBBLE',
    defaultHeadline: 'On The Money Bubble',
    defaultDetail: 'One Elimination Remaining Before The Prize Pool',
    urgent: true,
  }),
  hand_for_hand: Object.freeze({
    badge: 'HAND-FOR-HAND',
    defaultHeadline: 'Hand-For-Hand Play Active',
    defaultDetail: 'Dealers Hold Next Deal Until All Tables Complete Current Hand',
    urgent: true,
  }),
  final_table_redraw: Object.freeze({
    badge: 'FINAL TABLE REDRAW',
    defaultHeadline: 'Final Table Seat Redraw',
    defaultDetail: 'Players Please Report To The Tournament Desk For Seat Assignments',
    urgent: false,
  }),
});

/** Format a room-wide Tournament-Moment takeover card payload. */
export function formatTournamentMomentPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const momentType = String(payload.moment || payload.moment_type || payload.type || '').trim().toLowerCase();
  const meta = TOURNAMENT_MOMENT_META[momentType];
  if (!meta) return null;

  const tournamentName = String(payload.tournament_name || payload.tournamentName || '').trim();
  const headline = String(payload.headline || payload.title || '').trim() || meta.defaultHeadline;
  const customMsg = String(payload.message || payload.detail || '').trim();
  let detail = customMsg;
  if (!detail) {
    if (momentType === 'break' && Number(payload.duration_minutes) > 0) {
      detail = `${Number(payload.duration_minutes)} Minute Break${payload.color_up ? ` · ${String(payload.color_up).trim()}` : ''}`;
    } else if (momentType === 'color_up' && payload.color_up) {
      detail = String(payload.color_up).trim();
    } else if (momentType === 'bubble' && Number(payload.players_remaining) > 0 && Number(payload.places_paid) > 0) {
      detail = `${Number(payload.players_remaining)} Players Remaining · ${Number(payload.places_paid)} Places Paid`;
    } else {
      detail = meta.defaultDetail;
    }
  }

  return {
    momentType,
    badge: meta.badge,
    headline,
    detail,
    tournamentName,
    urgent: meta.urgent,
  };
}

/** Format a High Hand Leader or Bad Beat Jackpot celebration overlay payload. */
export function formatCelebrationPayload(event, payload) {
  if (!payload || typeof payload !== 'object') return null;
  const kind = String(event || payload.event || '').trim().toLowerCase();
  const rawPrize = payload.prize_amount ?? payload.prizeAmount ?? payload.amount ?? '';
  const prizeNum = Number(String(rawPrize).replace(/[$,\s]/g, ''));
  const prizeText = Number.isFinite(prizeNum) && prizeNum > 0
    ? `$${prizeNum.toLocaleString('en-US')}`
    : (typeof rawPrize === 'string' ? rawPrize.trim() : '');
  const tableNumber = payload.table_number ?? payload.tableNumber ?? null;

  if (kind === 'high_hand_celebration') {
    const rawName = payload.player_name || payload.playerName || '';
    const playerName = rawName ? displayPlayerName(rawName, false) : '';
    const headline = String(payload.hand || payload.hand_description || payload.headline || 'New Qualifying High Hand').trim();
    return {
      kind: 'high_hand_celebration',
      badge: 'NEW HIGH HAND LEADER',
      headline,
      prizeText,
      playerName,
      tableNumber,
      detail: [playerName, tableNumber ? `Table ${tableNumber}` : ''].filter(Boolean).join(' · '),
      urgent: false,
      dedupeId: payload.id ? `hh:${String(payload.id)}` : `hh:${headline}:${prizeText}`,
    };
  }

  if (kind === 'jackpot_hit') {
    const headline = String(payload.name || payload.headline || 'Bad Beat Jackpot').trim();
    const detail = String(
      payload.message || (tableNumber ? `Table ${tableNumber} · All Qualifying Tables Hold Action For Verification` : 'All Qualifying Tables Hold Action For Floor Verification')
    ).trim();
    return {
      kind: 'jackpot_hit',
      badge: 'BAD BEAT JACKPOT HIT',
      headline,
      prizeText,
      playerName: '',
      tableNumber,
      detail,
      urgent: true,
      dedupeId: payload.id ? `bbj:${String(payload.id)}` : `bbj:${headline}:${prizeText}`,
    };
  }

  return null;
}

export default function TvDisplayShell({
  screenName = '',
  venueId = null,
  venueName = '',
  deviceId = null,
  deviceConfig = null,
  queryOrientation = null,
  queryAmbient = null,
  staleLabel = '',
  isPreview = false,
  disabled = false,
  skipOverlays = false,
  localDisplayPrefs = null,
  children,
}) {
  const [pairingHint, setPairingHint] = useState('');
  const [needsPairing, setNeedsPairing] = useState(false);
  const resetRef = useRef(null);
  useEffect(() => {
    if (disabled || isPreview || skipOverlays) return undefined;
    const need = () => setNeedsPairing(true);
    const recovered = () => setNeedsPairing(false);
    window.addEventListener(TV_NEEDS_PAIRING_EVENT, need);
    window.addEventListener(TV_CREDENTIAL_STORED_EVENT, recovered);
    return () => {
      window.removeEventListener(TV_NEEDS_PAIRING_EVENT, need);
      window.removeEventListener(TV_CREDENTIAL_STORED_EVENT, recovered);
    };
  }, [disabled, isPreview, skipOverlays]);
  // One press of OK on the Fire TV remote opens this TV's code.
  useEffect(() => {
    if (needsPairing) resetRef.current?.focus({ preventScroll: true });
  }, [needsPairing]);
  useEffect(() => {
    if (disabled || isPreview || skipOverlays || window.self !== window.top) return;
    const ua = navigator.userAgent || '';
    if (receiverPlatform(ua).kind === 'browser' && !isTvReceiver()) return;
    const read = () => {
      const saved = getTvCredential();
      const wrongRoom = saved && venueId && String(saved.venue_id) !== String(venueId);
      const otherScreen = saved && deviceId && saved.device_id !== deviceId;
      setPairingHint(wrongRoom || otherScreen ? 'Different TV Assignment' : saved ? '' : 'Unpaired TV');
    };
    read();
    // A pairing recovered after this screen opened must clear the hint.
    window.addEventListener(TV_CREDENTIAL_STORED_EVENT, read);
    return () => window.removeEventListener(TV_CREDENTIAL_STORED_EVENT, read);
  }, [disabled, isPreview, skipOverlays, deviceId, venueId]);
  const orientation = resolveTvOrientation(queryOrientation, deviceConfig);
  const resolvedPrefs = useMemo(
    () => resolveRemoteDisplayPrefs(deviceConfig, localDisplayPrefs),
    [deviceConfig, localDisplayPrefs]
  );
  const deviceConfigRef = useRef(deviceConfig);
  deviceConfigRef.current = deviceConfig;

  // Ambient day/night luminance curve driven by deviceConfig.config.ambient_mode || ?ambient= || 'auto'
  const [urlAmbient, setUrlAmbient] = useState('');
  useIsomorphicLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const a = String(params.get('ambient') || '').trim().toLowerCase();
      setUrlAmbient((prev) => (prev === a ? prev : a));
    } catch { /* ignore */ }
  }, [queryAmbient]);

  const rawAmbientPref = String(
    deviceConfig?.config?.ambient_mode || queryAmbient || urlAmbient || 'auto'
  ).trim().toLowerCase();
  const venueTimeZone = String(
    deviceConfig?.config?.tv_schedule?.timezone || deviceConfig?.timezone || 'America/Chicago'
  ).trim() || 'America/Chicago';

  const [ambientMode, setAmbientMode] = useState(() => (
    disabled ? 'off' : resolveTvAmbientMode({ mode: rawAmbientPref, timeZone: venueTimeZone })
  ));

  useEffect(() => {
    if (disabled) {
      setAmbientMode('off');
      return undefined;
    }
    const updateAmbient = () => {
      const next = resolveTvAmbientMode({ mode: rawAmbientPref, timeZone: venueTimeZone });
      setAmbientMode((prev) => (prev === next ? prev : next));
    };
    updateAmbient();
    if (rawAmbientPref !== 'auto') return undefined;
    const timer = setInterval(updateAmbient, AMBIENT_REFRESH_MS);
    return () => clearInterval(timer);
  }, [disabled, rawAmbientPref, venueTimeZone]);

  // Synchronously size and scale the `_app.js` TV stage BEFORE the first paint
  // and BEFORE child useEffect/ResizeObserver hooks run (e.g. Waitlist row/page
  // calculation), preventing cold-boot layout jumps while the dynamic
  // `TvViewportFitController` chunk finishes loading. Also refits synchronously
  // on window resize so rapid viewport transitions (e.g. 1280x720 -> 320x844
  // or Silk toolbar collapse) never lag behind dynamic chunk hydration.
  const cfgRotationDeg = deviceConfig?.config?.rotation_deg;
  const cfgOverscanPct = deviceConfig?.config?.overscan_pct;
  useIsomorphicLayoutEffect(() => {
    if (disabled || typeof document === 'undefined' || typeof window === 'undefined') return undefined;
    const applyFitNow = () => {
      const viewportEl = document.querySelector('[data-tv-stage-viewport]');
      const canvasEl = document.querySelector('[data-tv-stage-canvas]');
      if (!viewportEl || !canvasEl) return;
      let queryRot = null;
      let queryOver = null;
      try {
        const params = new URLSearchParams(window.location.search || '');
        queryRot = params.get('rotation');
        queryOver = params.get('overscan');
      } catch { /* ignore */ }
      applyTvStageFitToElements({
        viewportEl,
        canvasEl,
        orientation,
        rotationDeg: queryRot != null && queryRot !== '' ? queryRot : cfgRotationDeg,
        overscanPct: queryOver != null && queryOver !== '' ? queryOver : cfgOverscanPct,
        isPreview,
        userAgent: window.navigator?.userAgent || '',
      });
    };
    applyFitNow();
    window.addEventListener('resize', applyFitNow);
    return () => {
      window.removeEventListener('resize', applyFitNow);
    };
  }, [disabled, orientation, isPreview, cfgRotationDeg, cfgOverscanPct]);

  // Client-side freeze & sustained (>20s) blank-screen self-recovery watchdog.
  // Capped at max 2 recoveries/hour in sessionStorage; NEVER fires during preview
  // or automated webdriver runs (e.g. 24-hour soak tests).
  useEffect(() => {
    if (
      disabled ||
      isPreview ||
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof navigator === 'undefined' ||
      navigator.webdriver === true
    ) {
      return undefined;
    }

    let lastTickMs = Date.now();
    let blankSinceMs = null;

    const timer = setInterval(() => {
      const nowMs = Date.now();
      const hidden = document.visibilityState === 'hidden';
      const suppressedOverlay = Boolean(
        document.querySelector('[data-tv-emergency], [data-tv-dimmed], .tv-takeover-card')
      );
      const hasContent = suppressedOverlay || hasVisibleTvStageContent(document);

      const health = evaluateWatchdogHealth({
        nowMs,
        lastHeartbeatMs: lastTickMs,
        blankSinceMs,
        hasVisibleContent: hasContent,
        isHidden: hidden,
        isPreview,
        isWebdriver: Boolean(navigator.webdriver),
        preserveDocument: shouldPreserveTvDocument(document, window),
      });

      lastTickMs = nowMs;
      blankSinceMs = health.nextBlankSinceMs;

      if (health.shouldRecover) {
        let storage = null;
        try { storage = window.sessionStorage; } catch { storage = null; }
        const claim = claimWatchdogRecovery(storage, { nowMs });
        if (claim.allowed) {
          window.location.reload();
        }
      }
    }, WATCHDOG_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [disabled, isPreview]);

  // Periodic OLED burn-in shift step ONLY when burnInShift is enabled
  const [shiftStep, setShiftStep] = useState(0);
  useEffect(() => {
    if (disabled || !resolvedPrefs.burnInShift) {
      setShiftStep(0);
      return undefined;
    }
    const timer = setInterval(() => {
      setShiftStep((prev) => (prev + 1) % 8);
    }, BURN_IN_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [disabled, resolvedPrefs.burnInShift]);

  const containerStyle = useMemo(() => {
    if (disabled) return undefined;
    const style = buildDisplayContainerStyle(resolvedPrefs, shiftStep);
    return Object.keys(style).length > 0 ? { width: '100%', height: '100%', ...style } : undefined;
  }, [disabled, resolvedPrefs, shiftStep]);

  // 5-second Identify TV overlay driven by Realtime `identify` broadcast
  const [identifyInfo, setIdentifyInfo] = useState(null);
  const identifyTimerRef = useRef(null);
  const resolvedDeviceId = deviceId || deviceConfig?.device_id || '';

  // Wave A Interrupt Overlays: Seat Call / Must-Move, Tournament Moment, High Hand / Jackpot Celebration
  const [seatCallBanner, setSeatCallBanner] = useState(null);
  const seatCallTimerRef = useRef(null);

  const [tournamentMoment, setTournamentMoment] = useState(null);
  const momentTimerRef = useRef(null);

  const [celebration, setCelebration] = useState(null);
  const celebrationTimerRef = useRef(null);
  const lastCelebrationRef = useRef({ key: '', at: 0 });

  const hasEmergencyMounted = () => {
    if (typeof document === 'undefined') return false;
    try {
      return Boolean(document.querySelector('[data-tv-emergency]'));
    } catch {
      return false;
    }
  };

  const showSeatCallBanner = useCallback((event, payload, { audioHandled = false } = {}) => {
    if (hasEmergencyMounted()) return;
    const formatted = formatSeatCallBannerPayload(event, payload);
    if (!formatted) return;
    if (seatCallTimerRef.current) clearTimeout(seatCallTimerRef.current);
    setSeatCallBanner(formatted);
    if (!audioHandled) {
      triggerTvAudioAlert(formatted.kind, formatted, deviceConfigRef.current);
    }
    seatCallTimerRef.current = setTimeout(() => {
      seatCallTimerRef.current = null;
      setSeatCallBanner(null);
    }, SEAT_CALL_DURATION_MS);
  }, []);

  const showTournamentMoment = useCallback((payload, { audioHandled = false } = {}) => {
    if (hasEmergencyMounted()) return;
    const formatted = formatTournamentMomentPayload(payload);
    if (!formatted) return;
    if (momentTimerRef.current) clearTimeout(momentTimerRef.current);
    setTournamentMoment(formatted);
    if (!audioHandled) {
      triggerTvAudioAlert('tournament_moment', formatted, deviceConfigRef.current);
    }
    momentTimerRef.current = setTimeout(() => {
      momentTimerRef.current = null;
      setTournamentMoment(null);
    }, TOURNAMENT_MOMENT_DURATION_MS);
  }, []);

  const showCelebrationOverlay = useCallback((event, payload, { audioHandled = false } = {}) => {
    if (hasEmergencyMounted()) return;
    const formatted = formatCelebrationPayload(event, payload);
    if (!formatted) return;
    const now = Date.now();
    if (
      formatted.dedupeId &&
      lastCelebrationRef.current.key === formatted.dedupeId &&
      now - lastCelebrationRef.current.at < 10_000
    ) {
      return;
    }
    lastCelebrationRef.current = { key: formatted.dedupeId, at: now };
    if (celebrationTimerRef.current) clearTimeout(celebrationTimerRef.current);
    setCelebration(formatted);
    if (!audioHandled) {
      triggerTvAudioAlert(formatted.kind, {
        hand: formatted.headline,
        tableNumber: formatted.tableNumber,
        prizeAmount: formatted.prizeText,
        amount: formatted.prizeText,
      }, deviceConfigRef.current);
    }
    celebrationTimerRef.current = setTimeout(() => {
      celebrationTimerRef.current = null;
      setCelebration(null);
    }, CELEBRATION_DURATION_MS);
  }, []);

  useTvRealtime(
    venueId,
    (batch) => {
      const payload = batch?.payload || {};
      if (!matchesIdentifyTarget(payload, resolvedDeviceId)) return;
      if (identifyTimerRef.current) clearTimeout(identifyTimerRef.current);
      const viewport = typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : '';
      setIdentifyInfo({
        deviceName: payload.device_name || deviceConfig?.device_name || screenName || 'Room TV',
        deviceId: resolvedDeviceId || payload.device_id || 'Unpaired Display',
        screen: screenName || deviceConfig?.display_mode || '',
        viewport,
      });
      identifyTimerRef.current = setTimeout(() => {
        identifyTimerRef.current = null;
        setIdentifyInfo(null);
      }, IDENTIFY_DURATION_MS);
    },
    {
      events: ['identify'],
      debounceMs: 50,
      enabled: Boolean(!disabled && !skipOverlays && venueId),
    }
  );

  // Room-wide interrupt banners, tournament moments, and celebration overlays
  useTvRealtime(
    venueId,
    (batch) => {
      const evt = batch?.event || '';
      const payload = batch?.payload || {};
      if (evt === 'seat_call' || evt === 'must_move_call') {
        showSeatCallBanner(evt, payload);
      } else if (evt === 'tournament_moment') {
        showTournamentMoment(payload);
      } else if (evt === 'high_hand_celebration' || evt === 'jackpot_hit') {
        showCelebrationOverlay(evt, payload);
      }
    },
    {
      events: ['seat_call', 'must_move_call', 'tournament_moment', 'high_hand_celebration', 'jackpot_hit'],
      debounceMs: 40,
      enabled: Boolean(!disabled && !skipOverlays && venueId),
    }
  );

  // Same-tab CustomEvent relays so a detecting display tab shows its own celebration/moment immediately
  useEffect(() => {
    if (disabled || skipOverlays || typeof window === 'undefined') return undefined;
    const onCelebration = (ev) => {
      const detail = ev?.detail || {};
      showCelebrationOverlay(detail.event || 'high_hand_celebration', detail, {
        audioHandled: Boolean(detail.audioHandled),
      });
    };
    const onMoment = (ev) => {
      const detail = ev?.detail || {};
      showTournamentMoment(detail, { audioHandled: Boolean(detail.audioHandled) });
    };
    const onSeatCall = (ev) => {
      const detail = ev?.detail || {};
      showSeatCallBanner(detail.event || 'seat_call', detail, {
        audioHandled: Boolean(detail.audioHandled),
      });
    };
    window.addEventListener('commander-tv-celebration', onCelebration);
    window.addEventListener('commander-tv-tournament-moment', onMoment);
    window.addEventListener('commander-tv-seat-call', onSeatCall);
    return () => {
      window.removeEventListener('commander-tv-celebration', onCelebration);
      window.removeEventListener('commander-tv-tournament-moment', onMoment);
      window.removeEventListener('commander-tv-seat-call', onSeatCall);
    };
  }, [disabled, skipOverlays, showCelebrationOverlay, showTournamentMoment, showSeatCallBanner]);

  useEffect(() => () => {
    if (identifyTimerRef.current) {
      clearTimeout(identifyTimerRef.current);
      identifyTimerRef.current = null;
    }
    if (seatCallTimerRef.current) {
      clearTimeout(seatCallTimerRef.current);
      seatCallTimerRef.current = null;
    }
    if (momentTimerRef.current) {
      clearTimeout(momentTimerRef.current);
      momentTimerRef.current = null;
    }
    if (celebrationTimerRef.current) {
      clearTimeout(celebrationTimerRef.current);
      celebrationTimerRef.current = null;
    }
  }, []);

  // Audio autoplay suspended indicator: ONLY when TV audio is explicitly enabled
  const audioPrefs = useMemo(() => getTvAudioPrefs(deviceConfig), [deviceConfig]);
  const secondaryMuted = useMemo(() => isTvSecondaryAudioMuted(deviceConfig), [deviceConfig]);
  const wantsAudio = !disabled && !isPreview && !secondaryMuted && (audioPrefs.audioChimes || audioPrefs.voiceCallouts);
  const [audioSuspended, setAudioSuspended] = useState(false);

  useEffect(() => {
    if (!wantsAudio || typeof window === 'undefined') {
      setAudioSuspended(false);
      return undefined;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return undefined;

    let ctx = null;
    try {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        setAudioSuspended(true);
      } else {
        setAudioSuspended(false);
      }
    } catch {
      return undefined;
    }

    const unlock = () => {
      if (!ctx) return;
      try { armRoomAudio(); } catch { /* ignore */ }
      Promise.resolve(ctx.resume?.())
        .then(() => {
          if (ctx && ctx.state !== 'suspended') setAudioSuspended(false);
        })
        .catch(() => {});
    };

    document.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    document.addEventListener('keydown', unlock, { capture: true, passive: true });

    return () => {
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
      try {
        ctx?.close?.().catch?.(() => {});
      } catch {
        // ignore close errors
      }
    };
  }, [wantsAudio]);

  if (disabled) {
    return <TvErrorBoundary screenName={screenName}>{children}</TvErrorBoundary>;
  }

  return (
    <TvErrorBoundary screenName={screenName}>
      {!isPreview && (
        <Head>
          {/* Keep width=device-width (never a fixed width=1920): Blink/Chromium suppresses
              window.resize, visualViewport.resize, and ResizeObserver when viewport meta locks
              a fixed layout width, which would stall live Fire TV Silk toolbar and HDMI refits.
              Always-desktop 1920x1080 rendering is owned by [data-tv-stage-canvas="scaled"]. */}
          <meta key="viewport" name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        </Head>
      )}
      <TvOrientationFrame orientation={orientation} ambientMode={ambientMode}>
        {containerStyle ? (
          <div data-tv-prefs-frame="1" style={containerStyle}>
            {children}
          </div>
        ) : (
          children
        )}
      </TvOrientationFrame>

      {!skipOverlays && (
        <>
          {needsPairing && !isPreview && (
            <a data-tv-reset="1" ref={resetRef} href={tvPairingUrl({ lost: true, deviceId })} style={{
              position: 'fixed', left: '50%', bottom: '14%', transform: 'translateX(-50%)', zIndex: 60,
              background: '#1054AE', color: '#FFFFFF', padding: '0.7em 1.4em', textAlign: 'center',
              fontSize: 'clamp(18px, 2.4vw, 46px)', fontWeight: 800, textDecoration: 'none', whiteSpace: 'nowrap',
              border: '3px solid #F2F7FF', borderRadius: 14, boxShadow: '0 14px 40px rgba(0,0,0,0.6)',
            }}>Reconnect This TV · Press OK</a>
          )}
          {pairingHint && !needsPairing && !isPreview && (
            <a data-tv-pairing-hint="1" href={tvPairingUrl()} style={{
              position: 'fixed', right: '2%', bottom: '2%', zIndex: 40,
              background: '#071727', color: '#F2F7FF', padding: '0.4em 0.75em',
              fontSize: 'clamp(14px, 1.4vw, 28px)', borderRadius: 8,
            }}>{pairingHint} · Open Commander TV</a>
          )}
          <TvStaleNote label={staleLabel} />
          <TvDimOverlay config={deviceConfig} venueName={venueName || ''} />
          {venueId && <TvTakeoverOverlay venueId={venueId} deviceConfig={deviceConfig} />}
          {venueId && <TvEmergencyOverlay venueId={venueId} venueName={venueName || ''} deviceConfig={deviceConfig} />}
          {venueId && <TvCommissioningOverlay venueId={venueId} deviceId={resolvedDeviceId} deviceConfig={deviceConfig} screenName={screenName} isPreview={isPreview} />}
        </>
      )}

      {/* 6-second cross-wall Seat Ready / Must-Move interrupt banner */}
      {!skipOverlays && seatCallBanner && (
        <div
          role="status"
          aria-live="assertive"
          data-tv-seat-call-banner="1"
          data-tv-seat-call-kind={seatCallBanner.kind}
          className="no-print"
          style={{
            position: 'fixed',
            top: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 112,
            width: 'min(1280px, calc(100vw - 48px))',
            background: '#0A1829',
            border: '3px solid #1054AE',
            borderRadius: 18,
            padding: '18px 28px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 20,
            color: '#FFFFFF',
            boxShadow: '0 18px 48px rgba(0, 0, 0, 0.85)',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 18px',
              borderRadius: 999,
              background: '#1054AE',
              color: '#FFFFFF',
              fontSize: 22,
              fontWeight: 900,
              letterSpacing: 2,
              textTransform: 'uppercase',
              flexShrink: 0,
            }}
          >
            <Megaphone size={22} aria-hidden="true" />
            <span>{seatCallBanner.badge}</span>
          </span>
          <span
            style={{
              fontSize: 34,
              fontWeight: 900,
              lineHeight: 1.15,
              color: '#FFFFFF',
              letterSpacing: 0.5,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {seatCallBanner.headline}
          </span>
        </div>
      )}

      {/* 8-second automatic Tournament-Moment room-wide takeover card */}
      {!skipOverlays && tournamentMoment && (
        <div
          role="status"
          aria-live="assertive"
          data-tv-tournament-moment="1"
          data-tv-moment-type={tournamentMoment.momentType}
          className="no-print"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 114,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(4, 13, 24, 0.88)',
            padding: 32,
          }}
        >
          <div
            style={{
              maxWidth: 1080,
              width: '100%',
              background: tournamentMoment.urgent ? '#3A1420' : '#0A1829',
              border: `4px solid ${tournamentMoment.urgent ? '#EF4444' : '#1054AE'}`,
              borderRadius: 24,
              padding: '44px 52px',
              textAlign: 'center',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.85)',
              color: '#FFFFFF',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 24px',
                borderRadius: 999,
                background: tournamentMoment.urgent ? '#B91C1C' : '#1054AE',
                color: '#FFFFFF',
                fontSize: 22,
                fontWeight: 900,
                letterSpacing: 2.5,
                textTransform: 'uppercase',
                marginBottom: 18,
              }}
            >
              <Clock size={24} aria-hidden="true" />
              <span>{tournamentMoment.badge}</span>
            </div>
            {tournamentMoment.tournamentName && (
              <p style={{ margin: '0 0 10px', fontSize: 24, fontWeight: 700, color: '#BDD0E2', letterSpacing: 1 }}>
                {tournamentMoment.tournamentName}
              </p>
            )}
            <p style={{ margin: '0 0 14px', fontSize: 58, fontWeight: 900, lineHeight: 1.1, color: '#FFFFFF' }}>
              {tournamentMoment.headline}
            </p>
            {tournamentMoment.detail && (
              <p style={{ margin: 0, fontSize: 28, fontWeight: 700, color: '#F2F7FF', lineHeight: 1.3 }}>
                {tournamentMoment.detail}
              </p>
            )}
          </div>
        </div>
      )}

      {/* 8-second GPU-light High Hand Leader & Bad Beat Jackpot celebration overlay */}
      {!skipOverlays && celebration && (
        <div
          role="status"
          aria-live="assertive"
          data-tv-celebration-overlay="1"
          data-tv-celebration-kind={celebration.kind}
          className="no-print cmd-tv-celebration-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 116,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(4, 13, 24, 0.9)',
            padding: 32,
          }}
        >
          <div
            className="cmd-tv-celebration-card"
            style={{
              maxWidth: 1120,
              width: '100%',
              background: celebration.urgent ? '#3A1420' : '#0A1829',
              border: `4px solid ${celebration.urgent ? '#EF4444' : '#1054AE'}`,
              borderRadius: 28,
              padding: '48px 56px',
              textAlign: 'center',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.88)',
              color: '#FFFFFF',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 26px',
                borderRadius: 999,
                background: celebration.urgent ? '#B91C1C' : '#1054AE',
                color: '#FFFFFF',
                fontSize: 22,
                fontWeight: 900,
                letterSpacing: 2.5,
                textTransform: 'uppercase',
                marginBottom: 20,
              }}
            >
              {celebration.urgent ? <Sparkles size={24} aria-hidden="true" /> : <Trophy size={24} aria-hidden="true" />}
              <span>{celebration.badge}</span>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 60, fontWeight: 900, lineHeight: 1.08, color: '#FFFFFF' }}>
              {celebration.headline}
            </p>
            {celebration.prizeText && (
              <p
                style={{
                  margin: '0 0 16px',
                  fontSize: 84,
                  fontWeight: 900,
                  lineHeight: 1,
                  color: '#F2F7FF',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {celebration.prizeText}
              </p>
            )}
            {celebration.detail && (
              <p style={{ margin: 0, fontSize: 28, fontWeight: 700, color: '#BDD0E2' }}>
                {celebration.detail}
              </p>
            )}
          </div>
        </div>
      )}

      {audioSuspended && (
        <div
          role="status"
          data-tv-audio-suspended="1"
          className="no-print"
          style={{
            position: 'fixed',
            bottom: 16,
            left: 16,
            zIndex: 94,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 18px',
            borderRadius: 12,
            background: '#0A1829',
            border: '2px solid #1054AE',
            color: '#FFFFFF',
            fontSize: 18,
            fontWeight: 700,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.65)',
          }}
        >
          <Volume2 size={20} aria-hidden="true" />
          <span>Press OK / Tap To Enable Audio</span>
        </div>
      )}

      {identifyInfo && (
        <div
          role="status"
          aria-live="assertive"
          data-tv-identify-overlay="1"
          className="no-print"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(4, 13, 24, 0.9)',
            padding: 32,
          }}
        >
          <div
            style={{
              maxWidth: 960,
              width: '100%',
              background: '#0A1829',
              border: '4px solid #1054AE',
              borderRadius: 24,
              padding: '44px 48px',
              textAlign: 'center',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.8)',
              color: '#FFFFFF',
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 14, marginBottom: 16, color: '#BDD0E2', fontSize: 24, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase' }}>
              <Tv size={32} aria-hidden="true" />
              <span>Identify Screen</span>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 52, fontWeight: 900, lineHeight: 1.1, color: '#FFFFFF' }}>
              THIS IS: {identifyInfo.deviceName}
            </p>
            <p style={{ margin: 0, fontSize: 24, fontWeight: 700, fontFamily: 'monospace', color: '#BDD0E2' }}>
              {identifyInfo.deviceId}
              {identifyInfo.screen ? ` · ${identifyInfo.screen}` : ''}
              {identifyInfo.viewport ? ` · ${identifyInfo.viewport}` : ''}
            </p>
          </div>
        </div>
      )}
      {/* Floor calls never show on room TVs, except one left unanswered on the Waiting List. */}
      {!skipOverlays && venueId && screenName === 'Waitlist' && (
        <GlobalFloorCallOverlay venueId={venueId} unansweredOnly isPreview={isPreview} />
      )}
    </TvErrorBoundary>
  );
}
