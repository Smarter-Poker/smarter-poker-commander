/**
 * Table Tablet Kiosk Guards, Pre-Mount Diagnostics, Loud-Room Scan Feedback
 * & Proactive Fleet Health Alerts (2026-12-15)
 *
 * Pure browser-safe helpers (zero Node imports, safe under SSR).
 */
import { isStandalonePwaMode, hasBrowserFullscreen } from './tabletQuickPair';

export const IPAD_PWA_HINT_DISMISSED_KEY = 'commander_ipad_pwa_hint_dismissed';
export const TABLET_DIM_LEVEL_KEY = 'commander_tablet_dim_level';
export const LOW_BATTERY_THRESHOLD_PCT = 20;
export const OFFLINE_ALERT_MS = 2 * 60 * 1000;
export const OFFLINE_TAKEOVER_MS = 5 * 60 * 1000;
export const DEALER_DOWN_OVERDUE_MINUTES = 30;
export const WEAK_CHARGER_MIN_SPAN_MS = 10 * 60 * 1000;
export const WEAK_CHARGER_MIN_DROP_PCT = 2;
export const TABLET_DIM_SCHEDULE_KEY = 'commander_tablet_dim_schedule';
export const DEFAULT_DIM_SCHEDULE = Object.freeze({
  enabled: false,
  dayStartHour: 8,
  eveningStartHour: 19,
  overnightStartHour: 0,
  dayLevel: 100,
  eveningLevel: 75,
  overnightLevel: 50,
});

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
export function computeFleetHealthAlerts(
  displayStatus,
  nowMs = Date.now(),
  {
    prevChargingByTable = null,
    liveAppVersion = null,
    weakChargerTables = null,
    assetTagsByTable = null,
  } = {}
) {
  const lowBattery = [];
  const offline = [];
  const unplugged = [];
  const staleVersion = [];
  const weakCharger = [];
  const weakSet = weakChargerTables instanceof Set
    ? weakChargerTables
    : new Set(Array.isArray(weakChargerTables) ? weakChargerTables.map(Number) : []);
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

    const assetTag = String(
      entry.asset_tag
      || entry.telemetry?.asset_tag
      || (assetTagsByTable && assetTagsByTable[tNum])
      || ''
    ).trim() || null;

    const hbMs = entry.last_heartbeat ? new Date(entry.last_heartbeat).getTime() : NaN;
    const ageMs = Number.isFinite(hbMs) ? Math.max(0, nowMs - hbMs) : Infinity;
    const isOffline = entry.online === false || entry.is_online === false || ageMs > OFFLINE_ALERT_MS;
    const canTakeoverOffline = entry.online === false || entry.is_online === false || ageMs > OFFLINE_TAKEOVER_MS;

    if (isOffline) {
      offline.push({
        tableNumber: tNum,
        ...(assetTag ? { assetTag } : {}),
        ageMinutes: Number.isFinite(ageMs) ? Math.round(ageMs / 60000) : null,
        canTakeoverOffline,
      });
    }

    const batteryPct = entry.telemetry?.battery_pct ?? entry.battery_pct ?? null;
    const charging = entry.telemetry?.battery_charging ?? entry.battery_charging ?? null;
    if (batteryPct !== null && Number.isFinite(Number(batteryPct)) && Number(batteryPct) < LOW_BATTERY_THRESHOLD_PCT && !charging) {
      lowBattery.push({
        tableNumber: tNum,
        ...(assetTag ? { assetTag } : {}),
        batteryPct: Math.round(Number(batteryPct)),
      });
    }

    if (prevChargingByTable && prevChargingByTable[tNum] === true && charging === false) {
      unplugged.push({
        tableNumber: tNum,
        ...(assetTag ? { assetTag } : {}),
        batteryPct: batteryPct !== null && Number.isFinite(Number(batteryPct)) ? Math.round(Number(batteryPct)) : null,
      });
    }

    if (charging === true && (weakSet.has(tNum) || entry.telemetry?.weak_charger === true)) {
      weakCharger.push({
        tableNumber: tNum,
        ...(assetTag ? { assetTag } : {}),
        batteryPct: batteryPct !== null && Number.isFinite(Number(batteryPct)) ? Math.round(Number(batteryPct)) : null,
      });
    }

    const reportedVer = String(entry.telemetry?.app_version || entry.app_version || '').trim();
    const cleanLiveVer = String(liveAppVersion || '').trim();
    if (cleanLiveVer && reportedVer && reportedVer !== cleanLiveVer) {
      staleVersion.push({
        tableNumber: tNum,
        ...(assetTag ? { assetTag } : {}),
        version: reportedVer,
      });
    }
  }

  lowBattery.sort((a, b) => a.batteryPct - b.batteryPct || a.tableNumber - b.tableNumber);
  offline.sort((a, b) => a.tableNumber - b.tableNumber);
  unplugged.sort((a, b) => a.tableNumber - b.tableNumber);
  weakCharger.sort((a, b) => a.tableNumber - b.tableNumber);
  staleVersion.sort((a, b) => a.tableNumber - b.tableNumber);
  return { lowBattery, offline, unplugged, weakCharger, staleVersion };
}

