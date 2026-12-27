/**
 * Pure fleet-health, battery telemetry, URL-builder, table filtering, and
 * write-reconciliation helpers extracted from `pages/commander/table-tablets.js` (P2-04).
 */
import { asArray, apiError } from './apiShape';

export const STATUS_BADGE = Object.freeze({
  in_use: { bg: '#1054AE', label: 'Active' },
  available: { bg: '#1054AE', label: 'Open' },
  reserved: { bg: '#1054AE', label: 'Reserved' },
  maintenance: { bg: '#6B7280', label: 'Maint.' },
});

export const GAME_TYPE_MAP = Object.freeze({
  nlh: "No Limit Hold'em",
  nolimit: "No Limit Hold'em",
  plo: 'Pot Limit Omaha',
  potlimitomaha: 'Pot Limit Omaha',
  plh: "Pot Limit Hold'em",
  lh: "Limit Hold'em",
  limit: "Limit Hold'em",
  lo: 'Limit Omaha',
  mix: 'Mixed Games',
  mixed: 'Mixed Games',
  plo5: 'PLO 5-Card',
  plo6: 'PLO 6-Card',
  stud: 'Seven Card Stud',
  razz: 'Razz',
  horse: 'H.O.R.S.E.',
});

export function getFullGameName(type) {
  if (!type) return 'Cash Game';
  return GAME_TYPE_MAP[String(type).toLowerCase()] || String(type).toUpperCase();
}

export async function parseApiResponse(res) {
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) {
    const fallback = res.status === 401
      ? 'Session Expired - Sign In Again'
      : res.status === 403
        ? 'Not Permitted For This Venue'
        : `Request Failed (${res.status})`;
    const msg = apiError(json, fallback);
    return { ...(json || {}), success: false, error: msg, httpStatus: res.status };
  }
  if (json && json.success === false) {
    return { ...json, error: apiError(json, 'Request Failed'), httpStatus: res.status };
  }
  return { ...(json || {}), httpStatus: res.status };
}

export function formatOrdinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return String(n ?? '');
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  const mod10 = num % 10;
  if (mod10 === 1) return `${num}st`;
  if (mod10 === 2) return `${num}nd`;
  if (mod10 === 3) return `${num}rd`;
  return `${num}th`;
}

export function isTournamentSeatPendingVerification(seatTaken) {
  if (!seatTaken || typeof seatTaken !== 'object') return false;
  return Boolean(
    seatTaken.pending_verification
    || seatTaken.verified === false
    || seatTaken.status === 'registered'
    || seatTaken.status === 'seated'
  );
}

export function mergeDeviceTokenTelemetry(displayMap, tokenPayload) {
  const out = {};
  if (displayMap && typeof displayMap === 'object') {
    for (const [k, list] of Object.entries(displayMap)) {
      out[String(k)] = Array.isArray(list) ? list.map((d) => ({ ...d })) : [];
    }
  }
  const payload = tokenPayload && typeof tokenPayload === 'object' ? tokenPayload : {};
  const devices = [
    ...asArray(payload.devices),
    ...asArray(payload.tables).flatMap((t) => (Array.isArray(t?.devices) ? t.devices : (t && t.table_number != null ? [t] : []))),
  ];
  for (const dev of devices) {
    if (!dev || typeof dev !== 'object') continue;
    const fromId = typeof dev.device_id === 'string' ? dev.device_id.match(/-table-(\d+)(?:-|$)/)?.[1] : null;
    const tableNum = dev.table_number ?? dev.config?.table_number ?? dev.number ?? (fromId ? Number(fromId) : null);
    if (tableNum === null || tableNum === undefined || tableNum === '') continue;
    const key = String(tableNum);
    const bucket = (out[key] ||= []);
    const pairingId = dev.pairing_id || null;
    const devId = dev.device_id || null;
    const idx = bucket.findIndex((existing) => (
      (devId && existing.device_id === devId)
      || (pairingId && (existing.pairing_id === pairingId || String(existing.device_id || '').includes(pairingId)))
    ));
    const telemetryPatch = {
      ...(dev.telemetry !== undefined ? { telemetry: dev.telemetry } : {}),
      ...(typeof dev.low_battery === 'boolean' ? { low_battery: dev.low_battery } : {}),
      ...(typeof dev.sync_degraded === 'boolean' ? { sync_degraded: dev.sync_degraded } : {}),
      ...(dev.battery_pct !== undefined ? { battery_pct: dev.battery_pct } : {}),
      ...(dev.battery_charging !== undefined ? { battery_charging: dev.battery_charging } : {}),
      ...(dev.sync_mode !== undefined ? { sync_mode: dev.sync_mode } : {}),
      ...(dev.camera_permission !== undefined ? { camera_permission: dev.camera_permission } : {}),
    };
    if (idx >= 0) {
      bucket[idx] = {
        ...bucket[idx],
        ...telemetryPatch,
        is_online: typeof bucket[idx].is_online === 'boolean' ? bucket[idx].is_online : Boolean(dev.is_online),
        last_heartbeat: bucket[idx].last_heartbeat || dev.last_heartbeat || dev.telemetry?.telemetry_at || null,
      };
    } else if (bucket.length > 0 && !devId && !pairingId) {
      bucket[0] = { ...bucket[0], ...telemetryPatch };
    } else {
      bucket.push({
        device_id: devId || (pairingId ? `paired-table-${key}-${pairingId}` : `paired-table-${key}`),
        pairing_id: pairingId,
        pairing_label: dev.pairing_label || (pairingId ? String(pairingId).slice(-8).toUpperCase() : undefined),
        table_number: Number(tableNum),
        is_online: Boolean(dev.is_online),
        last_heartbeat: dev.last_heartbeat || dev.telemetry?.telemetry_at || null,
        ...telemetryPatch,
      });
    }
  }
  return out;
}

