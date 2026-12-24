/**
 * The support file behind Copy and Download Diagnostics on System Info. Loaded
 * with the lazy details panel, whose keys are the only ones that need it.
 */
import { asArray } from '../../../lib/commander/apiShape';

export function buildSupportDiagnostics({ info, staff, venueName, realtimeProbe, hardwareCheckup }) {
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator?.standalone === true);
  return {
    generated_at: new Date().toISOString(),
    version: info?.version || 'unknown',
    commit_sha: info?.commit_sha || 'unknown',
    environment: info?.environment || 'unknown',
    venue_id: info?.venue?.id || staff?.venue_id || null,
    venue_name: info?.venue?.name || venueName || null,
    staff_role: staff?.role || 'unknown',
    health: info?.health || {},
    realtime_probe: realtimeProbe,
    hardware_checkup: hardwareCheckup,
    counts: info?.counts || {},
    displays: {
      total: info?.displays?.total || 0,
      online: info?.displays?.online || 0,
      offline: info?.displays?.offline || 0,
    },
    print_queue: info?.print_queue || {},
    client: typeof navigator !== 'undefined'
      ? {
          online: navigator.onLine,
          standalone_pwa: isStandalone,
          viewport: typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : null,
          user_agent: navigator.userAgent,
        }
      : null,
    recent_log: asArray(info?.recent_log).slice(0, 10).map((entry) => ({
      action: String(entry?.action || 'Unknown'),
      created_at: entry?.created_at || null,
    })),
  };
}
