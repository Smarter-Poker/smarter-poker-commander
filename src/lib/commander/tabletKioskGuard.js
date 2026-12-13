/**
 * Tablet Kiosk Self-Healing & Overnight Dim Guard (Wave 4)
 *
 * Provides:
 *  1. Idle-Table Auto-Update: when table is `available` with 0 seated players and `!preview`,
 *     checks `/api/commander/health` every 5 minutes (starting after 5 minutes) and verifies
 *     `service === 'smarter-poker-commander'`. If `version` changes from the initial boot
 *     version, reloads cleanly once.
 *  2. Overnight Dim / Burn-In Overlay: when table is `available` / `closed` with 0 players
 *     for >= `idleDimMinutes` (default 15m) and `!preview`, activates burn-in-safe dim mode
 *     with gentle clock drift and wakes immediately on any tap/touch. Also handles remote
 *     `fleet_power_mode` commands (`dim` | `wake`).
 *  3. Kiosk root touch/overscroll hardening styles (`overscrollBehavior: 'none'`,
 *     `userSelect: 'none'`, `touchAction: 'manipulation'`).
 */
import { useState, useEffect, useRef, useCallback } from 'react';

export const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 5 * 60 * 1000;
export const DEFAULT_IDLE_DIM_MINUTES = 15;
export const IDLE_CHECK_TICK_MS = 30 * 1000;
export const COMMANDER_HEALTH_URL = '/api/commander/health';
export const COMMANDER_HEALTH_SERVICE = 'smarter-poker-commander';

export const KIOSK_ROOT_STYLE = Object.freeze({
  overscrollBehavior: 'none',
  userSelect: 'none',
  WebkitUserSelect: 'none',
  touchAction: 'manipulation',
});

/**
 * Pure check: only auto-reload an idle, available table with 0 seated players (never in preview).
 */
export function isTableIdleForAutoUpdate({ tableStatus, playerCount = 0, preview = false } = {}) {
  if (preview) return false;
  if (Number(playerCount || 0) !== 0) return false;
  return String(tableStatus || '').trim().toLowerCase() === 'available';
}

/**
 * Pure check: determine if the tablet is eligible to enter overnight burn-in dim mode.
 */
export function isTableEligibleForIdleDim({ tableStatus, playerCount = 0, preview = false } = {}) {
  if (preview) return false;
  if (Number(playerCount || 0) !== 0) return false;
  const st = String(tableStatus || '').trim().toLowerCase();
  return st === 'available' || st === 'closed' || st === 'inactive' || st === '';
}

/**
 * Pure helper: extract the Commander build version only when the health payload
 * proves it came from `smarter-poker-commander` (prevents proxied World Hub
 * `/api/health` collisions).
 */
export function extractCommanderHealthVersion(json) {
  if (!json || typeof json !== 'object') return null;
  if (json.service !== COMMANDER_HEALTH_SERVICE) return null;
  const v = typeof json.version === 'string' ? json.version.trim() : '';
  return v || null;
}

/**
 * Pure check: should the kiosk reload because `/api/commander/health` returned a newer build version?
 */
export function shouldReloadForHealthVersion({
  bootVersion,
  latestVersion,
  tableStatus,
  playerCount = 0,
  preview = false,
  hasReloaded = false,
} = {}) {
  if (hasReloaded) return false;
  if (!isTableIdleForAutoUpdate({ tableStatus, playerCount, preview })) return false;
  const boot = typeof bootVersion === 'string' ? bootVersion.trim() : '';
  const latest = typeof latestVersion === 'string' ? latestVersion.trim() : '';
  if (!boot || !latest) return false;
  return boot !== latest;
}

/**
 * Pure check: should the overnight burn-in dim screen be active right now?
 */
export function shouldDimForIdle({
  idleSinceMs,
  nowMs,
  dimMinutes = DEFAULT_IDLE_DIM_MINUTES,
  tableStatus,
  playerCount = 0,
  preview = false,
  forcedPowerMode = null,
} = {}) {
  if (preview) return false;
  if (forcedPowerMode === 'dim') return true;
  if (forcedPowerMode === 'wake') return false;
  if (!isTableEligibleForIdleDim({ tableStatus, playerCount, preview })) return false;
  if (!Number.isFinite(idleSinceMs) || !Number.isFinite(nowMs)) return false;
  const minutes = Number(dimMinutes);
  const thresholdMs = (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_IDLE_DIM_MINUTES) * 60 * 1000;
  return (nowMs - idleSinceMs) >= thresholdMs;
}

/**
 * Deterministic pixel drift for OLED/LCD burn-in protection during dim mode.
 */
export function computeBurnInDriftOffset(stepIndex = 0) {
  const s = Math.max(0, Number(stepIndex) || 0);
  const pattern = [
    { x: 0, y: 0 },
    { x: 28, y: -18 },
    { x: -32, y: 16 },
    { x: 22, y: 24 },
    { x: -26, y: -22 },
    { x: 14, y: -12 },
  ];
  return pattern[s % pattern.length];
}

/**
 * React hook orchestrating idle auto-update and burn-in dim/wake behavior.
 */
