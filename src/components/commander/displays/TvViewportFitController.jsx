/**
 * TvViewportFitController
 *
 * Mounted dynamically (ssr: false) by pages/_app.js on full-screen TV display
 * routes so zero JS weight is added to staff screens' First-Load bundle.
 *
 * Responsibilities:
 *  1. Real-time always-desktop 1920x1080 (or 1080x1920 explicit portrait) stage
 *     fitting via ResizeObserver + visualViewport + resize + fullscreenchange +
 *     orientationchange + [data-tv-orientation] MutationObserver (zero polling).
 *  2. Software 90deg / 270deg GPU portrait rotation (for vertically mounted
 *     wall TVs driven by Fire TV Sticks) and remote per-TV overscan bezel
 *     safe-area calibration (0%..5%), applied live via commander-tv-config.
 *  3. True fullscreen activation + one-press WebAudio/speechSynthesis unlock
 *     via a non-blocking bottom-center pill that never covers top metrics.
 *  4. Dual-layer TV keep-awake engine (Screen Wake Lock + silent looping
 *     H.264/WebM video), low-RAM Fire TV compositor mode (data-tv-low-power),
 *     universal +-4px burn-in pixel orbit, idle cursor auto-hide after 3s, and
 *     once-per-day quiet overnight memory refresh during closed dimmed hours.
 *  5. Fire TV remote quick controls (OK fullscreen+audio, Menu/Info Diagnostic
 *     HUD, Up/Down readability scale boost, Left/Right remote slide nav,
 *     FF/RW refresh) and 10-second full-screen Identify TV flash overlay.
 *  6. Live telemetry publication on window.__commanderTvTelemetry for heartbeat
 *     reporting back to the staff Display Hub.
 */
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Maximize2, RefreshCw, Activity, X, RotateCw, Tv } from 'lucide-react';
import { getSyncedServerNowMs } from '../../../lib/commander/tvClockSync';
import {
  AUDIO_LOCK_EVENT,
  armRoomAudio,
  getAudioUnlockState,
} from '../../../lib/commander/announcementVoices';
import {
  TV_REMOTE_FONT_SCALES,
  applyTvStageFitToElements,
  classifyTvRemoteKey,
  computeOverflowSafeScale,
  measureTvVisibleViewport,
  isFullscreenActive,
  isNativeTvKiosk,
  isPreviewQuery,
  isTvBrowserUserAgent,
  normalizeOverscanPct,
  normalizeTvRotation,
  readLiveTvViewportSize,
  normalizeTvTextScale,
  requestElementFullscreen,
  resolveVisibleViewportSize,
  shouldDeferBrowserFullscreenReload,
  shouldRunQuietOvernightRefresh,
  shouldSkipGestureFullscreenTarget,
  supportsFullscreenApi,
  unlockTvAudio,
} from '../../../lib/commander/tvViewportFit';
import {
  createTvKeepAwake,
  resolveKeepAwakeMediaUrls,
} from '../../../lib/commander/tvKeepAwake';
import {
  classifyTvHealth,
  collectRecentApiLatencies,
  computeLatencyPercentile,
} from '../../../lib/commander/tvDiagnostics';
import { playUrgentFloorCall } from '../../../lib/commander/soundEngine';

const DIAGNOSTICS_INIT_DELAY_MS = 1500;

import { shouldPreserveTvDocument } from '../../../lib/commander/tvFullscreenPolicy';

const PROMPT_AUTO_HIDE_MS = 12000;
const BLOCKED_NOTICE_HIDE_MS = 8000;
const CURSOR_IDLE_MS = 3000;
const SETTLE_REFIT_DELAYS_MS = [150, 500];
const OVERNIGHT_REFRESH_STORAGE_KEY = 'commander_tv_overnight_refresh_date';
const REMOTE_SCALE_STORAGE_KEY = 'commander_tv_remote_scale';
const FULLSCREEN_LOCKED_STORAGE_KEY = 'commander_tv_fullscreen_locked';

function readLiveViewportSize(viewportEl) {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  const rect = viewportEl?.getBoundingClientRect?.();
  const vv = window.visualViewport;
  const visible = resolveVisibleViewportSize({
    visualWidth: vv?.width || 0,
    visualHeight: vv?.height || 0,
    innerWidth: window.innerWidth || 0,
    innerHeight: window.innerHeight || 0,
    clientWidth: document.documentElement?.clientWidth || 0,
    clientHeight: document.documentElement?.clientHeight || 0,
  });
  return measureTvVisibleViewport(rect, {
    width: visible.width,
    height: visible.height,
    offsetLeft: vv?.offsetLeft || 0,
    offsetTop: vv?.offsetTop || 0,
  });
}
function readOrientation(canvasEl, queryOrientation) {
  const q = Array.isArray(queryOrientation) ? queryOrientation[0] : queryOrientation;
  if (String(q || '').trim().toLowerCase() === 'portrait') return 'portrait';
  if (String(q || '').trim().toLowerCase() === 'landscape') return 'landscape';
  const node = canvasEl?.querySelector?.('[data-tv-orientation]');
  const attr = node?.getAttribute?.('data-tv-orientation');
  return String(attr || '').trim().toLowerCase() === 'portrait' ? 'portrait' : 'landscape';
}

function readQueryString(val) {
  return Array.isArray(val) ? String(val[0] || '') : String(val || '');
}

