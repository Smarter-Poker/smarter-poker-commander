/**
 * Table Tablet Kiosk Guards, Pre-Mount Diagnostics, Loud-Room Scan Feedback
 * & Proactive Fleet Health Alerts (2026-12-15)
 *
 * Pure browser-safe helpers (zero Node imports, safe under SSR).
 */
import { isStandalonePwaMode, hasBrowserFullscreen } from './tabletQuickPair';

export const IPAD_PWA_HINT_DISMISSED_KEY = 'commander_ipad_pwa_hint_dismissed';
export const LOW_BATTERY_THRESHOLD_PCT = 20;
export const OFFLINE_ALERT_MS = 2 * 60 * 1000;
export const OFFLINE_TAKEOVER_MS = 5 * 60 * 1000;

/**
 * Detect whether to show the dismissible "Install To Home Screen" banner on
 * iPadOS/iOS Safari tabs that are not yet running as a standalone Home Screen PWA.
 */
export function shouldShowIpadPwaInstallHint(
  win = typeof window !== 'undefined' ? window : null,
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  if (!win || !nav) return false;
  if (isStandalonePwaMode(win)) return false;
  try {
    if (win.sessionStorage?.getItem(IPAD_PWA_HINT_DISMISSED_KEY) === '1') return false;
  } catch { /* ignore storage errors */ }
  const ua = String(nav.userAgent || '');
  const isIosDevice = /iPad|iPhone|iPod/i.test(ua)
    || (nav.platform === 'MacIntel' && Number(nav.maxTouchPoints || 0) > 1);
  return isIosDevice;
}

/**
 * Duplicate-tab guard via BroadcastChannel so two tabs on the same iPad never
 * fight over the camera stream, screen Wake Lock, or device heartbeats.
 */
export function createTabletTabGuard({ channelName = 'commander-table-tablets-tab', onDuplicateChange } = {}) {
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') {
    return { takeOverTab: () => {}, destroy: () => {} };
  }
  const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let channel = null;
  let closed = false;
  try {
    channel = new window.BroadcastChannel(channelName);
    channel.onmessage = (event) => {
      if (closed) return;
      const msg = event?.data;
      if (!msg || msg.tabId === tabId) return;
      if (msg.type === 'ping') {
        try { channel.postMessage({ type: 'pong', tabId }); } catch { /* ignore */ }
      } else if (msg.type === 'pong') {
        onDuplicateChange?.(true);
      } else if (msg.type === 'takeover') {
        onDuplicateChange?.(true);
      }
    };
    channel.postMessage({ type: 'ping', tabId });
  } catch {
    return { takeOverTab: () => {}, destroy: () => {} };
  }

  return {
    takeOverTab: () => {
      onDuplicateChange?.(false);
      try { channel?.postMessage({ type: 'takeover', tabId }); } catch { /* ignore */ }
    },
    destroy: () => {
      closed = true;
      try { channel?.close(); } catch { /* ignore */ }
    },
  };
}

/**
 * Loud-room audio chime + brief full-viewport edge-border flash for dealer
 * scan-in, player seat-in, and error refusals.
 */
export function triggerTabletScanFeedback(tone = 'success') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const isError = tone === 'error';

  // 1. Crisp WebAudio tone (best-effort; never throws if audio context is locked)
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = isError ? [260, 195] : [660, 880];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = isError ? 'sawtooth' : 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.09);
        gain.gain.setValueAtTime(0.001, now + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(isError ? 0.14 : 0.18, now + idx * 0.09 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.09);
        osc.stop(now + idx * 0.09 + 0.15);
      });
      setTimeout(() => { ctx.close?.().catch?.(() => {}); }, 450);
    }
  } catch { /* ignore audio restrictions */ }

  // 2. Brief full-viewport edge border flash (non-blocking pointer-events: none)
  try {
    const existing = document.getElementById('cmd-tablet-scan-flash');
    if (existing) existing.remove();
    const el = document.createElement('div');
    el.id = 'cmd-tablet-scan-flash';
    el.setAttribute('data-testid', 'tablet-scan-flash');
    el.setAttribute('data-scan-flash', isError ? 'error' : 'success');
    el.setAttribute('aria-hidden', 'true');
    const color = isError ? '#EF4444' : '#1054AE';
    el.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:2147483640',
      'pointer-events:none',
      `box-shadow:inset 0 0 0 8px ${color}, inset 0 0 42px ${isError ? 'rgba(239,68,68,0.45)' : 'rgba(16,84,174,0.45)'}`,
      'transition:opacity 0.35s ease-out',
      'opacity:1',
    ].join(';');
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 120);
    setTimeout(() => { el.remove(); }, 500);
  } catch { /* ignore DOM errors */ }
}