/**
 * Local glare dimmer level (100 | 75 | 50) persisted per tablet.
 */
export function readTabletDimLevel(win = typeof window !== 'undefined' ? window : null) {
  try {
    const raw = Number(win?.localStorage?.getItem(TABLET_DIM_LEVEL_KEY));
    if (raw === 50 || raw === 75 || raw === 100) return raw;
  } catch { /* ignore storage errors */ }
  return 100;
}

export function writeTabletDimLevel(level, win = typeof window !== 'undefined' ? window : null) {
  const safe = level === 50 || level === 75 ? level : 100;
  try {
    win?.localStorage?.setItem(TABLET_DIM_LEVEL_KEY, String(safe));
  } catch { /* ignore storage errors */ }
  return safe;
}

/**
 * Format dealer's active down duration in minutes and flag overdue pushes (>30m).
 */
export function formatDealerDownMinutes(startedAt, nowMs = Date.now()) {
  if (!startedAt) return null;
  const startMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startMs)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - startMs) / 60000));
  return {
    minutes,
    label: `${minutes}m`,
    overdue: minutes >= DEALER_DOWN_OVERDUE_MINUTES,
  };
}

/**
 * Capability-checked rear camera flashlight/torch toggle for dim poker rooms.
 */
export async function toggleCameraTorch(stream, enabled) {
  try {
    const track = stream?.getVideoTracks?.()?.[0];
    if (!track || typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') {
      return { supported: false, enabled: false };
    }
    const caps = track.getCapabilities();
    if (!caps || !caps.torch) {
      return { supported: false, enabled: false };
    }
    await track.applyConstraints({ advanced: [{ torch: Boolean(enabled) }] });
    return { supported: true, enabled: Boolean(enabled) };
  } catch {
    return { supported: false, enabled: false };
  }
}

/**
 * Generate an Apple iPadOS/iOS Web Clip (.mobileconfig) profile XML that installs
 * Club Commander Table Tablets as a full-screen Home Screen app (zero Safari bar).
 */
export function generateIpadKioskMobileConfig({
  venueName = 'Club Commander',
  url = 'https://smarter.poker/commander/table-tablets',
} = {}) {
  const esc = (s) => String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const label = `${String(venueName || 'Club Commander').trim().slice(0, 32)} Tablets`;
  const safeUrl = /^https:\/\//i.test(String(url || '')) ? String(url) : 'https://smarter.poker/commander/table-tablets';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>PayloadContent</key>',
    '  <array>',
    '    <dict>',
    '      <key>FullScreen</key><true/>',
    '      <key>IsRemovable</key><true/>',
    `      <key>Label</key><string>${esc(label)}</string>`,
    '      <key>PayloadDescription</key><string>Launches Club Commander Table Tablets In Full Screen Without Safari Chrome.</string>',
    '      <key>PayloadDisplayName</key><string>Club Commander Table Tablets</string>',
    '      <key>PayloadIdentifier</key><string>poker.smarter.commander.tablets.webclip</string>',
    '      <key>PayloadType</key><string>com.apple.webClip.managed</string>',
    '      <key>PayloadUUID</key><string>8E4B2F90-7C1D-4A5E-9A21-1054AE000001</string>',
    '      <key>PayloadVersion</key><integer>1</integer>',
    '      <key>Precomposed</key><true/>',
    `      <key>URL</key><string>${esc(safeUrl)}</string>`,
    '    </dict>',
    '  </array>',
    '  <key>PayloadDisplayName</key><string>Club Commander Kiosk Profile</string>',
    '  <key>PayloadIdentifier</key><string>poker.smarter.commander.tablets.profile</string>',
    '  <key>PayloadOrganization</key><string>Smarter.Poker</string>',
    '  <key>PayloadType</key><string>Configuration</string>',
    '  <key>PayloadUUID</key><string>8E4B2F90-7C1D-4A5E-9A21-1054AE000000</string>',
    '  <key>PayloadVersion</key><integer>1</integer>',
    '</dict>',
    '</plist>',
  ].join('\n');
}

