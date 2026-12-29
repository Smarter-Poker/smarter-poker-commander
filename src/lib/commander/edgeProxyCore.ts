/**
 * Pure Edge Routing, Admin PIN Gate & CSP/Security Header Core (Phase 2 — Item #8)
 *
 * Framework-agnostic core consumed by `middleware.ts` today and ready for a
 * drop-in Next.js 16/17 `proxy.ts` cutover without duplicating or drifting from
 * the Pages Router admin PIN gate contract.
 *
 * Architectural invariant (2026-09-03):
 *   Never instantiate a database auth client or call remote auth RPCs here. Authentication
 *   lives exclusively in `src/lib/commander/auth.js`; this module gates ONLY
 *   the admin PIN session on `/commander/admin/*` and `/api/(commander/)?admin/*`.
 */
import { safeRedirectPath } from './safeRedirectPath.js';

export const ADMIN_PATH_REGEX = /^\/commander\/admin(\/.*)?$/;
export const ADMIN_API_REGEX = /^\/api\/(commander\/)?admin\/.+/;
export const ADMIN_PRIVATE_CACHE_CONTROL = 'private, no-store';

export const PIN_PUBLIC_PATHS: ReadonlySet<string> = new Set([
  '/api/admin/pin-verify',
  '/api/admin/pin-setup',
  '/api/admin/pin-logout',
  '/api/commander/admin/pin-verify',
  '/api/commander/admin/pin-setup',
  '/api/commander/admin/pin-logout',
  '/commander/admin/pin-entry',
]);

export const ADMIN_EDGE_MATCHERS = [
  '/commander/admin/:path*',
  '/api/admin/:path*',
  '/api/commander/admin/:path*',
] as const;

export type EdgeGateDecision =
  | { action: 'pass'; reason: 'non_admin' | 'public_pin_route' | 'verified' }
  | {
      action: 'deny_api';
      status: 401;
      body: { error: string };
      headers: Record<string, string>;
    }
  | {
      action: 'redirect_pin_entry';
      pathname: '/commander/admin/pin-entry';
      nextPath: string;
      headers: Record<string, string>;
    };

export interface EvaluateEdgeGateParams {
  pathname: string;
  cookieHeader: string | null;
  readSessionCookie: (cookieHeader: string | null) => string | null;
  verifySession: (sessionValue: string | null) => Promise<unknown>;
}

export function isAdminProtectedPath(pathname: string): boolean {
  const clean = String(pathname || '');
  return ADMIN_PATH_REGEX.test(clean) || ADMIN_API_REGEX.test(clean);
}

export function isPinPublicPath(pathname: string): boolean {
  return PIN_PUBLIC_PATHS.has(String(pathname || ''));
}

export function isApiAdminPath(pathname: string): boolean {
  return String(pathname || '').startsWith('/api/');
}

export function buildAdminNoStoreHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Cache-Control': ADMIN_PRIVATE_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...extra,
  };
}

export function resolveSafeAdminNextPath(pathname: string): string {
  return safeRedirectPath(pathname, '/commander/admin', {
    allowedPrefixes: ['/commander/admin'],
    disallowPrefixes: ['/commander/admin/pin-entry'],
  });
}

export async function evaluateAdminEdgeGate({
  pathname,
  cookieHeader,
  readSessionCookie,
  verifySession,
}: EvaluateEdgeGateParams): Promise<EdgeGateDecision> {
  if (!isAdminProtectedPath(pathname)) {
    return { action: 'pass', reason: 'non_admin' };
  }
  if (isPinPublicPath(pathname)) {
    return { action: 'pass', reason: 'public_pin_route' };
  }

  const sessionValue = readSessionCookie(cookieHeader);
  const session = await verifySession(sessionValue);
  if (session) {
    return { action: 'pass', reason: 'verified' };
  }

  if (isApiAdminPath(pathname)) {
    return {
      action: 'deny_api',
      status: 401,
      body: { error: 'Admin PIN Required' },
      headers: buildAdminNoStoreHeaders({
        // This refusal precedes staff authentication. Tell the requesting
        // panel which credential is missing without changing the 401 gate.
        'X-Commander-Admin-Pin': 'required',
        'Content-Type': 'application/json',
      }),
    };
  }

  return {
    action: 'redirect_pin_entry',
    pathname: '/commander/admin/pin-entry',
    nextPath: resolveSafeAdminNextPath(pathname),
    headers: buildAdminNoStoreHeaders(),
  };
}