/**
 * 5-second Pre-Mount Device Readiness Check inside Assign This Tablet.
 */
export async function runTabletPreMountCheck(
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  const standalone = isStandalonePwaMode(win);
  const fullscreen = hasBrowserFullscreen(doc);
  const online = nav ? nav.onLine !== false : true;
  const wakeLock = Boolean(nav && 'wakeLock' in nav);

  let camera = 'unknown';
  if (!nav?.mediaDevices?.getUserMedia) {
    camera = 'unsupported';
  } else if (nav.permissions?.query) {
    try {
      const status = await nav.permissions.query({ name: 'camera' });
      camera = String(status?.state || 'prompt');
    } catch {
      camera = 'available';
    }
  } else {
    camera = 'available';
  }

  return {
    standalone,
    fullscreen,
    kioskReady: standalone || fullscreen,
    camera,
    wakeLock,
    online,
  };
}

/**
 * Compute proactive low-battery (<20%, not charging) and offline (>2 min)
 * fleet alerts from `displayStatus` map for the top alert banner on /table-tablets.
 */
export function computeFleetHealthAlerts(displayStatus, nowMs = Date.now()) {
  const lowBattery = [];
  const offline = [];
  const entries = displayStatus && typeof displayStatus === 'object'
    ? Object.entries(displayStatus)
    : [];

  for (const [key, rawEntry] of entries) {
    const list = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
    const entry = list.find((item) => item && typeof item === 'object') || null;
    if (!entry) continue;
    const tNum = Number(entry.table_number ?? key);
    if (!Number.isInteger(tNum) || tNum < 1) continue;
    const isPaired = Boolean(
      entry.paired
      || entry.pairing_id
      || entry.device_id
      || entry.last_heartbeat
      || entry.is_online !== undefined
    );
    if (!isPaired) continue;

    const hbMs = entry.last_heartbeat ? new Date(entry.last_heartbeat).getTime() : NaN;
    const ageMs = Number.isFinite(hbMs) ? Math.max(0, nowMs - hbMs) : Infinity;
    const isOffline = entry.online === false || entry.is_online === false || ageMs > OFFLINE_ALERT_MS;
    const canTakeoverOffline = entry.online === false || entry.is_online === false || ageMs > OFFLINE_TAKEOVER_MS;

    if (isOffline) {
      offline.push({
        tableNumber: tNum,
        ageMinutes: Number.isFinite(ageMs) ? Math.round(ageMs / 60000) : null,
        canTakeoverOffline,
      });
    }

    const batteryPct = entry.telemetry?.battery_pct ?? entry.battery_pct ?? null;
    const charging = entry.telemetry?.battery_charging ?? entry.battery_charging ?? false;
    if (batteryPct !== null && Number.isFinite(Number(batteryPct)) && Number(batteryPct) < LOW_BATTERY_THRESHOLD_PCT && !charging) {
      lowBattery.push({
        tableNumber: tNum,
        batteryPct: Math.round(Number(batteryPct)),
      });
    }
  }

  lowBattery.sort((a, b) => a.batteryPct - b.batteryPct || a.tableNumber - b.tableNumber);
  offline.sort((a, b) => a.tableNumber - b.tableNumber);
  return { lowBattery, offline };
}
