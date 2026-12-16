// Carry only screen preferences between the resolver and event clock. Never
// carry credentials, old tournament IDs, or an arbitrary redirect destination.
export function tvClockUrl({ venueId, deviceId, tournamentId, query = {} }) {
  const params = new URLSearchParams();
  if (deviceId) params.set('device_id', String(deviceId));
  if (venueId) params.set('venue_id', String(venueId));
  if (tournamentId) params.set('auto_follow', '1');
  for (const key of ['orientation', 'rotation', 'voice', 'voice_id', 'muted', 'bilingual', 'lang', 'ambient', 'preset', 'fallback']) {
    if (typeof query[key] === 'string' && query[key]) params.set(key, query[key]);
  }
  const route = tournamentId
    ? `/commander/tournaments/${encodeURIComponent(tournamentId)}/clock-display`
    : '/commander/displays/live-clock';
  return `${route}?${params.toString()}`;
}

export function clockEnded(status) {
  return status === 'completed' || status === 'cancelled';
}

export function clockOnBreak(data, currentRow) {
  return Boolean(data?.alerts?.on_break || data?.tournament?.status === 'break'
    || data?.clock?.current_blinds?.is_break || currentRow?.is_break);
}

export function formatCountdown(targetIso, nowMs) {
  if (!targetIso || !nowMs) return '--:--:--';
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return '--:--:--';
  const diffSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return [h, m, s].map(part => String(part).padStart(2, '0')).join(':');
}
