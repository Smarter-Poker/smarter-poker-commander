/**
 * TvViewportFitController
 *
 * Mounted dynamically (ssr: false) by pages/_app.js on full-screen TV display
 * routes so zero JS weight is added to staff screens' First-Load bundle.
 *
 * Responsibilities:
 *  1. Real-time viewport measurement (ResizeObserver + visualViewport + resize
 *     + fullscreenchange + orientationchange) that dynamically scales the TV
 *     canvas to fit 100% of any screen size edge-to-edge with zero clipping and
 *     zero scrolling (Fire TV Stick 960x540 / ~960x484 Silk toolbar, 720p,
 *     1080p native, 4K, portrait wall TVs).
 *  2. Software 90deg / 270deg GPU portrait rotation (for vertically mounted
 *     wall TVs driven by Fire TV Sticks) and remote per-TV overscan bezel
 *     safe-area calibration (0%..5%), applied live via commander-tv-config.
 *  3. True fullscreen activation + one-press WebAudio/speechSynthesis unlock
 *     via a non-blocking bottom-center pill that never covers top metrics.
 *  4. Dual-layer TV keep-awake engine (Screen Wake Lock + silent looping
 *     H.264/WebM video), low-RAM Fire TV compositor mode (data-tv-low-power),
 *     universal +-4px burn-in pixel orbit, and once-per-day quiet overnight
 *     memory refresh during closed dimmed hours.
 *  5. Fire TV remote quick controls (OK fullscreen+audio, Menu/Info Diagnostic
 *     HUD, Up/Down readability scale boost, Left/Right remote slide nav,
 *     FF/RW refresh) and 10-second full-screen Identify TV flash overlay.
 *  6. Live telemetry publication on window.__commanderTvTelemetry for heartbeat
 *     reporting back to the staff Display Hub.
 */
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Maximize2, RefreshCw, Activity, X, RotateCw, Tv } from 'lucide-react';
import {
  TV_REMOTE_FONT_SCALES,
  classifyTvRemoteKey,
  computeTvViewportFit,
  measureTvVisibleViewport,
  isFullscreenActive,
  isPreviewQuery,
  isTvBrowserUserAgent,
  normalizeOverscanPct,
  normalizeTvRotation,
  requestElementFullscreen,
  shouldRunQuietOvernightRefresh,
  shouldSkipGestureFullscreenTarget,
  supportsFullscreenApi,
  unlockTvAudio,
} from '../../../lib/commander/tvViewportFit';
import {
  createTvKeepAwake,
  resolveKeepAwakeMediaUrls,
} from '../../../lib/commander/tvKeepAwake';

import { shouldPreserveTvDocument } from '../../../lib/commander/tvFullscreenPolicy';

const PROMPT_AUTO_HIDE_MS = 12000;
const BLOCKED_NOTICE_HIDE_MS = 8000;
const OVERNIGHT_REFRESH_STORAGE_KEY = 'commander_tv_overnight_refresh_date';
const REMOTE_SCALE_STORAGE_KEY = 'commander_tv_remote_scale';

