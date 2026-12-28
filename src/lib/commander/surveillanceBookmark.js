/**
 * Surveillance Camera Bookmark & T - 30s Clip Deep-Link Helper (P3-21)
 *
 * Reuses and re-exports the authoritative ONVIF / VMS / NVR HTTPS deep-link
 * primitives (`nvrDeepLink.js`) to assemble deterministic `T - 30s` surveillance
 * camera bookmarks for cage chargeback & patron dispute defense packets.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import {
  SUPPORTED_NVR_PROVIDERS,
  resolveNvrCameraTarget,
  buildNvrClipJumpUrl,
} from './nvrDeepLink';

export {
  SUPPORTED_NVR_PROVIDERS,
  resolveNvrCameraTarget,
  buildNvrClipJumpUrl,
};

function extractPromoTableNumber(record) {
  if (!record || typeof record !== 'object') return null;
  const direct = record.table_number ?? record.game_details?.table_number ?? record.metadata?.table_number ?? null;
  if (direct !== null && direct !== undefined && String(direct).trim() !== '') {
    return String(direct).trim();
  }
  const hay = `${record.prize_description || ''} ${record.notes || ''}`;
  const m = hay.match(/\b(?:Table|T)\s*#?\s*(\d{1,3})\b/i);
  return m?.[1] ? m[1] : null;
}

/**
 * Compute `T - 30s` NVR deep-link for an incident row/detail card (`created_at` / `occurred_at` + `table_number`).
 * Returns `null` when NVR HTTPS `base_url` is unconfigured or table/timestamp is missing.
 */
export function resolveIncidentNvrBookmarkUrl(nvrCameraMap, incident) {
  if (!incident || typeof incident !== 'object') return null;
  const eventUtc = incident.occurred_at || incident.created_at || null;
  const tableNumber = incident.table_number ?? null;
  if (!eventUtc || tableNumber === null || tableNumber === undefined || String(tableNumber).trim() === '') {
    return null;
  }
  const parsedMs = Date.parse(String(eventUtc));
  if (!Number.isFinite(parsedMs)) return null;
  return buildNvrClipJumpUrl(nvrCameraMap || {}, {
    tableNumber,
    eventUtc,
    preRollSeconds: 30,
  });
}

/**
 * Compute `T - 30s` NVR deep-link for a High-Hand, Bad-Beat, Splash-Pot, or Promotion award card.
 * Returns `null` when NVR HTTPS `base_url` is unconfigured or table/timestamp is missing.
 */
export function resolvePromoNvrBookmarkUrl(nvrCameraMap, record) {
  if (!record || typeof record !== 'object') return null;
  const eventUtc = record.paid_at || record.verified_at || record.occurred_at || record.created_at || null;
  const tableNumber = extractPromoTableNumber(record);
  if (!eventUtc || !tableNumber) return null;
  const parsedMs = Date.parse(String(eventUtc));
  if (!Number.isFinite(parsedMs)) return null;
  return buildNvrClipJumpUrl(nvrCameraMap || {}, {
    tableNumber,
    eventUtc,
    preRollSeconds: 30,
  });
}

/**
 * Compute `T - 30s` NVR deep-link for a Loss-Prevention flagged void, comp, or manual card-time anomaly row.
 * Returns `null` when NVR HTTPS `base_url` is unconfigured or timestamp is missing.
 */
export function resolveLossPreventionNvrBookmarkUrl(nvrCameraMap, row) {
  if (!row || typeof row !== 'object') return null;
  const eventUtc = row.latest_at || row.occurred_at || row.created_at || row.closed_at || row.window_end_at || null;
  if (!eventUtc) return null;
  const parsedMs = Date.parse(String(eventUtc));
  if (!Number.isFinite(parsedMs)) return null;
  const hasTable = row.table_number !== null && row.table_number !== undefined && String(row.table_number).trim() !== '';
  return buildNvrClipJumpUrl(nvrCameraMap || {}, {
    tableNumber: hasTable ? row.table_number : null,
    cageWindow: hasTable ? null : 'main',
    eventUtc,
    preRollSeconds: 30,
  });
}

export const DEFAULT_DISPUTE_PREROLL_SECONDS = 30;
export const DEFAULT_DISPUTE_POSTROLL_SECONDS = 60;
const FALLBACK_HTTPS_NVR_BASE = 'https://nvr.commander.local';

