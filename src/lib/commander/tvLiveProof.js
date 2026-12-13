/**
 * On-Demand TV Live Proof Snapshot & 7-Day Rolling Uptime / Weak Wi-Fi Telemetry
 *
 * Pure helpers (no server-only imports) shared between:
 *  - TV clients (collecting bounded <4 KB live-proof DOM snapshots & network/RAM health)
 *  - POST /api/displays/proof (persisting config.last_proof & triggering captures)
 *  - POST /api/displays/heartbeat (maintaining compact 48-bucket 7-day uptime ring)
 *  - /commander/displays operator dashboard (rendering Live Proof, Uptime %, Weak Wi-Fi / Low-RAM pills)
 */

export const MAX_PROOF_BYTES = 1400;
export const MAX_PROOF_THUMBNAIL_CHARS = 32_768;
export const MAX_PROOF_VISIBLE_ITEMS = 6;
export const UPTIME_RING_BUCKETS = 48; // 48 x 3.5h buckets = 7 full days (168h)
export const UPTIME_BUCKET_MS = 3.5 * 60 * 60 * 1000;
export const DISCONNECT_GAP_MS = 5 * 60 * 1000;

export const DEGRADED_REASONS = Object.freeze({
  weak_wifi: 'Weak Wi-Fi',
  low_ram: 'Low-RAM',
  weak_wifi_low_ram: 'Weak Wi-Fi / Low-RAM',
  frequent_disconnects: 'Frequent Disconnects',
});

const VIEWPORT_RE = /^\d{2,5}x\d{2,5}$/;
const PII_REDACT_RE = /(\S+@\S+\.\S+|\+?\d[\d\s().-]{6,}\d)/g;
const SAFE_JPEG_DATA_URL_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;

function cleanShortText(raw, maxLen = 80) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(PII_REDACT_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** Normalize degraded reason enum key or return empty string. */
export function normalizeDegradedReason(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v) return '';
  if (Object.prototype.hasOwnProperty.call(DEGRADED_REASONS, v)) return v;
  if (v.includes('wifi') && v.includes('ram')) return 'weak_wifi_low_ram';
  if (v.includes('wifi') || v.includes('network') || v.includes('slow')) return 'weak_wifi';
  if (v.includes('ram') || v.includes('memory')) return 'low_ram';
  if (v.includes('disconnect')) return 'frequent_disconnects';
  return '';
}

/** Human-readable Title Case pill label for a degraded telemetry reason. */
export function degradedReasonLabel(reason) {
  const key = normalizeDegradedReason(reason);
  return key ? DEGRADED_REASONS[key] : '';
}

/**
 * Evaluate client network / hardware metrics to classify weak Wi-Fi or low-RAM
 * Fire TV / Smart TV operating conditions.
 */
export function detectDegradedTelemetry({
  rttMs = null,
  downlinkMbps = null,
  effectiveType = '',
  deviceMemoryGb = null,
  disconnectCount = 0,
} = {}) {
  const rtt = Number(rttMs);
  const downlink = Number(downlinkMbps);
  const mem = Number(deviceMemoryGb);
  const eff = String(effectiveType || '').trim().toLowerCase();

  const weakWifi = (Number.isFinite(rtt) && rtt >= 450)
    || (Number.isFinite(downlink) && downlink > 0 && downlink < 1.5)
    || eff === 'slow-2g'
    || eff === '2g';
  const lowRam = Number.isFinite(mem) && mem > 0 && mem <= 1;

  if (weakWifi && lowRam) return 'weak_wifi_low_ram';
  if (weakWifi) return 'weak_wifi';
  if (lowRam) return 'low_ram';
  if (Number(disconnectCount) >= 8) return 'frequent_disconnects';
  return '';
}

/**
 * Sanitize and strictly bound a live proof snapshot to well under 4 KB so it
 * fits safely alongside schedule/telemetry inside `commander_table_displays.config`.
 */
