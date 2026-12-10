/**
 * LOGIN BRIDGE LAW - the Smarter.Poker -> Club Commander handshake may not
 * regress. Every pin below is a defect that actually shipped on 2026-09-03:
 *
 *   1. login.js called completeLogin() from every sign-in path while the
 *      function no longer existed in the file => "completeLogin is not
 *      defined" shown as the login error, nobody could sign in.
 *   2. login.js and auth/sso.js each kept their own copy of "finish the
 *      login" and drifted apart.
 *   3. commanderFetch announced a 401 (=> "Your Session Is Not Valid" +
 *      Sign In Again) without first re-minting a stale derived staff session
 *      from the still-valid platform session.
 *   4. smarter.poker/commander/* proxied Commander HTML whose /_next assets
 *      then 404'd on the hub origin => infinite spinner, the same-origin SSO
 *      path never ran.
 *   5. "Continue As Smarter.Poker" was a dead button on commander.smarter.poker
 *      (onClick undefined when the hub session is not in this origin's
 *      localStorage).
 *   6. check-subscription is the only issuer of the signed owner session; if
 *      it stops returning staff_session every login is unsigned => 401.
 *   7. CommanderLayout's club switcher hand-edited the signed session, which
 *      broke its HMAC and 401'd every request after a switch.
 *
 * These are STATIC checks on the source, so they run in CI with no browser and
 * no Supabase. If one turns red you have re-shipped the incident it names.
 * Fix your change; do not weaken the pin.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const ROOT = process.cwd();
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// Strip comments so prose (like this header) can neither satisfy nor trip a
// pin. Strings are kept: several pins deliberately match literal values.
// Line comments are stripped FIRST, deliberately. Doing it the other way round
// (2026-09-04) meant a URL written in a line comment - "/api/commander/" with a
// trailing wildcard - was read as a block-comment opener, and everything up to
// the next real block terminator sixty lines later vanished before any pin was
// checked. Two pins failed against source that was correct.
function code(src) {
  return src
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

const LOGIN = 'pages/commander/login.js';
const SSO = 'pages/auth/sso.js';
const FETCH = 'vendor/commander-shared/src/lib/commander/commanderFetch.js';
const SESSION = 'vendor/commander-shared/src/lib/commander/staffSession.js';
const SHIM = 'src/lib/commander/staffSession.js';
const CHECK_SUB = 'pages/api/check-subscription.js';
const NEXT_CONFIG = 'next.config.js';
const PICKER = 'vendor/commander-shared/src/components/commander/shared/AccountSwitcher.jsx';
const LAYOUT = 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx';

describe('login completion is defined and shared (pins 1 + 2)', () => {
  it('login.js defines every completeLogin it calls', () => {
    const src = code(read(LOGIN));
    const calls = (src.match(/[^\w.]completeLogin\s*\(/g) || []).length;
    const defined = /const\s+completeLogin\s*=|function\s+completeLogin\s*\(/.test(src);
    expect(calls, 'login.js must actually call completeLogin').toBeGreaterThan(0);
    expect(defined, 'completeLogin is called but never defined - this is the 2026-09-03 outage').toBe(true);
  });

  it('login.js and auth/sso.js both finish through the shared staffSession module', () => {
    for (const f of [LOGIN, SSO]) {
      const src = read(f);
      expect(src, `${f} must import completeCommanderLogin from src/lib/commander/staffSession`)
        .toMatch(/import\s*\{[^}]*\bcompleteCommanderLogin\b[^}]*\}\s*from\s*['"][./]*src\/lib\/commander\/staffSession['"]/);
      expect(code(src)).toMatch(/\bcompleteCommanderLogin\s*\(/);
    }
  });

  it('auth/sso.js no longer carries a private copy of the completion logic', () => {
    const src = code(read(SSO));
    expect(src).not.toMatch(/function\s+completeCommanderLogin\s*\(/);
    expect(src).not.toMatch(/localStorage\.setItem\(\s*['"]commander_staff['"]/);
  });

  it('the src shim is a pure re-export of the vendored module (vendor drift guard contract)', () => {
    const src = code(read(SHIM)).trim();
    expect(src).toMatch(/^export\s+\*\s+from\s*['"]@smarter-poker\/commander-shared\/lib\/commander\/staffSession['"];?$/);
  });

  it('the shared module exports the full contract the callers depend on', () => {
    const src = code(read(SESSION));
    for (const name of [
      'readStaffSession', 'isStaffSessionHealthy', 'readAccessToken', 'mintStaffSession',
      'storeCommanderSession', 'completeCommanderLogin', 'refreshStaffSession', 'consumeReturnUrl',
      'setAccessTokenProvider', 'currentAccessToken', 'renewStaffSession',
    ]) {
      expect(src, `staffSession must export ${name}`).toMatch(new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`));
    }
    // Vendored package is ESM and must stay dependency-free: no Supabase import,
    // no CommonJS (CHECK A of the vendor drift guard).
    expect(src).not.toMatch(/from\s*['"]@supabase/);
    expect(src).not.toMatch(/\bmodule\.exports\b|\brequire\s*\(/);
  });

  it('nobody hand-writes commander_staff outside the shared module', () => {
    // Only the shared module may write the signed session; a page that writes
    // its own unsigned copy is the drift that produced pin 2.
    for (const f of [LOGIN, SSO, FETCH]) {
      expect(code(read(f)), `${f} must not write commander_staff directly`)
        .not.toMatch(/localStorage\.setItem\(\s*['"]commander_staff['"]/);
    }
  });
});

describe('commanderFetch self-heals before it complains (pin 3)', () => {
  it('imports refreshStaffSession and retries once on 401 before announcing', () => {
    const src = code(read(FETCH));
    expect(src).toMatch(/import\s*\{[^}]*\brefreshStaffSession\b[^}]*\}\s*from\s*['"]\.\/staffSession['"]/);
    const refreshAt = src.indexOf('refreshStaffSession(');
    const announceAt = src.indexOf('announceUnauthorized(url)');
    expect(refreshAt, 'commanderFetch must call refreshStaffSession on 401').toBeGreaterThan(-1);
    expect(announceAt, 'commanderFetch must still announce a 401 it could not heal').toBeGreaterThan(-1);
    // The heal must run inside the fetch path BEFORE the announcement.
    const body = src.slice(src.indexOf('export async function commanderFetch'));
    expect(body.indexOf('refreshStaffSession(')).toBeLessThan(body.indexOf('announceUnauthorized('));
    expect(body).toMatch(/__commanderRetried/);
  });

  it('never fabricates a success for a 401 (the 2026-08-20 regression)', () => {
    const src = code(read(FETCH));
    expect(src).not.toMatch(/Club JAQK|venue_id:\s*['"]v1['"]/);
  });
});

describe('proxied pages load their own assets (pin 4)', () => {
  it('next.config pins assetPrefix to the commander origin in production', () => {
    const src = read(NEXT_CONFIG);
    expect(src).toMatch(/assetPrefix\s*:/);
    expect(src).toMatch(/https:\/\/commander\.smarter\.poker/);
    expect(src, 'assetPrefix must be production-only so preview builds stay self-consistent')
      .toMatch(/VERCEL_ENV\s*===\s*['"]production['"]/);
  });
});

describe('the SSO landing redeems the hashed magic-link token as a token hash (pin 5b)', () => {
  // 2026-10-19: sso-exchange returns the HASHED token from generateLink's
  // action_link. Sent as { email, token } Supabase treats it as the 6-digit
  // email code and answers 403 otp_expired, so every hop ended on "Sign-In
  // Failed" while the API probe stayed green.
  it('auth/sso.js calls verifyOtp with token_hash and never with an email + token pair', () => {
    const src = code(read(SSO));
    const call = src.slice(src.indexOf('verifyOtp('), src.indexOf('verifyOtp(') + 200);
    expect(call).toMatch(/token_hash:\s*data\.token/);
    expect(call).not.toMatch(/\bemail:/);
    expect(call).not.toMatch(/\btoken:\s*data\.token/);
  });

  it('sso-exchange still hands back the action_link token, the value token_hash expects', () => {
    const src = code(read('pages/api/auth/sso-exchange.js'));
    expect(src).toMatch(/searchParams\.get\('token'\)/);
  });

  it('the production probe redeems the exchanged token the same way the page does', () => {
    const src = code(read('src/lib/probe/loginBridgeProbe.mjs'));
    expect(src).toMatch(/\/auth\/v1\/verify/);
    expect(src).toMatch(/token_hash:\s*ex\.json\.token/);
  });
});

describe('the SSO button is never dead (pin 5)', () => {
  it('Continue As Smarter.Poker always has a handler and can bridge cross-origin', () => {
    const src = code(read(LOGIN));
    expect(src, 'handler must be unconditional - not gated on ssoEmail').toMatch(/onClick=\{handleSSOContinue\}/);
    expect(src).not.toMatch(/onClick=\{ssoEmail\s*\?/);
    expect(read(LOGIN)).toMatch(/\/commander\/login\?bridge=1/);
    expect(src).toMatch(/router\.query\.bridge\s*===\s*['"]1['"]/);
  });

  it('the bridge only fires on the hub origin, so it can never loop', () => {
    const src = code(read(LOGIN));
    expect(src).toMatch(/router\.query\.bridge\s*===\s*['"]1['"]\s*&&\s*isHubOrigin\(\)/);
  });
});

describe('check-subscription issues the signed owner session (pin 6)', () => {
  it('signs with signStaffSession and returns staff_session', () => {
    const src = code(read(CHECK_SUB));
    expect(src).toMatch(/import\s*\{[^}]*\bsignStaffSession\b[^}]*\}\s*from\s*['"]\.\.\/\.\.\/src\/lib\/commander\/auth['"]/);
    expect(src).toMatch(/signStaffSession\s*\(\s*\{[\s\S]*?role:\s*['"]owner['"]/);
    expect(src).toMatch(/json\(\s*\{\s*subscription\s*,\s*staff_session\s*\}\s*\)/);
  });

  it('honours preferred_venue_id (club switcher + self-heal depend on it)', () => {
    expect(code(read(CHECK_SUB))).toMatch(/preferred_venue_id/);
  });

  it('keeps the per-IP limit high enough for a room full of phones behind one NAT', () => {
    const m = code(read(CHECK_SUB)).match(/checkMemoryRateLimit\(\s*`chksub:\$\{ip\}`\s*,\s*(\d+)/);
    expect(m, 'per-IP limiter must exist').toBeTruthy();
    expect(Number(m[1])).toBeGreaterThanOrEqual(30);
  });
});

describe('CommanderLayout never invalidates or abandons a live session (pin 7)', () => {
  it('exposes Change Accounts before discovering how many clubs the user can access', () => {
    const menu = code(read(PICKER));
    for (const file of [LAYOUT, 'src/components/commander/shared/StandaloneGlobalHeader.jsx']) {
      expect(code(read(file))).toContain('<AccountSwitcher');
    }
    expect(menu).toContain('Change Accounts');
    expect(menu).toContain('!staff?.user_id');
    expect(menu).not.toMatch(/commanderAccounts\.length\s*>\s*1/);
    expect(menu).toContain('aria-expanded={showAccountSwitcher}');
    expect(menu).toContain('switchAccount(account)');
  });

  it('the club switcher asks the server for a signed session instead of editing the signed payload', () => {
    const src = code(read(PICKER));
    const fn = src.slice(src.indexOf('const switchAccount'));
    expect(fn.length, 'switchAccount must exist').toBeGreaterThan(50);
    expect(fn, 'switchAccount must mint via the server').toMatch(/mintStaffSession\s*\(/);
    expect(fn, 'switchAccount must pass the chosen venue').toMatch(/preferredVenueId:\s*account\.venue_id/);
    // The 2026-09-03 bug: spreading the stored session and overwriting venue_id/role
    // broke its HMAC and 401'd every request that followed.
    expect(fn).not.toMatch(/\.\.\.currentStaff/);
    expect(fn).not.toMatch(/localStorage\.setItem\(\s*['"]commander_staff['"]/);
  });

  it('a 401 announcement triggers a forced re-mint before the banner is shown', () => {
    const src = code(read(LAYOUT));
    const fn = src.slice(src.indexOf('const onUnauthorized'), src.indexOf("window.addEventListener('commander:unauthorized'"));
    expect(fn).toMatch(/refreshStaffSession\(\s*\{\s*force:\s*true\s*\}\s*\)/);
    expect(fn.indexOf('refreshStaffSession(')).toBeLessThan(fn.indexOf('setUnauthorized(true)'));
  });

  it('a stale-looking session is refreshed on mount, before the first data request', () => {
    const src = code(read(LAYOUT));
    expect(src).toMatch(/if\s*\(stored\s*&&\s*!isStaffSessionHealthy\(\)\)\s*\{\s*refreshStaffSession\(\)/);
  });
});

// ── 2026-09-03 hardening pass: the guards that keep the guards honest ────────

describe('one auth authority (pin 8)', () => {
  it('middleware only gates the admin PIN and never builds a second Supabase client', () => {
    const src = code(read('middleware.ts'));
    expect(src).not.toMatch(/@supabase\/ssr|createServerClient|auth\.getUser|auth\.getSession/);
    expect(src).toMatch(/verifyPinSession/);
    expect(src, 'matcher must be scoped to admin paths, not the whole app').toMatch(/matcher:\s*\[\s*'\/commander\/admin\/:path\*'/);
  });

  it('every guarded client fetch goes through commanderFetch (self-heal)', () => {
    const branding = code(read('vendor/commander-shared/src/lib/commander/useClubBranding.js'));
    expect(branding).toMatch(/commanderFetch\('\/api\/commander\/settings'\)/);
    expect(branding).not.toMatch(/\bfetch\('\/api\/commander\/settings'/);
    const layout = code(read(PICKER));
    // 2026-09-04: the path moved to the /api/commander/ prefix, which resolves
    // on BOTH origins (next.config.js rewrite here, vercel.json forward on the
    // hub). The bare path 404'd through smarter.poker, so Switch Account never
    // appeared there. The pin still says the same thing: it must go through
    // commanderFetch, never a raw fetch.
    expect(layout).toMatch(/commanderFetch\('\/api\/commander\/my-commander-accounts'\)/);
    expect(layout).not.toMatch(/[^r]fetch\('\/api\/(commander\/)?my-commander-accounts'\)/);
  });
});

describe('the lint that would have caught the outage is blocking (pin 9)', () => {
  it('package.json wires lint:undef into npm test and CI runs it without continue-on-error', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts['lint:undef']).toMatch(/eslint --config eslint\.undef\.config\.mjs/);
    expect(pkg.scripts.test).toMatch(/^npm run lint:undef && /);
    const ci = read('.github/workflows/ci.yml');
    const step = ci.slice(ci.indexOf('Undefined identifiers (blocking)'), ci.indexOf('- name: Test'));
    expect(step).toMatch(/run: npm run lint:undef/);
    expect(step).not.toMatch(/continue-on-error/);
    // Law 3.1: no advisory lint survives. `next lint` had no config and could
    // not fail; it was deleted 2026-09-04 rather than left advisory.
    expect(ci).not.toMatch(/run: npm run lint\n/);
    expect(ci).not.toMatch(/name: Lint\n\s+run:[^\n]*\n\s+continue-on-error/);
    expect(pkg.scripts.lint, 'next lint without a config is a prompt, not a check').toBeUndefined();
  });

  it('the blocking config also carries the bug-class rules, all as errors', () => {
    const cfg = read('eslint.undef.config.mjs');
    for (const rule of ['no-dupe-keys', 'no-unreachable', 'no-const-assign', 'no-import-assign', 'use-isnan', 'valid-typeof', 'no-fallthrough', 'no-redeclare']) {
      expect(cfg, `${rule} must be an error`).toMatch(new RegExp(`'${rule}':\\s*(\\[\\s*)?'error'`));
    }
  });

  it('the undef config enforces no-undef and nothing weaker', () => {
    const cfg = read('eslint.undef.config.mjs');
    expect(cfg).toMatch(/'no-undef':\s*'error'/);
    expect(cfg).not.toMatch(/'no-undef':\s*'(warn|off)'/);
  });

  it('the two ReferenceErrors the gate found stay fixed', () => {
    for (const f of ['pages/api/tournaments/[id]/entries/[entryId]/pay.js', 'pages/api/tournaments/[id]/reconciliation.js']) {
      const src = code(read(f));
      // Helper functions have no `res`; the refusal must be returned as data.
      expect(src, `${f} must not call denyCrossVenue(res) outside the handler`).not.toMatch(/denyCrossVenue\(res/);
      expect(src).toMatch(/isSameVenue\(staff, tournament\)/);
    }
    for (const f of ['vendor/commander-shared/src/components/commander/admin/MultiVenueDashboard.jsx', 'vendor/commander-shared/src/components/commander/analytics/AnalyticsDashboard.jsx']) {
      expect(code(read(f))).not.toMatch(/\bIsNegative\b/);
    }
  });
});

describe('the outage would be visible (pin 10)', () => {
  it('the local auth-flow monitor is installed', () => {
    const app = code(read('pages/_app.js'));
    expect(app).toMatch(/installAuthFlowMonitor\(\)/);
    const mon = code(read('src/lib/authFlowMonitor.js'));
    for (const ev of ['commander.auth.reference_error', 'commander.auth.login_failed', 'commander.auth.unauthorized']) {
      expect(mon).toContain(ev);
    }
    for (const f of [LOGIN, SSO]) expect(code(read(f))).toMatch(/reportLoginFailure\(/);
  });

  it('/api/health exposes the booleans the probe asserts (never values)', () => {
    const h = code(read('pages/api/health.js'));
    expect(h).toMatch(/staff_session_secret:\s*Boolean\(/);
    expect(h).not.toMatch(/process\.env\.[A-Z_]+\s*,?\s*\n?\s*\}/); // no raw env value in the payload
  });
});

describe('production is watched (pin 11)', () => {
  it('the probe core and its 30-minute workflow exist and cover both legs', () => {
    const probe = read('src/lib/probe/loginBridgeProbe.mjs');
    for (const s of ['/commander/login', '/auth/sso', '/api/auth/sso-exchange', '/api/commander/check-subscription', '/api/auth/commander-sso', '/api/health', 'completeLogin(', 'x-staff-session']) {
      expect(probe, `probe must check ${s}`).toContain(s);
    }
    // The core never reads credentials itself; each caller passes its own.
    expect(code(probe)).not.toMatch(/process\.env/);
    expect(code(read('scripts/probe-login-bridge.mjs'))).toMatch(/runLoginBridgeProbe\(/);
    const wf = read('.github/workflows/login-bridge-probe.yml');
    expect(wf).toMatch(/cron: '7,37 \* \* \* \*'/);
    expect(wf).toMatch(/node scripts\/probe-login-bridge\.mjs/);
    expect(wf).toMatch(/login-bridge-probe/); // the issue label
    expect(wf).toMatch(/playwright test tests\/e2e\/login-bridge\.spec\.ts/);
  });

  it('the probe is also an Open Claw HTTP job on the commander origin (pin 16)', () => {
    // hub CLAUDE.md 10.9: nothing critical on the Claude scheduler; 11: every
    // scheduled application trigger goes through Open Claw. The GitHub cron is
    // best-effort; this route is what the real cron on Hetzner calls.
    const route = code(read('pages/api/internal/login-bridge-probe.js'));
    expect(route).toMatch(/runLoginBridgeProbe\(/);
    expect(route).toMatch(/process\.env\.CRON_SECRET/);
    expect(route, 'bearer must be compared in constant time').toMatch(/timingSafeEqual/);
    expect(route, 'missing secrets must fail loudly, never pass').toMatch(/status\(503\)/);
    // 2026-09-04: the dispatcher reaches this route THROUGH the hub, which
    // signs a short-lived ticket with SUPABASE_JWT_SECRET - no CRON_SECRET
    // copy on Commander to drift (the first live run 401'd on exactly that).
    expect(route).toMatch(/verifyProbeTicket\(req\.headers\['x-probe-ticket'\], ticketSecret\)/);
    expect(route).toMatch(/process\.env\.SUPABASE_JWT_SECRET/);
    expect(code(read('src/lib/probe/ticket.js'))).toMatch(/timingSafeEqual/);
    expect(route).toMatch(/PROBE_LOGIN_EMAIL/);
    expect(route, 'a failing probe must remain visible').toMatch(/console\.error\(/);
    expect(route).toMatch(/recordRun\(/);
    expect(route).toMatch(/maxDuration/);
  });

  it('the Playwright spec covers the outage shapes', () => {
    const spec = read('tests/e2e/login-bridge.spec.ts');
    for (const s of ['bridge', 'ReferenceError', '/auth/sso?token=', 'expired=1', 'commander_staff', 'tampered']) {
      expect(spec).toContain(s);
    }
  });

  it('the Playwright spec walks the hop users take, in three browsers (pin 17)', () => {
    // Signed in on the hub, nothing on the commander origin, press Continue,
    // land on the dashboard with no password. That is the 2026-09-03 path.
    const spec = code(read('tests/e2e/login-bridge.spec.ts'));
    expect(spec).toMatch(/hubSessionViaPasswordGrant\(/);
    expect(spec).toMatch(/localStorage\.setItem\('smarter-poker-auth'/);
    expect(spec, 'the hop must never fall back to a password grant').toMatch(/grant_type=password[\s\S]*typedPassword = true/);
    expect(spec).toMatch(/expect\(typedPassword[^)]*\)\.toBe\(false\)/);
    // "Issues with mobile" was the first line of the incident report.
    const cfg = code(read('playwright.config.ts'));
    for (const b of ["devices\\['Desktop Chrome'\\]", "devices\\['Desktop Safari'\\]", "devices\\['iPhone 13'\\]"]) {
      expect(cfg, `playwright.config must run ${b}`).toMatch(new RegExp(b));
    }
    expect(read('.github/workflows/login-bridge-probe.yml')).toMatch(/playwright install --with-deps chromium webkit/);
  });

  it('every pull request is probed before it can merge (pin 18)', () => {
    // ci.yml starts the build it just made and runs the structural leg in
    // local mode inside the REQUIRED `build` job. The 2026-09-03 outage
    // (a free completeLogin( call in the login chunk) fails here, not in
    // production.
    const ci = read('.github/workflows/ci.yml');
    const step = ci.slice(ci.indexOf('Start the build and probe it'), ci.indexOf('notify-failure:'));
    expect(step).toMatch(/PROBE_LOCAL: '1'/);
    expect(step).toMatch(/npx next start -p 3199/);
    expect(step).toMatch(/node scripts\/probe-login-bridge\.mjs/);
    expect(step).not.toMatch(/continue-on-error/);
    const core = code(read('src/lib/probe/loginBridgeProbe.mjs'));
    expect(core).toMatch(/const LOCAL = opts\.local === true;/);
    // Local mode must still run the row that names the outage.
    expect(core).toMatch(/login chunk has no free `completeLogin\(` call/);
    expect(code(read('scripts/probe-login-bridge.mjs'))).toMatch(/local: process\.env\.PROBE_LOCAL === '1'/);
  });
});

describe('the self-heal uses a fresh token and the right user (pin 13)', () => {
  it('refreshStaffSession asks the provider, and the app registers one where the client is created', () => {
    const session = code(read(SESSION));
    const body = session.slice(session.indexOf('export function refreshStaffSession'));
    expect(body).toMatch(/await currentAccessToken\(\)/);
    expect(body, 'must not re-mint with the possibly-expired cached token').not.toMatch(/const token = readAccessToken\(\)/);
    const client = code(read('src/lib/supabase.js'));
    expect(client).toMatch(/setAccessTokenProvider\(/);
    expect(client).toMatch(/supabase\.auth\.getSession\(\)/);
  });

  it('silent sign-in reuses a stored staff session only for the SAME Supabase user', () => {
    const src = code(read(LOGIN));
    const hits = src.match(/isStaffSessionHealthy\(\)\s*&&\s*readStaffSession\(\)\?\.user_id\s*===\s*(session|refreshed)\.user\.id/g) || [];
    expect(hits.length, 'both silent paths (live session + refreshed session) must check user_id').toBe(2);
    expect(src).not.toMatch(/if \(isStaffSessionHealthy\(\)\) \{/);
  });

  it('with no local session the commander origin bridges through the hub by itself, once (2026-11-27)', () => {
    // Dan: "its making you log in again when you click to open it". The form
    // waited for a click on Continue while the hub still held the session.
    const src = code(read(LOGIN));
    const fn = src.slice(src.indexOf('function autoBridgeThroughHub'), src.indexOf('export default function'));
    expect(fn, 'never auto-hop from the hub origin itself').toMatch(/isHubOrigin\(\)\) return false/);
    expect(fn, 'tab-scoped loop breaker').toMatch(/sessionStorage\.getItem\(AUTO_BRIDGE_KEY\)/);
    expect(fn).toMatch(/sessionStorage\.setItem\(AUTO_BRIDGE_KEY/);
    expect(fn).toMatch(/\/commander\/login\?bridge=1/);
    // Both "nothing here" exits call it: the plain path after refresh fails and ?expired=1.
    expect((src.match(/autoBridgeThroughHub\(\)/g) || []).length).toBeGreaterThanOrEqual(2);
    // An explicit Sign Out returns before the silent paths, so it can never bridge back in.
    expect(src.indexOf("commander_explicit_logout")).toBeLessThan(src.lastIndexOf('autoBridgeThroughHub()'));
  });

  it('the hub bridge always sends a token the SDK just refreshed', () => {
    const src = code(read(LOGIN));
    const fn = src.slice(src.indexOf('const bridgeToCommanderOrigin'), src.indexOf('// Auto-restore session'));
    expect(fn).toMatch(/supabase\.auth\.getSession\(\)/);
    expect(fn).not.toMatch(/readAccessToken\(\)/);
  });
});

describe('repo hygiene that bit this branch (pin 12)', () => {
  it('node_modules is never tracked, even as a symlink', () => {
    // 2026-09-03: an agent worktree symlinked node_modules to the main clone
    // and `.gitignore`'s `node_modules/` (trailing slash = directories only)
    // did not match the SYMLINK, so PR #97 committed it. CI survived by luck.
    const ignore = read('.gitignore').split('\n').map((l) => l.trim());
    expect(ignore, '.gitignore needs a bare `node_modules` line (matches files and symlinks)').toContain('node_modules');
    let tracked = '';
    try {
      tracked = require('child_process').execSync('git ls-files -s node_modules', { cwd: ROOT, encoding: 'utf8' }).trim();
    } catch { /* not a git checkout (tarball) - nothing to check */ }
    expect(tracked, 'node_modules must not be in the index').toBe('');
  });
});

