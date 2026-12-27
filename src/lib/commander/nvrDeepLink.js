/**
 * ONVIF / VMS / NVR Camera Mapping & T - 30s Clip Deep-Link Builder (P2-14).
 *
 * Reads `commander_venue_settings.nvr_camera_map`:
 *   {
 *     provider: 'unifi_protect' | 'verkada' | 'milestone' | 'hikvision' | 'generic',
 *     base_url: 'https://nvr.club.example',
 *     tables: { "1": "cam-tbl-1" },
 *     cage: { "main": "cam-cage-1" }
 *   }
 * Strictly enforces `https:` URLs only so untrusted schemes (`http:`, `javascript:`, `data:`)
 * can never be emitted into surveillance bookmarks or manager dashboards.
 */

export const SUPPORTED_NVR_PROVIDERS = Object.freeze([
  'unifi_protect',
  'verkada',
  'milestone',
  'hikvision',
  'generic',
]);

function sanitizeHttpsBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function formatHikvisionCompactUtc(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Resolve provider, HTTPS base URL, and camera channel ID from `nvr_camera_map`.
 */
export function resolveNvrCameraTarget(
  nvrMap = {},
  { tableNumber = null, cageWindow = null, explicitChannel = null } = {},
) {
  const map = nvrMap && typeof nvrMap === 'object' && !Array.isArray(nvrMap) ? nvrMap : {};
  const rawProvider = String(map.provider || map.vms_provider || 'generic').trim().toLowerCase();
  const provider = SUPPORTED_NVR_PROVIDERS.includes(rawProvider) ? rawProvider : 'generic';
  const baseUrl = sanitizeHttpsBaseUrl(map.base_url);

  let cameraChannel = null;
  if (explicitChannel && String(explicitChannel).trim()) {
    cameraChannel = String(explicitChannel).trim().slice(0, 80);
  } else if (tableNumber !== null && tableNumber !== undefined && tableNumber !== '') {
    const tn = String(tableNumber).trim();
    const tablesObj = map.tables && typeof map.tables === 'object' && !Array.isArray(map.tables)
      ? map.tables
      : {};
    const mapped =
      tablesObj[tn]
      || map[`table_${tn}`]
      || map[`table:${tn}`]
      || map[`T${tn}`]
      || null;
    cameraChannel = mapped && String(mapped).trim()
      ? String(mapped).trim().slice(0, 80)
      : `CAM-TBL-${tn.padStart(2, '0')}`;
  } else if (cageWindow && String(cageWindow).trim()) {
    const cw = String(cageWindow).trim();
    const cageObj = map.cage && typeof map.cage === 'object' && !Array.isArray(map.cage)
      ? map.cage
      : (map.cages && typeof map.cages === 'object' && !Array.isArray(map.cages)
        ? map.cages
        : (map.cage_windows && typeof map.cage_windows === 'object' ? map.cage_windows : {}));
    const mapped =
      cageObj[cw]
      || map[`cage_${cw}`]
      || map[`cage:${cw}`]
      || null;
    cameraChannel = mapped && String(mapped).trim()
      ? String(mapped).trim().slice(0, 80)
      : `CAM-CAGE-${cw.toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'MAIN'}`;
  } else {
    const fallback = map.default_channel || map.overview_channel || 'CAM-MAIN-FLOOR';
    cameraChannel = String(fallback).trim().slice(0, 80);
  }

  return {
    provider,
    baseUrl,
    cameraChannel,
  };
}

/**
 * Build an HTTPS-only `T - preRollSeconds` (default `T - 30s`) NVR clip jump URL.
 * Returns `null` when `nvrMap.base_url` is absent or not a valid `https:` URL.
 */
export function buildNvrClipJumpUrl(
  nvrMap = {},
  {
    tableNumber = null,
    cageWindow = null,
    explicitChannel = null,
    eventUtc = null,
    preRollSeconds = 30,
    postRollSeconds = 60,
  } = {},
) {
  const { provider, baseUrl, cameraChannel } = resolveNvrCameraTarget(nvrMap, {
    tableNumber,
    cageWindow,
    explicitChannel,
  });

  if (!baseUrl) return null;

  const parsedEventMs = eventUtc !== null && eventUtc !== undefined
    ? (typeof eventUtc === 'number' ? eventUtc : Date.parse(String(eventUtc)))
    : Date.now();
  const eventMs = Number.isFinite(parsedEventMs) ? parsedEventMs : Date.now();
  const preSec = Math.max(1, Math.min(3600, Math.round(Number(preRollSeconds) || 30)));
  const postSec = Math.max(5, Math.min(3600, Math.round(Number(postRollSeconds) || 60)));

  const startMs = eventMs - preSec * 1000;
  const endMs = eventMs + postSec * 1000;
  const startSec = Math.floor(startMs / 1000);
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  const ch = encodeURIComponent(cameraChannel);

  switch (provider) {
    case 'unifi_protect':
      return `${baseUrl}/protect/timelapse/${ch}?start=${startMs}&end=${endMs}`;
    case 'verkada':
      return `${baseUrl}/command/cameras/${ch}/history?ts=${startSec}&duration=${preSec + postSec}`;
    case 'milestone':
      return `${baseUrl}/XProtectMobile/playback?camera=${ch}&time=${encodeURIComponent(startIso)}&pre=${preSec}&post=${postSec}`;
    case 'hikvision':
      return `${baseUrl}/doc/page/playback.asp?channel=${ch}&starttime=${formatHikvisionCompactUtc(startMs)}&endtime=${formatHikvisionCompactUtc(endMs)}`;
    default:
      return `${baseUrl}/vms/clip?channel=${ch}&start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}&ts=${startSec}`;
  }
}

export default {
  SUPPORTED_NVR_PROVIDERS,
  resolveNvrCameraTarget,
  buildNvrClipJumpUrl,
};
