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
 *     zero scrolling (including Fire TV Stick 960x540 fullscreen AND ~960x484
 *     when Amazon Silk's top browser bar is visible).
 *  2. True fullscreen activation (requestFullscreen({ navigationUI: 'hide' })
 *     plus vendor fallbacks) on mount when permitted, on any Fire TV remote
 *     OK/Select/Enter/PlayPause keypress, or on background click/tap.
 *  3. Auto-focused high-contrast Fire TV / Silk fullscreen prompt button that
 *     disappears immediately once fullscreen engages (or auto-hides after 12s
 *     so unattended wall TVs stay completely clean).
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { Maximize2 } from 'lucide-react';
import {
  computeTvViewportFit,
  isFullscreenActive,
  isFullscreenTriggerKey,
  isTvBrowserUserAgent,
  requestElementFullscreen,
  shouldSkipGestureFullscreenTarget,
  supportsFullscreenApi,
} from '../../../lib/commander/tvViewportFit';

const PROMPT_AUTO_HIDE_MS = 12000;
const BLOCKED_NOTICE_HIDE_MS = 8000;

function readLiveViewportSize(viewportEl) {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  const rect = viewportEl?.getBoundingClientRect?.();
  const vv = window.visualViewport;
  const width = Math.round(
    (rect && rect.width > 0 ? rect.width : 0) ||
    (vv && vv.width > 0 ? vv.width : 0) ||
    window.innerWidth ||
    document.documentElement?.clientWidth ||
    0
  );
  const height = Math.round(
    (rect && rect.height > 0 ? rect.height : 0) ||
    (vv && vv.height > 0 ? vv.height : 0) ||
    window.innerHeight ||
    document.documentElement?.clientHeight ||
    0
  );
  return { width, height };
}

function readOrientation(canvasEl, queryOrientation) {
  const q = Array.isArray(queryOrientation) ? queryOrientation[0] : queryOrientation;
  if (String(q || '').trim().toLowerCase() === 'portrait') return 'portrait';
  if (String(q || '').trim().toLowerCase() === 'landscape') return 'landscape';
  const node = canvasEl?.querySelector?.('[data-tv-orientation]');
  const attr = node?.getAttribute?.('data-tv-orientation');
  return String(attr || '').trim().toLowerCase() === 'portrait' ? 'portrait' : 'landscape';
}

export default function TvViewportFitController({
  viewportRef,
  canvasRef,
  isPreview = false,
  queryOrientation = '',
}) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [blockedHint, setBlockedHint] = useState(false);
  const promptBtnRef = useRef(null);
  const hideTimerRef = useRef(null);
  const blockedCheckRef = useRef(null);
  const printingRef = useRef(false);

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

  const applyViewportFit = useCallback(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const viewportEl = viewportRef?.current;
    const canvasEl = canvasRef?.current;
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

    const { width, height } = readLiveViewportSize(viewportEl);
    if (width <= 0 || height <= 0) return;

    const orientation = readOrientation(canvasEl, queryOrientation);
    const fit = computeTvViewportFit({
      viewportWidth: width,
      viewportHeight: height,
      orientation,
      enabled: true,
    });

    canvasEl.dataset.tvStageCanvas = fit.mode === 'scaled' ? 'scaled' : 'native';
    canvasEl.dataset.tvStageOrientation = fit.orientation;
    canvasEl.dataset.tvStageScale = String(fit.scale);
    canvasEl.style.setProperty('--tv-stage-w', `${fit.stageWidth}px`);
    canvasEl.style.setProperty('--tv-stage-h', `${fit.stageHeight}px`);

    if (fit.mode === 'scaled') {
      canvasEl.style.setProperty('--commander-public-viewport', `${fit.stageHeight}px`);
      canvasEl.style.width = `${fit.stageWidth}px`;
      canvasEl.style.height = `${fit.stageHeight}px`;
      canvasEl.style.transform = `scale(${fit.scale})`;
      canvasEl.style.transformOrigin = '0 0';
    } else {
      canvasEl.style.removeProperty('--commander-public-viewport');
      canvasEl.style.width = '100%';
      canvasEl.style.height = '100%';
      canvasEl.style.transform = '';
      canvasEl.style.transformOrigin = '';
    }
  }, [viewportRef, canvasRef, queryOrientation]);

  const enterFullscreen = useCallback(async ({ userInitiated = false } = {}) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return false;
    if (isFullscreenActive(document, window)) {
      setIsFullscreen(true);
      setShowPrompt(false);
      setBlockedHint(false);
      return true;
    }
    const ok = await requestElementFullscreen(document.documentElement);
    const nowFull = ok || isFullscreenActive(document, window);
    if (nowFull) {
      setIsFullscreen(true);
      setShowPrompt(false);
      setBlockedHint(false);
      clearPromptTimers();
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
  }, [applyViewportFit, clearPromptTimers, schedulePromptAutoHide]);

  // 1. Real-time viewport fit lifecycle (zero polling; pure ResizeObserver & events).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;
    const viewportEl = viewportRef?.current;
    const canvasEl = canvasRef?.current;

    html.dataset.tvDisplayActive = '1';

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

    window.addEventListener('resize', scheduleFit);
    window.addEventListener('orientationchange', scheduleFit);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    window.visualViewport?.addEventListener?.('resize', scheduleFit);
    document.addEventListener('fullscreenchange', scheduleFit);
    document.addEventListener('webkitfullscreenchange', scheduleFit);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', scheduleFit);
      window.removeEventListener('orientationchange', scheduleFit);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      window.visualViewport?.removeEventListener?.('resize', scheduleFit);
      document.removeEventListener('fullscreenchange', scheduleFit);
      document.removeEventListener('webkitfullscreenchange', scheduleFit);
      delete html.dataset.tvDisplayActive;
      delete html.dataset.tvFullscreenState;
      if (canvasEl) {
        delete canvasEl.dataset.tvStageCanvas;
        delete canvasEl.dataset.tvStageOrientation;
        delete canvasEl.dataset.tvStageScale;
        canvasEl.style.width = '';
        canvasEl.style.height = '';
        canvasEl.style.transform = '';
        canvasEl.style.transformOrigin = '';
        canvasEl.style.removeProperty('--tv-stage-w');
        canvasEl.style.removeProperty('--tv-stage-h');
        canvasEl.style.removeProperty('--commander-public-viewport');
      }
    };
  }, [viewportRef, canvasRef, applyViewportFit]);

  // 2. Fullscreen sync, mount auto-attempt, and Fire TV remote / gesture triggers.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const html = document.documentElement;

    const syncFullscreenState = () => {
      const full = isFullscreenActive(document, window);
      setIsFullscreen(full);
      html.dataset.tvFullscreenState = full ? 'fullscreen' : 'windowed';
      if (full) {
        setShowPrompt(false);
        setBlockedHint(false);
        clearPromptTimers();
      }
      requestAnimationFrame(applyViewportFit);
      return full;
    };

    const initiallyFull = syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    document.addEventListener('webkitfullscreenchange', syncFullscreenState);

    if (isPreview) {
      return () => {
        document.removeEventListener('fullscreenchange', syncFullscreenState);
        document.removeEventListener('webkitfullscreenchange', syncFullscreenState);
      };
    }

    const canRequest = supportsFullscreenApi(document.documentElement);
    const isTvUa = isTvBrowserUserAgent(window.navigator?.userAgent || '');
    const { width, height } = readLiveViewportSize(viewportRef?.current);
    const isCompactTvViewport = width > height && width > 0 && width <= 1280 && height < 680;

    // Attempt automatic fullscreen on mount ONLY when a real user gesture is
    // already active (e.g. navigating from /commander/displays). On cold loads
    // (such as opening a bookmark in Amazon Silk on Fire TV), browsers reject
    // gestureless fullscreen calls, so surface the auto-focused remote prompt
    // immediately instead and enter fullscreen on the first OK / click gesture.
    const hasUserActivation = Boolean(window.navigator?.userActivation?.isActive);
    if (!initiallyFull && canRequest) {
      if (hasUserActivation) {
        requestElementFullscreen(document.documentElement).then((entered) => {
          const nowFull = entered || syncFullscreenState();
          if (!nowFull && (isTvUa || isCompactTvViewport)) {
            setShowPrompt(true);
            schedulePromptAutoHide(PROMPT_AUTO_HIDE_MS);
          }
        });
      } else if (isTvUa || isCompactTvViewport) {
        setShowPrompt(true);
        schedulePromptAutoHide(PROMPT_AUTO_HIDE_MS);
      }
    }

    const onKeyDown = (event) => {
      if (isFullscreenActive(document, window)) return;
      if (!isFullscreenTriggerKey(event.key)) return;
      if (shouldSkipGestureFullscreenTarget(event.target)) return;
      enterFullscreen({ userInitiated: true });
    };

    const onClick = (event) => {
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
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
    };
  }, [isPreview, viewportRef, applyViewportFit, enterFullscreen, clearPromptTimers, schedulePromptAutoHide]);

  // Auto-focus the fullscreen trigger pill on Fire TV so a single remote OK press activates fullscreen.
  useEffect(() => {
    if (showPrompt && !isFullscreen && promptBtnRef.current) {
      try {
        promptBtnRef.current.focus({ preventScroll: true });
      } catch {
        // ignore focus errors on restricted devices
      }
    }
  }, [showPrompt, isFullscreen]);

  if (isPreview || isFullscreen || !showPrompt) return null;

  return (
    <div
      className="no-print"
      data-tv-fullscreen-prompt="1"
      style={{
        position: 'fixed',
        top: 12,
        right: 14,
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
        data-tv-fullscreen-trigger="1"
        onClick={(e) => {
          e.stopPropagation();
          enterFullscreen({ userInitiated: true });
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          minHeight: 48,
          padding: '10px 18px',
          borderRadius: 12,
          border: '2px solid #F2F7FF',
          background: 'linear-gradient(180deg, #0C55C0 0%, #0B4391 100%)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.28), 0 8px 24px rgba(0,0,0,0.65)',
          color: '#FFFFFF',
          fontSize: 18,
          fontWeight: 800,
          letterSpacing: 0.3,
          cursor: 'pointer',
          lineHeight: 1.2,
        }}
      >
        <Maximize2 size={20} aria-hidden="true" />
        <span>
          {blockedHint
            ? 'Browser Blocked Fullscreen: Use Silk Fullscreen Or Fully Kiosk'
            : 'Press OK For Fullscreen'}
        </span>
      </button>
    </div>
  );
}
