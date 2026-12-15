/**
 * Shared Tablet Hardware, Wake Lock, Ping Alert & Revocation Hooks (Wave 3)
 *
 * Lightweight, SSR-safe React hooks shared by `/commander/tablet/[tableNumber]`
 * and `/commander/dealer/[tableNumber]`:
 *   - useTabletBatteryTelemetry(): navigator.getBattery() telemetry with clean fallback
 *   - useTabletPingAlert(pingRequestedAt): 90s unseen ping alert with gentle chime & 20s auto-clear
 *   - useTabletRevocationGuard({ tableNumber, venueId }): race-safe revocation / reassignment detection
 *   - useScreenWakeLock(enabled): visibility-aware Screen Wake Lock
 *   - useTabletOnlineStatus({ onReconnect }): navigator.onLine status + brief reconnect banner
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  DEVICE_CREDENTIAL_HEADER,
  getDeviceCredential,
  clearDeviceCredential,
} from './deviceCredentialClient';

export const PING_FRESH_WINDOW_MS = 90 * 1000;
export const PING_AUTO_CLEAR_MS = 20 * 1000;
const PING_CLOCK_SKEW_MS = 30 * 1000;

const REVOCATION_CODES = new Set([
  'device_revoked',
  'device_credential_revoked',
  'device_credential_invalid',
  'wrong_table',
]);

/**
 * Pure helper: normalize a BatteryManager reading into `{ batteryPct, isCharging }`.
 */
export function normalizeBatteryReading(battery) {
  if (!battery || typeof battery !== 'object') {
    return { batteryPct: null, isCharging: null };
  }
  const rawLevel = Number(battery.level);
  const batteryPct = Number.isFinite(rawLevel)
    ? Math.max(0, Math.min(100, Math.round(rawLevel * 100)))
    : null;
  const isCharging = typeof battery.charging === 'boolean' ? battery.charging : null;
  return { batteryPct, isCharging };
}

/**
 * Pure helper: append battery telemetry query params to a tablet-data URL
 * when valid telemetry values are available.
 */
