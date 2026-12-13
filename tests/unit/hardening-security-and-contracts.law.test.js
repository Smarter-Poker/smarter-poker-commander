/**
 * PERMANENT STRUCTURAL ANTI-REGRESSION LAW SUITE (Round 2A — 2026-12-01)
 *
 * Enforces all 10 cross-cutting security, contract, layout, and schema laws
 * documented in docs/HARDENING-ROOT-CAUSE-LEDGER.md so none of the Round 2
 * P0/P1 vulnerability classes can ever regress in CI.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

process.env.SUPABASE_JWT_SECRET = process.env.SUPABASE_JWT_SECRET || 'law-test-signing-secret';

import { apiError } from '../../src/lib/commander/apiShape.js';
import { isPlatformSuperAdmin, resolveAdminScope, isVenueAllowedInScope } from '../../src/lib/commander/adminAuth.js';
import { rateLimit } from '../../src/lib/apiRateLimit.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

function walkFiles(dir, exts = /\.(js|jsx|ts|tsx)$/) {
  const absDir = join(ROOT, dir);
  if (!existsSync(absDir)) return [];
  const out = [];
  for (const name of readdirSync(absDir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const rel = `${dir}/${name}`;
    const abs = join(ROOT, rel);
    if (statSync(abs).isDirectory()) out.push(...walkFiles(rel, exts));
    else if (exts.test(name)) out.push(rel);
  }
  return out;
}

describe('Law 1: Zero debug API routes & zero drifted pinSession.ts duplicate', () => {
  it('zero pages/api/debug* routes exist anywhere under pages/api', () => {
    const apiFiles = walkFiles('pages/api');
    const debugRoutes = apiFiles.filter((f) => /^pages\/api\/(?:.*\/)?debug[^/]*\.(js|jsx|ts|tsx)$/.test(f));
    expect(debugRoutes, 'debug routes must never ship to production').toEqual([]);
  });

  it('unused drifted src/lib/auth/pinSession.ts duplicate does not exist', () => {
    expect(existsSync(join(ROOT, 'src/lib/auth/pinSession.ts'))).toBe(false);
    expect(existsSync(join(ROOT, 'src/lib/auth/pinSession.js'))).toBe(true);
  });
});

describe('Law 2: Zero _app.js double-header overlap with <CommanderLayout>', () => {
  it('no route in COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT renders <CommanderLayout>', () => {
    const appSrc = read('pages/_app.js');
    const setBlock = appSrc.match(/COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    expect(setBlock, 'COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT must exist in pages/_app.js').toBeTruthy();

    const listedRoutes = [...setBlock[1].matchAll(/'(\/commander[^']*)'/g)].map((m) => m[1]);
    expect(listedRoutes.length).toBeGreaterThan(0);

    const overlaps = [];
    for (const route of listedRoutes) {
      const candidates = [
        `pages${route}.js`,
        `pages${route}.jsx`,
        `pages${route}.tsx`,
        `pages${route}/index.js`,
        `pages${route}/index.jsx`,
        `pages${route}/index.tsx`,
      ];
      const pageFile = candidates.find((c) => existsSync(join(ROOT, c)));
      if (!pageFile) continue;
      const pageSrc = read(pageFile);
      if (/<CommanderLayout\b/.test(pageSrc)) {
        overlaps.push(`${route} (${pageFile})`);
      }
    }

    expect(overlaps, 'pages rendering <CommanderLayout> must not also be in COMMANDER_ROUTES_WITHOUT_SHARED_LAYOUT').toEqual([]);
  });
});

describe('Law 3: apiError unwraps structured { error: { code, message } } envelopes', () => {
  it('extracts message from structured error objects and falls back cleanly', () => {
    expect(apiError({ error: { code: 'E', message: 'Real Error' } }, 'Fallback')).toBe('Real Error');
    expect(apiError({ error: 'Plain String Error' }, 'Fallback')).toBe('Plain String Error');
    expect(apiError({ message: 'Top Level Message' }, 'Fallback')).toBe('Top Level Message');
    expect(apiError({}, 'Fallback')).toBe('Fallback');
    expect(apiError(null, 'Fallback')).toBe('Fallback');
    expect(apiError({ ok: false, status: 403 }, { error: { code: 'FORBIDDEN', message: 'Manager Role Required' } }, 'Settings')).toBe(
      'Could Not Load Settings (403): Manager Role Required'
    );
  });
});

describe('Law 4: guardManager accepts role === "admin" & canonical adminAuth exists', () => {
  it('src/lib/commander/auth.js allows admin role in verifyManagerSession and sets private no-store', () => {
    const authSrc = read('src/lib/commander/auth.js');
    const verifyMgrBlock = authSrc.slice(
      authSrc.indexOf('export async function verifyManagerSession'),
      authSrc.indexOf('export async function guardStaff')
    );
    expect(verifyMgrBlock).toMatch(/\[\s*'owner',\s*'manager',\s*'admin'\s*\]\.includes\(result\.staff\.role\)/);
    expect(authSrc).toMatch(/Cache-Control.*private, no-store/);
  });

  it('canonical src/lib/commander/adminAuth.js exports isPlatformSuperAdmin and resolveAdminScope', async () => {
    expect(isPlatformSuperAdmin(null, { role: 'admin' })).toBe(true);
    expect(isPlatformSuperAdmin({ app_metadata: { is_platform_admin: true } }, null)).toBe(true);
    expect(isPlatformSuperAdmin({ id: 'u1', email: 'regular@example.com' }, { role: 'manager' })).toBe(false);

    const mockReq = { headers: {} };
    const headers = {};
    const mockRes = { headersSent: false, setHeader: (k, v) => { headers[k] = v; } };
    const scope = await resolveAdminScope(mockReq, mockRes, null, {
      staff: { id: 'adm-1', user_id: 'u-adm', venue_id: 42, role: 'admin' },
      user: { id: 'u-adm', email: 'admin@smarter.poker' },
    });
    expect(scope.ok).toBe(true);
    expect(scope.isSuperAdmin).toBe(true);
    expect(scope.allowedVenueIds).toBeNull();
    expect(isVenueAllowedInScope(scope, 9999)).toBe(true);
    expect(headers['Cache-Control']).toBe('private, no-store');
  });
});

describe('Law 5: Zero raw template interpolation inside .or() in checkin/self.js & dealer/scan.js', () => {
  it('pages/api/checkin/self.js and pages/api/dealer/scan.js never interpolate request data into .or()', () => {
    for (const file of ['pages/api/checkin/self.js', 'pages/api/dealer/scan.js']) {
      const src = read(file);
      expect(src, `${file} must not interpolate variables inside .or(\`...\`)`).not.toMatch(/\.or\(\s*`[^`]*\$\{/);
    }
  });
});

describe('Law 6: Cryptographic OTP in verify-sms.js & zero unverified JWT sub parsing in apiRateLimit.js', () => {
  it('pages/api/commander/verify-sms.js mints no weak code, uses timingSafeEqual, expiry, and no fail-open bypass', () => {
    const src = stripComments(read('pages/api/commander/verify-sms.js'));
    expect(src).not.toMatch(/\bMath\.random\s*\(/);
    // 2026-12-11: Prelude makes the 6-digit code (code_size: 6); this route
    // mints none of its own, so no local code can be short or predictable.
    expect(src).toMatch(/code_size:\s*6/);
    expect(src).not.toMatch(/crypto\.randomInt\s*\(/);
    expect(src).toMatch(/crypto\.timingSafeEqual\s*\(/);
    expect(src).not.toMatch(/bypassed:\s*true/);
    expect(src).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(src).toMatch(/Cache-Control.*private, no-store/);
    expect(src).not.toMatch(/res\.status\(500\)\.json\(\{[^}]*error\.message/);
  });

  it('src/lib/apiRateLimit.js never parses unverified JWT sub claims and caps in-memory store size', () => {
    const src = read('src/lib/apiRateLimit.js');
    expect(src).not.toMatch(/subjectFromJwt/);
    expect(src).not.toMatch(/decodeSegment/);
    expect(src).not.toMatch(/payload\.sub/);
    expect(src).toMatch(/MAX_STORE_ENTRIES/);

    // Behavioral anti-spray check: forged random Bearer JWTs from one IP hit the IP ceiling
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const url = `/api/law-spray-${Date.now()}`;
    let blocked = false;
    for (let i = 0; i < 30; i += 1) {
      const forgedJwt = `${b64({ alg: 'HS256' })}.${b64({ sub: `forged-${i}` })}.sig${i}`;
      const r = rateLimit(
        { headers: { authorization: `Bearer ${forgedJwt}`, 'x-forwarded-for': '203.0.113.77' }, url },
        { max: 2, windowMs: 60_000 }
      );
      if (!r.ok) {
        blocked = true;
        break;
      }
    }
    expect(blocked, 'forged Bearer JWT spray from a single IP must be rate-limited').toBe(true);
  });
});

describe('Law 7: Zero blocking window.alert / window.confirm / window.prompt in Commander UI', () => {
  it('pages/commander/ and src/components/commander/ contain zero window.alert/confirm/prompt calls', () => {
    const uiFiles = [...walkFiles('pages/commander'), ...walkFiles('src/components/commander')];
    const offenders = [];
    for (const file of uiFiles) {
      const src = read(file);
      const matches = src.match(/\bwindow\.(alert|confirm|prompt)\s*\(/g);
      if (matches) offenders.push(`${file}: ${matches.join(', ')}`);
    }
    expect(offenders, 'never use blocking window.alert/confirm/prompt in Commander UI').toEqual([]);
  });
});

describe('Law 8: Zero broken /assets/ or /images/ references in Commander UI', () => {
  it('every static /assets/ and /images/ string reference under pages/commander/ and src/components/commander/ exists in public/', () => {
    const uiFiles = [...walkFiles('pages/commander'), ...walkFiles('src/components/commander')];
    const missing = [];
    for (const file of uiFiles) {
      const src = read(file);
      for (const m of src.matchAll(/['"](\/(?:assets|images)\/[A-Za-z0-9._/-]+)['"]/g)) {
        const assetPath = m[1];
        if (!existsSync(join(ROOT, 'public', assetPath))) {
          missing.push(`${file} -> ${assetPath}`);
        }
      }
    }
    expect(missing, 'referenced /assets/ or /images/ file is missing from public/').toEqual([]);
  });
});

describe('Law 9: Zero hallucinated DB column regressions in fixed API routes', () => {
  it('no pages/api route selects nonexistent commander_staff.name, commander_player_sessions.duration_minutes, or waitlist_call_timeout_minutes', () => {
    const apiFiles = walkFiles('pages/api');
    const offenders = [];

    for (const file of apiFiles) {
      const src = read(file);

      // commander_staff.name (strip parenthesized joins like poker_venues(id, name))
      for (const m of src.matchAll(/\.from\(\s*['"]commander_staff['"]\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\1/g)) {
        const cleaned = m[2].replace(/\([^)]*\)/g, '');
        if (/\bname\b/.test(cleaned)) {
          offenders.push(`${file}: commander_staff.name`);
        }
      }

      // commander_player_sessions.duration_minutes
      for (const m of src.matchAll(/\.from\(\s*['"]commander_player_sessions['"]\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\1/g)) {
        const cleaned = m[2].replace(/\([^)]*\)/g, '');
        if (/\bduration_minutes\b/.test(cleaned)) {
          offenders.push(`${file}: commander_player_sessions.duration_minutes`);
        }
      }

      // commander_venue_settings.waitlist_call_timeout_minutes
      if (/waitlist_call_timeout_minutes/.test(src)) {
        offenders.push(`${file}: commander_venue_settings.waitlist_call_timeout_minutes`);
      }
    }

    // commander_time_clock.total_hours in fixed time-clock / close-day routes
    for (const file of ['pages/api/time-clock.js', 'pages/api/close-day.js']) {
      const src = read(file);
      for (const m of src.matchAll(/\.from\(\s*['"]commander_time_clock['"]\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\1/g)) {
        const cleaned = m[2].replace(/\([^)]*\)/g, '');
        if (/\btotal_hours\b/.test(cleaned)) {
          offenders.push(`${file}: commander_time_clock.total_hours`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('Law 10: Admin PIN overwrite guard, webhook retry & escrow financial invariants', () => {
  it('pages/api/admin/pin-setup.js requires existing admin PIN cookie or current_pin verification before overwriting an existing PIN', () => {
    const src = read('pages/api/admin/pin-setup.js');
    expect(src).toMatch(/from\(\s*['"]commander_admin_pins['"]\s*\)/);
    expect(src).toMatch(/verifyPinSession/);
    expect(src).toMatch(/current_pin/);
    expect(src).toMatch(/verify_commander_admin_pin/);
    expect(src).toMatch(/PIN_ALREADY_SET/);

    const mw = read('middleware.ts');
    expect(mw).toMatch(/Cache-Control.*private, no-store/);
  });

  it('SSO exchange enforces atomic single-use .eq("used", false) and looks up email before generateLink', () => {
    const src = read('pages/api/auth/sso-exchange.js');
    expect(src).toMatch(/\.eq\(\s*['"]used['"]\s*,\s*false\s*\)/);
    expect(src).toMatch(/applyRateLimit/);
    expect(src).toMatch(/Cache-Control.*private, no-store/);
    const getUserIdx = src.indexOf('getUserById');
    const genLinkIdx = src.indexOf('generateLink');
    expect(getUserIdx).toBeGreaterThan(-1);
    expect(genLinkIdx).toBeGreaterThan(getUserIdx);
  });

  it('Stripe & Prelude webhooks verify signatures before rate-limiting, return 500 on DB errors, and preserve JSONB metadata', () => {
    const stripeSrc = read('pages/api/webhooks/stripe/events.js');
    expect(stripeSrc).not.toMatch(/applyRateLimit\(req,\s*res,\s*LIMITS\.write\)/);
    expect(stripeSrc).toMatch(/constructEvent/);
    // 2026-12-08 (F3.12): de-duplication moved from a per-process Map to the
    // shared database claim; behaviour is exercised in stripeWebhookIdempotency.test.js.
    expect(stripeSrc).toMatch(/claim_stripe_webhook_event/);
    expect(stripeSrc).not.toMatch(/processedEvents = new Map/);
    expect(stripeSrc).toMatch(/status\(500\)/);
    expect(stripeSrc).not.toMatch(/\.in\(\s*['"]status['"]\s*,\s*\[\s*['"]active['"]\s*,\s*['"]trialing['"]\s*,\s*['"]past_due['"]\s*\]\s*\)/);

    const preludeSrc = read('pages/api/webhooks/prelude/notify.js');
    const signature = read('src/lib/commander/preludeWebhook.js');
    expect(preludeSrc).not.toMatch(/applyRateLimit\(req,\s*res,\s*LIMITS\.write\)/);
    expect(preludeSrc).toContain('await readPreludeEvent(req, res)');
    expect(signature).toContain('RSA_PKCS1_PSS_PADDING');
    expect(signature).toContain('RSA_PSS_SALTLEN_AUTO');
    expect(preludeSrc).toContain("select('id,status,metadata')");
    expect(signature).toContain('...previous');
    expect(preludeSrc).toContain('status(500)');
    expect(preludeSrc).toContain("'metadata->>prelude_event_id'");
    expect(read('pages/api/webhooks/twilio/status.js')).toContain('status(410)');

  });

  it('Escrow routes use guardUser, authoritative DB escrow.amount, atomic held release, and real Stripe refunds', () => {
    for (const file of [
      'pages/api/escrow/deposit.js',
      'pages/api/escrow/create-payment-intent.js',
      'pages/api/escrow/[id]/release.js',
      'pages/api/escrow/[id]/refund.js',
    ]) {
      const src = read(file);
      expect(src, file).toMatch(/guardUser/);
      expect(src, file).not.toMatch(/guardWriteStaff/);
      expect(src, file).toMatch(/Cache-Control.*private, no-store/);
    }

    const piSrc = read('pages/api/escrow/create-payment-intent.js');
    expect(piSrc).toMatch(/Number\(escrow\.amount\)/);

    const relSrc = read('pages/api/escrow/[id]/release.js');
    expect(relSrc).toMatch(/\.eq\(\s*['"]status['"]\s*,\s*['"]held['"]\s*\)/);

    const refSrc = read('pages/api/escrow/[id]/refund.js');
    expect(refSrc).toMatch(/stripe\.refunds\.create\(/);
  });

  it('Open redirect, setup endpoint, check-access, and hand analysis hardening stay locked', () => {
    const setupSrc = read('pages/api/setup-stripe-products.js');
    expect(setupSrc).toMatch(/req\.method !== 'POST'/);
    expect(setupSrc).toMatch(/timingSafeEqual/);
    expect(setupSrc).not.toMatch(/req\.query/);

    const broadcastSrc = read('pages/api/home-games/groups/[id]/broadcast.js');
    expect(broadcastSrc).toMatch(/startsWith\('\/\/'\)/);

    const manageSrc = read('pages/api/manage-subscription.js');
    expect(manageSrc).toMatch(/sanitizeReturnUrl/);
    expect(manageSrc).toMatch(/\.eq\(\s*['"]is_active['"]\s*,\s*true\s*\)/);

    const accessSrc = read('pages/api/check-access.js');
    expect(accessSrc).toMatch(/linked_user_id/);

    const analyzeSrc = stripComments(read('pages/api/hands/[handId]/analyze.js'));
    expect(analyzeSrc).toMatch(/guardUser/);
    expect(analyzeSrc).not.toMatch(/guardOwnerStaff/);
    expect(analyzeSrc).not.toMatch(/analysis_\$\{handId\}/);
    expect(analyzeSrc).toMatch(/status\(501\)/);
  });
});
