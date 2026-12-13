/**
 * Shared helpers and constants for Feature Table Streaming & OBS / vMix Overlay controls.
 */
import { asObject } from '../../../lib/commander/apiShape';

export const OVERLAY_THEME_OPTIONS = [
  { id: 'smarterdesign_dark', label: 'SmarterDesign Navy' },
  { id: 'broadcast_minimal', label: 'Broadcast Minimal' },
  { id: 'high_contrast_tv', label: 'High-Contrast TV' },
];

export const DEFAULT_OVERLAY_CONFIG = {
  showPotSize: true,
  showPlayerNames: true,
  showChipCounts: true,
  showBlinds: true,
  showClubLogo: true,
  showHighHandTicker: false,
  showHoleCards: false,
  rfidEnabled: false,
  holeCardSecurityLock: true,
  streamTitle: '',
  watchUrl: '',
  rtmpIngestUrl: '',
  obsWsUrl: '',
  overlayTheme: 'smarterdesign_dark',
  autoSwitchLobbyTv: false,
  lobbyTvDeviceId: '',
};

export const DELAY_PRESETS = [
  { minutes: 0, label: '0m (Live)' },
  { minutes: 5, label: '5m' },
  { minutes: 10, label: '10m' },
  { minutes: 15, label: '15m' },
  { minutes: 30, label: '30m' },
];

export const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function extractApiError(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export function validateObsWsUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return { ok: true, value: '' };
  if (value.length > 240) {
    return { ok: false, error: 'OBS WebSocket URL Must Be 240 Characters Or Fewer.' };
  }
  if (!/^wss?:\/\/[^\s]+$/i.test(value)) {
    return { ok: false, error: 'OBS WebSocket URL Must Start With ws:// Or wss://.' };
  }
  return { ok: true, value };
}

export function normalizeOverlayTheme(theme) {
  const clean = String(theme || '').trim().toLowerCase();
  if (OVERLAY_THEME_OPTIONS.some((opt) => opt.id === clean)) return clean;
  return 'smarterdesign_dark';
}

export function mergeOverlayConfig(raw) {
  const obj = asObject(raw);
  const rawWsUrl = typeof obj.obs_ws_url === 'string'
    ? obj.obs_ws_url
    : (typeof obj.obsWsUrl === 'string' ? obj.obsWsUrl : '');
  const rawTheme = obj.overlay_theme || obj.overlayTheme || 'smarterdesign_dark';
  return {
    ...DEFAULT_OVERLAY_CONFIG,
    ...obj,
    showPotSize: obj.showPotSize !== undefined ? Boolean(obj.showPotSize) : true,
    showPlayerNames: obj.showPlayerNames !== undefined ? Boolean(obj.showPlayerNames) : true,
    showChipCounts: obj.showChipCounts !== undefined ? Boolean(obj.showChipCounts) : true,
    showBlinds: obj.showBlinds !== undefined ? Boolean(obj.showBlinds) : true,
    showClubLogo: obj.showClubLogo !== undefined ? Boolean(obj.showClubLogo) : true,
    showHighHandTicker: Boolean(obj.showHighHandTicker),
    showHoleCards: Boolean(obj.showHoleCards),
    rfidEnabled: Boolean(obj.rfidEnabled),
    holeCardSecurityLock: obj.holeCardSecurityLock !== undefined ? Boolean(obj.holeCardSecurityLock) : true,
    streamTitle: typeof obj.streamTitle === 'string' ? obj.streamTitle : '',
    watchUrl: typeof obj.watchUrl === 'string' ? obj.watchUrl : '',
    rtmpIngestUrl: typeof obj.rtmpIngestUrl === 'string' ? obj.rtmpIngestUrl : '',
    obsWsUrl: rawWsUrl,
    obs_ws_url: rawWsUrl,
    overlayTheme: normalizeOverlayTheme(rawTheme),
    overlay_theme: normalizeOverlayTheme(rawTheme),
    autoSwitchLobbyTv: Boolean(obj.autoSwitchLobbyTv ?? obj.auto_switch_lobby_tv),
    lobbyTvDeviceId: typeof (obj.lobbyTvDeviceId || obj.lobby_tv_device_id) === 'string'
      ? String(obj.lobbyTvDeviceId || obj.lobby_tv_device_id).trim().slice(0, 128)
      : '',
  };
}

export function formatDurationClock(startedAt, nowMs) {
  if (!startedAt || nowMs == null) return '00:00:00';
  const startedMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedMs)) return '00:00:00';
  const elapsedSec = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
}

export function formatEndedDuration(startedAt, endedAt) {
  if (!startedAt || !endedAt) return 'Unknown';
  const diffMs = Math.max(0, new Date(endedAt).getTime() - new Date(startedAt).getTime());
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}m`;
}

export function buildObsOverlayUrl(origin, venueId, stream, overrideConfig) {
  const base = origin || 'https://commander.smarter.poker';
  const overlay = overrideConfig ? mergeOverlayConfig(overrideConfig.overlay_config) : mergeOverlayConfig(stream?.overlay_config);
  const delay = overrideConfig ? (overrideConfig.delay_minutes ?? 15) : (stream?.delay_minutes ?? 15);
  const params = new URLSearchParams({
    venue_id: String(venueId || ''),
    table: String(stream?.table_number || ''),
    overlay: '1',
    pot: overlay.showPotSize ? '1' : '0',
    names: overlay.showPlayerNames ? '1' : '0',
    chips: overlay.showChipCounts ? '1' : '0',
    blinds: overlay.showBlinds ? '1' : '0',
    logo: overlay.showClubLogo ? '1' : '0',
    ticker: overlay.showHighHandTicker ? '1' : '0',
    rfid: overlay.showHoleCards || overlay.rfidEnabled ? '1' : '0',
    delay: String(delay),
    theme: overlay.overlayTheme || 'smarterdesign_dark',
  });
  return `${base}/commander/displays/tables?${params.toString()}`;
}

export function buildTournamentStreamOverlayPath({ tournamentId, venueId, bg = 'transparent', position = 'bottom' }) {
  const params = new URLSearchParams();
  if (tournamentId && String(tournamentId).trim()) {
    params.set('tournamentId', String(tournamentId).trim());
  }
  if (venueId && String(venueId).trim()) {
    params.set('venueId', String(venueId).trim());
  }
  params.set('bg', bg === 'chroma' ? 'chroma' : 'transparent');
  params.set('position', position === 'top' ? 'top' : 'bottom');
  return `/commander/displays/stream-overlay?${params.toString()}`;
}