export function sanitizeLiveProofPayload(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, proof: null, error: 'Invalid Live Proof Payload' };
  }
  const screen = cleanShortText(String(raw.screen || raw.rendered_screen || ''), 64);
  const title = cleanShortText(String(raw.title || ''), 100);
  if (!screen && !title) {
    return { ok: false, proof: null, error: 'Live Proof Requires A Screen Or Title' };
  }

  const viewportRaw = typeof raw.viewport === 'string' ? raw.viewport.trim() : '';
  const viewport = VIEWPORT_RE.test(viewportRaw) ? viewportRaw : '';
  const scaleNum = Number(raw.scale);
  const scale = Number.isFinite(scaleNum) && scaleNum > 0 && scaleNum <= 4
    ? Number(scaleNum.toFixed(3))
    : 1;
  const sha = cleanShortText(String(raw.sha || raw.build_sha || raw.app_version || ''), 32);
  const degradedReason = normalizeDegradedReason(raw.degraded_reason);

  const rawItems = Array.isArray(raw.visible_items) ? raw.visible_items : [];
  const visibleItems = [];
  for (const item of rawItems) {
    const cleaned = cleanShortText(typeof item === 'string' ? item : String(item || ''), 60);
    if (cleaned && !visibleItems.includes(cleaned)) {
      visibleItems.push(cleaned);
    }
    if (visibleItems.length >= MAX_PROOF_VISIBLE_ITEMS) break;
  }

  let capturedAt = nowIso;
  if (typeof raw.captured_at === 'string' && raw.captured_at.trim()) {
    const ms = Date.parse(raw.captured_at.trim());
    if (Number.isFinite(ms)) capturedAt = new Date(ms).toISOString();
  }

  const rawThumb = typeof raw.thumbnail_data_url === 'string' ? raw.thumbnail_data_url.trim() : '';
  const thumbnailDataUrl = rawThumb && rawThumb.length <= MAX_PROOF_THUMBNAIL_CHARS && SAFE_JPEG_DATA_URL_RE.test(rawThumb)
    ? rawThumb
    : '';

  const proof = {
    screen: screen || 'unknown',
    title: title || screen || 'Room TV Display',
    ...(viewport ? { viewport } : {}),
    scale,
    ...(sha ? { sha } : {}),
    visible_items: visibleItems,
    captured_at: capturedAt,
    ...(degradedReason ? { degraded_reason: degradedReason } : {}),
  };

  while (JSON.stringify(proof).length > MAX_PROOF_BYTES && proof.visible_items.length > 0) {
    proof.visible_items.pop();
  }
  if (JSON.stringify(proof).length > MAX_PROOF_BYTES) {
    return { ok: false, proof: null, error: 'Live Proof Snapshot Exceeds Size Limit' };
  }
  if (thumbnailDataUrl) {
    proof.thumbnail_data_url = thumbnailDataUrl;
  }

  return { ok: true, proof, error: '' };
}

/**
 * Maintain a bounded 48-bucket rolling uptime ring (3.5h per bucket = 7 days)
 * inside `config.telemetry`. Tracks `uptime_pct`, `disconnect_count`, and
 * `degraded_reason` while adding <160 bytes to the device config JSON.
 */
export function updateUptimeTelemetry(
  prevTelemetry = {},
  {
    nowMs = Date.now(),
    lastHeartbeatIso = null,
    degradedReason = '',
    rttMs = null,
    downlinkMbps = null,
    effectiveType = '',
    deviceMemoryGb = null,
  } = {}
) {
  const prev = prevTelemetry && typeof prevTelemetry === 'object' ? prevTelemetry : {};
  const bucketNow = Math.floor(Math.max(0, Number(nowMs) || Date.now()) / UPTIME_BUCKET_MS);
  const prevRingRaw = typeof prev.uptime_ring === 'string' && /^[01]+$/.test(prev.uptime_ring)
    ? prev.uptime_ring
    : '';
  const prevBucket = Number.isInteger(Number(prev.uptime_bucket)) && Number(prev.uptime_bucket) > 0
    ? Number(prev.uptime_bucket)
    : null;

  let ring = '';
  if (!prevRingRaw || prevBucket === null) {
    ring = '1';
  } else {
    const delta = bucketNow - prevBucket;
    if (delta <= 0) {
      ring = `${prevRingRaw.slice(0, -1)}1`;
    } else if (delta >= UPTIME_RING_BUCKETS) {
      ring = `${'0'.repeat(UPTIME_RING_BUCKETS - 1)}1`;
    } else {
      const zeros = '0'.repeat(Math.max(0, delta - 1));
      ring = `${prevRingRaw}${zeros}1`.slice(-UPTIME_RING_BUCKETS);
    }
  }

  let disconnectCount = Math.max(0, Math.floor(Number(prev.disconnect_count) || 0));
  if (lastHeartbeatIso) {
    const lastMs = Date.parse(String(lastHeartbeatIso));
    if (Number.isFinite(lastMs) && (nowMs - lastMs) > DISCONNECT_GAP_MS) {
      disconnectCount += 1;
    }
  }

  const onlineBuckets = ring.split('').filter((ch) => ch === '1').length;
  const uptimePct = ring.length > 0
    ? Number(((onlineBuckets / ring.length) * 100).toFixed(1))
    : 100;

  const explicitReason = normalizeDegradedReason(degradedReason);
  const detectedReason = detectDegradedTelemetry({
    rttMs,
    downlinkMbps,
    effectiveType,
    deviceMemoryGb,
    disconnectCount,
  });
  const finalDegraded = explicitReason || detectedReason || '';

  return {
    uptime_ring: ring,
    uptime_bucket: bucketNow,
    uptime_pct: uptimePct,
    disconnect_count: disconnectCount,
    ...(finalDegraded ? { degraded_reason: finalDegraded } : {}),
  };
}

