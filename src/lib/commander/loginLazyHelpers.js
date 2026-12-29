/**
 * Lazy-loaded auth & session recovery helpers for /commander/login (P6-14).
 * Loaded on demand after mount / on form interaction so /commander/login stays
 * well under its First-Load JS budget.
 */
import { readDeviceClubPreference, loginWithDeviceClub } from './deviceClub';
import { reportLoginFailure } from '../authFlowMonitor';
import { staleStaffSessionRejected } from './staleStaffSession';
import { dashboardBridgeQuery, restoreDashboardCategory } from './dashboardReturn';
import { purgeSensitiveOperatorState } from '../commanderLogout';

let supabaseClientPromise = null;
export function loadSupabaseClient() {
  if (!supabaseClientPromise) {
    supabaseClientPromise = import('../supabase').then((m) => m.supabase);
  }
  return supabaseClientPromise;
}

export {
  readDeviceClubPreference,
  loginWithDeviceClub,
  reportLoginFailure,
  staleStaffSessionRejected,
  dashboardBridgeQuery,
  restoreDashboardCategory,
  purgeSensitiveOperatorState,
};
