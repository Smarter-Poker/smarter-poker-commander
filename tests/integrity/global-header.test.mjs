import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const appRoot = readFileSync(join(root, 'pages/_app.js'), 'utf8');
const fallbackHeader = readFileSync(
  join(root, 'src/components/commander/shared/StandaloneGlobalHeader.jsx'),
  'utf8'
);
const sharedLayout = readFileSync(
  join(root, 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx'),
  'utf8'
);

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory()
    ? walk(path)
    : /\.(js|jsx|tsx)$/.test(name)
      ? [path]
      : [];
});

const pageRoute = (file) => {
  const route = `/${relative(join(root, 'pages'), file)}`
    .split(sep).join('/')
    .replace(/\.(js|jsx|tsx)$/, '')
    .replace(/\/index$/, '');
  return route || '/';
};

// The exceptions the owner allowed (2026-12-11): screens physically shown on a
// room TV, a locked table tablet or a locked kiosk. Adding a route here is a
// deliberate, reviewed act: it must be a full-screen device output.
const DEVICE_OUTPUT_EXCEPTIONS = [
  '/commander/dealer/[tableNumber]',
  '/commander/displays/announcements',
  '/commander/displays/cashier-customer',
  '/commander/displays/combined',
  '/commander/displays/dealers',
  '/commander/displays/embed',
  '/commander/displays/leaderboard',
  '/commander/displays/promotions',
  '/commander/displays/stream-overlay',
  '/commander/displays/tables',
  '/commander/displays/waitlist',
  '/commander/kiosk',
  '/commander/lobby',
  '/commander/player/[tableNumber]',
  '/commander/tablet/[tableNumber]',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
];

/** The single decision point, evaluated from pages/_app.js itself. */
function headerPolicy() {
  const set = (name) => {
    const match = appRoot.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'));
    assert.ok(match, `${name} must be a declared route set in pages/_app.js`);
    return match[0];
  };
  const fn = (name) => {
    const match = appRoot.match(new RegExp(`^(?:export )?function ${name}\\([\\s\\S]*?^\\}`, 'm'));
    assert.ok(match, `pages/_app.js must declare ${name}`);
    return match[0].replace(/^export /, '');
  };
  return runInNewContext(
    [...['COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT', 'PUBLIC_SCREEN_ROUTES', 'DEVICE_OUTPUT_ROUTES',
      'DISPLAY_PREVIEW_LAYOUT_ROUTES', 'OUTPUT_ONLY_ROUTES'].map(set),
    ...['isPublicScreenRoute', 'isDeviceOutputRoute', 'globalHeaderOwner', 'isDirectPublicScreen',
      'shouldShowPublicHeader'].map(fn),
    '({ globalHeaderOwner, isPublicScreenRoute, shouldShowPublicHeader })'].join('\n'),
    {},
    { timeout: 1000 }
  );
}

