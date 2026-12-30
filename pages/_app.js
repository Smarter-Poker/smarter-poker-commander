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
import '../styles/commander-tablet-themes.css';
import '../styles/commander-tablet-reference.css';
import '../styles/commander-tablet-reference-art.css';
import '../styles/commander-satin-primitives.css';
import '../styles/commander-player-kiosk.css';
import '../styles/commander-kiosk-outcomes.css';
import '../styles/commander-light-mode.css';
import '../styles/commander-print.css';
import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { Rajdhani } from 'next/font/google';
import GlobalHeader from '../src/components/commander/shared/GlobalHeader';
import CommanderErrorBoundary from '../src/components/commander/shared/CommanderRootErrorBoundary';
import { PageHelpHost } from '../src/components/commander/shared/PageHelpHost';
import { PageHeaderSlotContext } from '@smarter-poker/commander-shared/components/commander/shared/PageHeaderSlot';
import { installAuthFlowMonitor } from '../src/lib/authFlowMonitor';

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

// Live-update relay for every Commander screen that knows its venue, including
// TVs, tablets and kiosks (which the power host is deliberately kept off).
const VenuePushBridge = dynamic(
  () => import('../src/components/commander/shared/VenuePushBridge'),
  { ssr: false }
);
const VENUE_PUSH_EXCLUDED_ROUTES = new Set(['/commander/choose-club', '/commander/login', '/commander/demo', '/commander/register', '/commander/install', '/commander/downloads', '/commander/verify-receipt', '/commander/pass/[token]', '/commander/prefill', '/commander/rewards/[venueId]', '/commander/desk-display', '/commander/freerolls/public/[id]', '/commander/status']);
function shouldMountVenuePush(pathname) {
  return Boolean(pathname) && pathname.startsWith('/commander/') && !VENUE_PUSH_EXCLUDED_ROUTES.has(pathname);
}

// Spanish for staff screens. Player-facing screens (kiosk, lobby, check-in,
// waitlist status) and room TVs keep their own four-language switch.
const StaffLanguageBridge = dynamic(
  () => import('../src/components/commander/shared/StaffLanguageBridge'),
  { ssr: false }
);

// Real-time TV viewport auto-fit + Fire TV / browser fullscreen controller.
// Dynamically loaded (ssr: false) ONLY on full-screen wall TV display routes so
// staff routes pay zero First-Load JS cost.
const TvViewportFitController = dynamic(
  () => import('../src/components/commander/displays/TvViewportFitController'),
  { ssr: false }
);

const FieldFocusBridge = dynamic(
  () => import('../src/components/commander/shared/FieldFocusBridge'),
  { ssr: false }
);

const ThemeSyncBridge = dynamic(
  () => import('../src/components/commander/shared/ThemeSyncBridge'),
  { ssr: false }
);

const ClubJaqkDemoSandboxBar = dynamic(
  () => import('../src/components/commander/demo/ClubJaqkDemoSandboxBar'),
  { ssr: false }
);

export function isTvViewportRoute(pathname, query = {}) {
  if (!isDisplayOrTvRoute(pathname) || isOutputOnlyScreen(pathname, query)) return false;
  if (pathname.endsWith('/[tableNumber]')) return false;
  if (pathname === '/commander/displays/announcements' && String(query?.manage || '') === '1') {
    return false;
  }
  return true;
}
const STAFF_LANGUAGE_EXCLUDED_ROUTES = new Set([
  '/commander/kiosk',
  '/commander/desk-display',
  '/commander/lobby',
  '/commander/my-promos',
  '/commander/rewards/[venueId]',
  '/commander/freerolls/public/[id]',
  '/commander/verify-receipt',
  '/commander/pass/[token]',
  '/commander/prefill',
  '/commander/check-in/[code]',
  '/commander/waitlist/status/[id]',
  '/commander/tournaments/[id]/public',
  '/commander/tournaments/[id]/phone',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
  '/commander/streaming/[tableId]/obs-gfx',
  '/commander/status',
]);
export function shouldMountStaffLanguage(pathname) {
  if (!pathname || !pathname.startsWith('/commander/')) return false;
  if (pathname.startsWith('/commander/displays/')) return false;
  return !STAFF_LANGUAGE_EXCLUDED_ROUTES.has(pathname);
}

function shouldMountPowerHost(pathname) {
  if (!pathname || !pathname.startsWith('/commander/') || isPublicScreenRoute(pathname)) return false;
  if (pathname === '/commander/waitlist/desk' || pathname === '/commander/streaming/[tableId]/commentator') return true;
  return !COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT.has(pathname);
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
  '/commander/demo',
  '/commander/choose-club',
  '/commander/onboarding',
  '/commander/register',
  '/commander/waitlist/desk',
  '/commander/streaming/[tableId]/commentator',
]);

