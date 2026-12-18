import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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

/** The layout, in the page itself or in another page it renders whole (the practice cashier). */
const ownsLayout = (file) => {
  const source = readFileSync(file, 'utf8');
  if (/<(?:CommanderLayout|CommanderPageShell)\b/.test(source)) return true;
  return [...source.matchAll(/^import (\w+) from '(\.{1,2}\/[\w/[\]-]+)';$/gm)]
    .filter(([, name]) => new RegExp(`(?:<|=\\{)${name}\\b`).test(source))
    .map(([, , path]) => `${join(dirname(file), path)}.js`)
    .some((target) => target.startsWith(join(root, 'pages/commander')) && existsSync(target) && ownsLayout(target));
};

test('all discovered Commander staff routes own the shared layout or the app-root global header', () => {
  const pages = walk(join(root, 'pages/commander'));
  assert.ok(pages.length > 0, 'the Commander route inventory must not be empty');

  // The app owns both the standalone-header routes and intentional public
  // screen exclusions. Read those exact declarations, not unrelated route
  // strings in the power/language exclusions or a second hand-maintained list.
  const routeSet = (name) => {
    const match = appRoot.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'));
    assert.ok(match, `${name} must be a declared route set in pages/_app.js`);
    return match[0];
  };
  const publicPredicate = appRoot.match(/^export function isPublicScreenRoute\(pathname\) \{[\s\S]*?^\}/m);
  assert.ok(publicPredicate, 'pages/_app.js must export its public-screen predicate');
  const policy = runInNewContext(
    `${routeSet('COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT')}\n${routeSet('PUBLIC_SCREEN_ROUTES')}\n`
      + `${publicPredicate[0].replace(/^export /, '')}\n`
      + '({ fallback: [...COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT], publicScreens: [...PUBLIC_SCREEN_ROUTES], publicFlags: routes.map(isPublicScreenRoute) })',
    { routes: pages.map(pageRoute) },
    { timeout: 1000 }
  );
  for (const [name, routes] of Object.entries({ fallback: policy.fallback, publicScreens: policy.publicScreens })) {
    assert.ok(Array.isArray(routes) && routes.length > 0, `${name} route set must not be empty`);
    assert.ok(routes.every((route) => typeof route === 'string' && route.startsWith('/')), `${name} route set must contain absolute route paths`);
  }
  assert.ok(policy.publicFlags.every((flag) => typeof flag === 'boolean'), 'the public-screen predicate must return a boolean for every route');
  const fallbackRoutes = new Set(policy.fallback);
  const uncovered = pages
    .filter((file, index) => !policy.publicFlags[index])
    .filter((file) => !ownsLayout(file))
    .map(pageRoute)
    .filter((route) => !fallbackRoutes.has(route));

  assert.deepEqual(uncovered, []);
});