test('LAW: every Commander page and sub page wears the approved global header unless it is a listed device output', () => {
  const files = walk(join(root, 'pages')).filter((file) => {
    const rel = relative(join(root, 'pages'), file).split(sep).join('/');
    return !rel.startsWith('api/') && !/(^|\/)_/.test(rel);
  });
  const routes = files.map(pageRoute);
  assert.ok(routes.filter((route) => route.startsWith('/commander/')).length >= 100, 'the Commander route inventory must be complete');
  const { globalHeaderOwner, isPublicScreenRoute, shouldShowPublicHeader } = headerPolicy();

  const owners = Object.fromEntries(routes.map((route) => [route, globalHeaderOwner(route)]));
  for (const [route, owner] of Object.entries(owners)) {
    assert.ok(['app', 'layout', 'device'].includes(owner), `${route}: unknown header owner ${owner}`);
  }
  // Exactly the reviewed exception list, and every listed route still exists.
  assert.deepEqual(routes.filter((route) => owners[route] === 'device').sort(), [...DEVICE_OUTPUT_EXCEPTIONS].sort());
  for (const route of DEVICE_OUTPUT_EXCEPTIONS) {
    assert.ok(isPublicScreenRoute(route), `${route}: a device output carries no staff power host or chrome`);
  }

  // A page the app draws for must not draw a second bar through CommanderLayout.
  files.forEach((file, index) => {
    const route = routes[index];
    const source = readFileSync(file, 'utf8');
    if (owners[route] === 'app') assert.doesNotMatch(source, /<CommanderLayout\b/, `${route}: two global headers`);
    // The layout registers with the app through the local shim only.
    assert.doesNotMatch(source, /commander-shared\/components\/commander\/shared\/CommanderLayout/, `${route}: import the CommanderLayout shim`);
  });

  // New routes get the header by default; sign-in, PIN, auth hops, errors and player phone pages too.
  for (const route of ['/commander/a-page-added-tomorrow', '/commander/new-area/[id]/detail']) assert.equal(globalHeaderOwner(route), 'layout', route);
  for (const route of ['/404', '/500', '/_error', '/auth/callback', '/auth/sso', '/commander/login', '/commander/register',
    '/commander/admin/pin-entry', '/commander/check-in/[code]', '/commander/waitlist/status/[id]',
    '/commander/tournaments/[id]/public']) assert.equal(globalHeaderOwner(route), 'app', route);
  // Staff pages that configure devices are ordinary staff pages.
  for (const route of ['/commander/displays', '/commander/table-tablets', '/commander/td/[tournamentId]/clock',
    '/commander/print-station', '/commander/clock-setup']) assert.equal(owners[route], 'layout', route);
  // The brand-only strip is for device outputs alone.
  for (const route of routes.filter((r) => owners[r] !== 'device')) assert.equal(shouldShowPublicHeader(route), false, route);
});