describe('owner sessions are short-lived and renewed cheaply (pin 14)', () => {
  it('server TTL is 24h with a 48h renew window, mirrored in the client', () => {
    const auth = code(read('src/lib/commander/auth.js'));
    expect(auth).toMatch(/const OWNER_SESSION_TTL_MS = 24 \* 60 \* 60 \* 1000;/);
    expect(auth).toMatch(/const OWNER_SESSION_RENEW_WINDOW_MS = 48 \* 60 \* 60 \* 1000;/);
    expect(auth).toMatch(/export function renewOwnerSession\(/);
    const client = code(read(SESSION));
    expect(client).toMatch(/const OWNER_SESSION_TTL_MS = 24 \* 60 \* 60 \* 1000;/);
    expect(client).toMatch(/const OWNER_SESSION_RENEW_WINDOW_MS = 48 \* 60 \* 60 \* 1000;/);
  });

  it('the renew endpoint verifies the JWT locally and delegates to renewOwnerSession', () => {
    const ep = code(read('pages/api/staff-session/renew.js'));
    expect(ep).toMatch(/verifySupabaseJwt\(/);
    // 2026-12-08 (F2.8): the renewal is also bound to the platform session that asked for it.
    expect(ep).toMatch(/renewOwnerSession\(session, payload\.sub, payload\.session_id\)/);
    expect(ep, 'renew must never touch the database').not.toMatch(/createClient|\.from\(/);
  });

  it('the client tries renew before check-subscription', () => {
    const body = code(read(SESSION));
    const fn = body.slice(body.indexOf('export function refreshStaffSession'));
    expect(fn.indexOf('renewStaffSession(')).toBeGreaterThan(-1);
    expect(fn.indexOf('renewStaffSession(')).toBeLessThan(fn.indexOf('mintStaffSession('));
  });
});

describe('vendor edits go upstream in the same change (pin 15)', () => {
  it('the ratchet, its baseline and the sync script exist and CI runs the ratchet with a token', () => {
    expect(read('scripts/check-vendor-upstream-sync.mjs')).toMatch(/NEW DIVERGENCE/);
    expect(read('scripts/sync-vendor-from-upstream.sh')).toMatch(/commander-shared/);
    const ci = read('.github/workflows/ci.yml');
    const step = ci.slice(ci.indexOf('Vendor <-> upstream ratchet'), ci.indexOf('- name: Install\n'));
    expect(step).toMatch(/run: node scripts\/check-vendor-upstream-sync\.mjs/);
    // The upstream repo is private: the step must carry a token that can read
    // it (the App token first - GH_PAT alone failed the clone on 2026-09-04).
    expect(step).toMatch(/GH_PAT: \$\{\{ steps\.upstream-token\.outputs\.token \|\| secrets\.GH_PAT \}\}/);
    expect(ci).toMatch(/repositories: commander-shared/);
    expect(step).not.toMatch(/continue-on-error/);
  });
});
