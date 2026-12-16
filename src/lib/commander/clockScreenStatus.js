import { clockOnBreak } from './tvClockHandoff';

// Both display APIs expire heartbeats after two minutes. A recent heartbeat alone
// does not confirm that a TV is rendering the expected event.
export function clockScreenStatus(device, now) {
  const isRecent = timestamp => {
    const age = now - Date.parse(timestamp);
    return Number.isFinite(age) && age >= 0 && age < 120000;
  };
  if (!device.is_online || !isRecent(device.last_heartbeat)) return 'Screen Offline';
  if (!device.reported_at) return 'Awaiting First Screen Report';
  if (!isRecent(device.reported_at)) return 'Screen Report Is Stale';
  const pinned = device.display_mode === 'clock' && device.clock_tournament_id;
  if (pinned && device.reported_screen === 'live_clock') return 'TV Is Showing Another Screen';
  if (device.reported_screen === 'live_clock' || (device.reported_screen === 'clock' && !pinned
    && (device.display_mode === 'live_clock' || device.display_mode === 'clock'))) {
    return device.reported_tournament_id ? 'Auto-Following Live Event' : 'Auto-Follow Standing By';
  }
  if (device.reported_screen !== 'clock') return 'TV Is Showing Another Screen';
  if (!device.reported_tournament_id) return 'TV Has Not Confirmed Its Event';
  return device.reported_tournament_id === device.clock_tournament_id
    ? 'Showing Assigned Event' : 'TV Is Showing A Different Event';
}

// Keep only public clock presentation values in this tab's recovery snapshot.
export function confirmedClock(payload, eventId, receivedAt) {
  const clock = payload?.clock?.clock_state;
  if (!eventId || payload?.tournament?.id !== eventId || !Number.isFinite(clock?.remaining_seconds)) return null;
  const onBreak = clockOnBreak(payload);
  const end = onBreak ? Date.parse(payload.alerts?.break_ends_at) : NaN;
  const serverTime = Number(payload.server_now_ms);
  const confirmedAt = Number.isFinite(serverTime) && serverTime > 0 ? serverTime : receivedAt;
  return {
    eventId, name: payload.tournament.name, confirmedAt,
    seconds: Math.max(0, Number.isFinite(end) ? Math.ceil((end - confirmedAt) / 1000) : clock.remaining_seconds),
    status: onBreak ? 'Break' : clock.status === 'paused' ? 'Paused' : null,
  };
}
