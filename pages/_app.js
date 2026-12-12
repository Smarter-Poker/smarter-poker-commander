/**
 * Club Commander - Next.js App Root
 * Loads global CSS (Tailwind + Commander design tokens) for all pages.
 * Was entirely missing, which caused ALL Tailwind classes to produce no output.
 */
import '../styles/globals.css';
import '../styles/approved-global-header.css';
import '../styles/single-field-focus.css';
import '../styles/smarterdesign.css';
import '../styles/commander-smarterdesign.css';
import '../styles/commander-staff-relief.css';
import '../styles/commander-device-materials.css';
import '../styles/commander-satin-primitives.css';
import '../styles/commander-print.css';
import { installSingleFieldFocus } from '../src/lib/singleFieldFocus.mjs';
import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { Rajdhani } from 'next/font/google';
import GlobalHeader from '../src/components/commander/shared/GlobalHeader';
import { PageHelpHost } from '../src/components/commander/shared/PageHelpHost';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { installAuthFlowMonitor } from '../src/lib/authFlowMonitor';
import { installVersionSkewRecovery } from '../src/lib/commander/versionSkew';

// Real-time always-desktop TV viewport stage + fullscreen + idle cursor + wake lock.
// Dynamically loaded (ssr: false) ONLY on full-screen TV display routes so staff
// screens pay zero First-Load JS cost.
const TvViewportFitController = dynamic(
  () => import('../src/components/commander/displays/TvViewportFitController'),
  { ssr: false }
);

function queryFlagOn(val) {
  const v = Array.isArray(val) ? val[0] : val;
  return v === '1' || v === 'true';
}

export function isTvViewportRoute(pathname, query = {}) {
  if (!isDisplayOrTvRoute(pathname) || OUTPUT_ONLY_ROUTES.has(pathname)) return false;
  if (pathname.endsWith('/[tableNumber]')) return false;
  if (pathname === '/commander/displays/announcements' && queryFlagOn(query?.manage)) return false;
  if (pathname === '/commander/displays/tables' && queryFlagOn(query?.overlay)) return false;
  return true;
}

export function shouldUseDesktopTvViewport(pathname, query = {}) {
  if (!isTvViewportRoute(pathname, query)) return false;
  if (queryFlagOn(query?.preview) || queryFlagOn(query?.manage)) return false;
  return true;
}

// Code-split the 85-route image header registry + PageHelp out of _app's
// synchronous First-Load JS chunk (SSR stays enabled so zero layout shift).
const CommanderImageHeader = dynamic(
  () => import('../src/components/commander/shared/CommanderImageHeader')
);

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
  '/commander/my-promos',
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
  '/commander/my-promos',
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
  '/commander/my-promos',
]);

// Public player screens, table tablets, and TV displays. Staff controls stay on
// authenticated staff routes.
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

// Display pages and TV-connected screens never render the global header in any
// mode (direct TV output, staff ?preview=1, or ?manage=1).
const DISPLAY_AND_TV_ROUTES = new Set([
  '/commander/lobby',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/dealer/[tableNumber]',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
]);
export function isDisplayOrTvRoute(pathname) {
  if (!pathname) return false;
  if (pathname.startsWith('/commander/displays/')) return true;
  return DISPLAY_AND_TV_ROUTES.has(pathname);
}

const OUTPUT_ONLY_ROUTES = new Set([
  '/commander/displays/embed',
  '/commander/displays/stream-overlay',
]);
export function shouldShowPublicHeader(pathname) {
  if (!isPublicScreenRoute(pathname) || OUTPUT_ONLY_ROUTES.has(pathname)) return false;
  if (isDisplayOrTvRoute(pathname)) return false;
  return true;
}

export default function CommanderApp({ Component, pageProps }) {
  useEffect(() => installSingleFieldFocus(document), []);
  const router = useRouter();
  const isPublicScreen = isPublicScreenRoute(router.pathname);
  const needsAppHeader = COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT.has(router.pathname)
    && !isPublicScreenRoute(router.pathname);
  const showPublicHeader = shouldShowPublicHeader(router.pathname, router.query);
  const usePublicStage = isPublicScreen && !OUTPUT_ONLY_ROUTES.has(router.pathname);
  const isDisplayRoute = isDisplayOrTvRoute(router.pathname);
  const useTvViewportStage = isTvViewportRoute(router.pathname, router.query);
  const useTvDesktopViewport = shouldUseDesktopTvViewport(router.pathname, router.query);
  const staffWorkspace = router.pathname === '/commander/waitlist/desk' || (
    router.pathname.startsWith('/commander/') && !needsAppHeader && !isPublicScreen
  );

  const standaloneMaterial = !staffWorkspace && !OUTPUT_ONLY_ROUTES.has(router.pathname) && (
    needsAppHeader || isPublicScreen || router.pathname === '/auth/callback'
  );

  // Report auth-flow failures (unhealable 401s, login/SSO completion errors)
  // to the local browser console with stable event names.
  useEffect(() => installAuthFlowMonitor(), []);

  // Recover floor tablets, kiosks, and TVs cleanly after production deploys
  // when a stale Next.js chunk fails to load or `/api/health` serves a newer SHA.
  // On TV display routes, keep chunk-error recovery active while letting
  // useTvScreen() own quiet deploy reloads (avoiding redundant 5-min polling).
  useEffect(
    () =>
      installVersionSkewRecovery({
        currentVersion: process.env.NEXT_PUBLIC_COMMANDER_VERSION || 'local',
        disablePolling: isDisplayRoute,
      }),
    [isDisplayRoute]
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
      <PageHeaderSlotContext.Provider value={renderPageHeader}>
        {useTvDesktopViewport && (
          <Head>
            <meta key="viewport" name="viewport" content="width=1920, viewport-fit=cover" />
          </Head>
        )}
        <div className={`smarterdesign cmd-sd ${rajdhani.variable}${usePublicStage ? ' commander-public-screen' : ''}${showPublicHeader ? ' commander-public-screen--with-header' : ''}`} data-commander-sd="" data-staff-workspace={staffWorkspace ? '' : undefined} data-standalone-material={standaloneMaterial ? '' : undefined}>
          {needsAppHeader && <StandaloneGlobalHeader />}
          {/* Standalone staff routes do not render CommanderLayout, so the
              image header comes from here (no entry = no header). */}
          {needsAppHeader && <CommanderImageHeader />}
          {showPublicHeader && <GlobalHeader publicScreen />}
          {useTvViewportStage ? (
            <>
              <div data-tv-stage-viewport={showPublicHeader ? 'below-header' : 'active'}>
                <div data-tv-stage-canvas="native">
                  <Component {...pageProps} />
                </div>
              </div>
              <TvViewportFitController query={router.query} />
            </>
          ) : (
            <Component {...pageProps} />
          )}
          {shouldMountPowerHost(router.pathname) && <CommanderPowerHost />}
          {shouldMountVenuePush(router.pathname) && <VenuePushBridge />}
          {shouldMountStaffLanguage(router.pathname) && <StaffLanguageBridge />}
        </div>
      </PageHeaderSlotContext.Provider>
    </PageHelpHost>
  );
}