export default function TvViewportFitController({ query = {}, pathname = '', isPreview: isPreviewProp }) {
  const isPreview = isPreviewProp !== undefined ? Boolean(isPreviewProp) : isPreviewQuery(query);
  const queryOrientation = readQueryString(query?.orientation);
  const queryRotation = readQueryString(query?.rotation);
  const queryOverscan = readQueryString(query?.overscan);
  const queryDeviceId = readQueryString(query?.device_id);
  const queryLowPower = readQueryString(query?.low_power);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  // A refused TV shows its Reconnect button (TvDisplayShell); this prompt must not cover it or take OK.
  const [needsPairing, setNeedsPairing] = useState(false);
  useEffect(() => {
    const need = () => setNeedsPairing(true);
    const recovered = () => setNeedsPairing(false);
    window.addEventListener('commander:tv-needs-pairing', need);
    window.addEventListener('commander:tv-credential-stored', recovered);
    return () => {
      window.removeEventListener('commander:tv-needs-pairing', need);
      window.removeEventListener('commander:tv-credential-stored', recovered);
    };
  }, []);
  const [fullscreenLost, setFullscreenLost] = useState(false);
  const [blockedHint, setBlockedHint] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [showHud, setShowHud] = useState(false);
  const [remoteScaleIdx, setRemoteScaleIdx] = useState(0);
  const [identifyBanner, setIdentifyBanner] = useState(null);
  const [calibrationBanner, setCalibrationBanner] = useState(null);
  const [audioTestBanner, setAudioTestBanner] = useState(null);
  const [deviceMeta, setDeviceMeta] = useState({
    deviceId: queryDeviceId,
    deviceName: '',
    displayMode: '',
    rotationDeg: normalizeTvRotation(queryRotation),
    overscanPct: normalizeOverscanPct(queryOverscan),
    dimmed: false,
    tvSchedule: null,
  });
  const [hudStats, setHudStats] = useState({
    viewportW: 0,
    viewportH: 0,
    scale: 1,
    rotationDeg: 0,
    overscanPct: 0,
    wakeLock: 'starting',
    lowPower: false,
    online: true,
  });

  const promptBtnRef = useRef(null);
  const keepAwakeVideoRef = useRef(null);
  const keepAwakeRef = useRef(null);
  const hideTimerRef = useRef(null);
  const blockedCheckRef = useRef(null);
  const relockCheckRef = useRef(null);
  const settleTimersRef = useRef([]);
  const identifyTimerRef = useRef(null);
  const calibrationTimerRef = useRef(null);
  const audioTestTimerRef = useRef(null);
  const mountedAtRef = useRef(Date.now());
  const lastAudioTestNonceRef = useRef(null);
  const lastAudioTestPlayedAtRef = useRef(0);
  const printingRef = useRef(false);
  const fullscreenLockedRef = useRef(false);
  const wasFullscreenRef = useRef(false);
  const deviceMetaRef = useRef(deviceMeta);
  const audioUnlockedRef = useRef(false);
  const remoteScaleIdxRef = useRef(0);
  const lastRemoteTextScaleRef = useRef(null);
  const keepAwakeUrls = useMemo(() => resolveKeepAwakeMediaUrls(), []);

  useEffect(() => {
    deviceMetaRef.current = deviceMeta;
  }, [deviceMeta]);

  useEffect(() => {
    remoteScaleIdxRef.current = remoteScaleIdx;
  }, [remoteScaleIdx]);

  // Keep query params synchronized when Next.js router updates query after mount.
  useEffect(() => {
    setDeviceMeta((prev) => ({
      ...prev,
      deviceId: queryDeviceId || prev.deviceId,
      rotationDeg: queryRotation ? normalizeTvRotation(queryRotation) : prev.rotationDeg,
      overscanPct: queryOverscan ? normalizeOverscanPct(queryOverscan) : prev.overscanPct,
    }));
  }, [queryDeviceId, queryRotation, queryOverscan]);

  const publishTelemetry = useCallback((partial = {}) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const html = document.documentElement;
    const prev = (window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object')
      ? window.__commanderTvTelemetry
      : {};
    const wakeState = html.dataset.tvWakeLock || keepAwakeRef.current?.getState?.()?.mode || prev.wake_lock || 'pending';
    const voiceLockState = getAudioUnlockState();
    const effectiveAudioUnlocked = voiceLockState === 'locked'
      ? false
      : Boolean(audioUnlockedRef.current || prev.audio_unlocked === true || voiceLockState === 'armed');
    const next = {
      ...prev,
      is_fullscreen: isFullscreenActive(document, window),
      wake_lock: wakeState,
      is_fire_tv: isTvBrowserUserAgent(window.navigator?.userAgent || ''),
      audio_unlocked: effectiveAudioUnlocked,
      rotation_deg: deviceMetaRef.current.rotationDeg,
      overscan_pct: deviceMetaRef.current.overscanPct,
      text_scale: Math.round((TV_REMOTE_FONT_SCALES[remoteScaleIdxRef.current] || 1) * 100),
      updated_at: Date.now(),
      ...partial,
    };
    window.__commanderTvTelemetry = next;
  }, []);

  const clearPromptTimers = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (blockedCheckRef.current) {
      clearTimeout(blockedCheckRef.current);
      blockedCheckRef.current = null;
    }
    if (relockCheckRef.current) {
      clearTimeout(relockCheckRef.current);
      relockCheckRef.current = null;
    }
  }, []);

  const clearSettleTimers = useCallback(() => {
    for (const id of settleTimersRef.current) {
      clearTimeout(id);
    }
    settleTimersRef.current = [];
  }, []);

  const schedulePromptAutoHide = useCallback((ms = PROMPT_AUTO_HIDE_MS) => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      setShowPrompt(false);
      setBlockedHint(false);
      hideTimerRef.current = null;
    }, ms);
  }, []);

  const triggerIdentifyOverlay = useCallback((name, id, durationMs = 10000) => {
    const ms = Math.min(20000, Math.max(3000, Number(durationMs) || 10000));
    if (identifyTimerRef.current) clearTimeout(identifyTimerRef.current);
    setIdentifyBanner({
      deviceName: String(name || '').trim() || 'Club Commander TV',
      deviceId: String(id || '').trim() || 'UNPAIRED',
      expiresAt: Date.now() + ms,
    });
    identifyTimerRef.current = setTimeout(() => {
      identifyTimerRef.current = null;
      setIdentifyBanner(null);
    }, ms);
  }, []);

  const applyViewportFit = useCallback(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const html = document.documentElement;
    const viewportEl = document.querySelector('[data-tv-stage-viewport]');
    const canvasEl = document.querySelector('[data-tv-stage-canvas]');
    if (!viewportEl || !canvasEl) return;

    if (!printingRef.current && (window.scrollX !== 0 || window.scrollY !== 0)) {
      try { window.scrollTo(0, 0); } catch { /* ignore */ }
    }

    const orientation = readOrientation(canvasEl, queryOrientation);
    const meta = deviceMetaRef.current;
    const rotDeg = queryRotation ? normalizeTvRotation(queryRotation) : meta.rotationDeg;
    const overscanPct = queryOverscan ? normalizeOverscanPct(queryOverscan) : meta.overscanPct;

    const applied = applyTvStageFitToElements({
      viewportEl,
      canvasEl,
      orientation,
      rotationDeg: rotDeg,
      overscanPct,
      isPreview,
      userAgent: window.navigator?.userAgent || '',
      isPrinting: printingRef.current,
    });
    if (!applied) return;

    const { fit, width, height, offsetX, offsetY, safeInsetPx } = applied;

    if (fit.rotationDeg === 90 || fit.rotationDeg === 270) {
      const orientFrame = canvasEl.querySelector('[data-tv-orientation]');
      if (orientFrame) {
        orientFrame.classList.add('cmd-tv-portrait');
        orientFrame.classList.remove('cmd-tv-landscape');
      }
    }

    // Overflow safety clamp: if dynamic content (wide titles, remote text boost,
    // or live data growth) ever exceeds the stage bounds, clamp scale cleanly
    // so left/right/bottom edges never get cut off.
    let finalScale = fit.scale;
    if (fit.rotationDeg === 0 && fit.mode !== 'disabled') {
      const contentW = canvasEl.scrollWidth || 0;
      const contentH = canvasEl.scrollHeight || 0;
      const safe = computeOverflowSafeScale({
        baseScale: fit.scale,
        stageWidth: fit.stageWidth,
        stageHeight: fit.stageHeight,
        contentWidth: contentW,
        contentHeight: contentH,
        viewportWidth: width,
        viewportHeight: height,
        overscanPct: fit.overscanPct || 0,
        safeInsetPx,
      });
      if (safe) {
        finalScale = safe.scale;
        canvasEl.dataset.tvStageCanvas = 'scaled';
        canvasEl.dataset.tvStageScale = String(safe.scale);
        canvasEl.style.setProperty('--tv-stage-w', `${safe.stageWidth}px`);
        canvasEl.style.setProperty('--tv-stage-h', `${safe.stageHeight}px`);
        canvasEl.style.setProperty('--commander-public-viewport', `${safe.stageHeight}px`);
        canvasEl.style.width = `${safe.stageWidth}px`;
        canvasEl.style.height = `${safe.stageHeight}px`;
        canvasEl.style.transform = `translate(${offsetX}px, ${offsetY}px) ${safe.transform}`;
        canvasEl.style.transformOrigin = '0 0';
      }
    }
    const lowPower = html.dataset.tvLowPower === '1';
    setHudStats((prev) => {
      if (
        prev.viewportW === width &&
        prev.viewportH === height &&
        prev.scale === finalScale &&
        prev.rotationDeg === (fit.rotationDeg || 0) &&
        prev.overscanPct === (fit.overscanPct || 0) &&
        prev.lowPower === lowPower
      ) {
        return prev;
      }
      return {
        ...prev,
        viewportW: width,
        viewportH: height,
        scale: finalScale,
        rotationDeg: fit.rotationDeg || 0,
        overscanPct: fit.overscanPct || 0,
        safeInsetPx,
        wakeLock: html.dataset.tvWakeLock || prev.wakeLock,
        lowPower,
        online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      };
    });

    publishTelemetry({
      stage_scale: finalScale,
      rotation_deg: fit.rotationDeg || 0,
      overscan_pct: fit.overscanPct || 0,
      viewport_w: width,
      viewport_h: height,
    });
  }, [queryOrientation, queryRotation, queryOverscan, isPreview, publishTelemetry]);

  const performAudioUnlock = useCallback(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (audioUnlockedRef.current && getAudioUnlockState() === 'armed') return;
    const ok = unlockTvAudio(window) || armRoomAudio();
    try { armRoomAudio(); } catch { /* ignore */ }
    if (ok) {
      audioUnlockedRef.current = true;
      setAudioUnlocked(true);
      document.documentElement.dataset.tvAudioUnlocked = '1';
      publishTelemetry({ audio_unlocked: true });
    }
  }, [publishTelemetry]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onLockChange = (event) => {
      const nextState = event?.detail?.state || getAudioUnlockState();
      if (nextState === 'armed') {
        audioUnlockedRef.current = true;
        setAudioUnlocked(true);
        publishTelemetry({ audio_unlocked: true });
      } else if (nextState === 'locked') {
        audioUnlockedRef.current = false;
        setAudioUnlocked(false);
        publishTelemetry({ audio_unlocked: false });
      }
    };
    window.addEventListener(AUDIO_LOCK_EVENT, onLockChange);
    return () => window.removeEventListener(AUDIO_LOCK_EVENT, onLockChange);
  }, [publishTelemetry]);

  const scheduleSettledFit = useCallback(() => {
    if (typeof window === 'undefined') return;
    clearSettleTimers();
    applyViewportFit();
    requestAnimationFrame(applyViewportFit);
    settleTimersRef.current = SETTLE_REFIT_DELAYS_MS.map((delayMs) =>
      setTimeout(() => {
        applyViewportFit();
      }, delayMs)
    );
  }, [applyViewportFit, clearSettleTimers]);

  const markFullscreenLocked = useCallback(() => {
    fullscreenLockedRef.current = true;
    wasFullscreenRef.current = true;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.tvFullscreenLocked = '1';
    }
    try {
      sessionStorage.setItem(FULLSCREEN_LOCKED_STORAGE_KEY, '1');
    } catch { /* ignore */ }
  }, []);

  const enterFullscreen = useCallback(async ({ userInitiated = false } = {}) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return false;
    if (userInitiated) performAudioUnlock();
    if (isFullscreenActive(document, window)) {
      markFullscreenLocked();
      setIsFullscreen(true);
      setShowPrompt(false);
      setFullscreenLost(false);
      setBlockedHint(false);
      clearPromptTimers();
      publishTelemetry({ is_fullscreen: true });
      scheduleSettledFit();
      return true;
    }
    await requestElementFullscreen(document.documentElement);
    const nowFull = isFullscreenActive(document, window);
    if (nowFull) {
      markFullscreenLocked();
      setIsFullscreen(true);
      setShowPrompt(false);
      setFullscreenLost(false);
      setBlockedHint(false);
      clearPromptTimers();
      publishTelemetry({ is_fullscreen: true });
      scheduleSettledFit();
      return true;
    }
    if (userInitiated) {
      if (blockedCheckRef.current) clearTimeout(blockedCheckRef.current);
      blockedCheckRef.current = setTimeout(() => {
        blockedCheckRef.current = null;
        if (!isFullscreenActive(document, window)) {
          setBlockedHint(true);
          setShowPrompt(true);
          schedulePromptAutoHide(BLOCKED_NOTICE_HIDE_MS);
        }
      }, 350);
    }
    return false;
  }, [clearPromptTimers, markFullscreenLocked, performAudioUnlock, publishTelemetry, schedulePromptAutoHide, scheduleSettledFit]);

  // 0. Subscribe to live deviceConfig updates & Identify signals from useDisplayHeartbeat.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const applyConfig = (detail) => {
      if (!detail || typeof detail !== 'object') return;
      const cfg = detail.config && typeof detail.config === 'object' ? detail.config : {};
      const nextRot = queryRotation
        ? normalizeTvRotation(queryRotation)
        : normalizeTvRotation(cfg.rotation_deg);
      const nextOver = queryOverscan
        ? normalizeOverscanPct(queryOverscan)
        : normalizeOverscanPct(cfg.overscan_pct);

      const nextMeta = {
        deviceId: detail.device_id || queryDeviceId || deviceMetaRef.current.deviceId,
        deviceName: detail.device_name || deviceMetaRef.current.deviceName,
        displayMode: detail.display_mode || deviceMetaRef.current.displayMode,
        rotationDeg: nextRot,
        overscanPct: nextOver,
        dimmed: Boolean(detail.dimmed),
        tvSchedule: cfg.tv_schedule || null,
      };
      deviceMetaRef.current = nextMeta;
      setDeviceMeta(nextMeta);

      // Apply remote staff-pushed Text Scale (100% / 112% / 125%) when updated
      // from the Display Hub while letting local Fire TV remote Up/Down presses
      // continue working between remote config updates.
      if (cfg.text_scale !== undefined && cfg.text_scale !== null && cfg.text_scale !== '') {
        const nextTextScale = normalizeTvTextScale(cfg.text_scale);
        if (lastRemoteTextScaleRef.current !== nextTextScale) {
          lastRemoteTextScaleRef.current = nextTextScale;
          const targetFactor = nextTextScale === 125 ? 1.25 : nextTextScale === 112 ? 1.12 : 1;
          const targetIdx = TV_REMOTE_FONT_SCALES.indexOf(targetFactor);
          if (targetIdx >= 0 && typeof document !== 'undefined') {
            remoteScaleIdxRef.current = targetIdx;
            setRemoteScaleIdx(targetIdx);
            const htmlEl = document.documentElement;
            htmlEl.style.setProperty('--tv-remote-scale', String(targetFactor));
            htmlEl.dataset.tvRemoteScale = String(targetFactor);
            try { sessionStorage.setItem(REMOTE_SCALE_STORAGE_KEY, String(targetFactor)); } catch { /* ignore */ }
          }
        }
      }

      requestAnimationFrame(applyViewportFit);

      // Handle server-persisted Identify TV flash (identify_until epoch ms, synced against server clock).
      const syncedNowMs = getSyncedServerNowMs();
      const untilMs = Number(cfg.identify_until || 0);
      if (Number.isFinite(untilMs) && untilMs > syncedNowMs + 500) {
        triggerIdentifyOverlay(nextMeta.deviceName, nextMeta.deviceId, untilMs - syncedNowMs);
      }

      // Handle server-persisted Overscan Alignment Grid (calibration_until epoch ms, synced against server clock).
      const calUntilMs = Number(cfg.calibration_until || 0);
      if (Number.isFinite(calUntilMs) && calUntilMs > syncedNowMs + 500) {
        const dur = Math.min(30000, Math.max(3000, calUntilMs - syncedNowMs));
        setCalibrationBanner({ overscanPct: nextMeta.overscanPct, rotationDeg: nextMeta.rotationDeg, deviceName: nextMeta.deviceName || nextMeta.deviceId });
        if (calibrationTimerRef.current) clearTimeout(calibrationTimerRef.current);
        calibrationTimerRef.current = setTimeout(() => {
          setCalibrationBanner(null);
          calibrationTimerRef.current = null;
        }, dur);
      } else if (!cfg.calibration_until) {
        if (calibrationTimerRef.current) {
          clearTimeout(calibrationTimerRef.current);
          calibrationTimerRef.current = null;
        }
        setCalibrationBanner(null);
      }

      // Handle remote Audio Chime Test nonce (fires once per new nonce, with 3s cross-channel dedupe).
      const audioNonce = Number(cfg.audio_test_nonce || 0);
      if (Number.isFinite(audioNonce) && audioNonce > 0) {
        if (lastAudioTestNonceRef.current === null && audioNonce <= mountedAtRef.current) {
          lastAudioTestNonceRef.current = audioNonce;
        } else if (lastAudioTestNonceRef.current !== audioNonce) {
          lastAudioTestNonceRef.current = audioNonce;
          const nowPlayMs = Date.now();
          if (nowPlayMs - lastAudioTestPlayedAtRef.current >= 3000) {
            lastAudioTestPlayedAtRef.current = nowPlayMs;
            try { unlockTvAudio(); } catch { /* ignore */ }
            try { armRoomAudio(); } catch { /* ignore */ }
            try { playUrgentFloorCall({ force: true }); } catch { /* ignore */ }
          }
          setAudioTestBanner({ deviceName: nextMeta.deviceName || nextMeta.deviceId || 'Wall TV', ts: audioNonce });
          if (audioTestTimerRef.current) clearTimeout(audioTestTimerRef.current);
          audioTestTimerRef.current = setTimeout(() => {
            setAudioTestBanner(null);
            audioTestTimerRef.current = null;
          }, 4500);
        }
      }

      // Check once-per-day quiet overnight memory refresh when dimmed + online + quiet.
      // Skip while locked in browser HTML5 fullscreen (Amazon Silk) so the reload
      // never exits fullscreen back to the web address bar; native Kiosk APKs
      // and standalone/windowed displays still refresh cleanly overnight.
      if (
        !isPreview &&
        nextMeta.dimmed &&
        typeof navigator !== 'undefined' &&
        !navigator.webdriver &&
        !shouldDeferBrowserFullscreenReload(document, window)
      ) {
        const hasTakeover = Boolean(document.querySelector('[data-tv-takeover], [data-tv-emergency], .cmd-tv-emergency'));
        let lastKey = '';
        try { lastKey = localStorage.getItem(OVERNIGHT_REFRESH_STORAGE_KEY) || ''; } catch { /* ignore */ }
        const sched = nextMeta.tvSchedule && typeof nextMeta.tvSchedule === 'object' ? nextMeta.tvSchedule : {};
        const closedWindow = sched.closed && typeof sched.closed === 'object' ? sched.closed : {};
        const check = shouldRunQuietOvernightRefresh({
          now: new Date(),
          closedStart: closedWindow.start || sched.dim_start || '',
          closedEnd: closedWindow.end || sched.dim_end || '',
          timeZone: detail.time_zone || sched.timezone || 'America/Chicago',
          lastRefreshDateKey: lastKey,
          isOnline: navigator.onLine !== false,
          isQuiet: !hasTakeover,
          dimmed: nextMeta.dimmed,
        });
        if (check.shouldRefresh && check.dateKey && !shouldPreserveTvDocument(document, window)) {
          try { localStorage.setItem(OVERNIGHT_REFRESH_STORAGE_KEY, check.dateKey); } catch { /* ignore */ }
          window.location.reload();
        }
      }
    };

    // Hydrate immediately from any config fetched before this dynamic chunk mounted.
    const cachedCfg = window.__commanderLastTvConfig;
    if (cachedCfg && typeof cachedCfg === 'object') {
      if (!queryDeviceId || !cachedCfg.device_id || cachedCfg.device_id === queryDeviceId) {
        applyConfig(cachedCfg);
      }
    }

    const onConfigEvent = (event) => applyConfig(event?.detail);
    const onIdentifyEvent = (event) => {
      const payload = event?.detail || {};
      const targetId = payload.device_id ? String(payload.device_id).trim() : '';
      const myId = deviceMetaRef.current.deviceId || queryDeviceId;
      if (targetId && myId && targetId !== myId) return;
      triggerIdentifyOverlay(
        payload.device_name || deviceMetaRef.current.deviceName,
        targetId || myId,
        payload.duration_ms || 10000
      );
    };

    const onCalibrateEvent = (event) => {
      const payload = event?.detail || {};
      const targetId = payload.device_id ? String(payload.device_id).trim() : '';
      const myId = deviceMetaRef.current.deviceId || queryDeviceId;
      if (targetId && myId && targetId !== myId) return;
      if (payload.enabled === false) {
        if (calibrationTimerRef.current) clearTimeout(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
        setCalibrationBanner(null);
        return;
      }
      const dur = Math.min(30000, Math.max(3000, Number(payload.duration_ms) || 20000));
      setCalibrationBanner({
        overscanPct: deviceMetaRef.current.overscanPct,
        rotationDeg: deviceMetaRef.current.rotationDeg,
        deviceName: payload.device_name || deviceMetaRef.current.deviceName || myId || 'Wall TV',
      });
      if (calibrationTimerRef.current) clearTimeout(calibrationTimerRef.current);
      calibrationTimerRef.current = setTimeout(() => {
        setCalibrationBanner(null);
        calibrationTimerRef.current = null;
      }, dur);
    };

    const onAudioTestEvent = (event) => {
      const payload = event?.detail || {};
      const targetId = payload.device_id ? String(payload.device_id).trim() : '';
      const myId = deviceMetaRef.current.deviceId || queryDeviceId;
      if (targetId && myId && targetId !== myId) return;
      const nonce = Number(payload.ts || Date.now());
      if (lastAudioTestNonceRef.current === nonce) return;
      lastAudioTestNonceRef.current = nonce;
      const nowPlayMs = Date.now();
      if (nowPlayMs - lastAudioTestPlayedAtRef.current >= 3000) {
        lastAudioTestPlayedAtRef.current = nowPlayMs;
        try { unlockTvAudio(); } catch { /* ignore */ }
        try { armRoomAudio(); } catch { /* ignore */ }
        try { playUrgentFloorCall({ force: true }); } catch { /* ignore */ }
      }
      setAudioTestBanner({ deviceName: payload.device_name || deviceMetaRef.current.deviceName || myId || 'Wall TV', ts: nonce });
      if (audioTestTimerRef.current) clearTimeout(audioTestTimerRef.current);
      audioTestTimerRef.current = setTimeout(() => {
        setAudioTestBanner(null);
        audioTestTimerRef.current = null;
      }, 4500);
    };

    window.addEventListener('commander-tv-config', onConfigEvent);
    window.addEventListener('commander-tv-identify', onIdentifyEvent);
    window.addEventListener('commander-tv-calibrate', onCalibrateEvent);
    window.addEventListener('commander-tv-audio-test', onAudioTestEvent);
    return () => {
      window.removeEventListener('commander-tv-config', onConfigEvent);
      window.removeEventListener('commander-tv-identify', onIdentifyEvent);
      window.removeEventListener('commander-tv-calibrate', onCalibrateEvent);
      window.removeEventListener('commander-tv-audio-test', onAudioTestEvent);
      if (identifyTimerRef.current) {
        clearTimeout(identifyTimerRef.current);
        identifyTimerRef.current = null;
      }
      if (calibrationTimerRef.current) {
        clearTimeout(calibrationTimerRef.current);
        calibrationTimerRef.current = null;
      }
      if (audioTestTimerRef.current) {
        clearTimeout(audioTestTimerRef.current);
        audioTestTimerRef.current = null;
      }
    };
  }, [applyViewportFit, isPreview, queryDeviceId, queryOverscan, queryRotation, triggerIdentifyOverlay]);

  // 1. Real-time viewport fit lifecycle + low-RAM Fire TV profile + remote font boost.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;
    const viewportEl = document.querySelector('[data-tv-stage-viewport]');
    const canvasEl = document.querySelector('[data-tv-stage-canvas]');

    html.dataset.tvDisplayActive = '1';

    // Ensure viewport-fit=cover + initial-scale=1 on TV displays (prevents Amazon Silk auto-zoom
    // while keeping zero maximum-scale restriction and zero First-Load JS cost in _app.js).
    let createdViewportMeta = null;
    let prevViewportContent = null;
    const existingMeta = document.querySelector('meta[name="viewport"]');
    if (existingMeta) {
      prevViewportContent = existingMeta.getAttribute('content');
      if (!/viewport-fit\s*=\s*cover/i.test(String(prevViewportContent || ''))) {
        existingMeta.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');
      }
    } else if (document.head) {
      createdViewportMeta = document.createElement('meta');
      createdViewportMeta.setAttribute('name', 'viewport');
      createdViewportMeta.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');
      document.head.appendChild(createdViewportMeta);
    }

    // Enable low-RAM compositor profile on Amazon Fire TV / Silk or explicit query flag.
    const lowPower = !isPreview && (
      queryLowPower === '1' ||
      isTvBrowserUserAgent(window.navigator?.userAgent || '')
    );
    if (lowPower) {
      html.dataset.tvLowPower = '1';
    } else {
      delete html.dataset.tvLowPower;
    }

    // Restore local remote font scale if boosted earlier in this TV session.
    try {
      const savedScale = Number(sessionStorage.getItem(REMOTE_SCALE_STORAGE_KEY));
      const idx = TV_REMOTE_FONT_SCALES.indexOf(savedScale);
      if (idx >= 0) {
        setRemoteScaleIdx(idx);
        html.style.setProperty('--tv-remote-scale', String(savedScale));
        html.dataset.tvRemoteScale = String(savedScale);
      }
    } catch { /* ignore */ }

    let rafId = 0;
    const scheduleFit = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        applyViewportFit();
      });
    };

    applyViewportFit();

    const ro = typeof ResizeObserver !== 'undefined' && viewportEl
      ? new ResizeObserver(scheduleFit)
      : null;
    if (ro && viewportEl) ro.observe(viewportEl);

    const mo = typeof MutationObserver !== 'undefined' && canvasEl
      ? new MutationObserver(scheduleFit)
      : null;
    if (mo && canvasEl) {
      mo.observe(canvasEl, {
        attributes: true,
        subtree: true,
        attributeFilter: ['data-tv-orientation'],
      });
    }

    const onBeforePrint = () => {
      printingRef.current = true;
      applyViewportFit();
    };
    const onAfterPrint = () => {
      printingRef.current = false;
      scheduleFit();
    };

    const applyImmediatelyAndSchedule = () => {
      scheduleSettledFit();
    };

    const onVisualViewportScroll = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        try { window.scrollTo(0, 0); } catch { /* ignore */ }
      }
      scheduleSettledFit();
    };

    window.addEventListener('resize', applyImmediatelyAndSchedule);
    window.addEventListener('orientationchange', applyImmediatelyAndSchedule);
    window.addEventListener('focus', applyImmediatelyAndSchedule);
    window.addEventListener('pageshow', applyImmediatelyAndSchedule);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    window.visualViewport?.addEventListener?.('resize', applyImmediatelyAndSchedule);
    window.visualViewport?.addEventListener?.('scroll', onVisualViewportScroll);
    document.addEventListener('fullscreenchange', applyImmediatelyAndSchedule);
    document.addEventListener('webkitfullscreenchange', applyImmediatelyAndSchedule);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      clearSettleTimers();
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', applyImmediatelyAndSchedule);
      window.removeEventListener('orientationchange', applyImmediatelyAndSchedule);
      window.removeEventListener('focus', applyImmediatelyAndSchedule);
      window.removeEventListener('pageshow', applyImmediatelyAndSchedule);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      window.visualViewport?.removeEventListener?.('resize', applyImmediatelyAndSchedule);
      window.visualViewport?.removeEventListener?.('scroll', onVisualViewportScroll);
      document.removeEventListener('fullscreenchange', applyImmediatelyAndSchedule);
      document.removeEventListener('webkitfullscreenchange', applyImmediatelyAndSchedule);
      delete html.dataset.tvDisplayActive;
      if (createdViewportMeta && createdViewportMeta.parentNode) {
        createdViewportMeta.parentNode.removeChild(createdViewportMeta);
      } else if (existingMeta && prevViewportContent !== null) {
        existingMeta.setAttribute('content', prevViewportContent);
      }
      delete html.dataset.tvFullscreenState;
      delete html.dataset.tvFullscreenLocked;
      delete html.dataset.tvLowPower;
      delete html.dataset.tvRotated;
      delete html.dataset.tvRemoteScale;
      delete html.dataset.tvAudioUnlocked;
      html.style.removeProperty('--tv-burnin-x');
      html.style.removeProperty('--tv-burnin-y');
      html.style.removeProperty('--tv-remote-scale');
      if (canvasEl) {
        canvasEl.dataset.tvStageCanvas = 'native';
        delete canvasEl.dataset.tvStageOrientation;
        delete canvasEl.dataset.tvStageScale;
        delete canvasEl.dataset.tvDesktop;
        delete canvasEl.dataset.tvStageRotation;
        delete canvasEl.dataset.tvStageOverscan;
        canvasEl.style.width = '';
        canvasEl.style.height = '';
        canvasEl.style.transform = '';
        canvasEl.style.transformOrigin = '';
        canvasEl.style.removeProperty('--tv-stage-w');
        canvasEl.style.removeProperty('--tv-stage-h');
        canvasEl.style.removeProperty('--commander-public-viewport');
      }
    };
  }, [applyViewportFit, clearSettleTimers, isPreview, queryLowPower, scheduleSettledFit]);

  // Refit cleanly after every SPA route swap (auto-rotate playlist, live-clock handoff).
  useEffect(() => {
    if (isPreview || !pathname) return;
    scheduleSettledFit();
  }, [isPreview, pathname, scheduleSettledFit]);

  // 2. Fullscreen lock persistence, automatic exit recovery, + Fire TV / Smart TV remote quick controls.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;

    // Restore prior session fullscreen lock intent (e.g. across SPA routes or unexpected exit).
    if (!isPreview && !isNativeTvKiosk(window)) {
      try {
        if (sessionStorage.getItem(FULLSCREEN_LOCKED_STORAGE_KEY) === '1') {
          fullscreenLockedRef.current = true;
          html.dataset.tvFullscreenLocked = '1';
        }
      } catch { /* ignore */ }
    }

    const attemptFullscreenRecovery = () => {
      if (isPreview || !fullscreenLockedRef.current || isNativeTvKiosk(window)) return;
      if (isFullscreenActive(document, window)) return;
      if (!supportsFullscreenApi(document.documentElement)) return;
      // Try silent re-entry first (succeeds in trusted kiosk/browser contexts);
      // if the browser requires a fresh gesture, keep the auto-focused re-lock pill visible.
      Promise.resolve(requestElementFullscreen(document.documentElement))
        .catch(() => false)
        .finally(() => {
          if (relockCheckRef.current) clearTimeout(relockCheckRef.current);
          relockCheckRef.current = setTimeout(() => {
            relockCheckRef.current = null;
            if (!isFullscreenActive(document, window) && fullscreenLockedRef.current) {
              setFullscreenLost(true);
              setBlockedHint(false);
              setShowPrompt(true);
              if (hideTimerRef.current) {
                clearTimeout(hideTimerRef.current);
                hideTimerRef.current = null;
              }
            }
          }, 150);
        });
    };

    const syncFullscreenState = () => {
      const full = isFullscreenActive(document, window);
      const exitedFromFullscreen = wasFullscreenRef.current && !full;
      publishTelemetry({ fullscreen_recovery_required: !full && fullscreenLockedRef.current });
      setIsFullscreen(full);
      html.dataset.tvFullscreenState = full ? 'fullscreen' : 'windowed';
      if (full) {
        markFullscreenLocked();
        setShowPrompt(false);
        setFullscreenLost(false);
        setBlockedHint(false);
        clearPromptTimers();
      } else if (exitedFromFullscreen && !isPreview) {
        attemptFullscreenRecovery();
      }
      publishTelemetry({ is_fullscreen: full });
      scheduleSettledFit();
      return full;
    };

    const onVisibilityOrFocusRecovery = () => {
      if (document.visibilityState === 'hidden') return;
      const full = isFullscreenActive(document, window);
      setIsFullscreen(full);
      html.dataset.tvFullscreenState = full ? 'fullscreen' : 'windowed';
      scheduleSettledFit();
      if (!full && fullscreenLockedRef.current && !isPreview) {
        attemptFullscreenRecovery();
      }
    };

    const initiallyFull = syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    document.addEventListener('webkitfullscreenchange', syncFullscreenState);
    document.addEventListener('visibilitychange', onVisibilityOrFocusRecovery);
    window.addEventListener('focus', onVisibilityOrFocusRecovery);
    window.addEventListener('pageshow', onVisibilityOrFocusRecovery);

    if (isPreview) {
      return () => {
        clearPromptTimers();
        document.removeEventListener('fullscreenchange', syncFullscreenState);
        document.removeEventListener('webkitfullscreenchange', syncFullscreenState);
        document.removeEventListener('visibilitychange', onVisibilityOrFocusRecovery);
        window.removeEventListener('focus', onVisibilityOrFocusRecovery);
        window.removeEventListener('pageshow', onVisibilityOrFocusRecovery);
      };
    }

    const canRequest = supportsFullscreenApi(document.documentElement);
    const isTvUa = isTvBrowserUserAgent(window.navigator?.userAgent || '');
    const { width, height } = readLiveTvViewportSize(document.querySelector('[data-tv-stage-viewport]'));
    const isCompactTvViewport = width > height && width > 0 && width <= 1280 && height < 680;

    if (!initiallyFull && canRequest) {
      if (fullscreenLockedRef.current) {
        attemptFullscreenRecovery();
      } else if (isTvUa || isCompactTvViewport) {
        setShowPrompt(true);
        schedulePromptAutoHide(PROMPT_AUTO_HIDE_MS);
      }
    }

    const onKeyDown = (event) => {
      const action = classifyTvRemoteKey(event.key);
      if (event.key === 'Escape') {
        setShowHud(false);
        setShowPrompt(false);
        return;
      }

      if (action === 'hud') {
        if (shouldSkipGestureFullscreenTarget(event.target)) return;
        event.preventDefault();
        setHudStats((prev) => ({
          ...prev,
          wakeLock: html.dataset.tvWakeLock || prev.wakeLock,
          online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
        }));
        setShowHud((prev) => !prev);
        return;
      }

      // If fullscreen was previously locked and reverted, ANY non-Escape remote key
      // immediately re-locks fullscreen cleanly on the first tap.
      if (fullscreenLockedRef.current && !isFullscreenActive(document, window)) {
        if (!shouldSkipGestureFullscreenTarget(event.target)) {
          enterFullscreen({ userInitiated: true });
          if (action === 'fullscreen') return;
        }
      }

      if (!action) return;

      if (action === 'fullscreen') {
        if (isFullscreenActive(document, window)) {
          performAudioUnlock();
          return;
        }
        if (shouldSkipGestureFullscreenTarget(event.target)) return;
        enterFullscreen({ userInitiated: true });
        return;
      }

      if (shouldSkipGestureFullscreenTarget(event.target)) return;

      if (action === 'scale_up' || action === 'scale_down') {
        setRemoteScaleIdx((prev) => {
          const nextIdx = action === 'scale_up'
            ? Math.min(TV_REMOTE_FONT_SCALES.length - 1, prev + 1)
            : Math.max(0, prev - 1);
          const scaleVal = TV_REMOTE_FONT_SCALES[nextIdx];
          remoteScaleIdxRef.current = nextIdx;
          html.style.setProperty('--tv-remote-scale', String(scaleVal));
          html.dataset.tvRemoteScale = String(scaleVal);
          try { sessionStorage.setItem(REMOTE_SCALE_STORAGE_KEY, String(scaleVal)); } catch { /* ignore */ }
          requestAnimationFrame(applyViewportFit);
          return nextIdx;
        });
        return;
      }

      if (action === 'next' || action === 'prev') {
        window.dispatchEvent(new CustomEvent('commander-tv-remote-nav', { detail: { direction: action } }));
        return;
      }

      if (action === 'refresh') {
        window.location.reload();
      }
    };

    const onClick = (event) => {
      performAudioUnlock();
      if (isFullscreenActive(document, window)) return;
      if (shouldSkipGestureFullscreenTarget(event.target)) return;
      enterFullscreen({ userInitiated: true });
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onClick, true);

    return () => {
      clearPromptTimers();
      document.removeEventListener('fullscreenchange', syncFullscreenState);
      document.removeEventListener('webkitfullscreenchange', syncFullscreenState);
      document.removeEventListener('visibilitychange', onVisibilityOrFocusRecovery);
      window.removeEventListener('focus', onVisibilityOrFocusRecovery);
      window.removeEventListener('pageshow', onVisibilityOrFocusRecovery);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [isPreview, applyViewportFit, enterFullscreen, clearPromptTimers, markFullscreenLocked, performAudioUnlock, publishTelemetry, schedulePromptAutoHide, scheduleSettledFit]);

  // 3. Dual-layer never-sleep wake lock (Screen Wake Lock + silent looping video)
  //    on live wall TVs so Fire TV Sticks stay awake indefinitely.
  //    Burn-in pixel-orbit is GPU-composited via CSS keyframes (zero JS intervals).
  useEffect(() => {
    if (isPreview || typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;
    html.dataset.tvBurnInOrbit = '1';
    const engine = createTvKeepAwake({
      doc: document,
      win: window,
      nav: window.navigator,
      videoEl: keepAwakeVideoRef.current,
      onStateChange: (state) => {
        const mode = state?.mode || html.dataset.tvWakeLock || 'pending';
        setHudStats((prev) => (prev.wakeLock === mode ? prev : { ...prev, wakeLock: mode }));
        publishTelemetry({ wake_lock: mode });
      },
    });
    keepAwakeRef.current = engine;
    engine.start();
    publishTelemetry({ wake_lock: engine.getState().mode });
    return () => {
      delete html.dataset.tvBurnInOrbit;
      engine.destroy();
      if (keepAwakeRef.current === engine) keepAwakeRef.current = null;
    };
  }, [isPreview, publishTelemetry]);

  // 4. Idle cursor auto-hide on live non-preview wall TVs (single bounded timer).
  useEffect(() => {
    if (isPreview || typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;
    let idleTimer = null;

    const armIdle = () => {
      delete html.dataset.tvCursorIdle;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimer = null;
        html.dataset.tvCursorIdle = '1';
      }, CURSOR_IDLE_MS);
    };

    armIdle();
    window.addEventListener('pointermove', armIdle, { passive: true });
    window.addEventListener('pointerdown', armIdle, { passive: true });

    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      delete html.dataset.tvCursorIdle;
      window.removeEventListener('pointermove', armIdle);
      window.removeEventListener('pointerdown', armIdle);
    };
  }, [isPreview]);

  // 5. Passive Hardware & Wi-Fi self-diagnostics telemetry (disabled during preview & webdriver soak runs).
  useEffect(() => {
    if (
      isPreview ||
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      navigator.webdriver === true
    ) {
      return undefined;
    }

    let wsReconnects = 0;
    let cancelled = false;
    let fpsRafId = 0;
    let initTimer = null;

    const sampleDiagnostics = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (fpsRafId) {
        cancelAnimationFrame(fpsRafId);
        fpsRafId = 0;
      }

      const started = performance.now();
      let frames = 0;

      const finishSample = (fpsVal) => {
        if (cancelled) return;
        let heapMb = null;
        try {
          const usedBytes = performance?.memory?.usedJSHeapSize;
          if (Number.isFinite(usedBytes) && usedBytes > 0) {
            heapMb = Number((usedBytes / (1024 * 1024)).toFixed(1));
          }
        } catch { /* non-Chromium browsers */ }

        const latencies = collectRecentApiLatencies(performance, 20);
        const apiP95Ms = computeLatencyPercentile(latencies, 95);
        const health = classifyTvHealth({
          fps: fpsVal,
          heapMb,
          wsReconnects,
          apiLatencyP95Ms: apiP95Ms,
        });

        publishTelemetry({
          ...(fpsVal !== null ? { fps: fpsVal } : {}),
          ...(heapMb !== null ? { heap_mb: heapMb } : {}),
          ws_reconnects: wsReconnects,
          ...(apiP95Ms !== null ? { api_p95_ms: apiP95Ms } : {}),
          health_status: health.status,
          degraded_reason: health.reason,
        });
      };

      const step = () => {
        if (cancelled) return;
        frames += 1;
        const elapsed = performance.now() - started;
        if (frames >= 10 || elapsed >= 450) {
          fpsRafId = 0;
          const fpsVal = elapsed > 0 ? Number(Math.min(240, (frames * 1000) / elapsed).toFixed(1)) : null;
          finishSample(fpsVal);
          return;
        }
        fpsRafId = requestAnimationFrame(step);
      };

      if (typeof requestAnimationFrame === 'function') {
        fpsRafId = requestAnimationFrame(step);
      } else {
        finishSample(null);
      }
    };

    const onWsReconnect = () => {
      wsReconnects += 1;
      sampleDiagnostics();
    };
    const onHeartbeatConfig = () => {
      sampleDiagnostics();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') sampleDiagnostics();
    };

    window.addEventListener('commander-tv-ws-reconnect', onWsReconnect);
    window.addEventListener('commander-tv-config', onHeartbeatConfig);
    document.addEventListener('visibilitychange', onVisibility);
    initTimer = setTimeout(() => {
      initTimer = null;
      sampleDiagnostics();
    }, DIAGNOSTICS_INIT_DELAY_MS);

    return () => {
      cancelled = true;
      if (initTimer) clearTimeout(initTimer);
      if (fpsRafId) cancelAnimationFrame(fpsRafId);
      window.removeEventListener('commander-tv-ws-reconnect', onWsReconnect);
      window.removeEventListener('commander-tv-config', onHeartbeatConfig);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isPreview, publishTelemetry]);

  // Auto-focus the fullscreen trigger pill on Fire TV so a single remote OK press activates fullscreen + unlocks audio.
  useEffect(() => {
    if (showPrompt && !needsPairing && !isFullscreen && promptBtnRef.current) {
      try {
        promptBtnRef.current.focus({ preventScroll: true });
      } catch {
        // ignore focus errors on restricted devices
      }
    }
  }, [showPrompt, needsPairing, isFullscreen]);

  if (isPreview) return null;

  const currentFontScalePct = Math.round((TV_REMOTE_FONT_SCALES[remoteScaleIdx] || 1) * 100);

  return (
    <>
      <video
        ref={keepAwakeVideoRef}
        className="no-print"
        data-tv-keep-awake-video="1"
        muted
        loop
        playsInline
        autoPlay
        preload="auto"
        disableRemotePlayback
        aria-hidden="true"
        tabIndex={-1}
        style={{
          position: 'fixed',
          left: 0,
          bottom: 0,
          width: 1,
          height: 1,
          opacity: 0.001,
          pointerEvents: 'none',
          zIndex: -1,
          overflow: 'hidden',
        }}
      >
        <source src={keepAwakeUrls.mp4} type="video/mp4" />
        <source src={keepAwakeUrls.webm} type="video/webm" />
      </video>

      {/* Non-blocking bottom-center fullscreen + audio unlock pill (never covers Next Break or top metrics). */}
      {!isFullscreen && showPrompt && !needsPairing && (
        <div
          className="no-print"
          data-tv-fullscreen-prompt="1"
          style={{
            position: 'fixed',
            bottom: 58,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 95,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            maxWidth: 'calc(100vw - 28px)',
          }}
        >
          <button
            ref={promptBtnRef}
            type="button"
            className="cmd-satin-btn"
            data-variant="primary"
            data-tv-fullscreen-trigger="1"
            onClick={(e) => {
              e.stopPropagation();
              keepAwakeRef.current?.nudge();
              enterFullscreen({ userInitiated: true });
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              minHeight: 48,
              padding: '10px 20px',
              borderRadius: 12,
              border: '2px solid #F2F7FF',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 8px 24px rgba(0,0,0,0.72)',
              color: '#FFFFFF',
              fontSize: 18,
              fontWeight: 800,
              letterSpacing: 0.3,
              cursor: 'pointer',
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
            }}
          >
            <Maximize2 size={20} aria-hidden="true" />
            <span>
              {blockedHint
                ? 'Browser Blocked Fullscreen: Use Silk Fullscreen Or Commander TV App'
                : fullscreenLost
                  ? 'Press OK To Re-Lock Fullscreen'
                  : 'Press OK For Fullscreen & Audio'}
            </span>
          </button>
        </div>
      )}

      {/* Remote Menu / Info Diagnostic HUD */}
      {showHud && (
        <div
          className="no-print"
          data-tv-diagnostic-hud="1"
          role="region"
          aria-label="TV Display Diagnostics"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: 20,
            left: 20,
            zIndex: 105,
            width: 'min(420px, calc(100vw - 40px))',
            background: '#0A1829',
            border: '2px solid #1054AE',
            borderRadius: 16,
            padding: 18,
            color: '#F2F7FF',
            boxShadow: '0 16px 40px rgba(0,0,0,0.8)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 800 }}>
              <Activity size={18} color="#1054AE" aria-hidden="true" />
              <span>TV Display Diagnostics</span>
            </div>
            <button
              type="button"
              className="cmd-satin-btn"
              data-variant="ghost"
              aria-label="Close Diagnostics"
              onClick={() => setShowHud(false)}
              style={{ minHeight: 34, minWidth: 34, padding: '4px 8px', borderRadius: 8 }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13, marginBottom: 14 }}>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Display / Device</div>
              <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {deviceMeta.deviceName || deviceMeta.deviceId || 'Unpaired Wall TV'}
              </div>
            </div>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Fullscreen &amp; Audio</div>
              <div style={{ fontWeight: 700 }}>
                {isFullscreen ? 'Fullscreen' : 'Windowed'} · {audioUnlocked ? 'Audio Ready' : 'Tap OK'}
              </div>
            </div>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Viewport &amp; Scale</div>
              <div style={{ fontWeight: 700 }}>
                {hudStats.viewportW}x{hudStats.viewportH} ({Number(hudStats.scale || 1).toFixed(2)}x)
              </div>
            </div>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Keep-Awake</div>
              <div style={{ fontWeight: 700 }}>{hudStats.wakeLock || 'active'}</div>
            </div>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Rotation &amp; Overscan</div>
              <div style={{ fontWeight: 700 }}>
                {hudStats.rotationDeg}° · {hudStats.overscanPct}% Inset
              </div>
            </div>
            <div style={{ background: '#040D18', padding: '8px 10px', borderRadius: 8, border: '1px solid #354D66' }}>
              <div style={{ color: '#BDD0E2', fontSize: 11 }}>Profile &amp; Zoom</div>
              <div style={{ fontWeight: 700 }}>
                {hudStats.lowPower ? 'Fire TV Lite' : 'Standard'} · {currentFontScalePct}%
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="cmd-satin-btn"
              data-variant="primary"
              data-tv-fullscreen-trigger="1"
              onClick={() => enterFullscreen({ userInitiated: true })}
              style={{ flex: 1, minHeight: 38, padding: '6px 12px', borderRadius: 8, fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <Maximize2 size={14} aria-hidden="true" />
              <span>Fullscreen</span>
            </button>
            <button
              type="button"
              className="cmd-satin-btn"
              data-variant="secondary"
              onClick={() => {
                const nextRot = deviceMetaRef.current.rotationDeg === 0
                  ? 90
                  : deviceMetaRef.current.rotationDeg === 90
                    ? 270
                    : 0;
                deviceMetaRef.current = { ...deviceMetaRef.current, rotationDeg: nextRot };
                setDeviceMeta((prev) => ({ ...prev, rotationDeg: nextRot }));
                requestAnimationFrame(applyViewportFit);
              }}
              style={{ flex: 1, minHeight: 38, padding: '6px 12px', borderRadius: 8, fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <RotateCw size={14} aria-hidden="true" />
              <span>Rotate</span>
            </button>
            <button
              type="button"
              className="cmd-satin-btn"
              data-variant="secondary"
              onClick={() => window.location.reload()}
              style={{ flex: 1, minHeight: 38, padding: '6px 12px', borderRadius: 8, fontSize: 13, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
          <div style={{ marginTop: 10, fontSize: 11, color: '#BDD0E2' }}>
            Remote: OK Fullscreen · Menu/I HUD · Up/Down Text Boost · Left/Right Page · FF Refresh
          </div>
        </div>
      )}

      {/* Precision Overscan Safe-Area Alignment Grid Overlay (1%..5% bezel rulers) */}
      {calibrationBanner && (
        <div
          className="no-print"
          data-tv-calibration-grid="1"
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 118,
            pointerEvents: 'none',
            background: 'rgba(4, 13, 24, 0.35)',
          }}
        >
          {[1, 2, 3, 4, 5].map((pct) => {
            const active = Math.abs((Number(calibrationBanner.overscanPct) || 0) - pct) < 0.26;
            return (
              <div
                key={pct}
                style={{
                  position: 'fixed',
                  inset: `${pct}%`,
                  border: active ? '3px solid #1054AE' : '1px dashed rgba(242, 247, 255, 0.55)',
                  borderRadius: 4,
                  boxSizing: 'border-box',
                }}
              >
                <span style={{
                  position: 'absolute',
                  top: 4,
                  left: 8,
                  padding: '2px 6px',
                  borderRadius: 4,
                  background: active ? '#285681' : '#0A1829',
                  color: '#FFFFFF',
                  fontSize: 12,
                  fontWeight: 800,
                  fontFamily: 'monospace',
                }}>
                  {pct}%{active ? ' ACTIVE' : ''}
                </span>
              </div>
            );
          })}
          <div style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            background: '#040D18',
            border: '2px solid #1054AE',
            borderRadius: 16,
            padding: '16px 28px',
            textAlign: 'center',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.7)',
          }}>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', color: '#BDD0E2' }}>
              Overscan Calibration Grid
            </div>
            <div style={{ fontSize: 28, fontWeight: 900, color: '#FFFFFF', marginTop: 4 }}>
              {calibrationBanner.deviceName}
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#F2F7FF', marginTop: 6, fontFamily: 'monospace' }}>
              Overscan: {calibrationBanner.overscanPct}% · Rotation: {calibrationBanner.rotationDeg}° · {hudStats.viewportW}x{hudStats.viewportH}
            </div>
          </div>
        </div>
      )}

      {/* Remote Audio Chime Test Pill */}
      {audioTestBanner && (
        <div
          className="no-print"
          data-tv-audio-test-banner="1"
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            top: 28,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 119,
            background: '#0A1829',
            border: '2px solid #1054AE',
            borderRadius: 999,
            padding: '12px 26px',
            color: '#FFFFFF',
            fontSize: 18,
            fontWeight: 800,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.65)',
          }}
        >
          Audio Chime Test Playing · {audioTestBanner.deviceName}
        </div>
      )}

      {/* Full-Screen Identify TV Flash Overlay (triggered from Staff Display Hub) */}
      {identifyBanner && (
        <div
          className="no-print"
          data-tv-identify-overlay="1"
          role="alert"
          aria-live="assertive"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            background: '#040D18',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: 40,
            border: '10px solid #1054AE',
          }}
        >
          <Tv size={72} color="#1054AE" aria-hidden="true" style={{ marginBottom: 18 }} />
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 4, textTransform: 'uppercase', color: '#BDD0E2', marginBottom: 12 }}>
            Identify Wall TV
          </div>
          <div style={{ fontSize: 'clamp(42px, 6vw, 84px)', fontWeight: 900, color: '#FFFFFF', lineHeight: 1.05, marginBottom: 16 }}>
            {identifyBanner.deviceName}
          </div>
          <div style={{ fontSize: 'clamp(22px, 3vw, 38px)', fontWeight: 700, color: '#F2F7FF', background: '#0A1829', border: '2px solid #1054AE', borderRadius: 12, padding: '10px 24px', fontFamily: 'monospace' }}>
            ID: {identifyBanner.deviceId}
          </div>
        </div>
      )}
    </>
  );
}
