// What a personal Home Game host can reach outside the sidebar.
//
// The sidebar was already limited to the host menu (tierConfig HOME_HOST_MENU),
// but the command palette filtered by staff role only and the Settings page by
// owner only, so both still offered cashier, time billing, payroll and the
// other commercial pages to a host (2026-12-17). One rule now answers for
// every surface: a host is offered a page only when the plan table names it
// AND the Home Game plan includes it. A page the plan table has never heard
// of is not offered, so a new commercial page stays out until someone
// decides it belongs to hosts.
import { NAV_ROUTE_FEATURES, canAccessRoute, isPersonalHomeHost } from '../commander/tierConfig';

const COMMERCIAL_FLEET_HOST_EXCLUDED_ROUTES = new Set(['/commander/table-tablets']);

export function homeHostCanOpen(href) {
  const base = String(href || '').split(/[?#]/)[0];
  if (COMMERCIAL_FLEET_HOST_EXCLUDED_ROUTES.has(base)) return false;
  return Object.prototype.hasOwnProperty.call(NAV_ROUTE_FEATURES, base) && canAccessRoute('home_game', base);
}

// Settings tabs that only set up commercial billing.
const COMMERCIAL_SETTINGS_TABS = new Set(['billing']);
export function homeHostSettingsTabs(tabs) {
  return tabs.filter((tab) => !COMMERCIAL_SETTINGS_TABS.has(tab.id));
}

// The recorded plan for the signed-in venue. A plan recorded for another
// venue, or none at all, is "not known" and hides nothing.
export function recordedHomeHost(staff, rawSubscription) {
  if (!staff) return false;
  try {
    const sub = JSON.parse(rawSubscription || '{}') || {};
    const sameVenue = !sub.venue_id || String(sub.venue_id) === String(staff.venue_id);
    return isPersonalHomeHost(staff, Boolean(sameVenue && sub.tier), sub.tier);
  } catch {
    return false;
  }
}
