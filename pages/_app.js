/**
 * Club Commander - Next.js App Root
 * Loads global CSS (Tailwind + Commander design tokens) for all pages.
 * Was entirely missing, which caused ALL Tailwind classes to produce no output.
 */
import '../styles/globals.css';
import '../styles/single-field-focus.css';
import '../styles/smarterdesign.css';
import '../styles/commander-smarterdesign.css';
import '../styles/commander-staff-relief.css';
import '../styles/commander-device-materials.css';
import '../styles/commander-print.css';
import { installSingleFieldFocus } from '../src/lib/singleFieldFocus.mjs';
import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { Rajdhani } from 'next/font/google';
import CommanderImageHeader from '../src/components/commander/shared/CommanderImageHeader';
import GlobalHeader from '../src/components/commander/shared/GlobalHeader';
import { PageHelpHost } from '../src/components/commander/shared/PageHelpHost';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { installAuthFlowMonitor } from '../src/lib/authFlowMonitor';
import { installVersionSkewRecovery } from '../src/lib/commander/versionSkew';
import { GlobalHeaderRegistryContext } from '../src/lib/commander/globalHeaderRegistry';

// Standalone staff pages keep their own menu owner and share the global bar.
const StandaloneGlobalHeader = dynamic(
  () => import('../src/components/commander/shared/StandaloneGlobalHeader')
);

const CommanderPowerHost = dynamic(
  () => import('../src/components/commander/shared/CommanderPowerHost'),
  { ssr: false }
);

const POWER_HOST_EXCLUDED_ROUTES = new Set([
  '/',
  '/auth/sso',
  '/commander',
  '/commander/login',
  '/commander/choose-club',
  '/commander/register',
  '/commander/onboarding',
  '/commander/admin/pin-entry',
]);

// Live-update relay for every Commander screen that knows its venue, including
// TVs, tablets and kiosks (which the power host is deliberately kept off).
const VenuePushBridge = dynamic(
  () => import('../src/components/commander/shared/VenuePushBridge'),
  { ssr: false }
);
const VENUE_PUSH_EXCLUDED_ROUTES = new Set(['/commander/choose-club', '/commander/login', '/commander/register', '/commander/install', '/commander/downloads']);
function shouldMountVenuePush(pathname) {
  return Boolean(pathname) && pathname.startsWith('/commander/') && !VENUE_PUSH_EXCLUDED_ROUTES.has(pathname);
}

// Spanish for staff screens. Player-facing screens (kiosk, lobby, check-in,
// waitlist status) and room TVs keep their own four-language switch.
const StaffLanguageBridge = dynamic(
  () => import('../src/components/commander/shared/StaffLanguageBridge'),
  { ssr: false }
);
const STAFF_LANGUAGE_EXCLUDED_ROUTES = new Set([
  '/commander/kiosk',
  '/commander/lobby',
  '/commander/check-in/[code]',
  '/commander/waitlist/status/[id]',
  '/commander/tournaments/[id]/public',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
]);
export function shouldMountStaffLanguage(pathname) {
  if (!pathname || !pathname.startsWith('/commander/')) return false;
  if (pathname.startsWith('/commander/displays/')) return false;
  return !STAFF_LANGUAGE_EXCLUDED_ROUTES.has(pathname);
}

function shouldMountPowerHost(pathname) {
  if (!pathname || !pathname.startsWith('/commander/')) return false;
  if (isPublicScreenRoute(pathname)) return false;
  return !POWER_HOST_EXCLUDED_ROUTES.has(pathname);
}

// #SMARTERDESIGN title face (World Hub uses the same font as --font-rajdhani).
const rajdhani = Rajdhani({ subsets: ['latin'], weight: ['600', '700'], variable: '--font-rajdhani', display: 'swap' });

// CommanderLayout fills its PageHeaderSlot with the page image header.
const renderPageHeader = ({ title }) => <CommanderImageHeader title={title} />;

const COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT = new Set([
  '/auth/sso',
  '/commander/admin/pin-entry',
  '/commander',
  '/commander/login',
  '/commander/choose-club',
  '/commander/onboarding',
  '/commander/register',
  '/commander/waitlist/desk',
]);