// Public player screens, table tablets, and TV displays. Staff controls stay on
// authenticated staff routes.
const PUBLIC_SCREEN_ROUTES = new Set([
  '/tv',
  '/commander/tv',
  '/commander/kiosk',
  // Counter-facing iPad paired to one staff desk: shows the player only their
  // own enrollment details, the waiver pad and their member card.
  '/commander/desk-display',
  '/commander/lobby',
  '/commander/my-promos',
  '/commander/rewards/[venueId]',
  '/commander/freerolls/public/[id]',
  '/commander/verify-receipt',
  '/commander/pass/[token]',
  '/commander/prefill',
  '/commander/check-in/[code]',
  '/commander/waitlist/status/[id]',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/dealer/[tableNumber]',
  '/commander/tournaments/[id]/public',
  '/commander/tournaments/[id]/phone',
  // Paper output: the league poster prints without the app header. Its data
  // still comes from staff-only routes.
  '/commander/leagues/print',
  // Paper output: the cage down slip prints without the app header. Blank
  // slips carry no data; entering them is the staff page /commander/cashier/cage-down.
  '/commander/cashier/cage-down-slip',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
  '/commander/streaming/[tableId]/obs-gfx',
  '/commander/status',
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
  '/tv',
  '/commander/tv',
  '/commander/lobby',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/dealer/[tableNumber]',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
  '/commander/streaming/[tableId]/obs-gfx',
]);
export function isDisplayOrTvRoute(pathname) {
  if (!pathname) return false;
  if (pathname.startsWith('/commander/displays/')) return true;
  return DISPLAY_AND_TV_ROUTES.has(pathname);
}

const OUTPUT_ONLY_ROUTES = new Set([
  '/commander/displays/embed',
  '/commander/displays/league-embed',
  '/commander/displays/stream-overlay',
  '/commander/streaming/[tableId]/obs-gfx',
]);
export function isOutputOnlyScreen(pathname, query = {}) {
  if (OUTPUT_ONLY_ROUTES.has(pathname)) return true;
  if (pathname === '/commander/displays/tables') {
    const ov = String(query.overlay || '').trim().toLowerCase();
    const bg = String(query.bg || '').trim().toLowerCase();
    if (ov === '1' || ov === 'true' || bg === 'transparent' || bg === 'chroma') {
      return true;
    }
  }
  return false;
}
export function shouldShowPublicHeader(pathname) {
  if (!isPublicScreenRoute(pathname) || OUTPUT_ONLY_ROUTES.has(pathname)) return false;
  // Device-output screens (the kiosk and the counter iPad) own their venue
  // header and never show the staff or public global header.
  if (isDisplayOrTvRoute(pathname) || pathname === '/commander/kiosk' || pathname === '/commander/desk-display') return false;
  return true;
}

export default function CommanderApp({ Component, pageProps }) {
  const router = useRouter();
  const isPublicScreen = isPublicScreenRoute(router.pathname);
  const needsAppHeader = COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT.has(router.pathname)
    && !isPublicScreenRoute(router.pathname);
  const showPublicHeader = shouldShowPublicHeader(router.pathname, router.query);
  const outputOnly = isOutputOnlyScreen(router.pathname, router.query);
  const usePublicStage = isPublicScreen && !outputOnly;
  const isDisplayRoute = isDisplayOrTvRoute(router.pathname);
  const useTvViewportStage = isTvViewportRoute(router.pathname, router.query);
  const staffWorkspace = router.pathname === '/commander/waitlist/desk' || (
    router.pathname.startsWith('/commander/') && !needsAppHeader && !isPublicScreen
  );

  const standaloneMaterial = !staffWorkspace && !outputOnly && (
    needsAppHeader || isPublicScreen || router.pathname === '/auth/callback'
  );

  // Report auth-flow failures (unhealable 401s, login/SSO completion errors)
  // to the local browser console with stable event names.
  useEffect(() => installAuthFlowMonitor(), []);

  // #SMARTERDESIGN everywhere, including portals (dialogs mount on <body>).
  useEffect(() => {
    document.body.classList.add('smarterdesign', 'cmd-sd', rajdhani.variable);
  }, []);

  // Keep Dark / Light / Auto theme synchronized across route changes, tabs,
  // OS prefers-color-scheme changes, and optional venue daytime/nighttime schedules.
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
    <CommanderErrorBoundary resetKey={router.asPath}>
      <PageHelpHost>
        <PageHeaderSlotContext.Provider value={renderPageHeader}>
          <div className={`smarterdesign cmd-sd ${rajdhani.variable}${usePublicStage ? ' commander-public-screen' : ''}${showPublicHeader ? ' commander-public-screen--with-header' : ''}${useTvViewportStage && !showPublicHeader ? ' commander-public-screen--tv-stage' : ''}`} data-commander-sd="" data-commander-route={router.pathname} data-staff-workspace={staffWorkspace ? '' : undefined} data-standalone-material={standaloneMaterial ? '' : undefined}>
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
                <TvViewportFitController query={router.query} pathname={router.pathname} />
              </>
            ) : (
              <Component {...pageProps} />
            )}
            {shouldMountPowerHost(router.pathname) && <CommanderPowerHost />}
            <FieldFocusBridge />
            <ThemeSyncBridge pathname={router.pathname} asPath={router.asPath} isOutputOnly={isOutputOnlyScreen(router.pathname, router.query)} isDisplayRoute={isDisplayRoute} />
            {shouldMountVenuePush(router.pathname) && <VenuePushBridge />}
            {shouldMountStaffLanguage(router.pathname) && <StaffLanguageBridge />}
            <ClubJaqkDemoSandboxBar />
          </div>
        </PageHeaderSlotContext.Provider>
      </PageHelpHost>
    </CommanderErrorBoundary>
  );
}
