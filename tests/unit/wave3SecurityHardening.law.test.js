/**
 * Wave 3 Security Hardening Law Suite (2026-12-12)
 *
 * Permanently enforces:
 *   1. Non-wildcard CORS + HSTS preload + COOP/CORP + least-privilege Permissions-Policy
 *      in `next.config.js` and `vercel.json`.
 *   2. Strict same-origin redirect validation (`safeRedirectPath`) wired into
 *      middleware, admin PIN entry, login, SSO, OAuth callback, Quick-PIN modal,
 *      and `returnToPreviousPage`.
 *   3. Shared floor-tablet PWA Service Worker (`public/sw.js`) never caches
 *      `/api/`, `/_next/data/`, `/auth/`, credentialed requests, or HTML
 *      navigations; sign-out & staff/PIN switches completely purge localStorage,
 *      sessionStorage, IndexedDB (`commander_offline_v1`), and SW caches.
 *   4. Supply-chain manifest lock (no floating `latest`/`*` versions, no
 *      unexpected `postinstall` lifecycle scripts).
 *   5. Log redaction (no JWTs, Bearer tokens, staff HMAC sigs, PINs, or service
 *      keys printed in error handlers) and fail-closed behavior when the
 *      service-role key or DB is unavailable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import nextConfig from '../../next.config.js';
import {
  safeRedirectPath,
  isSafeRedirectPath,
  extractSafeRedirectParam,
  safeAllowedOriginUrl,
} from '../../src/lib/commander/safeRedirectPath.js';
import {
  clearCommanderSessionStorage,
  commanderSignOut,
  purgeSensitiveOperatorState,
  EXPLICIT_LOGOUT_KEY,
} from '../../src/lib/commanderLogout.js';
import {
  redactSensitiveText,
  redactErrorForLog,
} from '../../src/lib/commander/logRedaction.js';
import {
  reportApiError,
  withApiErrorHandler,
} from '../../src/lib/apiErrorHandler.js';
import {
  requireServiceRoleKey,
  ServiceRoleKeyMissingError,
} from '../../src/lib/commander/serviceRoleKey.js';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function walkFiles(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.next', '.git'].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function fakeStorage() {
  const m = new Map();
  const proxy = new Proxy(
    {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
      clear: () => m.clear(),
      key: (i) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
      _keys: () => [...m.keys()],
    },
    {
      ownKeys: () => [...m.keys()],
      getOwnPropertyDescriptor: (_target, prop) =>
        m.has(prop) ? { enumerable: true, configurable: true, value: m.get(prop) } : undefined,
    }
  );
  return proxy;
}

describe('1. Non-wildcard CORS & hardened live security headers', () => {
  it('next.config.js and vercel.json forbid Access-Control-Allow-Origin: * and restrict CORS to explicit Smarter.Poker origins', async () => {
    const nextRules = await nextConfig.headers();
    const vercelCfg = JSON.parse(read('vercel.json'));
    const vercelRules = vercelCfg.headers || [];

    for (const [label, rules] of [
      ['next.config.js', nextRules],
      ['vercel.json', vercelRules],
    ]) {
      // Zero wildcard CORS headers anywhere
      for (const rule of rules) {
        for (const h of rule.headers || []) {
          if (h.key.toLowerCase() === 'access-control-allow-origin') {
            expect(h.value, `${label} rule ${rule.source} must never send wildcard CORS`).not.toBe('*');
            expect([
              'https://commander.smarter.poker',
              'https://smarter.poker',
              'https://www.smarter.poker',
            ]).toContain(h.value);
          }
        }
      }

      // Global /(.*) baseline sets HSTS preload, COOP, CORP, default explicit ACAO, and Vary: Origin
      const globalRule = rules.find((r) => r.source === '/(.*)' && !r.has);
      expect(globalRule, `${label} must define global /(.*) security header rule`).toBeTruthy();
      const map = new Map(globalRule.headers.map((h) => [h.key.toLowerCase(), h.value]));

      expect(map.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains; preload');
      expect(map.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
      expect(map.get('cross-origin-resource-policy')).toBe('same-site');
      expect(map.get('access-control-allow-origin')).toBe('https://commander.smarter.poker');
      expect(map.get('vary')).toBe('Origin');

      // Anchored exact-origin regex rules for smarter.poker and www.smarter.poker
      for (const origin of ['https://smarter.poker', 'https://www.smarter.poker']) {
        const matchRule = rules.find(
          (r) =>
            r.source === '/(.*)' &&
            Array.isArray(r.has) &&
            r.has.some((c) => c.type === 'header' && c.key.toLowerCase() === 'origin') &&
            (r.headers || []).some((h) => h.key.toLowerCase() === 'access-control-allow-origin' && h.value === origin)
        );
        expect(matchRule, `${label} must define anchored origin rule for ${origin}`).toBeTruthy();
        const originPattern = matchRule.has.find((c) => c.key.toLowerCase() === 'origin').value;
        const re = new RegExp(originPattern);
        expect(re.test(origin)).toBe(true);
        expect(re.test(`${origin}.evil.example`)).toBe(false);
        expect(re.test(origin.replace('.', 'X'))).toBe(false);
        expect(re.test('https://evil.example')).toBe(false);
      }
    }
  });

  it('Permissions-Policy disables unused microphone=() and payment=() while keeping used camera/geolocation/serial/usb', async () => {
    const nextRules = await nextConfig.headers();
    const policyRules = nextRules.filter((r) =>
      (r.headers || []).some((h) => h.key.toLowerCase() === 'permissions-policy')
    );
    expect(policyRules.length).toBeGreaterThan(0);

    for (const rule of policyRules) {
      const pp = rule.headers.find((h) => h.key.toLowerCase() === 'permissions-policy').value;
      expect(pp).toContain('microphone=()');
      expect(pp).toContain('payment=()');
      expect(pp).toContain('camera=(self)');
      expect(pp).toContain('geolocation=(self)');
      expect(pp).toContain('serial=(self)');
      expect(pp).toContain('usb=(self)');
    }
  });
});

describe('2. Strict same-origin redirect validation (safeRedirectPath)', () => {
  it('accepts safe same-origin relative paths and preserves query/hash', () => {
    expect(safeRedirectPath('/commander/admin')).toBe('/commander/admin');
    expect(safeRedirectPath('/commander/dashboard?card=tables#section')).toBe('/commander/dashboard?card=tables#section');
    expect(isSafeRedirectPath('/commander/tables', { allowedPrefixes: ['/commander'] })).toBe(true);
    expect(
      extractSafeRedirectParam(
        { next: '/commander/admin/leads?status=new' },
        '/commander/admin',
        { allowedPrefixes: ['/commander'] }
      )
    ).toBe('/commander/admin/leads?status=new');
    expect(
      extractSafeRedirectParam(
        { returnTo: '/commander/cashier' },
        '/commander/dashboard',
        { allowedPrefixes: ['/commander'] }
      )
    ).toBe('/commander/cashier');
  });

  it('refuses open redirects, protocol-relative, backslash, scheme, control-char, and array-pollution payloads', () => {
    const malicious = [
      'https://evil.example/phish',
      'http://evil.example/phish',
      '//evil.example/phish',
      '///evil.example/phish',
      '/\\evil.example/phish',
      '/\\untrusted.example',
      '/\t/untrusted.example',
      '/\\\\evil.example',
      '\\evil.example',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      ' /commander/admin',
      '/commander/admin\r\nSet-Cookie: a=1',
      '/commander/admin\x00evil',
      '/commander/%5cevil.example',
      '/commander/%0d%0aSet-Cookie:x=1',
      'https://commander.smarter.poker@evil.example/admin',
      '',
      null,
      undefined,
      ['/commander/admin', 'https://evil.example'],
    ];

    for (const payload of malicious) {
      expect(safeRedirectPath(payload, '/commander/admin'), `payload=${JSON.stringify(payload)}`).toBe('/commander/admin');
      expect(isSafeRedirectPath(payload), `payload=${JSON.stringify(payload)}`).toBe(false);
    }

    // Disallowed prefixes prevent login redirect loops
    expect(
      safeRedirectPath('/commander/login?next=/commander/admin', '/commander/dashboard', {
        allowedPrefixes: ['/commander'],
        disallowPrefixes: ['/commander/login'],
      })
    ).toBe('/commander/dashboard');

    // Path prefix boundary check prevents /commander-evil matching /commander
    expect(
      safeRedirectPath('/commander-evil/phish', '/commander/dashboard', {
        allowedPrefixes: ['/commander'],
      })
    ).toBe('/commander/dashboard');

    // Parameter pollution array rejected
    expect(
      extractSafeRedirectParam({ next: ['/commander/admin', 'https://evil.example'] }, '/commander/admin')
    ).toBe('/commander/admin');
  });

  it('safeAllowedOriginUrl only accepts trusted Smarter.Poker origins and rejects credential/external URLs', () => {
    expect(safeAllowedOriginUrl('https://commander.smarter.poker/auth/sso?token=abc&uid=1')).toBe(
      'https://commander.smarter.poker/auth/sso?token=abc&uid=1'
    );
    expect(safeAllowedOriginUrl('https://smarter.poker/commander/login?bridge=1')).toBe(
      'https://smarter.poker/commander/login?bridge=1'
    );
    expect(safeAllowedOriginUrl('https://evil.example/auth/sso?token=abc')).toBeNull();
    expect(safeAllowedOriginUrl('https://smarter.poker@evil.example/auth/sso')).toBeNull();
    expect(safeAllowedOriginUrl('http://commander.smarter.poker/auth/sso')).toBeNull();
    expect(safeAllowedOriginUrl('javascript:alert(1)')).toBeNull();
  });

  it('wires safeRedirectPath across middleware, pin-entry, login, sso, callback, Quick-PIN modal, and returnToPreviousPage', () => {
    const requiredCallSites = [
      ['middleware.ts', /safeRedirectPath/],
      ['pages/commander/admin/pin-entry.tsx', /extractSafeRedirectParam/],
      ['pages/commander/login.js', /extractSafeRedirectParam/],
      ['pages/commander/login.js', /safeAllowedOriginUrl/],
      ['pages/auth/sso.js', /extractSafeRedirectParam/],
      ['pages/auth/callback.js', /extractSafeRedirectParam/],
      ['src/components/commander/auth/LoginAuthModals.jsx', /safeRedirectPath/],
      ['src/lib/commander/returnToPreviousPage.js', /safeRedirectPath/],
    ];
    for (const [file, pattern] of requiredCallSites) {
      expect(read(file), `${file} must wire safeRedirectPath`).toMatch(pattern);
    }
  });
});

describe('3. Shared floor-tablet PWA service worker & sign-out/switch storage hygiene', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('public/sw.js never caches /api/, /_next/data/, /auth/, credentialed requests, or HTML navigations, supports cache purge, and enforces same-origin notificationclick', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("url.pathname.startsWith('/_next/data/')");
    expect(sw).toContain("url.pathname.startsWith('/auth/')");
    expect(sw).toContain("request.headers.has('authorization')");
    expect(sw).toContain("request.headers.has('x-staff-session')");
    expect(sw).toContain('COMMANDER_PURGE_CACHES');
    expect(sw).toContain('parsed.origin === self.location.origin');

    // Navigate handler must NEVER call caches.put
    const navIdx = sw.indexOf("request.mode === 'navigate'");
    expect(navIdx).toBeGreaterThan(-1);
    const navTail = sw.slice(navIdx, sw.indexOf("self.addEventListener('push'"));
    expect(navTail).not.toContain('caches.put');
    expect(navTail).toContain('buildOfflineResponse()');
  });

  it('commanderSignOut completely purges localStorage, sessionStorage, IndexedDB, and SW caches', async () => {
    const ls = fakeStorage();
    const ss = fakeStorage();
    const deletedDbs = [];
    const deletedCaches = [];
    const swMessages = [];
    const fetchCalls = [];

    // Seed sensitive player, cage, tax EIN, offline queue, PIN-unlock, and auth data
    ls.setItem('smarter-poker-auth', '{"access_token":"secret-jwt"}');
    ls.setItem('smarter-poker-auth-backup', '{"session":"backup-jwt"}');
    ls.setItem('sb-proj-auth-token', '{"access_token":"gotrue-jwt"}');
    ls.setItem('commander_staff', '{"id":"s1","venue_id":10,"sig":"abc"}');
    ls.setItem('commander_venue', '{"id":10}');
    ls.setItem('commander_cashier_customer_snapshot:10', '{"playerName":"Jane Doe","compBalance":500}');
    ls.setItem('commander_payer_ein_10', '12-3456789');
    ls.setItem('commander_offline_write_queue', '[{"url":"/api/commander/cashier"}]');
    ls.setItem('commander_offline_idb_queue', '[{"url":"/api/commander/cashier"}]');
    ls.setItem('commander_offline_receipts:10', '[{"id":"r1"}]');
    ls.setItem('commander_closeout_t99', '{"payout":5000}');
    ls.setItem('commander_device_club:u1', '10');

    ss.setItem('pin_unlock_/commander/cashier', 'true');
    ss.setItem('commander_staff_override', '{"id":"mgr-1","sig":"xyz"}');
    ss.setItem('commander.prepaid.[10,"m1",60,20,"cash","s1"]', 'op-1');
    ss.setItem('commander.membership.[10,"m1"]', '{"operation":"op-2"}');
    ss.setItem('cmd_cage_bank_10_2026-12-12', '25000');
    ss.setItem('commander_accounts_v2_cache', '[{"venue_id":10}]');

    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('sessionStorage', ss);
    vi.stubGlobal('window', {
      location: { href: '/commander/cashier' },
      indexedDB: {
        deleteDatabase: (name) => {
          deletedDbs.push(name);
          const req = {};
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      },
      caches: {
        keys: async () => ['commander-shell-v2', 'commander-shell-v1'],
        delete: async (k) => {
          deletedCaches.push(k);
          return true;
        },
      },
    });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        controller: {
          postMessage: (msg) => swMessages.push(msg),
        },
      },
    });
    vi.stubGlobal('fetch', async (url, opts) => {
      fetchCalls.push({ url, method: opts?.method });
      return { ok: true };
    });

    await commanderSignOut({ auth: { signOut: async () => ({ error: null }) } });

    expect(fetchCalls.some((c) => c.url === '/api/commander/admin/pin-logout' && c.method === 'POST')).toBe(true);
    expect(ls._keys()).toEqual([]);
    expect(ss._keys()).toEqual([EXPLICIT_LOGOUT_KEY]);
    expect(ss.getItem(EXPLICIT_LOGOUT_KEY)).toBe('1');
    expect(deletedDbs).toContain('commander_offline_v1');
    expect(deletedCaches).toEqual(['commander-shell-v2', 'commander-shell-v1']);
    expect(swMessages).toEqual([{ type: 'COMMANDER_PURGE_CACHES' }]);
    expect(window.location.href).toBe('/commander/login');
  });

  it('purgeSensitiveOperatorState wipes cage/EIN/override/IndexedDB/SW state on PIN or club switch while preserving commander_staff and return URL', async () => {
    const ls = fakeStorage();
    const ss = fakeStorage();
    const deletedDbs = [];
    const deletedCaches = [];

    ls.setItem('commander_staff', '{"id":"s1","venue_id":10}');
    ls.setItem('commander_cashier_customer_snapshot:10', '{"playerName":"Jane"}');
    ls.setItem('commander_payer_ein_10', '12-3456789');
    ls.setItem('commander_offline_write_queue', '[{"id":"q1"}]');
    ss.setItem('commander_return_url', '/commander/tables');
    ss.setItem('pin_unlock_/commander/cashier', 'true');
    ss.setItem('commander_staff_override', '{"sig":"old"}');
    ss.setItem('cmd_cage_bank_10_2026-12-12', '10000');

    vi.stubGlobal('localStorage', ls);
    vi.stubGlobal('sessionStorage', ss);
    vi.stubGlobal('window', {
      indexedDB: {
        deleteDatabase: (name) => {
          deletedDbs.push(name);
          const req = {};
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      },
      caches: {
        keys: async () => ['commander-shell-v2'],
        delete: async (k) => {
          deletedCaches.push(k);
          return true;
        },
      },
    });

    await purgeSensitiveOperatorState({ preserveReturnUrl: true });

    expect(ls.getItem('commander_staff')).toBe('{"id":"s1","venue_id":10}');
    expect(ls.getItem('commander_cashier_customer_snapshot:10')).toBeNull();
    expect(ls.getItem('commander_payer_ein_10')).toBeNull();
    expect(ls.getItem('commander_offline_write_queue')).toBeNull();
    expect(ss.getItem('commander_return_url')).toBe('/commander/tables');
    expect(ss.getItem('pin_unlock_/commander/cashier')).toBeNull();
    expect(ss.getItem('commander_staff_override')).toBeNull();
    expect(ss.getItem('cmd_cage_bank_10_2026-12-12')).toBeNull();
    expect(deletedDbs).toContain('commander_offline_v1');
    expect(deletedCaches).toContain('commander-shell-v2');

    // Keep clearCommanderSessionStorage sanity check in sync with CommanderLayout
    clearCommanderSessionStorage();
    expect(ls.getItem('commander_staff')).toBeNull();

    const layoutSrc = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
    for (const marker of [
      'commander_cashier_customer_snapshot:',
      'commander_payer_ein_',
      'commander_staff_override',
      'commander_offline_v1',
      'COMMANDER_PURGE_CACHES',
    ]) {
      expect(layoutSrc, `CommanderLayout.handleLogout must stay in sync on ${marker}`).toContain(marker);
    }
  });
});

describe('4. Supply-chain manifest lock, log redaction & fail-closed hardening', () => {
  const savedEnv = {};

  beforeEach(() => {
    savedEnv.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
    savedEnv.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    savedEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    savedEnv.NODE_ENV = process.env.NODE_ENV;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.restoreAllMocks();
  });

  it('package.json and vendor package.json contain zero floating tags (latest/*) and zero unexpected install lifecycle scripts', () => {
    const FLOATING_RE = /^(?:\*|latest|next|canary|beta|alpha|rc|x|X|>=|>|https?:|git\+|github:)/i;
    const FORBIDDEN_LIFECYCLE = ['preinstall', 'install', 'postinstall', 'preuninstall', 'postuninstall'];

    for (const rel of ['package.json', 'vendor/commander-shared/package.json']) {
      const pkg = JSON.parse(read(rel));
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        for (const [name, version] of Object.entries(pkg[section] || {})) {
          expect(
            FLOATING_RE.test(String(version).trim()),
            `${rel} ${section}.${name}="${version}" must not use a floating tag or remote URL`
          ).toBe(false);
        }
      }
      for (const hook of FORBIDDEN_LIFECYCLE) {
        expect(pkg.scripts?.[hook], `${rel} must not define lifecycle hook scripts.${hook}`).toBeUndefined();
      }
    }
  });

  it('redactSensitiveText and reportApiError strip JWTs, Bearer tokens, PINs, staff HMAC sigs, and service keys', async () => {
    const fakeJwtHeader = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
    const fakeJwtPayload = Buffer.from('{"sub":"user-1"}').toString('base64url');
    const fakeJwtSig = ['Synthetic', 'Signature', 'Fixture12345'].join('');
    const fakeJwt = [fakeJwtHeader, fakeJwtPayload, fakeJwtSig].join('.');
    const fakeBearer = ['synthetic', 'bearer', 'fixture', '999'].join('_');
    const fakeSupabaseKey = ['sb', 'secret', 'syntheticFixtureKey123'].join('_');
    const fakeStripeKey = ['sk', 'live', 'syntheticFixtureKey987'].join('_');
    const fakeGhPat = ['ghp', 'SyntheticFixture0123456789'].join('_');
    const fakeSig = 'a1b2c3d4'.repeat(8);
    const rawMsg = [
      `Authorization: Bearer ${fakeBearer}`,
      `jwt=${fakeJwt}`,
      `key=${fakeSupabaseKey}`,
      `stripe=${fakeStripeKey}`,
      `gh=${fakeGhPat}`,
      `{"pin_code":"8842","pin":4321,"sig":"${fakeSig}"}`,
      `pin_code=7733`,
    ].join(' | ');

    const redacted = redactSensitiveText(rawMsg);
    for (const secret of [
      fakeBearer,
      fakeJwtSig,
      fakeSupabaseKey,
      fakeStripeKey,
      fakeGhPat,
      fakeSig,
      '8842',
      '4321',
      '7733',
    ]) {
      expect(redacted, `redacted string leaked ${secret}`).not.toContain(secret);
    }

    const safeErr = redactErrorForLog(new Error(rawMsg));
    expect(safeErr.message).not.toContain(fakeJwtSig);
    expect(safeErr.message).not.toContain(fakeSupabaseKey);
    expect(safeErr.message).not.toContain(fakeStripeKey);
    expect(safeErr.message).not.toContain(fakeGhPat);
    expect(safeErr.message).not.toContain('8842');

    process.env.NODE_ENV = 'production';
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = {
      headersSent: false,
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };

    const wrapped = withApiErrorHandler(async () => {
      throw new Error(rawMsg);
    });
    await wrapped(
      { method: 'POST', url: '/api/staff/verify-pin?token=url_secret_xyz&pin=9999' },
      res
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Internal Server Error' });
    expect(logSpy).toHaveBeenCalledTimes(1);
    const loggedJson = JSON.stringify(logSpy.mock.calls[0]);
    for (const secret of [
      fakeBearer,
      fakeJwtSig,
      fakeSupabaseKey,
      fakeStripeKey,
      fakeGhPat,
      fakeSig,
      '8842',
      '4321',
      '7733',
      'url_secret_xyz',
      '9999',
    ]) {
      expect(loggedJson, `reportApiError leaked ${secret}`).not.toContain(secret);
    }

    // Direct reportApiError call also redacts
    reportApiError(new Error(`failed for ${fakeJwt}`), { method: 'GET', url: '/api/test?k=my_waitlist_cap' });
    expect(JSON.stringify(logSpy.mock.calls[1])).not.toContain(fakeJwtSig);
    expect(JSON.stringify(logSpy.mock.calls[1])).not.toContain('my_waitlist_cap');
  });

  it('no API route or server lib dumps raw req.headers, req.body, PINs, or service keys directly to console.*', () => {
    const files = [
      ...walkFiles(join(ROOT, 'pages', 'api'), ['.js', '.ts']),
      ...walkFiles(join(ROOT, 'src', 'lib'), ['.js', '.ts']),
    ];
    const offenders = [];
    const unsafeLogRe =
      /console\.(?:log|warn|error|info|debug)\s*\([^)]*(?:\breq\.headers\b|\breq\.body\b|\bpin_code\b|\bpinCode\b|process\.env\.SUPABASE_(?:SERVICE_ROLE_KEY|SECRET_KEY))/;
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      if (unsafeLogRe.test(src)) {
        offenders.push(relative(ROOT, f).split(sep).join('/'));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('fails closed when service-role key is missing (never falls back to anon key)', () => {
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-public-key-must-never-be-used';

    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => requireServiceRoleKey('wave3-test')).toThrow(ServiceRoleKeyMissingError);
  });

  it('sso-exchange fails closed with 500 when service-role key is missing', async () => {
    vi.resetModules();
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-public-key-must-never-be-used';

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { default: ssoExchange } = await import('../../pages/api/auth/sso-exchange.js');
    const headers = {};
    const res = {
      statusCode: 200,
      body: null,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await ssoExchange(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '198.51.100.7' },
        body: {
          token: 'a'.repeat(64),
          uid: '11111111-1111-4111-8111-111111111111',
        },
      },
      res
    );

    expect(res.statusCode).toBe(500);
    expect(res.body?.token).toBeUndefined();
    expect(headers['cache-control']).toBe('private, no-store');
  }, 30_000);

  it('verifyStaffSession fails closed with 503 when DB platform-session RPC is unavailable', async () => {
    vi.resetModules();
    process.env.COMMANDER_STAFF_SESSION_SECRET = 'wave3-fail-closed-secret';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'wave3-test-service-key';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';

    const failingDb = {
      rpc: vi.fn(async () => ({ data: null, error: { message: 'db connection refused' } })),
      from: vi.fn(() => {
        throw new Error('should not query staff table when session check is unavailable');
      }),
    };
    vi.doMock('@supabase/supabase-js', () => ({ createClient: () => failingDb }));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { signStaffSession, verifyStaffSession } = await import('../../src/lib/commander/auth.js');
    const signed = signStaffSession({
      user_id: '11111111-1111-4111-8111-111111111111',
      venue_id: 101,
      role: 'owner',
      sid: '22222222-2222-4222-8222-222222222222',
    });

    const result = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(signed) },
    });

    expect(result.staff).toBeUndefined();
    expect(result.error?.status).toBe(503);
    expect(result.error?.code).toBe('SESSION_CHECK_UNAVAILABLE');
    expect(failingDb.from).not.toHaveBeenCalled();
  }, 30_000);

  it('D3-3: /api/admin/pin-logout refuses cross-site POST (Logout CSRF) with 403 and no Set-Cookie, allowing same-origin POST', async () => {
    vi.resetModules();
    const { default: pinLogout } = await import('../../pages/api/admin/pin-logout.js');

    const invoke = (headers) => {
      const resHeaders = {};
      const res = {
        statusCode: 200,
        body: null,
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
      };
      pinLogout(
        { method: 'POST', headers, socket: { remoteAddress: '198.51.100.42' } },
        res
      );
      return { res, resHeaders };
    };

    // Cross-site Origin + Sec-Fetch-Site: cross-site -> 403, cookie untouched
    const evilOrigin = invoke({
      host: 'commander.smarter.poker',
      origin: 'https://untrusted.example',
      'sec-fetch-site': 'cross-site',
    });
    expect(evilOrigin.res.statusCode).toBe(403);
    expect(evilOrigin.res.body?.code).toBe('CSRF_ORIGIN_REFUSED');
    expect(evilOrigin.resHeaders['set-cookie']).toBeUndefined();

    // Cross-site Sec-Fetch-Site without Origin -> 403, cookie untouched
    const evilFetchSite = invoke({
      host: 'commander.smarter.poker',
      'sec-fetch-site': 'cross-site',
    });
    expect(evilFetchSite.res.statusCode).toBe(403);
    expect(evilFetchSite.resHeaders['set-cookie']).toBeUndefined();

    // Untrusted Referer without Origin -> 403, cookie untouched
    const evilReferer = invoke({
      host: 'commander.smarter.poker',
      referer: 'https://untrusted.example/csrf.html',
    });
    expect(evilReferer.res.statusCode).toBe(403);
    expect(evilReferer.resHeaders['set-cookie']).toBeUndefined();

    // Legitimate same-origin POST from commander.smarter.poker -> 200 + Set-Cookie logout
    const sameOrigin = invoke({
      host: 'commander.smarter.poker',
      origin: 'https://commander.smarter.poker',
      'sec-fetch-site': 'same-origin',
    });
    expect(sameOrigin.res.statusCode).toBe(200);
    expect(sameOrigin.res.body?.ok).toBe(true);
    expect(sameOrigin.resHeaders['set-cookie']).toContain('commander_admin_session=');

    // Legitimate proxied POST from smarter.poker -> 200 + Set-Cookie logout
    const hubOrigin = invoke({
      host: 'commander.smarter.poker',
      origin: 'https://smarter.poker',
      'sec-fetch-site': 'same-site',
    });
    expect(hubOrigin.res.statusCode).toBe(200);
    expect(hubOrigin.resHeaders['set-cookie']).toContain('commander_admin_session=');
  }, 30_000);

  it('D3-4: /api/admin/pin-verify and /api/admin/pin-setup fail closed with clean JSON 503 SERVICE_ROLE_KEY_MISSING when key is unset', async () => {
    vi.resetModules();
    delete process.env.SUPABASE_SECRET_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-must-never-be-used';
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { default: pinVerify } = await import('../../pages/api/admin/pin-verify.js');
    const { default: pinSetup } = await import('../../pages/api/admin/pin-setup.js');

    for (const [label, handler] of [
      ['pin-verify', pinVerify],
      ['pin-setup', pinSetup],
    ]) {
      const resHeaders = {};
      const res = {
        headersSent: false,
        statusCode: 200,
        body: null,
        setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; this.headersSent = true; return this; },
      };
      await handler(
        {
          method: 'POST',
          headers: { authorization: 'Bearer test-jwt-token' },
          socket: { remoteAddress: '198.51.100.43' },
          body: { pin: '1234' },
        },
        res
      );
      expect(res.statusCode, `${label} must return JSON 503`).toBe(503);
      expect(res.body?.code, `${label} must report SERVICE_ROLE_KEY_MISSING`).toBe('SERVICE_ROLE_KEY_MISSING');
      expect(resHeaders['cache-control']).toBe('private, no-store');
      expect(resHeaders['set-cookie']).toBeUndefined();
    }
  }, 30_000);
});
