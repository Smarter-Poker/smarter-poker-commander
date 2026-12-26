/**
 * Commander middleware.
 *
 * Enforces exactly ONE thing: the admin PIN session on /commander/admin/* and
 * /api/(commander/)?admin/* paths.
 *
 * [2026-09-03] The Supabase "pre-check" that used to live here is gone, and
 * this comment is the reason it must not come back:
 *
 *   Commander's browser client is localStorage-based (storageKey
 *   'smarter-poker-auth', see src/lib/supabase.js). It never sets Supabase
 *   cookies, so the @supabase/ssr cookie client this middleware built had
 *   nothing to read on any request - `getSession()` was always null and the
 *   code fell through to an unconditional GoTrue `auth.getUser()` round trip
 *   for a session that did not exist. The result was discarded. That call ran
 *   on every page, asset and API request in the matcher, contributed to the
 *   2026-09-01 GoTrue rate-limit saturation, and authenticated nobody.
 *
 *   Real authentication happens in exactly one place: src/lib/commander/auth.js
 *   (Bearer JWT via getUser/guardUser, HMAC-signed staff session via
 *   guardStaff/guardManager). Every API route imports that module. Adding a
 *   second opinion here - cookies, a different client, a different secret -
 *   is how 401s that nobody can explain get shipped.
 *
 * If a genuine cookie session is ever introduced (see
 * docs/runbooks/cross-subdomain-session.md), it belongs in that auth module
 * first, and this file should only ever consult it - never re-implement it.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { verifyPinSession, readSessionCookieFromHeader } from './src/lib/auth/pinSession.js';
import { safeRedirectPath } from './src/lib/commander/safeRedirectPath.js';
import { evaluateAdminEdgeGate } from './src/lib/commander/edgeProxyCore';

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const decision = await evaluateAdminEdgeGate({
    pathname: path,
    cookieHeader: req.headers.get('cookie'),
    readSessionCookie: readSessionCookieFromHeader,
    verifySession: verifyPinSession,
  });

  if (decision.action === 'pass') {
    return NextResponse.next();
  }

  if (decision.action === 'deny_api') {
    return new NextResponse(JSON.stringify(decision.body), {
      status: decision.status,
      headers: {
        ...decision.headers,
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const redirectUrl = req.nextUrl.clone();
  redirectUrl.pathname = decision.pathname;
  const safeNext = safeRedirectPath(decision.nextPath || path, '/commander/admin', {
    allowedPrefixes: ['/commander/admin'],
    disallowPrefixes: ['/commander/admin/pin-entry'],
  });
  redirectUrl.search = '';
  redirectUrl.searchParams.set('next', safeNext);
  const redirectResponse = NextResponse.redirect(redirectUrl);
  for (const [k, v] of Object.entries(decision.headers)) {
    redirectResponse.headers.set(k, v);
  }
  redirectResponse.headers.set('Cache-Control', 'private, no-store');
  return redirectResponse;
}

// Only the paths this middleware actually gates. The old catch-all matcher
// ran the (now deleted) Supabase pre-check on every request in the app.
export const config = {
  matcher: ['/commander/admin/:path*', '/api/admin/:path*', '/api/commander/admin/:path*'],
};