test('Commander uses the independent Cobalt header and keeps the original menu owners', () => {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const layout = read('src/components/commander/shared/CommanderLayout.jsx');
  const dashboard = read('pages/commander/dashboard.js');
  const bar = read('src/components/commander/shared/ApprovedWorldHubHeader.jsx');
  const skin = read('src/components/commander/shared/approvedHeaderSkin.js');
  const loader = read('src/components/commander/shared/GlobalHeader.jsx');
  assert.match(layout, /renderGlobalHeader=\{headerProps => <GlobalHeader/);
  assert.match(layout, /import GlobalHeader from '\.\/GlobalHeader'/);
  assert.match(loader, /import\('\.\/ApprovedWorldHubHeader'\)/);
  assert.match(appRoot, /<GlobalHeader publicScreen/);
  assert.doesNotMatch(dashboard, /import\([^)]*CobaltDashboardHeader/);
  const liveProbe = read('.github/workflows/login-bridge-probe.yml');
  for (const path of ['CommanderLayout.jsx', 'GlobalHeader.jsx', 'StandaloneGlobalHeader.jsx']) {
    assert.ok(liveProbe.includes(`- 'src/components/commander/shared/${path}'`), `${path} triggers signed-in production header coverage`);
  }
  assert.match(fallbackHeader, /<GlobalHeader profileAvatar=\{profileAvatar\} onOpenMenu=/);
  for (const source of [fallbackHeader, sharedLayout]) {
    // 2026-12-14: the layout passes a loader so the Supabase client is not in the first load.
    assert.match(source, /useHeaderPortrait\((?:supabase|loadSupabase)\)/);
    assert.match(source, /<AccountSwitcher/);
    assert.doesNotMatch(source, /user_metadata\?\.avatar_url/);
  }
  assert.match(bar, /profileAvatar \|\| HEADER_DEFAULT_AVATAR/);
  assert.match(bar, /data-artwork="approved-global-header"/);
  assert.match(bar, /data-commander-header=\{landing/);
  assert.match(bar, /href="\/commander\/dashboard"/);
  assert.match(bar, /landing \? <a className=\{styles.hub\}/);
  assert.match(skin, /quilted-leather\.810f7aa62d\.avif/);
  assert.match(skin, /left-controls-atlas\.47901110d3\.avif/);
  assert.match(skin, /right-icons-atlas\.a496f231f1\.avif/);
  for (const label of [
    'Smarter.Poker', 'Open Menu', 'Go Back', 'Go To The Hub', 'My Profile',
    'VIP Membership Active', 'Messages', 'Notifications',
  ]) assert.ok(bar.includes(`"${label}"`) || bar.includes(`'${label}'`), label);
  assert.doesNotMatch(bar, /Diamond Wallet|diamond-store|Smarter.Poker&reg;|Club Commander<sup>/);
  const publicStart = bar.indexOf('if (publicScreen) {');
  const publicBranch = bar.slice(publicStart, bar.indexOf('\n  return (', publicStart));
  assert.ok(publicBranch.includes('data-public-commander-header'));
  assert.doesNotMatch(publicBranch, /<button|<nav|<a |<Link|<img/);
});

test('display and TV routes never render the global header while non-display player screens keep clean branding', () => {
  const set = (name) => appRoot.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'))[0];
  const predicate = (name) => appRoot.match(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0].replace(/^export /, '');
  const shouldShow = runInNewContext(
    [...['PUBLIC_SCREEN_ROUTES', 'DISPLAY_AND_TV_ROUTES', 'OUTPUT_ONLY_ROUTES'].map(set),
      ...['isPublicScreenRoute', 'isDisplayOrTvRoute', 'shouldShowPublicHeader'].map(predicate), 'shouldShowPublicHeader'].join('\n')
  );
  // Staff routes own CommanderLayout / StandaloneGlobalHeader, not the public header.
  assert.equal(shouldShow('/commander/cashier'), false);
  assert.equal(shouldShow('/commander/displays'), false);

  // Every TV display and display page must NEVER render the global header in any mode.
  const displayFiles = walk(join(root, 'pages/commander/displays'))
    .filter((file) => !file.endsWith('/index.js'));
  const displayRoutes = [
    ...displayFiles.map(pageRoute),
    '/tv',
    '/commander/tv',
    '/commander/lobby',
    '/commander/player/[tableNumber]',
    '/commander/tablet/[tableNumber]',
    '/commander/dealer/[tableNumber]',
    '/commander/tournaments/[id]/clock-display',
    '/commander/tournaments/[id]/seating-display',
    '/commander/tournaments/[id]/structure-display',
  ];
  for (const route of displayRoutes) {
    assert.equal(shouldShow(route), false, `${route} must not render public global header`);
    assert.equal(shouldShow(route, { preview: '1' }), false, `${route}?preview=1 must not render public global header`);
    assert.equal(shouldShow(route, { manage: '1' }), false, `${route}?manage=1 must not render public global header`);
    assert.equal(shouldShow(route, { tv: '1' }), false, `${route}?tv=1 must not render public global header`);
  }

  // No display or TV page file may import or mount CommanderLayout or any global header.
  const displaySourceFiles = [
    ...displayFiles,
    join(root, 'pages/tv.js'),
    join(root, 'pages/commander/tv.js'),
    join(root, 'pages/commander/lobby.js'),
    join(root, 'pages/commander/player/[tableNumber].js'),
    join(root, 'pages/commander/tablet/[tableNumber].js'),
    join(root, 'pages/commander/dealer/[tableNumber].js'),
    join(root, 'pages/commander/tournaments/[id]/clock-display.js'),
    join(root, 'pages/commander/tournaments/[id]/seating-display.js'),
    join(root, 'pages/commander/tournaments/[id]/structure-display.js'),
  ];
  for (const file of displaySourceFiles) {
    const src = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const rel = relative(root, file);
    assert.doesNotMatch(
      src,
      /\b(?:CommanderLayout|GlobalHeader|StandaloneGlobalHeader|ApprovedWorldHubHeader)\b/,
      `${rel} is a display/TV page and must never mount CommanderLayout or the global header`
    );
  }

  assert.equal(shouldShow('/commander/kiosk'), false, 'the approved kiosk owns its venue header');
  assert.equal(shouldShow('/commander/desk-display'), false, 'the counter iPad is a device-output route with no staff header');
  // Non-display player self-service / phone screens keep the branding-only header.
  for (const route of [
    '/commander/check-in/[code]',
    '/commander/waitlist/status/[id]',
    '/commander/tournaments/[id]/public',
  ]) {
    assert.equal(shouldShow(route), true, `${route} retains branding-only public header`);
  }
});