export function useTabletKioskGuard({
  tableStatus = '',
  playerCount = 0,
  preview = false,
  idleDimMinutes = DEFAULT_IDLE_DIM_MINUTES,
  powerModeCommand = null,
  checkIntervalMs = DEFAULT_HEALTH_CHECK_INTERVAL_MS,
  fetchImpl = null,
  onReload = null,
} = {}) {
  const [dimmed, setDimmed] = useState(false);
  const [driftStep, setDriftStep] = useState(0);
  const [bootVersion, setBootVersion] = useState(null);

  const bootVersionRef = useRef(null);
  const hasReloadedRef = useRef(false);
  const lastActivityRef = useRef(null);
  const forcedModeRef = useRef(null);
  const stateRef = useRef({ tableStatus, playerCount, preview, idleDimMinutes });
  stateRef.current = { tableStatus, playerCount, preview, idleDimMinutes };

  const wake = useCallback(() => {
    forcedModeRef.current = null;
    lastActivityRef.current = Date.now();
    setDimmed(false);
  }, []);

  // Respond to remote `fleet_power_mode` broadcast commands (`dim` | `wake`)
  useEffect(() => {
    if (!powerModeCommand || preview) return;
    const mode = String(powerModeCommand.mode || '').toLowerCase();
    if (mode === 'dim') {
      forcedModeRef.current = 'dim';
      setDimmed(true);
    } else if (mode === 'wake') {
      // Clear forced power mode and reset idle clock so overnight burn-in dim
      // can re-engage cleanly after `idleDimMinutes` of inactivity.
      forcedModeRef.current = null;
      lastActivityRef.current = Date.now();
      setDimmed(false);
    }
  }, [powerModeCommand, preview]);

  // Wake immediately whenever a player sits down or table becomes occupied
  useEffect(() => {
    if (preview) {
      setDimmed(false);
      return;
    }
    if (!isTableEligibleForIdleDim({ tableStatus, playerCount, preview })) {
      lastActivityRef.current = null;
      if (forcedModeRef.current !== 'dim') {
        setDimmed(false);
      }
      return;
    }
    if (lastActivityRef.current === null) {
      lastActivityRef.current = Date.now();
    }
  }, [tableStatus, playerCount, preview]);

  // Reset idle timer on any interaction when not dimmed, and wake on tap when dimmed
  useEffect(() => {
    if (typeof window === 'undefined' || preview) return undefined;
    const onInteract = () => {
      if (forcedModeRef.current === 'dim') {
        forcedModeRef.current = null;
      }
      lastActivityRef.current = Date.now();
      setDimmed((cur) => (cur ? false : cur));
    };
    window.addEventListener('pointerdown', onInteract, { passive: true });
    window.addEventListener('keydown', onInteract);
    return () => {
      window.removeEventListener('pointerdown', onInteract);
      window.removeEventListener('keydown', onInteract);
    };
  }, [preview]);

  // Periodic idle dim threshold + gentle burn-in drift ticker
  useEffect(() => {
    if (typeof window === 'undefined' || preview) return undefined;
    const tick = setInterval(() => {
      const cur = stateRef.current;
      const shouldBeDim = shouldDimForIdle({
        idleSinceMs: lastActivityRef.current,
        nowMs: Date.now(),
        dimMinutes: cur.idleDimMinutes,
        tableStatus: cur.tableStatus,
        playerCount: cur.playerCount,
        preview: cur.preview,
        forcedPowerMode: forcedModeRef.current,
      });
      setDimmed(shouldBeDim);
      if (shouldBeDim) {
        setDriftStep((n) => (n + 1) % 6);
      }
    }, IDLE_CHECK_TICK_MS);
    return () => clearInterval(tick);
  }, [preview]);

  // Idle-Table Auto-Update: capture boot version on mount, then check every 5m while idle
  useEffect(() => {
    if (typeof window === 'undefined' || preview) return undefined;
    const send = typeof fetchImpl === 'function' ? fetchImpl : (...a) => fetch(...a);
    let cancelled = false;

    const readHealthVersion = async () => {
      try {
        const res = await send(COMMANDER_HEALTH_URL, { cache: 'no-store' });
        if (!res || !res.ok) return null;
        const json = await res.json().catch(() => null);
        return extractCommanderHealthVersion(json);
      } catch {
        return null;
      }
    };

    readHealthVersion().then((initialVer) => {
      if (cancelled || !initialVer) return;
      if (!bootVersionRef.current) {
        bootVersionRef.current = initialVer;
        setBootVersion(initialVer);
      }
    });

    const interval = Math.max(1000, Number(checkIntervalMs) || DEFAULT_HEALTH_CHECK_INTERVAL_MS);
    const timer = setInterval(async () => {
      if (cancelled || hasReloadedRef.current) return;
      const cur = stateRef.current;
      if (!isTableIdleForAutoUpdate({
        tableStatus: cur.tableStatus,
        playerCount: cur.playerCount,
        preview: cur.preview,
      })) {
        return;
      }
      const latestVer = await readHealthVersion();
      if (cancelled || !latestVer) return;
      if (!bootVersionRef.current) {
        bootVersionRef.current = latestVer;
        setBootVersion(latestVer);
        return;
      }
      if (shouldReloadForHealthVersion({
        bootVersion: bootVersionRef.current,
        latestVersion: latestVer,
        tableStatus: cur.tableStatus,
        playerCount: cur.playerCount,
        preview: cur.preview,
        hasReloaded: hasReloadedRef.current,
      })) {
        hasReloadedRef.current = true;
        if (typeof onReload === 'function') {
          onReload(latestVer);
        } else if (typeof window !== 'undefined' && window.location) {
          window.location.reload();
        }
      }
    }, interval);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [preview, checkIntervalMs, fetchImpl, onReload]);

  return {
    dimmed,
    wake,
    driftOffset: computeBurnInDriftOffset(driftStep),
    bootVersion,
    kioskRootStyle: KIOSK_ROOT_STYLE,
  };
}
