/**
 * COMMANDER SIGN-OUT & FLOOR-TABLET STORAGE HYGIENE — one implementation, used
 * by every surface that signs out or switches staff/venue on a shared terminal.
 * ═══════════════════════════════════════════════════════════════════════════
 * 2026-09-04. "Sign Out silently fails."
 * 2026-12-12. Shared floor-tablet hygiene hardening: purge player, cage, tax
 * EIN, offline queue (localStorage + IndexedDB `commander_offline_v1`),
 * staff-override, and Service Worker caches on sign-out and staff/PIN switches.
 *
 * Keep in step with CommanderLayout.handleLogout, which cannot import this file
 * (it lives in vendor/commander-shared and must not depend on app code).
 * tests/integrity/sign-out-contract.test.mjs fails if the two drift.
 */

import { clearCachedVerifiedStaffPin } from './commander/staffPinCache';
import { clearAllOfflineQrCaches } from './commander/offlineQrCache';

/** All offline mutation queue localStorage keys cleared on sign-out and operator/club switch. */
export const OFFLINE_QUEUE_LOCAL_KEYS = [
  'commander_offline_write_queue',
  'commander_offline_idb_queue',
  'commander_offline_actions',
  'commander_offline_queue',
  'commander_offline_outbox',
  'commander_offline_mutations',
];

/** localStorage keys that must not survive a sign-out. */
export const LOGOUT_LOCAL_KEYS = [
  // The platform session itself (and its recovery backup).
  'smarter-poker-auth',
  'smarter-poker-auth-backup',
  'sp-cached-header-user',
  'sp-vip-status',
  'sp-vip-tier',
  'sp-vip-proof',
  // Commander's own session, token, and kiosk state.
  'commander_token',
  'commander_staff',
  'commander_venue',
  'commander_subscription',
  'commander_remember',
  'commander_security_gate',
  'commander_login_origin',
  'commander_branding',
  'commander_active_venue_id',
  'commander_expired_recovery_ts',
  'commander_kiosk_locked',
  'commander_kiosk_device_token',
  'club_page_popup_dismissed',
  // Cached profile, offline mutation queues, conflicts, and venue state.
  'commander_header_portrait',
  ...OFFLINE_QUEUE_LOCAL_KEYS,
  'commander_conflict_bus_v1',
  'commander_sandbox_mode',
  'commander_venue_tz',
];

/** Exact localStorage keys holding operator/cage/venue state cleared on staff or venue switch. */
export const SENSITIVE_SWITCH_LOCAL_KEYS = [
  'commander_token',
  'commander_kiosk_locked',
  'commander_kiosk_device_token',
  ...OFFLINE_QUEUE_LOCAL_KEYS,
  'commander_conflict_bus_v1',
  'commander_branding',
  'commander_header_portrait',
  'commander_security_gate',
  'commander_sandbox_mode',
  'commander_venue_tz',
];

/** Dynamic localStorage key prefixes holding player, cage, tax EIN, branding, QR cache, or floor state. */
export const SENSITIVE_LOCAL_PREFIXES = [
  'commander_offline_qr_cache_v1_',
  'commander_branding:',
  'commander_cashier_customer_snapshot:',
  'commander_payer_ein_',
  'commander_offline_receipts:',
  'commander_closeout_',
  'commander_colorup_denoms_',
  'commander_schedule_targets_',
  'commander_seat_timers_',
  'commander_house_rules_',
  'commander_floor_phone_',
  'cmd_push_interval_',
];

/** sessionStorage keys that must not survive a sign-out or staff switch. */
export const LOGOUT_SESSION_KEYS = [
  // Read by the Switch Account drawer before any auth check, so the next user
  // saw the previous user's club list.
  'commander_accounts_v2_cache',
  'commander_nav_history',
  'commander_staff_override',
  'commander_return_url',
  'commander_auto_bridge_ts',
  'commander_expired_recovery_ts',
  'commander_last_confirmed_clock',
  'commander_starter_blueprint',
  'commander_club_switch_notice',
  'commander_first_party_perf_v1',
  'sp_auth_confirmed',
];