test('LAW: the app draws the bar wherever no CommanderLayout has drawn it, and never twice', () => {
  assert.match(appRoot, /const headerOwner = globalHeaderOwner\(router\.pathname\);/);
  assert.match(appRoot, /const appHeader = <StandaloneGlobalHeader \/>;/);
  assert.match(appRoot, /\{headerOwner === 'app' && appHeader\}/);
  assert.match(appRoot, /\{headerOwner === 'layout' && <LayoutHeaderFallback registry=\{headerRegistry\}>\{appHeader\}<\/LayoutHeaderFallback>\}/);
  assert.match(appRoot, /\{showPublicHeader && <GlobalHeader publicScreen \/>\}/);
  assert.match(appRoot, /<GlobalHeaderRegistryContext\.Provider value=\{headerRegistry\}>/);
  assert.equal((appRoot.match(/<StandaloneGlobalHeader\b/g) || []).length, 1, 'one app-drawn bar');
  const shim = readFileSync(join(root, 'src/components/commander/shared/CommanderLayout.jsx'), 'utf8');
  assert.match(shim, /useRegisterLayoutGlobalHeader\(\);/);
  const registry = readFileSync(join(root, 'src/lib/commander/globalHeaderRegistry.js'), 'utf8');
  assert.match(registry, /registry \? registry\.register\(\) : undefined/);
  // The fallback never draws on the server or before mount, and the page is
  // never re-rendered by the bookkeeping (no header state in _app).
  assert.match(registry, /return mounted && layoutHeaders === 0 \? children : null;/);
  assert.match(registry, /const serverCount = \(\) => 1;/);
  assert.doesNotMatch(appRoot, /setLayoutHeaders|setHydrated/);
  // Player phone pages and sign-in wear this bar too: without a staff
  // session its menu offers no staff screens, account switching or sign-out.
  assert.match(fallbackHeader, /const GUEST_MENU_ITEMS = \[\['Staff Sign In', '\/commander\/login'\]\];/);
  assert.match(fallbackHeader, /\(staffMenu \? MENU_ITEMS : GUEST_MENU_ITEMS\)\.map/);
  assert.match(fallbackHeader, /\{staffMenu && <AccountSwitcher /);
  // The census proves it in a browser: one bar on every visited route.
  const census = readFileSync(join(root, 'tests/e2e/staff-headers.spec.ts'), 'utf8');
  assert.match(census, /exactly one Smarter\.Poker global header/);
  assert.match(census, /every Commander route outside the registry/);
});

test('Commander shares the dashboard bar and keeps the original menu owners', () => {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const layout = read('src/components/commander/shared/CommanderLayout.jsx');
  const dashboard = read('pages/commander/dashboard.js');
  const bar = read('src/components/commander/dashboard/CobaltDashboardHeader.jsx');
  const loader = read('src/components/commander/shared/GlobalHeader.jsx');
  assert.match(layout, /renderGlobalHeader=\{renderHeader\}/);
  assert.match(layout, /import GlobalHeader from '\.\/GlobalHeader'/);
  assert.match(loader, /import\('\.\.\/dashboard\/CobaltDashboardHeader'\)/);
  assert.match(appRoot, /<GlobalHeader publicScreen/);
  assert.match(dashboard, /dashboardCardIds=\{availableCardIds\}/);
  assert.doesNotMatch(dashboard, /import\([^)]*CobaltDashboardHeader/);
  const liveProbe = read('.github/workflows/login-bridge-probe.yml');
  for (const path of ['CommanderLayout.jsx', 'GlobalHeader.jsx', 'StandaloneGlobalHeader.jsx']) {
    assert.ok(liveProbe.includes(`- 'src/components/commander/shared/${path}'`), `${path} triggers signed-in production header coverage`);
  }
  assert.match(fallbackHeader, /<GlobalHeader profileAvatar=\{profileAvatar\} onOpenMenu=/);
  for (const source of [fallbackHeader, sharedLayout]) {
    assert.match(source, /useHeaderPortrait\(supabase\)/);
    assert.match(source, /<AccountSwitcher/);
    assert.doesNotMatch(source, /user_metadata\?\.avatar_url/);
  }
  assert.match(bar, /profileAvatar \|\| DEFAULT_AVATAR/);
  assert.match(bar, /Smarter<span[^>]*>\.Poker<\/span>/);
  for (const label of [
    'Open Menu', 'Go Back', 'Go To The Hub', 'My Profile',
    'Diamond Wallet', 'VIP', 'Messages', 'Notifications',
  ]) assert.ok(bar.includes(`"${label}"`) || bar.includes(`'${label}'`), label);
  const publicBranch = bar.slice(bar.indexOf('if (publicScreen)'), bar.indexOf('  return ('));
  assert.ok(publicBranch.includes('data-public-commander-header'));
  assert.doesNotMatch(publicBranch, /<button|<nav|<a |<Link|<img/);
});

test('device outputs brand their direct view and leave embedded output clean', () => {
  const { shouldShowPublicHeader: shouldShow } = headerPolicy();
  assert.equal(shouldShow('/commander/cashier'), false);
  assert.equal(shouldShow('/commander/displays'), false);
  assert.equal(shouldShow('/commander/check-in/[code]'), false);
  assert.equal(shouldShow('/commander/waitlist/status/[id]'), false);
  assert.equal(shouldShow('/commander/tournaments/[id]/public'), false);
  assert.equal(shouldShow('/commander/displays/cashier-customer'), true);
  assert.equal(shouldShow('/commander/tournaments/[id]/clock-display'), true);
  assert.equal(shouldShow('/commander/tournaments/[id]/clock-display', { preview: '1' }), false);
  assert.equal(shouldShow('/commander/displays/tables'), true);
  assert.equal(shouldShow('/commander/displays/tables', { preview: '1' }), false);
  assert.equal(shouldShow('/commander/displays/announcements', { manage: '1' }), false);
  assert.equal(shouldShow('/commander/displays/embed'), false);
  assert.equal(shouldShow('/commander/displays/stream-overlay'), false);
});
