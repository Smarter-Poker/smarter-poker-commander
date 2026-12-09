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

test('both Commander owners use the approved row, a live avatar, and eight wired controls', () => {
  for (const source of [fallbackHeader, sharedLayout]) {
    assert.match(source, /global-header-desktop\.png/);
    assert.match(source, /aspect-ratio: 1648 \/ 168/);
    assert.match(source, /profileAvatar/);
    assert.match(source, /approved-header__avatar-slot/);
    assert.match(source, /contain: layout paint/);
    // 2026-11-27: the hub's disc + 0.5px hairline geometry (same artwork file),
    // and the photo from the profiles row via the shared hook, which owns the
    // profile-updated / smarter_poker_avatar_sync listeners.
    assert.match(source, /top: 14\.58%/);
    assert.match(source, /left: 66\.98%/);
    assert.match(source, /width: 6\.8%/);
    assert.match(source, /width: 72%/);
    assert.match(source, /border: 0\.5px solid rgba\(0, 0, 0, 0\.94\)/);
    assert.doesNotMatch(source, /aspect-ratio: \.78/);
    assert.match(source, /useHeaderPortrait\(supabase\)/);
    assert.doesNotMatch(source, /user_metadata\?\.avatar_url/);
    for (const label of [
      'Open Menu',
      'Go Back',
      'Go To The Hub',
      'My Profile',
      'Diamond Wallet',
      'VIP',
      'Messages',
      'Notifications',
    ]) {
      assert.match(source, new RegExp(`aria-label="${label}"`));
    }
  }
});