/**
 * Detect a weak charger / bad cable: tablet reports `charging === true` yet
 * battery percentage declines by >= minDropPct over >= minSpanMs (or 3
 * consecutive declining charging readings).
 */
export function detectWeakCharger(
  samples,
  { minSpanMs = WEAK_CHARGER_MIN_SPAN_MS, minDropPct = WEAK_CHARGER_MIN_DROP_PCT } = {}
) {
  const valid = (Array.isArray(samples) ? samples : [])
    .filter((s) => s && s.charging === true && Number.isFinite(Number(s.ts)) && Number.isFinite(Number(s.batteryPct)))
    .sort((a, b) => Number(a.ts) - Number(b.ts));
  if (valid.length < 2) return { isWeak: false, dropPct: 0, spanMinutes: 0 };

  const first = valid[0];
  const last = valid[valid.length - 1];
  const spanMs = Number(last.ts) - Number(first.ts);
  const dropPct = Number(first.batteryPct) - Number(last.batteryPct);

  let consecutiveDrops = 0;
  for (let i = 1; i < valid.length; i += 1) {
    if (Number(valid[i].batteryPct) < Number(valid[i - 1].batteryPct)) {
      consecutiveDrops += 1;
    } else {
      consecutiveDrops = 0;
    }
  }

  const isWeak = (spanMs >= minSpanMs && dropPct >= minDropPct) || consecutiveDrops >= 2;
  return {
    isWeak,
    dropPct: Math.max(0, Math.round(dropPct)),
    spanMinutes: Math.max(0, Math.round(spanMs / 60000)),
  };
}

/**
 * Compute automatic venue glare-dimmer level (100 | 75 | 50) for the given time
 * according to the Day / Evening / Overnight schedule.
 */
export function computeScheduledDimLevel(schedule = DEFAULT_DIM_SCHEDULE, now = new Date()) {
  const cfg = { ...DEFAULT_DIM_SCHEDULE, ...(schedule && typeof schedule === 'object' ? schedule : {}) };
  if (!cfg.enabled) return null;
  const date = now instanceof Date ? now : new Date(now);
  const hour = Number.isFinite(date.getTime()) ? date.getHours() : 12;
  const dayStart = Number.isFinite(Number(cfg.dayStartHour)) ? Number(cfg.dayStartHour) : 8;
  const eveningStart = Number.isFinite(Number(cfg.eveningStartHour)) ? Number(cfg.eveningStartHour) : 19;
  const clamp = (v, fallback) => (v === 50 || v === 75 || v === 100 ? v : fallback);

  if (hour >= dayStart && hour < eveningStart) return clamp(Number(cfg.dayLevel), 100);
  if (hour >= eveningStart) return clamp(Number(cfg.eveningLevel), 75);
  return clamp(Number(cfg.overnightLevel), 50);
}

/**
 * Generate an Apple Business Manager / MDM Supervised Single-App Mode
 * (.mobileconfig) profile combining the FullScreen Web Clip and `com.apple.app.lock`.
 */
