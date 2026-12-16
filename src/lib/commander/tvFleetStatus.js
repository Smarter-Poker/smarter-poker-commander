import { effectiveDisplay, TV_OFFLINE_AFTER_MS } from './tvSchedule';

// Connectivity and a rendered screen are independent observations.
export function fleetStatus(dev, unavailable, timeZone, now = Date.now()) {
  const expected = effectiveDisplay(dev, new Date(now), timeZone);
  const age = now - Date.parse(dev.reported_at);
  const reported = dev.reported_screen;
  const result = { expected, reported, current: false };
  if (unavailable) return { ...result, state: 'Status Unknown' };
  const heartbeatAge = now - Date.parse(dev.last_heartbeat);
  if (!dev.is_online || !(heartbeatAge >= -5000 && heartbeatAge < TV_OFFLINE_AFTER_MS)) return { ...result, state: 'Offline' };
  if (dev.config?.telemetry?.screen_ready === false) return { ...result, state: 'Online', warning: 'Waiting For Screen Report' };
  if (!reported || !(age >= -5000 && age < TV_OFFLINE_AFTER_MS)) {
    return { ...result, state: 'Online', warning: reported ? 'Screen Report Is Stale' : 'Waiting For Screen Report' };
  }
  const targets = expected.display_mode === 'rotation' ? expected.rotation_screens || [] : [expected.display_mode];
  const matches = targets.includes(reported) || (targets.includes('clock') && !dev.clock_tournament_id && reported === 'live_clock') || (targets.includes('live_clock') && reported === 'clock');
  let warning = matches ? '' : 'Different Screen Reported';
  if (matches && reported === 'clock' && expected.display_mode === 'clock' && dev.clock_tournament_id
      && dev.reported_tournament_id !== dev.clock_tournament_id) {
    warning = dev.reported_tournament_id ? 'Different Event Reported' : 'Event Unconfirmed';
  }
  return { ...result, current: true, state: 'Online', warning };
}

export function canSwapTv(dev) {
  return Boolean(dev.id && Number.isInteger(dev.assignment_version) && !dev.assignment_locked
    && dev.display_mode && dev.display_mode !== 'stream_overlay'
    && (!dev.config?.tv_schedule || dev.config.tv_schedule.enabled === false));
}