function readLiveViewportSize(viewportEl) {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  return measureTvVisibleViewport(viewportEl?.getBoundingClientRect?.(), {
    width: window.visualViewport?.width || window.innerWidth || document.documentElement?.clientWidth,
    height: window.visualViewport?.height || window.innerHeight || document.documentElement?.clientHeight,
    offsetLeft: window.visualViewport?.offsetLeft || 0,
    offsetTop: window.visualViewport?.offsetTop || 0,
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

export default function TvViewportFitController({ query = {} }) {
  const isPreview = isPreviewQuery(query);
  const queryOrientation = readQueryString(query?.orientation);
  const queryRotation = readQueryString(query?.rotation);
  const queryOverscan = readQueryString(query?.overscan);
  const queryDeviceId = readQueryString(query?.device_id);
  const queryLowPower = readQueryString(query?.low_power);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [blockedHint, setBlockedHint] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [showHud, setShowHud] = useState(false);
  const [remoteScaleIdx, setRemoteScaleIdx] = useState(0);
  const [identifyBanner, setIdentifyBanner] = useState(null);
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
  const identifyTimerRef = useRef(null);
  const printingRef = useRef(false);
  const deviceMetaRef = useRef(deviceMeta);
  const audioUnlockedRef = useRef(false);
  const keepAwakeUrls = useMemo(() => resolveKeepAwakeMediaUrls(), []);

  useEffect(() => {
    deviceMetaRef.current = deviceMeta;
  }, [deviceMeta]);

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
    const next = {
      ...prev,
      is_fullscreen: isFullscreenActive(document, window),
      wake_lock: wakeState,
      is_fire_tv: isTvBrowserUserAgent(window.navigator?.userAgent || ''),
      audio_unlocked: audioUnlockedRef.current,
      rotation_deg: deviceMetaRef.current.rotationDeg,
      overscan_pct: deviceMetaRef.current.overscanPct,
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

    if (printingRef.current) {
      canvasEl.dataset.tvStageCanvas = 'native';
      canvasEl.style.width = '';
      canvasEl.style.height = '';
      canvasEl.style.transform = '';
      canvasEl.style.transformOrigin = '';
      canvasEl.style.removeProperty('--tv-stage-w');
      canvasEl.style.removeProperty('--tv-stage-h');
      canvasEl.style.removeProperty('--commander-public-viewport');
      return;
    }

    const { width, height, offsetX, offsetY } = readLiveViewportSize(viewportEl);
    if (width <= 0 || height <= 0) return;

    const orientation = readOrientation(canvasEl, queryOrientation);
    const meta = deviceMetaRef.current;
    const rotDeg = queryRotation ? normalizeTvRotation(queryRotation) : meta.rotationDeg;
    const overscanPct = queryOverscan ? normalizeOverscanPct(queryOverscan) : meta.overscanPct;
    const isBelowHeader = viewportEl.dataset.tvStageViewport === 'below-header';

    const responsivePortrait = height > width && rotDeg === 0 && orientation !== 'portrait';
    const safeInsetPx = isPreview || responsivePortrait ? 0 : 4 * Math.max(1, width / 1920, height / 1080);
    const fit = isBelowHeader && safeInsetPx === 0 && width >= 1920 && rotDeg === 0 && overscanPct === 0
      ? {
          mode: 'native',
          scale: 1,
          stageWidth: width,
          stageHeight: height,
          orientation,
          rotationDeg: 0,
          overscanPct: 0,
          transform: '',
        }
      : computeTvViewportFit({
          viewportWidth: width,
          viewportHeight: height,
          orientation,
          rotationDeg: rotDeg,
          overscanPct,
          safeInsetPx,
          enabled: true,
        });

    canvasEl.dataset.tvStageCanvas = fit.mode === 'scaled' ? 'scaled' : 'native';
    canvasEl.dataset.tvStageOrientation = fit.orientation;
    canvasEl.dataset.tvStageScale = String(fit.scale);
    canvasEl.dataset.tvStageRotation = String(fit.rotationDeg || 0);
    canvasEl.dataset.tvStageOverscan = String(fit.overscanPct || 0);
    canvasEl.style.setProperty('--tv-stage-w', `${fit.stageWidth}px`);
    canvasEl.style.setProperty('--tv-stage-h', `${fit.stageHeight}px`);

    if (fit.rotationDeg === 90 || fit.rotationDeg === 270) {
      html.dataset.tvRotated = String(fit.rotationDeg);
    } else {
      delete html.dataset.tvRotated;
    }

    if (fit.mode === 'scaled') {
      canvasEl.style.setProperty('--commander-public-viewport', `${fit.stageHeight}px`);
      canvasEl.style.width = `${fit.stageWidth}px`;
      canvasEl.style.height = `${fit.stageHeight}px`;
      canvasEl.style.transform = `translate(${offsetX}px, ${offsetY}px) ${fit.transform || `scale(${fit.scale})`}`;
      canvasEl.style.transformOrigin = '0 0';
    } else {
      canvasEl.style.removeProperty('--commander-public-viewport');
      canvasEl.style.width = '100%';
      canvasEl.style.height = '100%';
      canvasEl.style.transform = '';
      canvasEl.style.transformOrigin = '';
    }

    const lowPower = html.dataset.tvLowPower === '1';
    setHudStats((prev) => {
      if (
        prev.viewportW === width &&
        prev.viewportH === height &&
        prev.scale === fit.scale &&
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
        scale: fit.scale,
        rotationDeg: fit.rotationDeg || 0,
        overscanPct: fit.overscanPct || 0,
        wakeLock: html.dataset.tvWakeLock || prev.wakeLock,
        lowPower,
        online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      };
    });

    publishTelemetry({
      stage_scale: fit.scale,
      rotation_deg: fit.rotationDeg || 0,
      overscan_pct: fit.overscanPct || 0,
      viewport_w: width,
      viewport_h: height,
    });
  }, [queryOrientation, queryRotation, queryOverscan, publishTelemetry, isPreview]);

  const performAudioUnlock = useCallback(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (audioUnlockedRef.current) return;
    const ok = unlockTvAudio(window);
    if (ok) {
      audioUnlockedRef.current = true;
      setAudioUnlocked(true);
      document.documentElement.dataset.tvAudioUnlocked = '1';
      publishTelemetry({ audio_unlocked: true });
    }
  }, [publishTelemetry]);

  const enterFullscreen = useCallback(async ({ userInitiated = false } = {}) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return false;
    if (userInitiated) performAudioUnlock();
    if (isFullscreenActive(document, window)) {
      setIsFullscreen(true);
      setShowPrompt(false);
      setBlockedHint(false);
      publishTelemetry({ is_fullscreen: true });
      return true;
    }
    await requestElementFullscreen(document.documentElement);
    const nowFull = isFullscreenActive(document, window);
    if (nowFull) {
      setIsFullscreen(true);
      setShowPrompt(false);
      setBlockedHint(false);
      clearPromptTimers();
      publishTelemetry({ is_fullscreen: true });
      requestAnimationFrame(applyViewportFit);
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
  }, [applyViewportFit, clearPromptTimers, performAudioUnlock, publishTelemetry, schedulePromptAutoHide]);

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
      requestAnimationFrame(applyViewportFit);

      // Handle server-persisted Identify TV flash (identify_until epoch ms).
      const untilMs = Number(cfg.identify_until || 0);
      if (Number.isFinite(untilMs) && untilMs > Date.now() + 500) {
        triggerIdentifyOverlay(nextMeta.deviceName, nextMeta.deviceId, untilMs - Date.now());
      }

      // Check once-per-day quiet overnight memory refresh when dimmed + online + quiet.
      if (!isPreview && nextMeta.dimmed && typeof navigator !== 'undefined' && !navigator.webdriver) {
        const hasTakeover = Boolean(document.querySelector('[data-tv-takeover], [data-tv-emergency], .cmd-tv-emergency'));
        let lastKey = '';
        try { lastKey = localStorage.getItem(OVERNIGHT_REFRESH_STORAGE_KEY) || ''; } catch { /* ignore */ }
        const sched = nextMeta.tvSchedule && typeof nextMeta.tvSchedule === 'object' ? nextMeta.tvSchedule : {};
        const check = shouldRunQuietOvernightRefresh({
          now: new Date(),
          closedStart: sched.dim_start || '',
          closedEnd: sched.dim_end || '',
          timeZone: sched.timezone || 'America/Chicago',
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

    window.addEventListener('commander-tv-config', onConfigEvent);
    window.addEventListener('commander-tv-identify', onIdentifyEvent);
    return () => {
      window.removeEventListener('commander-tv-config', onConfigEvent);
      window.removeEventListener('commander-tv-identify', onIdentifyEvent);
      if (identifyTimerRef.current) {
        clearTimeout(identifyTimerRef.current);
        identifyTimerRef.current = null;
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
      applyViewportFit();
      scheduleFit();
    };

    window.addEventListener('resize', applyImmediatelyAndSchedule);
    window.addEventListener('orientationchange', scheduleFit);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    window.visualViewport?.addEventListener?.('resize', applyImmediatelyAndSchedule);
    window.visualViewport?.addEventListener?.('scroll', applyImmediatelyAndSchedule);
    document.addEventListener('fullscreenchange', scheduleFit);
    document.addEventListener('webkitfullscreenchange', scheduleFit);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', applyImmediatelyAndSchedule);
      window.removeEventListener('orientationchange', scheduleFit);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      window.visualViewport?.removeEventListener?.('resize', applyImmediatelyAndSchedule);
      window.visualViewport?.removeEventListener?.('scroll', applyImmediatelyAndSchedule);
      document.removeEventListener('fullscreenchange', scheduleFit);
      document.removeEventListener('webkitfullscreenchange', scheduleFit);
      delete html.dataset.tvDisplayActive;
      delete html.dataset.tvFullscreenState;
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
  }, [applyViewportFit, isPreview, queryLowPower]);

  // 2. Fullscreen sync + Fire TV remote quick controls (OK, Menu HUD, Up/Down scale, Left/Right nav, FF/RW refresh).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;

    const syncFullscreenState = () => {
      const full = isFullscreenActive(document, window);
      publishTelemetry({ fullscreen_recovery_required: !full && html.dataset.tvWasFullscreen === '1' });
      setIsFullscreen(full);
      html.dataset.tvFullscreenState = full ? 'fullscreen' : 'windowed';
      if (!full && html.dataset.tvWasFullscreen === '1') setShowPrompt(true);
      if (full) {
        html.dataset.tvWasFullscreen = '1';
        setShowPrompt(false);
        setBlockedHint(false);
        clearPromptTimers();
      }
      publishTelemetry({ is_fullscreen: full });
      requestAnimationFrame(applyViewportFit);
      return full;
    };

    const initiallyFull = syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    document.addEventListener('webkitfullscreenchange', syncFullscreenState);
    window.addEventListener('pageshow', syncFullscreenState);
    window.addEventListener('focus', syncFullscreenState);
    document.addEventListener('visibilitychange', syncFullscreenState);

    if (isPreview) {
      return () => {
        document.removeEventListener('fullscreenchange', syncFullscreenState);
        document.removeEventListener('webkitfullscreenchange', syncFullscreenState);
      window.removeEventListener('pageshow', syncFullscreenState);
      window.removeEventListener('focus', syncFullscreenState);
      document.removeEventListener('visibilitychange', syncFullscreenState);
      };
    }

    const canRequest = supportsFullscreenApi(document.documentElement);
    const isTvUa = isTvBrowserUserAgent(window.navigator?.userAgent || '');
    const { width, height } = readLiveViewportSize(document.querySelector('[data-tv-stage-viewport]'));
    const isCompactTvViewport = width > height && width > 0 && width <= 1280 && height < 680;

    if (!initiallyFull && canRequest && (isTvUa || isCompactTvViewport)) {
      setShowPrompt(true);
      schedulePromptAutoHide(PROMPT_AUTO_HIDE_MS);
    }

    const onKeyDown = (event) => {
      const action = classifyTvRemoteKey(event.key);
      if (!action) {
        if (event.key === 'Escape') setShowHud(false);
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
          html.style.setProperty('--tv-remote-scale', String(scaleVal));
          html.dataset.tvRemoteScale = String(scaleVal);
          try { sessionStorage.setItem(REMOTE_SCALE_STORAGE_KEY, String(scaleVal)); } catch { /* ignore */ }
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
      window.removeEventListener('pageshow', syncFullscreenState);
      window.removeEventListener('focus', syncFullscreenState);
      document.removeEventListener('visibilitychange', syncFullscreenState);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [isPreview, applyViewportFit, enterFullscreen, clearPromptTimers, performAudioUnlock, publishTelemetry, schedulePromptAutoHide]);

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

  // Auto-focus the fullscreen trigger pill on Fire TV so a single remote OK press activates fullscreen + unlocks audio.
  useEffect(() => {
    if (showPrompt && !isFullscreen && promptBtnRef.current) {
      try {
        promptBtnRef.current.focus({ preventScroll: true });
      } catch {
        // ignore focus errors on restricted devices
      }
    }
  }, [showPrompt, isFullscreen]);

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
      {!isFullscreen && showPrompt && (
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
