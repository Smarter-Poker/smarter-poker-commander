/**
 * Shared helpers and constants for Feature Table Streaming & OBS / vMix Overlay controls.
 */
import { asArray, asObject } from '../../../lib/commander/apiShape';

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

export function validateObsWsUrl(rawUrl, { pageProtocol = null } = {}) {
  const value = String(rawUrl || '').trim();
  if (!value) return { ok: true, value: '', warning: '' };
  if (value.length > 240) {
    return { ok: false, error: 'OBS WebSocket URL Must Be 240 Characters Or Fewer.' };
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: 'Enter A Valid OBS WebSocket URL Such As ws://127.0.0.1:4455.' };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, error: 'OBS WebSocket URL Must Start With ws:// Or wss://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Remove Credentials From The OBS WebSocket URL And Use The Password Field.' };
  }
  const host = String(parsed.hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, error: 'OBS WebSocket URL Must Include A Valid Hostname.' };
  }
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const effectiveProto = pageProtocol
    || (typeof window !== 'undefined' && window.location ? window.location.protocol : '');
  const warning = parsed.protocol === 'ws:' && !isLoopback && effectiveProto === 'https:'
    ? 'HTTPS Pages Block Unencrypted ws:// To Remote LAN Hosts. Use wss:// Or Run OBS Locally (ws://127.0.0.1:4455).'
    : '';
  return { ok: true, value, warning };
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

export function buildRfidStreamOverlayUrl({
  baseUrl,
  tableId,
  venueId,
  overlayKey,
  bg,
} = {}) {
  const base = String(baseUrl || 'https://commander.smarter.poker').replace(/\/+$/, '');
  return `${base}/commander/displays/stream-overlay/${encodeURIComponent(tableId ?? '')}?venue_id=${encodeURIComponent(venueId ?? '')}${overlayKey ? `&overlay_key=${encodeURIComponent(overlayKey)}` : ''}${bg === 'chroma' ? '&bg=chroma' : ''}`;
}

export function formatPublicPlayerAlias(rawName) {
  const cleaned = String(rawName || '')
    .replace(/\S+@\S+\.\S+/g, '')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Player';
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 1) return parts[0];
  const first = parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

const CASH_HOUSE_RULE_LABELS = {
  straddle: 'Straddle',
  bomb_pots: 'Bomb Pots',
  run_it_twice: 'Run It Twice',
  kill_pot: 'Kill Pot',
  no_chop: 'No Chop',
  mississippi_straddle: 'Mississippi Straddle',
  double_board_bomb_pot: 'Double-Board Bomb Pot',
  seven_two_game: '7-2 Bounty Game',
  ante_rock: 'Button Ante Or Rock',
};

/** Normalize public cash feature-table stream payload for transparent broadcast rendering. */
export function formatCashFeatureTableSummary(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const tbl = asObject(payload.table);
  const venue = asObject(payload.venue);
  const stream = asObject(payload.stream);
  const overlayCfg = asObject(stream.overlay_config);
  const tableNumber = Number(tbl.table_number);
  if (!Number.isInteger(tableNumber) || tableNumber < 1) return null;
  const gameType = String(tbl.game_type || 'NLH').toUpperCase();
  const stakes = String(tbl.stakes || '').trim();
  const maxSeats = Math.max(2, Math.min(12, Number(tbl.max_seats) || 9));
  const seats = asArray(tbl.seats)
    .filter((s) => s && Number.isInteger(Number(s.seat_number)))
    .map((s) => ({
      seatNumber: Number(s.seat_number),
      alias: formatPublicPlayerAlias(s.player_name),
    }))
    .sort((a, b) => a.seatNumber - b.seatNumber);
  const houseRules = asArray(tbl.house_rules)
    .map((k) => CASH_HOUSE_RULE_LABELS[String(k || '').trim().toLowerCase()])
    .filter(Boolean);
  const defaultTitle = tbl.table_name
    ? `${tbl.table_name} - ${gameType}${stakes ? ` ${stakes}` : ''}`
    : `Feature Table ${tableNumber} - ${gameType}${stakes ? ` ${stakes}` : ''}`;

  return {
    venueName: String(venue.name || 'Poker Room'),
    tableNumber,
    tableLabel: tbl.table_name ? String(tbl.table_name) : `Table ${tableNumber}`,
    streamTitle: typeof overlayCfg.streamTitle === 'string' && overlayCfg.streamTitle.trim()
      ? overlayCfg.streamTitle.trim()
      : defaultTitle,
    gameType,
    stakes,
    gameLine: [gameType, stakes].filter(Boolean).join(' '),
    maxSeats,
    seatedCount: seats.length,
    dealerAlias: tbl.dealer_name ? formatPublicPlayerAlias(tbl.dealer_name) : '',
    streamStatus: String(stream.status || 'offline').toLowerCase() === 'live' ? 'Live' : 'Standby',
    delayMinutes: Number.isFinite(Number(stream.delay_minutes)) ? Math.max(0, Number(stream.delay_minutes)) : 0,
    showPlayerNames: overlayCfg.showPlayerNames !== false,
    showBlinds: overlayCfg.showBlinds !== false,
    houseRules,
    seats,
  };
}
