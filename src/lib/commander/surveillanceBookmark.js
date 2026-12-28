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
};