/**
 * Compute a deterministic `T - 30s` NVR surveillance camera bookmark summary
 * for a cage transaction or dispute defense packet.
 */
export function buildDisputeSurveillanceBookmark({
  nvrCameraMap = {},
  tableNumber = null,
  cageWindow = 'main',
  explicitChannel = null,
  eventUtc = null,
  preRollSeconds = DEFAULT_DISPUTE_PREROLL_SECONDS,
  postRollSeconds = DEFAULT_DISPUTE_POSTROLL_SECONDS,
  recordedBookmarks = [],
} = {}) {
  const safeMap = nvrCameraMap && typeof nvrCameraMap === 'object' && !Array.isArray(nvrCameraMap)
    ? nvrCameraMap
    : {};
  const useTable = tableNumber !== null && tableNumber !== undefined && tableNumber !== ''
    ? tableNumber
    : null;
  const useCage = useTable === null ? (cageWindow || 'main') : null;

  const parsedEventMs = eventUtc !== null && eventUtc !== undefined
    ? (typeof eventUtc === 'number' ? eventUtc : Date.parse(String(eventUtc)))
    : Date.now();
  const eventMs = Number.isFinite(parsedEventMs) ? parsedEventMs : Date.now();
  const preSec = Math.max(1, Math.min(3600, Math.round(Number(preRollSeconds) || DEFAULT_DISPUTE_PREROLL_SECONDS)));
  const postSec = Math.max(5, Math.min(3600, Math.round(Number(postRollSeconds) || DEFAULT_DISPUTE_POSTROLL_SECONDS)));

  const startIso = new Date(eventMs - preSec * 1000).toISOString();
  const eventIso = new Date(eventMs).toISOString();
  const endIso = new Date(eventMs + postSec * 1000).toISOString();

  const target = resolveNvrCameraTarget(safeMap, {
    tableNumber: useTable,
    cageWindow: useCage,
    explicitChannel,
  });

  const configuredClipUrl = buildNvrClipJumpUrl(safeMap, {
    tableNumber: useTable,
    cageWindow: useCage,
    explicitChannel,
    eventUtc: eventIso,
    preRollSeconds: preSec,
    postRollSeconds: postSec,
  });

  const fallbackClipUrl = configuredClipUrl || buildNvrClipJumpUrl(
    { ...safeMap, base_url: FALLBACK_HTTPS_NVR_BASE },
    {
      tableNumber: useTable,
      cageWindow: useCage,
      explicitChannel,
      eventUtc: eventIso,
      preRollSeconds: preSec,
      postRollSeconds: postSec,
    },
  );

  const sanitizedRecorded = (Array.isArray(recordedBookmarks) ? recordedBookmarks : [])
    .filter((b) => b && typeof b === 'object')
    .map((b) => ({
      id: b.id || null,
      camera_channel: b.camera_channel || target.cameraChannel,
      vms_provider: b.vms_provider || target.provider,
      event_type: b.event_type || null,
      severity: b.severity || null,
      event_utc: b.event_utc || null,
      clip_jump_url: typeof b.clip_jump_url === 'string' && b.clip_jump_url.startsWith('https://')
        ? b.clip_jump_url
        : null,
    }));

  return {
    vms_provider: target.provider,
    camera_channel: target.cameraChannel,
    nvr_configured: Boolean(configuredClipUrl),
    pre_roll_seconds: preSec,
    post_roll_seconds: postSec,
    event_utc: eventIso,
    t_minus_30s_utc: startIso,
    clip_end_utc: endIso,
    clip_jump_url: fallbackClipUrl,
    recorded_bookmarks: sanitizedRecorded,
  };
}

export default {
  SUPPORTED_NVR_PROVIDERS,
  DEFAULT_DISPUTE_PREROLL_SECONDS,
  DEFAULT_DISPUTE_POSTROLL_SECONDS,
  resolveNvrCameraTarget,
  buildNvrClipJumpUrl,
  buildDisputeSurveillanceBookmark,
  resolveIncidentNvrBookmarkUrl,
  resolvePromoNvrBookmarkUrl,
  resolveLossPreventionNvrBookmarkUrl,
};
