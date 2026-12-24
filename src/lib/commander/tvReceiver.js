// Receiver observations describe a browser profile. Never use them to authorize a TV.
const short = (s) => typeof s === 'string' && /^[a-zA-Z0-9._ -]{1,40}$/.test(s) ? s : '';
const version = (s) => /^\d+(?:\.\d+){1,3}$/.test(short(s)) ? s : '';
const tag = (s) => typeof s === 'string' && /^[a-f0-9]{16}$/.test(s) ? s : '';

export function receiverPlatform(ua = '', native = null) {
  const kiosk = /CommanderTvKiosk\//i.test(ua) || Boolean(native);
  return {
    kind: kiosk ? 'kiosk' : /Silk\//i.test(ua) ? 'silk' : 'browser',
    model: short(native?.model) || short(ua.match(/\b(AFT[A-Z0-9]+)\b/i)?.[1]),
    os: short(ua.match(/Android [\d.]+/i)?.[0]),
    version: version(native?.app_version) || version(ua.match(/CommanderTvKiosk\/([\d.]+)/i)?.[1]),
  };
}

function newTag() {
  if (!globalThis.crypto?.getRandomValues) return '';
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, '0')).join('');
}

let session;
let available;
let measuredAt = 0;
export function readReceiver(native) {
  if (typeof window === 'undefined') return undefined;
  if (!session) session = newTag();
  let profile = '';
  try {
    const key = 'commander_tv_profile_v1';
    profile = tag(window.localStorage.getItem(key));
    if (!profile) {
      const id = newTag();
      window.localStorage.setItem(key, id);
      profile = tag(window.localStorage.getItem(key));
    }
  } catch { /* Some browser profiles disallow persistent storage. */ }
  // Site quota is not physical RAM or free disk. Never wait on it to send a heartbeat.
  if (Date.now() - measuredAt > 300000 && window.navigator.storage?.estimate) {
    measuredAt = Date.now();
    try {
      window.navigator.storage.estimate().then(({ quota, usage }) => {
        available = Number.isFinite(quota - usage) ? Math.max(0, Math.floor((quota - usage) / 1048576)) : undefined;
      }).catch(() => { available = undefined; });
    } catch { available = undefined; }
  }
  return { ...receiverPlatform(window.navigator.userAgent, native), session, profile, available };
}

export function mergeReceiver(telemetry, raw, now, previousAt) {
  if (Date.parse(now) - Date.parse(previousAt) >= 120000) {
    const history = Array.isArray(telemetry.gaps) ? telemetry.gaps : [];
    telemetry.gaps = [...history.slice(-2), [previousAt, now]];
  }
  if (!raw || !['kiosk', 'silk', 'browser'].includes(raw.kind)) return;
  const previous = telemetry.receiver || {};
  const session = tag(raw.session);
  const profile = tag(raw.profile);
  const time = Date.parse(now);
  const recent = (stamp) => time >= Date.parse(stamp) && time - Date.parse(stamp) < 120000;
  const next = {
    kind: raw.kind, model: short(raw.model), os: short(raw.os),
    session, profile, at: now,
  };
  if (Number.isSafeInteger(raw.available) && raw.available >= 0 && raw.available <= 10000000) next.available = raw.available;
  if (previous.profile && profile && previous.profile !== profile) next.changed = now;
  else if (previous.changed) next.changed = previous.changed;
  // One reload is normal. A returning after B within two minutes suggests concurrent sessions.
  if (session && tag(previous.session) && recent(previous.at)) {
    if (session !== previous.session) {
      next.prior = previous.session;
      next.priorAt = previous.at;
      if (session === previous.prior && recent(previous.priorAt)) next.conflict = now;
    } else if (recent(previous.priorAt)) {
      next.prior = previous.prior;
      next.priorAt = previous.priorAt;
    }
    if (!next.conflict && recent(previous.conflict)) next.conflict = previous.conflict;
  }
  telemetry.receiver = next;
  // The heartbeat merges older telemetry. Clear native-only data after switching to Silk.
  if (raw.kind !== 'kiosk') {
    for (const key of ['native_app_version', 'hdmi_connected', 'render_crashes', 'wifi_rssi', 'lan_ip']) delete telemetry[key];
  } else if (version(raw.version)) telemetry.native_app_version = raw.version;
}

export function receiverLabel(receiver) {
  return ({ kiosk: 'Commander TV App', silk: 'Amazon Silk', browser: 'Web Browser' })[receiver?.kind] || 'Not Reported';
}

// Allowlist only, excluding IPs, raw config, credentials, pairing codes and screen contents.
export function receiverReport(device, health) {
  const t = device.config?.telemetry || {};
  const r = t.receiver;
  const items = [
    'Commander TV Diagnostics',
    'Receiver: ' + receiverLabel(r),
    'Profile: ' + (tag(r?.profile) || 'Not Reported'),
    'Hardware: ' + ([short(r?.model), short(r?.os)].filter(Boolean).join(' / ') || 'Not Reported'),
    'Build: ' + (short(t.build_sha) || 'Unknown'),
    'Status: ' + health.status,
    'Last Check-In: ' + (device.last_heartbeat || 'Unknown'),
    'Assigned: ' + (short(device.display_mode) || 'Unknown'),
    'Last Report: ' + (short(device.reported_screen) || 'Unknown'),
    ...health.warnings,
  ];
  if (Number.isFinite(t.api_p95_ms)) items.push('API p95: ' + t.api_p95_ms + ' ms');
  if (!device.is_online) items.push('Check power and Wi-Fi. Open Commander TV on this stick before trying to pair again.');
  if (r?.conflict) items.push('Close Extra TV Tabs. Use A Separate Pairing For Each Stick.');
  if (t.hdmi_connected === false) items.push('Check The TV Input And HDMI Connection.');
  if (r?.kind === 'silk') items.push('Keep This Browser Profile Or Pair The Commander TV App Separately.');
  if (t.health_status === 'degraded') items.push('Check The Frame Rate, Network Signal And API Response Time.');
  return items.join('\n');
}

// Only one in-flight delta per document. Reuse the batch receipt if the response is lost.
let pendingBatch;
export function impressionBatch(deviceId, counts) {
  if (pendingBatch?.deviceId === deviceId) return pendingBatch;
  const delta = Object.fromEntries(Object.entries(counts || {})
    .filter(([id, count]) => /^[a-zA-Z0-9._:-]{1,64}$/.test(id) && Number.isSafeInteger(count) && count > 0)
    .slice(0, 40).map(([id, count]) => [id, Math.min(count, 1000)]));
  if (!Object.keys(delta).length) return null;
  pendingBatch = { deviceId, id: newTag() + newTag(), delta };
  return pendingBatch;
}

export function acknowledgeImpressions(batch, counts) {
  if (!batch || batch !== pendingBatch || !counts) return;
  for (const [id, value] of Object.entries(batch.delta)) {
    const left = (Number(counts[id]) || 0) - value;
    if (left > 0) counts[id] = left;
    else delete counts[id];
  }
  pendingBatch = null;
}