// Public player screens and TVs may show branding. Staff controls stay on
// authenticated staff routes, including explicitly opened display previews.
const PUBLIC_SCREEN_ROUTES = new Set([
  '/commander/kiosk',
  '/commander/lobby',
  '/commander/check-in/[code]',
  '/commander/waitlist/status/[id]',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/dealer/[tableNumber]',
  '/commander/tournaments/[id]/public',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
]);
export function isPublicScreenRoute(pathname) {
  if (!pathname) return false;
  // Every room TV under /commander/displays/ except the staff management page.
  if (pathname.startsWith('/commander/displays/')) return true;
  return PUBLIC_SCREEN_ROUTES.has(pathname);
}

const DISPLAY_PREVIEW_LAYOUT_ROUTES = new Set([
  '/commander/displays/announcements',
  '/commander/displays/combined',
  '/commander/displays/dealers',
  '/commander/displays/leaderboard',
  '/commander/displays/promotions',
  '/commander/displays/tables',
]);
const OUTPUT_ONLY_ROUTES = new Set([
  '/commander/displays/embed',
  '/commander/displays/stream-overlay',
]);
// ---------------------------------------------------------------------------
// THE ONE DECISION POINT FOR THE SMARTER.POKER GLOBAL HEADER (2026-12-11).
// Owner: "make sure EVERY single page, and sub page of the club commander has
// the same global header we use EVERYWHERE else." Every route, including
// login, sign-up, PIN, auth hops, player phone pages and error pages, wears
// the approved bar (hamburger, wordmark, back / hub / wallet / VIP / chat /
// bell / avatar). A new page gets it by default; nothing per page opts in.
//
// The ONLY exceptions are screens physically shown on a room TV, a locked
// table tablet or a locked kiosk, where a navigation bar would let the public
// leave the device. Each was confirmed full-screen by rendering it. They keep
// the brand-only strip (no controls). Staff pages that configure these
// devices (/commander/displays, /commander/table-tablets, the TD clock
// control, the print station) are ordinary staff pages and get the header.
const DEVICE_OUTPUT_ROUTES = new Set([
  '/commander/kiosk', // locked self-service entrance terminal (?lock=1, Kiosk Exit PIN)
  '/commander/lobby', // full-screen lobby / entrance TV board
  '/commander/tablet/[tableNumber]', // locked table tablet seat screen ("the URL IS the assignment")
  '/commander/player/[tableNumber]', // player-facing table tablet display at the seat
  '/commander/dealer/[tableNumber]', // dealer mode of that same locked table tablet (PIN from the seat screen)
  '/commander/tournaments/[id]/clock-display', // tournament clock TV
  '/commander/tournaments/[id]/seating-display', // tournament seating chart TV
  '/commander/tournaments/[id]/structure-display', // tournament blind structure TV
]);
// Every room TV under /commander/displays/ (tables, waitlist, combined,
// dealers, leaderboard, promotions, announcements, cashier-customer second
// screen, the iframe embed and the OBS stream overlay). /commander/displays
// itself is the staff management page and is not under this prefix.
export function isDeviceOutputRoute(pathname) {
  if (!pathname) return false;
  if (pathname.startsWith('/commander/displays/')) return true;
  return DEVICE_OUTPUT_ROUTES.has(pathname);
}

/**
 * Who draws the global header on this route:
 *   'device' - a device output above: the brand strip only, or nothing for
 *              embedded output and staff previews (shouldShowPublicHeader).
 *   'app'    - this file draws the full bar (StandaloneGlobalHeader): routes
 *              without CommanderLayout, player phone pages, auth hops, errors.
 *   'layout' - the page's CommanderLayout draws it with its staff menu; while
 *              no CommanderLayout is mounted (an early loading/error return,
 *              or a page that never uses it) this file draws the same bar.
 */
export function globalHeaderOwner(pathname) {
  if (isDeviceOutputRoute(pathname)) return 'device';
  if (!pathname || !pathname.startsWith('/commander/')) return 'app';
  if (COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT.has(pathname) || isPublicScreenRoute(pathname)) return 'app';
  return 'layout';
}

// Public screen material (TV panels) for direct public views; embedded
// output and staff previews stay clean.
function isDirectPublicScreen(pathname, query = {}) {
  if (!isPublicScreenRoute(pathname) || OUTPUT_ONLY_ROUTES.has(pathname)) return false;
  if (pathname === '/commander/tournaments/[id]/clock-display' && ['1', 'true'].includes(query.preview)) return false;
  const previewOwnsHeader = DISPLAY_PREVIEW_LAYOUT_ROUTES.has(pathname) && (
    query.preview === '1' || (pathname === '/commander/displays/announcements' && query.manage === '1')
  );
  return !previewOwnsHeader;
}