/** Dynamic sessionStorage prefixes holding PIN unlocks, cage bank, or purchase keys. */
export const SENSITIVE_SESSION_PREFIXES = [
  'pin_unlock_',
  'cmd_verified_pin_',
  'commander.card_adj.',
  'commander.prepaid.',
  'commander.membership.',
  'cmd_cage_bank_',
  'commander_tournament_list_',
  'commander_op_key_',
  'commander_director_',
  'commander_ticket_',
];

/** IndexedDB database names storing offline staff/cage mutations. */
export const COMMANDER_IDB_DATABASES = ['commander_offline_v1'];

/** Marker read once by pages/commander/login.js, which then deletes it. */
export const EXPLICIT_LOGOUT_KEY = 'commander_explicit_logout';

function clearDynamicPrefixes(storage, prefixes, extraPredicate) {
  try {
    if (!storage) return;
    const keys = [];
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k) keys.push(k);
      }
    } else {
      keys.push(...Object.keys(storage));
    }
    for (const k of keys) {
      if (prefixes.some((p) => k.startsWith(p)) || (extraPredicate && extraPredicate(k))) {
        storage.removeItem(k);
      }
    }
  } catch (e) {
    console.warn('[commanderLogout] prefix sweep:', e?.message || e);
  }
}

/**
 * Purge offline mutation IndexedDB databases (e.g. `commander_offline_v1`)
 * so queued cage/waitlist/floor writes from one operator can never be inspected
 * or replayed by the next operator on a shared tablet. Never throws.
 */
export async function purgeOfflineIndexedDB(timeoutMs = 1500) {
  try {
    const idb =
      (typeof window !== 'undefined' && window.indexedDB) ||
      (typeof globalThis !== 'undefined' && globalThis.indexedDB) ||
      null;
    if (!idb || typeof idb.deleteDatabase !== 'function') return;

    await Promise.all(
      COMMANDER_IDB_DATABASES.map(
        (dbName) =>
          new Promise((resolve) => {
            let settled = false;
            const done = () => {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve();
              }
            };
            const timer = setTimeout(done, timeoutMs);
            try {
              const req = idb.deleteDatabase(dbName);
              if (req) {
                req.onsuccess = done;
                req.onerror = done;
                req.onblocked = done;
              } else {
                done();
              }
            } catch {
              done();
            }
          })
      )
    );
  } catch (e) {
    console.warn('[commanderLogout] indexedDB purge:', e?.message || e);
  }
}

/**
 * Purge Service Worker Cache Storage and notify the active SW to drop cached
 * entries. Prevents any cached shell/asset or stale page artifact from bridging
 * across operators on a shared terminal. Never throws.
 */
export async function purgeServiceWorkerCaches(timeoutMs = 1500) {
  try {
    const cacheApi =
      (typeof window !== 'undefined' && window.caches) ||
      (typeof globalThis !== 'undefined' && globalThis.caches) ||
      null;
    if (cacheApi && typeof cacheApi.keys === 'function' && typeof cacheApi.delete === 'function') {
      const keys = await Promise.race([
        cacheApi.keys().catch(() => []),
        new Promise((resolve) => setTimeout(() => resolve([]), timeoutMs)),
      ]);
      if (Array.isArray(keys) && keys.length > 0) {
        await Promise.allSettled(keys.map((k) => cacheApi.delete(k)));
      }
    }
  } catch (e) {
    console.warn('[commanderLogout] caches purge:', e?.message || e);
  }

  try {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
    if (sw?.controller && typeof sw.controller.postMessage === 'function') {
      sw.controller.postMessage({ type: 'COMMANDER_PURGE_CACHES' });
    }
  } catch {
    /* SW controller may be unavailable */
  }
}

/**
 * Synchronously purge sensitive localStorage/sessionStorage keys holding
 * player, cage, tax EIN, PIN-unlock, and staff-override state WITHOUT wiping
 * `commander_staff` itself. Never throws.
 */
