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
    .filter((file) => !/<(?:CommanderLayout|CommanderPageShell)\b/.test(readFileSync(file, 'utf8')))
    .map(pageRoute)
    .filter((route) => !fallbackRoutes.has(route));

  assert.deepEqual(uncovered, []);
});

test('Commander uses the World Hub global header everywhere and keeps the original menu owners', () => {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const layout = read('src/components/commander/shared/CommanderLayout.jsx');
  const dashboard = read('pages/commander/dashboard.js');
  const bar = read('src/components/commander/shared/ApprovedWorldHubHeader.jsx');
  const skin = read('src/components/commander/shared/approvedHeaderSkin.js');
  const loader = read('src/components/commander/shared/GlobalHeader.jsx');
  assert.match(layout, /renderGlobalHeader=\{renderGlobalHeader\}/);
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
    assert.match(source, /useHeaderPortrait\(supabase\)/);
    assert.match(source, /<AccountSwitcher/);
    assert.doesNotMatch(source, /user_metadata\?\.avatar_url/);
  }
  assert.match(bar, /profileAvatar \|\| HEADER_DEFAULT_AVATAR/);
  assert.match(bar, /data-artwork="approved-global-header"/);
  assert.match(bar, /sp-header-frame/);
  assert.match(skin, /quilted-leather\.810f7aa62d\.avif/);
  assert.match(skin, /left-controls-atlas\.47901110d3\.avif/);
  assert.match(skin, /right-icons-atlas\.a496f231f1\.avif/);
  for (const label of [
    'Smarter.Poker', 'Open Menu', 'Go Back', 'Go To The Hub', 'My Profile',
    'Diamond Wallet', 'VIP Membership Active', 'Messages', 'Notifications',
  ]) assert.ok(bar.includes(`"${label}"`) || bar.includes(`'${label}'`), label);
  const publicStart = bar.indexOf('if (publicScreen) {');
  const publicBranch = bar.slice(publicStart, bar.indexOf('\n  return (', publicStart));
  assert.ok(publicBranch.includes('data-public-commander-header'));
  assert.doesNotMatch(publicBranch, /<button|<nav|<a |<Link|<img/);
});

test('public pages brand their direct view and leave embedded output clean', () => {
  const set = (name) => appRoot.match(new RegExp(`^const ${name} = new Set\\(\\[[\\s\\S]*?\\]\\);$`, 'm'))[0];
  const predicate = (name) => appRoot.match(new RegExp(`^export function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0].replace(/^export /, '');
  const shouldShow = runInNewContext(
    [...['PUBLIC_SCREEN_ROUTES', 'DISPLAY_PREVIEW_LAYOUT_ROUTES', 'OUTPUT_ONLY_ROUTES'].map(set),
      ...['isPublicScreenRoute', 'shouldShowPublicHeader'].map(predicate), 'shouldShowPublicHeader'].join('\n')
  );
  assert.equal(shouldShow('/commander/cashier'), false);
  assert.equal(shouldShow('/commander/displays'), false);
  assert.equal(shouldShow('/commander/displays/cashier-customer'), true);
  assert.equal(shouldShow('/commander/tournaments/[id]/clock-display'), true);
  assert.equal(shouldShow('/commander/tournaments/[id]/clock-display', { preview: '1' }), false);
  assert.equal(shouldShow('/commander/displays/tables'), true);
  assert.equal(shouldShow('/commander/displays/tables', { preview: '1' }), false);
  assert.equal(shouldShow('/commander/displays/announcements', { manage: '1' }), false);
  assert.equal(shouldShow('/commander/displays/embed'), false);
  assert.equal(shouldShow('/commander/displays/stream-overlay'), false);
});