export function summarizeTableTelemetry(devices) {
  const list = Array.isArray(devices) ? devices : [];
  if (list.length === 0) return null;
  const primary = list.find((d) => d?.is_online) || list[0];
  const tel = primary?.telemetry && typeof primary.telemetry === 'object' ? primary.telemetry : {};
  const cfg = primary?.config && typeof primary.config === 'object' ? primary.config : {};
  const rawPct = tel.battery_pct ?? primary?.battery_pct ?? cfg.battery_pct ?? primary?.battery_level ?? cfg.battery_level ?? null;
  let pct = null;
  if (rawPct !== null && rawPct !== undefined && rawPct !== '') {
    const n = Number(rawPct);
    if (Number.isFinite(n) && n >= 0) {
      pct = n > 0 && n <= 1 && tel.battery_pct === undefined && primary?.battery_pct === undefined && cfg.battery_pct === undefined
        ? Math.round(n * 100)
        : Math.min(100, Math.round(n));
    }
  }
  const chargingRaw = tel.battery_charging ?? primary?.battery_charging ?? cfg.battery_charging ?? primary?.is_charging ?? cfg.is_charging;
  const charging = typeof chargingRaw === 'boolean' ? chargingRaw : null;
  const lowBattery = Boolean(
    primary?.low_battery === true
    || tel.low_battery === true
    || (pct !== null && pct < 15 && charging !== true)
  );
  const rawSync = String(tel.sync_mode ?? primary?.sync_mode ?? cfg.sync_mode ?? '').trim().toLowerCase();
  const isOnline = Boolean(primary?.is_online);
  const syncDegraded = Boolean(
    primary?.sync_degraded === true
    || tel.sync_degraded === true
    || rawSync === 'polling'
    || rawSync === 'degraded'
  );
  let syncMode = 'offline';
  if (!isOnline || rawSync === 'offline') syncMode = 'offline';
  else if (syncDegraded) syncMode = 'polling';
  else syncMode = 'live';
  const rawCam = String(tel.camera_permission ?? primary?.camera_permission ?? cfg.camera_permission ?? '').trim().toLowerCase();
  const cameraPermission = ['granted', 'denied', 'prompt', 'unavailable'].includes(rawCam) ? rawCam : null;
  return { pct, charging, lowBattery, syncMode, syncDegraded, cameraPermission, isOnline };
}