export function generateSupervisedSingleAppProfile({
  venueName = 'Club Commander',
  url = 'https://smarter.poker/commander/table-tablets',
  bundleIdentifier = 'com.apple.webapp',
} = {}) {
  const esc = (s) => String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const label = `${String(venueName || 'Club Commander').trim().slice(0, 32)} Tablets`;
  const safeUrl = /^https:\/\//i.test(String(url || '')) ? String(url) : 'https://smarter.poker/commander/table-tablets';
  const safeBundle = String(bundleIdentifier || 'com.apple.webapp').trim() || 'com.apple.webapp';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>PayloadContent</key>',
    '  <array>',
    '    <dict>',
    '      <key>FullScreen</key><true/>',
    '      <key>IsRemovable</key><false/>',
    `      <key>Label</key><string>${esc(label)}</string>`,
    '      <key>PayloadDescription</key><string>Supervised Club Commander Table Tablets Full-Screen Web Clip.</string>',
    '      <key>PayloadDisplayName</key><string>Club Commander Supervised Web Clip</string>',
    '      <key>PayloadIdentifier</key><string>poker.smarter.commander.tablets.mdm.webclip</string>',
    '      <key>PayloadType</key><string>com.apple.webClip.managed</string>',
    '      <key>PayloadUUID</key><string>8E4B2F90-7C1D-4A5E-9A21-1054AE000101</string>',
    '      <key>PayloadVersion</key><integer>1</integer>',
    '      <key>Precomposed</key><true/>',
    `      <key>URL</key><string>${esc(safeUrl)}</string>`,
    '    </dict>',
    '    <dict>',
    '      <key>App</key>',
    '      <dict>',
    `        <key>Identifier</key><string>${esc(safeBundle)}</string>`,
    '        <key>Options</key>',
    '        <dict>',
    '          <key>DisableTouch</key><false/>',
    '          <key>DisableDeviceRotation</key><true/>',
    '          <key>DisableVolumeButtons</key><false/>',
    '          <key>DisableSleepWakeButton</key><true/>',
    '          <key>DisableAutoLock</key><true/>',
    '        </dict>',
    '      </dict>',
    '      <key>PayloadDescription</key><string>Locks Supervised iPad Into Single-App Kiosk Mode For Club Commander.</string>',
    '      <key>PayloadDisplayName</key><string>Club Commander Single-App Lock</string>',
    '      <key>PayloadIdentifier</key><string>poker.smarter.commander.tablets.mdm.applock</string>',
    '      <key>PayloadType</key><string>com.apple.app.lock</string>',
    '      <key>PayloadUUID</key><string>8E4B2F90-7C1D-4A5E-9A21-1054AE000102</string>',
    '      <key>PayloadVersion</key><integer>1</integer>',
    '    </dict>',
    '  </array>',
    '  <key>PayloadDisplayName</key><string>Club Commander Supervised MDM Kiosk Profile</string>',
    '  <key>PayloadIdentifier</key><string>poker.smarter.commander.tablets.mdm.profile</string>',
    '  <key>PayloadOrganization</key><string>Smarter.Poker</string>',
    '  <key>PayloadRemovalDisallowed</key><true/>',
    '  <key>PayloadType</key><string>Configuration</string>',
    '  <key>PayloadUUID</key><string>8E4B2F90-7C1D-4A5E-9A21-1054AE000100</string>',
    '  <key>PayloadVersion</key><integer>1</integer>',
    '</dict>',
    '</plist>',
  ].join('\n');
}

/**
 * Build a concise Pre-Doors-Open Fleet Health Digest for floor managers.
 */
export function buildFleetHealthDigest({
  alerts = {},
  rollCallRows = [],
  venueName = 'Poker Room',
  now = new Date(),
} = {}) {
  const pairedCount = (Array.isArray(rollCallRows) ? rollCallRows : []).filter((r) => r?.paired).length;
  const onlineCount = (Array.isArray(rollCallRows) ? rollCallRows : []).filter((r) => r?.paired && r?.online).length;
  const offline = Array.isArray(alerts.offline) ? alerts.offline : [];
  const weakCharger = Array.isArray(alerts.weakCharger) ? alerts.weakCharger : [];
  const lowBattery = Array.isArray(alerts.lowBattery) ? alerts.lowBattery : [];
  const unplugged = Array.isArray(alerts.unplugged) ? alerts.unplugged : [];
  const staleVersion = Array.isArray(alerts.staleVersion) ? alerts.staleVersion : [];
  const issuesCount = offline.length + weakCharger.length + lowBattery.length + unplugged.length + staleVersion.length;

  const fmt = (item) => `T${item.tableNumber}${item.assetTag ? ` (${item.assetTag})` : ''}`;
  const lines = [
    `${String(venueName || 'Poker Room').trim()} Pre-Open Tablet Digest (${(now instanceof Date ? now : new Date(now)).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })})`,
    `Paired: ${pairedCount} | Online: ${onlineCount} | Issues: ${issuesCount}`,
  ];
  if (offline.length) lines.push(`Offline: ${offline.map(fmt).join(', ')}`);
  if (weakCharger.length) lines.push(`Weak Charger: ${weakCharger.map(fmt).join(', ')}`);
  if (lowBattery.length) lines.push(`Low Battery: ${lowBattery.map((i) => `${fmt(i)} ${i.batteryPct}%`).join(', ')}`);
  if (unplugged.length) lines.push(`Unplugged: ${unplugged.map(fmt).join(', ')}`);
  if (staleVersion.length) lines.push(`Update Needed: ${staleVersion.map(fmt).join(', ')}`);
  if (issuesCount === 0) lines.push('All Paired Table Tablets Ready For Doors Open.');

  return {
    ready: issuesCount === 0,
    pairedCount,
    onlineCount,
    issuesCount,
    counts: {
      offline: offline.length,
      weakCharger: weakCharger.length,
      lowBattery: lowBattery.length,
      unplugged: unplugged.length,
      staleVersion: staleVersion.length,
    },
    summaryText: lines.join('\n'),
  };
}