export function purgeSensitiveOperatorStorageSync({
  preserveReturnUrl = false,
  preserveClubSwitchNotice = false,
} = {}) {
  try {
    if (typeof localStorage !== 'undefined') {
      SENSITIVE_SWITCH_LOCAL_KEYS.forEach((k) => localStorage.removeItem(k));
      clearDynamicPrefixes(localStorage, SENSITIVE_LOCAL_PREFIXES);
    }
  } catch (e) {
    console.warn('[commanderLogout] switch localStorage purge:', e?.message || e);
  }

  try {
    if (typeof sessionStorage !== 'undefined') {
      const keep = new Set();
      if (preserveReturnUrl) keep.add('commander_return_url');
      if (preserveClubSwitchNotice) keep.add('commander_club_switch_notice');

      LOGOUT_SESSION_KEYS.forEach((k) => {
        if (!keep.has(k)) sessionStorage.removeItem(k);
      });
      clearDynamicPrefixes(sessionStorage, SENSITIVE_SESSION_PREFIXES);
    }
  } catch (e) {
    console.warn('[commanderLogout] switch sessionStorage purge:', e?.message || e);
  }
  clearCachedVerifiedStaffPin();
  clearAllOfflineQrCaches();
}

/**
 * Purge sensitive operator/player/cage/EIN/PIN-unlock/IndexedDB/SW cache state
 * WITHOUT wiping the active `commander_staff` token itself (for PIN switch and
 * multi-club account switch flows where a new session is being installed).
 * Never throws.
 */
export async function purgeSensitiveOperatorState(options = {}) {
  purgeSensitiveOperatorStorageSync(options);
  await Promise.allSettled([
    clearAdminPinSession(),
    purgeOfflineIndexedDB(),
    purgeServiceWorkerCaches(),
  ]);
}

/** Clear every trace of the session from this device synchronously. Never throws. */
export function clearCommanderSessionStorage() {
  try {
    LOGOUT_LOCAL_KEYS.forEach((k) => localStorage.removeItem(k));
    clearDynamicPrefixes(
      localStorage,
      SENSITIVE_LOCAL_PREFIXES,
      (k) => (k.startsWith('sb-') && k.endsWith('-auth-token')) || k.startsWith('commander_device_club:')
    );
  } catch (e) { console.warn('[commanderLogout] localStorage:', e?.message || e); }

  try {
    clearDynamicPrefixes(sessionStorage, SENSITIVE_SESSION_PREFIXES);
    LOGOUT_SESSION_KEYS.forEach((k) => sessionStorage.removeItem(k));
    // Tells login.js to stand down for exactly one load. Without it, the silent
    // sign-in there re-mints the staff session from a surviving Supabase session
    // and bounces straight back to the dashboard — the "nothing happened" bug.
    sessionStorage.setItem(EXPLICIT_LOGOUT_KEY, '1');
  } catch (e) { console.warn('[commanderLogout] sessionStorage:', e?.message || e); }
  clearCachedVerifiedStaffPin();
  clearAllOfflineQrCaches();
}

/** Kill the HttpOnly PIN cookie. Best effort — the local clear still runs. */
export async function clearAdminPinSession() {
  try {
    await fetch('/api/commander/admin/pin-logout', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
    });
  } catch { /* offline or blocked — nothing else depends on this resolving */ }
}

/**
 * Sign out and go to the login page.
 * @param {object} supabase - the Supabase client to sign out of.
 */
export async function commanderSignOut(supabase) {
  await clearAdminPinSession();

  try {
    const { error } = (await supabase?.auth?.signOut()) || {};
    if (error) console.warn('[commanderLogout] signOut reported:', error?.message || error);
  } catch (e) {
    console.warn('[commanderLogout] signOut threw:', e?.message || e);
  }

  clearCommanderSessionStorage();
  await Promise.allSettled([purgeOfflineIndexedDB(), purgeServiceWorkerCaches()]);
  if (typeof window !== 'undefined' && window.location) {
    window.location.href = '/commander/login';
  }
}

export const commanderLogout = commanderSignOut;