export function reconcileFleetWrite(pending, { freshDisplays = null, freshDirectives = null, readinessDetails = null } = {}) {
  const meta = pending?.meta || {};
  if (meta.kind === 'send_directive' && Array.isArray(freshDirectives)) {
    const matched = freshDirectives.some((d) => (
      d && d.message === meta.payload?.message
      && JSON.stringify(d.target_tables) === JSON.stringify(meta.payload?.target_tables)
    ));
    if (matched) return { confirmed: true, message: 'Floor Directive Confirmed After Reconnect' };
  }
  if (meta.kind === 'dismiss_directive' && Array.isArray(freshDirectives)) {
    const stillActive = freshDirectives.some((d) => d && String(d.id) === String(meta.directiveId));
    if (!stillActive) return { confirmed: true, message: 'Directive Dismissal Confirmed After Reconnect' };
  }
  if (meta.kind === 'revoke_device' && freshDisplays) {
    const devices = freshDisplays[meta.tableNumber] || [];
    const stillPresent = devices.some((d) => d.device_id === meta.deviceId);
    if (!stillPresent) return { confirmed: true, message: 'Tablet Revocation Confirmed After Reconnect' };
  }
  if (meta.kind === 'revoke_table' && freshDisplays) {
    const devices = freshDisplays[meta.tableNumber] || [];
    if (devices.length === 0) return { confirmed: true, message: 'Table Revocation Confirmed After Reconnect' };
  }
  if (meta.kind === 'unpair_all' && freshDisplays) {
    const remaining = Object.values(freshDisplays).flat();
    if (remaining.length === 0) return { confirmed: true, message: 'All Tablets Unpair Confirmed After Reconnect' };
  }
  if (meta.kind === 'ping_tablet' && Array.isArray(readinessDetails)) {
    const cutoffMs = Number(meta.startedAt || pending?.interruptedAt || 0) - 5000;
    const matched = readinessDetails.find((d) => (
      Number(d?.table_number) === Number(meta.tableNumber)
      && d?.ping_requested_at
      && Date.parse(d.ping_requested_at) >= cutoffMs
    ));
    if (matched) {
      return {
        confirmed: true,
        message: `Ping For Table ${meta.tableNumber} Confirmed After Reconnect`,
        ping_requested_at: matched.ping_requested_at,
      };
    }
  }
  if (meta.kind === 'reassign_tablet' && freshDisplays) {
    const p = meta.payload || {};
    const fromDevices = freshDisplays[p.from_table] || [];
    const stillOnOldTable = p.device_id
      ? fromDevices.some((d) => d.device_id === p.device_id)
      : fromDevices.length > 0;
    if (!stillOnOldTable) {
      return { confirmed: true, message: `Tablet Reassignment To Table ${p.to_table} Confirmed After Reconnect` };
    }
  }
  return { confirmed: false };
}

export function resolveTabletSelection(tables, selection, venueId) {
  if (!selection) return null;
  return (Array.isArray(tables) ? tables : []).find((t) => t
    && (t.venue_id == null || String(t.venue_id) === String(venueId))
    && String(t.table_number ?? t.number) === String(selection.table_number ?? selection.number)
    && (selection.id == null || String(t.id) === String(selection.id))
  ) || null;
}

export function isTournamentTable(table) {
  return Boolean(
    table && (
      table.mode === 'tournament'
      || table.table_purpose === 'tournament'
      || table.tournament_id
    )
  );
}

export function formatStakes(stakes) {
  if (!stakes) return '';
  const raw = String(stakes);
  if (raw.includes('$')) return raw;
  return raw.split('/').map((p) => `$${p.trim()}`).join('/');
}

export function formatTime(seconds) {
  if (!seconds || seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function getTimerColor(seconds) {
  if (seconds <= 0) return '#EF4444';
  if (seconds <= 300) return '#EF4444';
  if (seconds <= 900) return '#FCA5A5';
  return '#1054AE';
}

export function buildTableTabletUrl(origin, tableNumber, venueId = null) {
  const base = String(origin || '').replace(/\/+$/, '');
  const tNum = encodeURIComponent(String(tableNumber ?? ''));
  const vQuery = venueId ? `?venue=${encodeURIComponent(String(venueId))}` : '';
  return `${base}/commander/dealer/${tNum}${vQuery}`;
}

export function partitionTablesByFleetRole(tables) {
  const list = Array.isArray(tables) ? tables : [];
  const activeTables = list.filter((t) => t && t.status === 'in_use');
  const activeTournamentTables = activeTables.filter((t) => isTournamentTable(t));
  const activeCashTables = activeTables.filter((t) => !isTournamentTable(t));
  const idleTables = list.filter((t) => t && t.status !== 'in_use');
  return { activeTables, activeTournamentTables, activeCashTables, idleTables };
}