export function appendBatteryQueryParams(url, { batteryPct, isCharging, cameraPermission } = {}) {
  if (!url || typeof url !== 'string') return url;
  const params = [];
  if (typeof batteryPct === 'number' && Number.isFinite(batteryPct)) {
    const clamped = Math.max(0, Math.min(100, Math.round(batteryPct)));
    params.push(`battery_pct=${clamped}`);
  }
  if (typeof isCharging === 'boolean') {
    params.push(`is_charging=${isCharging ? '1' : '0'}`);
  }
  if (cameraPermission && typeof cameraPermission === 'string' && cameraPermission !== 'unknown') {
    params.push(`camera_permission=${encodeURIComponent(cameraPermission)}`);
  }
  if (params.length === 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${params.join('&')}`;
}

/**
 * Pure helper: build optional battery & camera permission telemetry request headers.
 */
export function buildBatteryHeaders({ batteryPct, isCharging, cameraPermission } = {}) {
  const headers = {};
  if (typeof batteryPct === 'number' && Number.isFinite(batteryPct)) {
    headers['x-tablet-battery-pct'] = String(Math.max(0, Math.min(100, Math.round(batteryPct))));
  }
  if (typeof isCharging === 'boolean') {
    headers['x-tablet-charging'] = isCharging ? '1' : '0';
  }
  if (cameraPermission && typeof cameraPermission === 'string' && cameraPermission !== 'unknown') {
    headers['x-tablet-camera-permission'] = cameraPermission;
  }
  return headers;
}

function subscribeCameraPermission(onChange) {
  if (typeof navigator === 'undefined') {
    onChange('unknown');
    return () => {};
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    onChange('unavailable');
    return () => {};
  }
  if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
    onChange('unknown');
    return () => {};
  }
  let cancelled = false;
  let statusObj = null;
  const handleChange = () => {
    if (cancelled || !statusObj) return;
    const st = statusObj.state;
    onChange(st === 'granted' || st === 'denied' || st === 'prompt' ? st : 'unknown');
  };
  Promise.resolve()
    .then(() => navigator.permissions.query({ name: 'camera' }))
    .then((s) => {
      if (cancelled || !s) return;
      statusObj = s;
      handleChange();
      if (typeof s.addEventListener === 'function') {
        s.addEventListener('change', handleChange);
      }
    })
    .catch(() => { if (!cancelled) onChange('unknown'); });
  return () => {
    cancelled = true;
    if (statusObj && typeof statusObj.removeEventListener === 'function') {
      statusObj.removeEventListener('change', handleChange);
    }
  };
}

export function useTabletCameraPermission() {
  const [cameraPermission, setCameraPermission] = useState('unknown');
  useEffect(() => subscribeCameraPermission(setCameraPermission), []);
  return cameraPermission;
}

/**
 * Pure helper: determine whether a server `ping_requested_at` ISO timestamp
 * should trigger the flashing table-identify alert.
 */
export function isFreshPingTimestamp(
  pingRequestedAt,
  lastAckedPingAt,
  nowMs = Date.now(),
  windowMs = PING_FRESH_WINDOW_MS
) {
  if (!pingRequestedAt || typeof pingRequestedAt !== 'string') return false;
  const trimmed = pingRequestedAt.trim();
  if (!trimmed || trimmed === lastAckedPingAt) return false;
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return false;
  const ageMs = nowMs - ts;
  return ageMs >= -PING_CLOCK_SKEW_MS && ageMs <= windowMs;
}

/**
 * Pure helper: parse a 401/403 API response to determine whether the active
 * tablet credential was revoked or reassigned.
 */
export function parseRevocationResponse(status, json) {
  const httpStatus = Number(status);
  if (httpStatus !== 401 && httpStatus !== 403) {
    return { isRevoked: false, code: '', reason: '', reassignedToTable: null };
  }
  const topCode = typeof json?.code === 'string' ? json.code.trim().toLowerCase() : '';
  const errObj = json?.error && typeof json.error === 'object' ? json.error : null;
  const errCode = typeof errObj?.code === 'string' ? errObj.code.trim().toLowerCase() : '';
  const code = topCode || errCode;

  const isFlagged = Boolean(
    json?.revoked === true
    || errObj?.revoked === true
    || (code && REVOCATION_CODES.has(code))
  );
  if (!isFlagged) {
    return { isRevoked: false, code: '', reason: '', reassignedToTable: null };
  }

  const rawReassigned = json?.reassigned_to_table ?? errObj?.reassigned_to_table ?? null;
  const parsedReassigned = rawReassigned !== null && rawReassigned !== undefined && rawReassigned !== ''
    ? Number(rawReassigned)
    : null;
  const reassignedToTable = Number.isInteger(parsedReassigned) && parsedReassigned > 0
    ? parsedReassigned
    : null;

  const rawMessage = (typeof errObj?.message === 'string' && errObj.message.trim())
    || (typeof json?.error === 'string' && json.error.trim())
    || (typeof json?.message === 'string' && json.message.trim())
    || (reassignedToTable
      ? `This Tablet Was Reassigned To Table ${reassignedToTable}`
      : 'This Tablet Was Unpaired By Floor Staff - Re-Pair To Continue');

  return {
    isRevoked: true,
    code: code || 'device_revoked',
    reason: rawMessage,
    reassignedToTable,
  };
}

/**
 * Safe gentle optional two-tone Web Audio ping chime.
 * Never throws on locked autoplay contexts or browsers without AudioContext.
 */
export function playGentlePingBeep() {
  if (typeof window === 'undefined') return false;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return false;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const scheduleTone = (freq, startOffset, durationSec) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.12, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + durationSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + durationSec + 0.02);
    };

    scheduleTone(880, 0, 0.16);
    scheduleTone(1046.5, 0.19, 0.22);

    setTimeout(() => {
      try {
        if (typeof ctx.close === 'function') ctx.close().catch(() => {});
      } catch { /* ignore */ }
    }, 600);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads live tablet battery telemetry via navigator.getBattery() where supported
 * (Chrome / Android / Edge kiosks) and degrades cleanly to nulls on unsupported
 * browsers (iOS Safari, SSR).
 */
export function useTabletBatteryTelemetry() {
  const [telemetry, setTelemetry] = useState({ batteryPct: null, isCharging: null, cameraPermission: 'unknown' });

  useEffect(() => subscribeCameraPermission((perm) => {
    setTelemetry((prev) => (prev.cameraPermission === perm ? prev : { ...prev, cameraPermission: perm }));
  }), []);

  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof navigator.getBattery !== 'function') {
      return undefined;
    }
    let cancelled = false;
    let batteryObj = null;

    const syncReading = () => {
      if (cancelled || !batteryObj) return;
      const next = normalizeBatteryReading(batteryObj);
      setTelemetry((prev) => (
        prev.batteryPct === next.batteryPct && prev.isCharging === next.isCharging
          ? prev
          : { ...prev, ...next }
      ));
    };

    Promise.resolve()
      .then(() => navigator.getBattery())
      .then((battery) => {
        if (cancelled || !battery) return;
        batteryObj = battery;
        syncReading();
        if (typeof battery.addEventListener === 'function') {
          battery.addEventListener('levelchange', syncReading);
          battery.addEventListener('chargingchange', syncReading);
        }
      })
      .catch(() => { /* Battery Status API denied or unavailable */ });

    return () => {
      cancelled = true;
      if (batteryObj && typeof batteryObj.removeEventListener === 'function') {
        batteryObj.removeEventListener('levelchange', syncReading);
        batteryObj.removeEventListener('chargingchange', syncReading);
      }
    };
  }, []);

  return telemetry;
}

/**
 * Watches `pingRequestedAt` from the server and activates a high-contrast
 * identify alert for fresh (< 90s) unseen pings, with gentle audio chime and
 * automatic 20-second dismissal.
 */
export function useTabletPingAlert(
  pingRequestedAt,
  { windowMs = PING_FRESH_WINDOW_MS, autoClearMs = PING_AUTO_CLEAR_MS, playTone = true } = {}
) {
  const [pingActive, setPingActive] = useState(false);
  const [activePingAt, setActivePingAt] = useState(null);
  const lastAckedRef = useRef(null);
  const timerRef = useRef(null);

  const dismissPing = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pingRequestedAt) {
      lastAckedRef.current = pingRequestedAt;
    }
    setPingActive(false);
  }, [pingRequestedAt]);

  useEffect(() => {
    if (!isFreshPingTimestamp(pingRequestedAt, lastAckedRef.current, Date.now(), windowMs)) {
      return undefined;
    }
    lastAckedRef.current = pingRequestedAt;
    setActivePingAt(pingRequestedAt);
    setPingActive(true);
    if (playTone) playGentlePingBeep();

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setPingActive(false);
    }, autoClearMs);

    return undefined;
  }, [pingRequestedAt, windowMs, autoClearMs, playTone]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { pingActive, activePingAt, dismissPing };
}

/**
 * Race-safe revocation guard for paired tablets.
 * Compares the token that was actually refused against the current stored
 * credential so a stale delayed 401 never overwrites or locks out a freshly
 * paired credential.
 */
export function useTabletRevocationGuard({ tableNumber, venueId } = {}) {
  const [revokedState, setRevokedState] = useState({
    revoked: false,
    reason: '',
    reassignedToTable: null,
  });

  const inspectResponse = useCallback((status, json, sentToken = null) => {
    const parsed = parseRevocationResponse(status, json);
    if (!parsed.isRevoked) return false;

    const currentToken = getDeviceCredential(venueId, tableNumber);
    // Stale in-flight 401 guard: if a newer credential was already stored
    // for this venue + table while the older request was in flight, ignore.
    if (sentToken && currentToken && currentToken !== sentToken) {
      return false;
    }
    if (sentToken && currentToken === sentToken) {
      clearDeviceCredential(venueId, tableNumber);
    }

    setRevokedState({
      revoked: true,
      reason: parsed.reason,
      reassignedToTable: parsed.reassignedToTable,
    });
    return true;
  }, [venueId, tableNumber]);

  const clearRevokedState = useCallback(() => {
    setRevokedState({ revoked: false, reason: '', reassignedToTable: null });
  }, []);

  // Reset revoked screen if navigating to a different table/venue
  useEffect(() => {
    setRevokedState({ revoked: false, reason: '', reassignedToTable: null });
  }, [venueId, tableNumber]);

  return {
    revokedState,
    inspectResponse,
    clearRevokedState,
  };
}

/**
 * Creates a fetch wrapper for paired tablets that:
 *  - attaches `x-device-credential` when paired
 *  - on 401/403 revocation, ignores stale 401s when a newer token was paired
 *    mid-flight and retries once with the fresh token
 *  - when the active token itself was revoked/reassigned, invokes
 *    `onRevoked(status, json, sentToken)` and returns the refused response
 *    so the tablet enters its full-screen recovery state.
 */
export function createGuardedTabletFetch({
  venueId,
  tableNumber,
  onRevoked,
  fetchImpl,
} = {}) {
  const send = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args);
  return async (url, init = {}) => {
    const sentToken = getDeviceCredential(venueId, tableNumber);
    const baseHeaders = { ...(init.headers || {}) };
    if (sentToken) {
      baseHeaders[DEVICE_CREDENTIAL_HEADER] = sentToken;
    }
    const res = await send(url, { ...init, headers: baseHeaders });
    if (!sentToken || (res.status !== 401 && res.status !== 403)) {
      return res;
    }

    const json = await res.clone().json().catch(() => null);
    const parsed = parseRevocationResponse(res.status, json);
    if (!parsed.isRevoked) return res;

    // If a fresh token replaced the refused token while this call was in flight,
    // keep the fresh token and retry once cleanly.
    const latestToken = getDeviceCredential(venueId, tableNumber);
    if (latestToken && latestToken !== sentToken) {
      return send(url, {
        ...init,
        headers: { ...(init.headers || {}), [DEVICE_CREDENTIAL_HEADER]: latestToken },
      });
    }

    if (typeof onRevoked === 'function') {
      onRevoked(res.status, json, sentToken);
    } else if (latestToken === sentToken) {
      clearDeviceCredential(venueId, tableNumber);
    }
    return res;
  };
}

/**
 * Visibility-aware Screen Wake Lock hook. Keeps mounted poker tablets awake
 * throughout the shift and re-acquires automatically when the tab returns to
 * the foreground. Safe no-op when unsupported or disabled (e.g., preview mode).
 */
export function useScreenWakeLock(enabled = true) {
  const [isActive, setIsActive] = useState(false);
  const [isSupported, setIsSupported] = useState(false);

  useEffect(() => {
    const supported = typeof navigator !== 'undefined'
      && Boolean(navigator.wakeLock)
      && typeof navigator.wakeLock.request === 'function';
    setIsSupported(supported);
    if (!enabled || !supported) {
      setIsActive(false);
      return undefined;
    }

    let cancelled = false;
    let sentinel = null;

    const releaseSentinel = () => {
      if (!sentinel) return;
      const toRelease = sentinel;
      sentinel = null;
      setIsActive(false);
      try {
        toRelease.release().catch(() => {});
      } catch { /* ignore */ }
    };

    const acquire = async () => {
      if (cancelled || sentinel) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (cancelled) {
          try { await next.release(); } catch { /* ignore */ }
          return;
        }
        sentinel = next;
        setIsActive(true);
        if (typeof next.addEventListener === 'function') {
          next.addEventListener('release', () => {
            if (sentinel === next) sentinel = null;
            if (!cancelled) setIsActive(false);
          });
        }
      } catch {
        if (!cancelled) setIsActive(false);
      }
    };

    acquire();

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        acquire();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      cancelled = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      releaseSentinel();
    };
  }, [enabled]);

  return { isSupported, isActive };
}

/**
 * Hydration-safe network status hook for standalone tablets.
 * Starts online on SSR / initial render, then tracks `navigator.onLine` +
 * `online` / `offline` events, surfacing a brief `justReconnected` indicator.
 */
export function useTabletOnlineStatus({ onReconnect, reconnectBannerMs = 4500 } = {}) {
  const [isOnline, setIsOnline] = useState(true);
  const [justReconnected, setJustReconnected] = useState(false);
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let bannerTimer = null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsOnline(false);
    }

    const handleOffline = () => {
      if (bannerTimer) {
        clearTimeout(bannerTimer);
        bannerTimer = null;
      }
      setIsOnline(false);
      setJustReconnected(false);
    };

    const handleOnline = () => {
      setIsOnline(true);
      setJustReconnected(true);
      if (bannerTimer) clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        bannerTimer = null;
        setJustReconnected(false);
      }, reconnectBannerMs);
      if (typeof onReconnectRef.current === 'function') {
        try {
          onReconnectRef.current();
        } catch { /* non-fatal */ }
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      if (bannerTimer) clearTimeout(bannerTimer);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [reconnectBannerMs]);

  return { isOnline, justReconnected };
}
