/**
 * TvDisplayShell
 *
 * Unified wall-TV runtime shell shared by all 13 Club Commander TV display
 * pages. Consolidates:
 *  - Dark-themed TvErrorBoundary (zero permanent white crash screens)
 *  - TvOrientationFrame (landscape 16:9 / portrait 9:16)
 *  - Universal remote displayPrefs (overscan safe-area, high-contrast, OLED
 *    2px burn-in pixel-shift orbit from deviceConfig.config.display_prefs)
 *  - Outside-frame overlays: TvStaleNote, TvDimOverlay, TvTakeoverOverlay,
 *    TvEmergencyOverlay (never clipped/rotated by portrait transforms)
 *  - 5-second high-contrast "Identify TV" Realtime overlay (`identify` event)
 *  - Subtle audio autoplay-suspended pill shown ONLY when opt-in TV audio is
 *    enabled for this device and Web Audio is suspended until a gesture.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import { Volume2, Tv } from 'lucide-react';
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
import { getTvAudioPrefs, isTvSecondaryAudioMuted } from '../../../lib/commander/tvAudio';
import { useTvRealtime } from '../../../lib/commander/tvRealtime';
import { applyTvStageFitToElements } from '../../../lib/commander/tvViewportFit';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const TvTakeoverOverlay = dynamic(() => import('./TvTakeoverOverlay'), { ssr: false });
const TvEmergencyOverlay = dynamic(() => import('./TvEmergencyOverlay'), { ssr: false });
const TvCommissioningOverlay = dynamic(() => import('./TvCommissioningOverlay'), { ssr: false });

const IDENTIFY_DURATION_MS = 5000;
const BURN_IN_INTERVAL_MS = 5 * 60 * 1000;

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

/** True when an Identify TV Realtime payload targets this display. */
export function matchesIdentifyTarget(payload, deviceId) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.all === true) return true;
  const target = String(payload.device_id || '').trim();
  if (!target) return true;
  return Boolean(deviceId) && target === String(deviceId).trim();
}

export default function TvDisplayShell({
  screenName = '',
  venueId = null,
  venueName = '',
  deviceId = null,
  deviceConfig = null,
  queryOrientation = null,
  staleLabel = '',
  isPreview = false,
  disabled = false,
  skipOverlays = false,
  localDisplayPrefs = null,
  children,
}) {
  const orientation = resolveTvOrientation(queryOrientation, deviceConfig);
  const resolvedPrefs = useMemo(
    () => resolveRemoteDisplayPrefs(deviceConfig, localDisplayPrefs),
    [deviceConfig, localDisplayPrefs]
  );

  // Synchronously size and scale the `_app.js` TV stage BEFORE the first paint
  // and BEFORE child useEffect/ResizeObserver hooks run (e.g. Waitlist row/page
  // calculation), preventing cold-boot layout jumps while the dynamic
  // `TvViewportFitController` chunk finishes loading.
  const cfgRotationDeg = deviceConfig?.config?.rotation_deg;
  const cfgOverscanPct = deviceConfig?.config?.overscan_pct;
  useIsomorphicLayoutEffect(() => {
    if (disabled || typeof document === 'undefined' || typeof window === 'undefined') return;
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
  }, [disabled, orientation, isPreview, cfgRotationDeg, cfgOverscanPct]);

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

  useEffect(() => () => {
    if (identifyTimerRef.current) {
      clearTimeout(identifyTimerRef.current);
      identifyTimerRef.current = null;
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
          <meta key="viewport" name="viewport" content="width=1920, viewport-fit=cover" />
        </Head>
      )}
      <TvOrientationFrame orientation={orientation}>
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
          <TvStaleNote label={staleLabel} />
          <TvDimOverlay config={deviceConfig} />
          {venueId && <TvTakeoverOverlay venueId={venueId} deviceConfig={deviceConfig} />}
          {venueId && <TvEmergencyOverlay venueId={venueId} venueName={venueName || ''} />}
          {venueId && <TvCommissioningOverlay venueId={venueId} deviceId={resolvedDeviceId} deviceConfig={deviceConfig} screenName={screenName} />}
        </>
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
    </TvErrorBoundary>
  );
}