/**
 * Collect a privacy-safe, bounded live proof snapshot from the running TV DOM.
 * Safe no-op in SSR environments.
 */
export function collectClientLiveProof({
  screen = '',
  title = '',
  sha = '',
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (!win || !doc) return null;
  const viewport = win.innerWidth > 0 && win.innerHeight > 0
    ? `${Math.round(win.innerWidth)}x${Math.round(win.innerHeight)}`
    : '';
  const canvas = doc.querySelector?.('[data-tv-stage-canvas]');
  const scaleRaw = Number(canvas?.dataset?.tvStageScale || win.__commanderTvTelemetry?.stage_scale || 1);
  const scale = Number.isFinite(scaleRaw) && scaleRaw > 0 ? Number(scaleRaw.toFixed(3)) : 1;

  const headingEl = doc.querySelector?.('h1, h2, [data-tv-board-title]');
  const resolvedTitle = cleanShortText(
    title || headingEl?.textContent || doc.title || screen || 'Room TV Display',
    100
  );

  const visibleItems = [];
  const candidates = doc.querySelectorAll?.('article[aria-label], [data-tv-proof-item], h2, h3') || [];
  for (const el of candidates) {
    if (visibleItems.length >= MAX_PROOF_VISIBLE_ITEMS) break;
    const rawText = el.getAttribute?.('aria-label') || el.textContent || '';
    const cleaned = cleanShortText(rawText, 60);
    if (cleaned && cleaned !== resolvedTitle && !visibleItems.includes(cleaned)) {
      visibleItems.push(cleaned);
    }
  }

  const conn = win.navigator?.connection || win.navigator?.mozConnection || win.navigator?.webkitConnection || null;
  const degradedReason = detectDegradedTelemetry({
    rttMs: conn?.rtt,
    downlinkMbps: conn?.downlink,
    effectiveType: conn?.effectiveType,
    deviceMemoryGb: win.navigator?.deviceMemory,
  });

  const resolvedScreen = cleanShortText(
    screen || win.location?.pathname || 'tv',
    64
  );
  let nativeThumb = '';
  try {
    if (win.CommanderNativeKiosk && typeof win.CommanderNativeKiosk.captureThumbnailBase64 === 'function') {
      const captured = win.CommanderNativeKiosk.captureThumbnailBase64(320, 58);
      if (typeof captured === 'string' && captured.startsWith('data:image/jpeg;base64,')) {
        nativeThumb = captured;
      }
    }
  } catch { /* low-RAM stick falls back cleanly to DOM metadata */ }

  const sanitized = sanitizeLiveProofPayload({
    screen: resolvedScreen,
    title: resolvedTitle,
    viewport,
    scale,
    sha: sha || win.__commanderTvTelemetry?.build_sha || '',
    visible_items: visibleItems,
    captured_at: new Date().toISOString(),
    degraded_reason: degradedReason,
    ...(nativeThumb ? { thumbnail_data_url: nativeThumb } : {}),
  });
  return sanitized.ok ? sanitized.proof : null;
}

const tvLiveProof = {
  MAX_PROOF_BYTES,
  MAX_PROOF_VISIBLE_ITEMS,
  UPTIME_RING_BUCKETS,
  UPTIME_BUCKET_MS,
  DISCONNECT_GAP_MS,
  DEGRADED_REASONS,
  normalizeDegradedReason,
  degradedReasonLabel,
  detectDegradedTelemetry,
  sanitizeLiveProofPayload,
  updateUptimeTelemetry,
  collectClientLiveProof,
};
export default tvLiveProof;
