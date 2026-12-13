/**
 * Route PIN security gate decision logic for CommanderLayout (2026-12-12).
 *
 * Pure, dependency-free (only roleAccess.js) so unit tests exercise every
 * branch directly and CommanderLayout keeps its SSR / hydration / mount gate
 * fail-closed WITHOUT ever flashing `.cmd-pin-gate-overlay` while checking or
 * when the venue's Security Gate is turned off.
 *
 * States:
 *   'checking' — SSR or waiting for localStorage / server security_gate_enabled
 *                lookup. Hides BOTH the PIN overlay (zero flash) AND page
 *                children (fail-closed: never leaks restricted content).
 *   'allowed'  — Render page children; do not render the PIN gate overlay.
 *   'blocked'  — Render the PIN gate overlay; do not render page children.
 */
import { canRoleAccessRoute, isSensitiveRoute } from './roleAccess.js';

export const SECURITY_GATE_STORAGE_KEY = 'commander_security_gate';
export const SUBSCRIPTION_UPDATED_EVENT = 'commander:subscription-updated';

const GUARD_EXEMPT_PATHS = new Set([
  '/commander/dashboard',
  '/commander/login',
  '/commander',
]);

const PUBLIC_DOC_SETUP_EXACT_PATHS = new Set([
  '/commander/downloads',
  '/commander/install',
  '/commander/docs',
]);

/**
 * Setup & documentation pages wrapped in CommanderLayout that must remain
 * reachable on fresh/logged-out devices (e.g., setting up a tablet or desktop
 * station before signing in). When signed in, normal role rules still apply.
 */
export function isPublicDocOrSetupRoute(path) {
  const cleanPath = String(path || '').split(/[?#]/)[0];
  return PUBLIC_DOC_SETUP_EXACT_PATHS.has(cleanPath) || cleanPath.startsWith('/commander/docs/');
}

/**
 * Resolve the route gate state synchronously from known client state.
 *
 * @param {object} params
 * @param {string} params.path - Normalized route path (query & fragment already stripped)
 * @param {object|null} params.staff - Parsed commander_staff session or null
 * @param {string|null|undefined} params.securityGateSetting - localStorage 'on' | 'off' | null
 * @param {boolean} params.unlocked - True if pin_unlock_* matches for this path/section
 * @param {object|null} params.liveOverride - Active manager override record or null
 * @returns {{ status: 'allowed' | 'blocked' | 'checking', needsSettingsSync: boolean, reason: string }}
 */
export function resolveRouteGate({
  path,
  staff,
  securityGateSetting,
  unlocked,
  liveOverride,
}) {
  const cleanPath = String(path || '').split(/[?#]/)[0];

  if (GUARD_EXEMPT_PATHS.has(cleanPath)) {
    return { status: 'allowed', needsSettingsSync: false, reason: 'exempt' };
  }

  if (!staff || !staff.role) {
    if (isPublicDocOrSetupRoute(cleanPath)) {
      return { status: 'allowed', needsSettingsSync: false, reason: 'public_doc_setup' };
    }
    return { status: 'blocked', needsSettingsSync: false, reason: 'no_staff' };
  }

  const hasAccess = canRoleAccessRoute(staff.role, cleanPath);
  const sensitive = isSensitiveRoute(cleanPath);
  const effectiveUnlocked = Boolean((hasAccess || liveOverride) && unlocked);
  const securityGateOff = securityGateSetting === 'off';

  if (sensitive && !securityGateOff) {
    if (effectiveUnlocked) {
      return { status: 'allowed', needsSettingsSync: false, reason: 'pin_unlocked' };
    }
    if (!hasAccess) {
      return { status: 'blocked', needsSettingsSync: false, reason: 'role_denied' };
    }
    // Authorized role on a sensitive route when localStorage has no cached
    // security_gate value yet (fresh login / new device / cleared storage /
    // switched club): stay in fail-closed 'checking' while querying the
    // venue's authoritative setting so the PIN modal never flashes if the
    // owner has Security Gate turned off.
    if (securityGateSetting === null || securityGateSetting === undefined || securityGateSetting === '') {
      return { status: 'checking', needsSettingsSync: true, reason: 'settings_uncached' };
    }
    // Cached 'on': block immediately and quietly verify against server in case
    // the owner turned Security Gate off from another device.
    return { status: 'blocked', needsSettingsSync: true, reason: 'sensitive_gate_on' };
  }

  if (hasAccess || liveOverride) {
    return { status: 'allowed', needsSettingsSync: false, reason: 'role_allowed' };
  }

  return { status: 'blocked', needsSettingsSync: false, reason: 'role_denied' };
}