// The brand-only strip is for device outputs alone; every other public page
// (player phone pages) wears the full bar from globalHeaderOwner.
export function shouldShowPublicHeader(pathname, query = {}) {
  return isDeviceOutputRoute(pathname) && isDirectPublicScreen(pathname, query);
}

export default function CommanderApp({ Component, pageProps }) {
  useEffect(() => installSingleFieldFocus(document), []);
  const router = useRouter();
  const needsAppHeader = COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT.has(router.pathname)
    && !isPublicScreenRoute(router.pathname);
  const showPublicHeader = shouldShowPublicHeader(router.pathname, router.query);
  const staffWorkspace = router.pathname === '/commander/waitlist/desk' || (
    router.pathname.startsWith('/commander/') && !needsAppHeader && !isPublicScreenRoute(router.pathname)
  );

  const headerOwner = globalHeaderOwner(router.pathname);
  // Layout routes: count mounted CommanderLayouts. Until the first client
  // effect runs the app draws nothing extra, matching the server HTML.
  const [layoutHeaders, setLayoutHeaders] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const headerRegistry = useMemo(() => ({
    register() {
      setLayoutHeaders((count) => count + 1);
      return () => setLayoutHeaders((count) => count - 1);
    },
  }), []);
  const appDrawsHeader = headerOwner === 'app' || (headerOwner === 'layout' && hydrated && layoutHeaders === 0);

  const standaloneMaterial = !staffWorkspace && !OUTPUT_ONLY_ROUTES.has(router.pathname) && (
    needsAppHeader || isPublicScreenRoute(router.pathname) || router.pathname === '/auth/callback'
  );

  // Report auth-flow failures (unhealable 401s, login/SSO completion errors)
  // to the local browser console with stable event names.
  useEffect(() => installAuthFlowMonitor(), []);

  // Recover floor tablets, kiosks, and TVs cleanly after production deploys
  // when a stale Next.js chunk fails to load or `/api/health` serves a newer SHA.
  useEffect(
    () =>
      installVersionSkewRecovery({
        currentVersion: process.env.NEXT_PUBLIC_COMMANDER_VERSION || 'local',
      }),
    []
  );

  // #SMARTERDESIGN everywhere, including portals (dialogs mount on <body>).
  useEffect(() => {
    document.body.classList.add('smarterdesign', 'cmd-sd', rajdhani.variable);
  }, []);

  // Register Commander PWA Service Worker ONLY on Commander's own origin.
  // When accessed through World Hub (`smarter.poker/commander/*`), `/sw.js`
  // belongs to World Hub's Workbox worker — registering it here would collide
  // with World Hub's SW lifecycle rather than installing Commander's `public/sw.js`.
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      process.env.NODE_ENV === 'production'
    ) {
      const host = String(window.location?.hostname || '').toLowerCase();
      if (host === 'smarter.poker' || host === 'www.smarter.poker') return;
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  return (
    <PageHelpHost>
      <GlobalHeaderRegistryContext.Provider value={headerRegistry}>
      <PageHeaderSlotContext.Provider value={renderPageHeader}>
        <div className={`smarterdesign cmd-sd ${rajdhani.variable}${isDirectPublicScreen(router.pathname, router.query) ? ' commander-public-screen' : ''}`} data-commander-sd="" data-staff-workspace={staffWorkspace ? '' : undefined} data-standalone-material={standaloneMaterial ? '' : undefined}>
          {appDrawsHeader && <StandaloneGlobalHeader />}
          {/* Standalone staff routes do not render CommanderLayout, so the
              image header comes from here (no entry = no header). */}
          {needsAppHeader && <CommanderImageHeader />}
          {showPublicHeader && <GlobalHeader publicScreen />}
          <Component {...pageProps} />
          {shouldMountPowerHost(router.pathname) && <CommanderPowerHost />}
          {shouldMountVenuePush(router.pathname) && <VenuePushBridge />}
          {shouldMountStaffLanguage(router.pathname) && <StaffLanguageBridge />}
        </div>
      </PageHeaderSlotContext.Provider>
      </GlobalHeaderRegistryContext.Provider>
    </PageHelpHost>
  );
}
