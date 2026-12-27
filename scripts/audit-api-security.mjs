#!/usr/bin/env node
/**
 * Full API Security, Rate-Limit, Cache-Control & Dead-Route Audit
 *
 * Read-only static audit across every Next.js API route in `pages/api/**`
 * and every Commander UI page in `pages/commander/**`.
 *
 * Reports:
 *   1. Auth coverage: server-side auth guards vs explicit `// Auth: PUBLIC`
 *      annotations vs documented public endpoints vs unguarded mutating routes.
 *   2. Rate-limit coverage: direct `applyRateLimit`, delegated wrappers
 *      (`withRateLimit`, `checkMemoryRateLimit`, `rateLimit`), and documented
 *      exemptions (signature-verified webhooks, health/internal probes).
 *   3. Cache-Control coverage: explicit `Cache-Control` headers vs implicit
 *      `private, no-store` via canonical auth guards (`guardStaff`, `guardManager`,
 *      `guardOwnerStaff`, `guardUser`, `requireAuth`, `requireStaff`,
 *      `requireManager`, `requireFloor`, `resolveAdminScope`), flagging routes
 *      with no Cache-Control on authenticated or mutating paths.
 *   4. Dead / orphaned / stub page detection across `pages/commander/**`.
 *
 * Usage:
 *   node scripts/audit-api-security.mjs
 *   node scripts/audit-api-security.mjs --json
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const ROUTE_EXT_RE = /\.(js|jsx|ts|tsx)$/;

// Guards in src/lib/commander/auth.js, adminAuth.js, deviceCredential.js and tableTabletAuth.js
// that unconditionally call `res.setHeader('Cache-Control', 'private, no-store')`.
const IMPLICIT_CACHE_CONTROL_GUARDS_RE =
  /\b(guardStaff|guardManager|guardOwnerStaff|guardUser|guardStaffOrTvRead|requireAuth|requireStaff|requireManager|requireFloor|resolveAdminScope|resolveTableTabletCaller)\s*\(/;

// All server-side authentication / authorization / cryptographic verification patterns.
const AUTH_GUARD_PATTERNS = [
  { name: 'guardStaff', re: /\bguardStaff\s*\(/ },
  { name: 'guardManager', re: /\bguardManager\s*\(/ },
  { name: 'guardWriteStaff', re: /\bguardWriteStaff\s*\(/ },
  { name: 'guardOwnerStaff', re: /\bguardOwnerStaff\s*\(/ },
  { name: 'guardUser', re: /\bguardUser\s*\(/ },
  { name: 'guardStaffOrTvRead', re: /\bguardStaffOrTvRead\s*\(/ },
  { name: 'resolveTableTabletCaller', re: /\bresolveTableTabletCaller\s*\(/ },
  { name: 'resolveFloorCaller', re: /\bresolveFloorCaller\s*\(/ },
  { name: 'requireAuth', re: /\brequireAuth\s*\(/ },
  { name: 'requireStaff', re: /\brequireStaff\s*\(/ },
  { name: 'requireManager', re: /\brequireManager\s*\(/ },
  { name: 'requireFloor', re: /\brequireFloor\s*\(/ },
  { name: 'verifyStaffSession', re: /\bverifyStaffSession\s*\(/ },
  { name: 'verifyManagerSession', re: /\bverifyManagerSession\s*\(/ },
  { name: 'resolveAdminScope', re: /\bresolveAdminScope\s*\(/ },
  { name: 'verifyPinSession', re: /\bverifyPinSession\s*\(/ },
  { name: 'verifyPin', re: /\bverifyPin\s*\(/ },
  { name: 'verifyStaffPinRpc', re: /\bfn_verify_staff_pin\b/ },
  { name: 'verifyOAuthState', re: /\bverifyOAuthState\s*\(/ },
  { name: 'verifyWaitlistSelfToken', re: /\bverifyWaitlistSelfToken\s*\(/ },
  { name: 'verifyMemberPassToken', re: /\bverifyMemberPassToken\s*\(/ },
  // Shared pass lookup (src/lib/commander/publicMemberPassLookup.js): calls
  // verifyMemberPassToken first and returns early on any invalid token.
  { name: 'lookupPublicMemberPass', re: /\blookupPublicMemberPass\s*\(/ },
  { name: 'verifyReceiptVerificationToken', re: /\bverifyReceiptVerificationToken\s*\(/ },
  { name: 'verifyApplePassRequestAuth', re: /\bverifyApplePassRequestAuth\s*\(/ },
  { name: 'ssoBridgeToken', re: /\bsso_bridge_tokens\b/ },
  { name: 'renewOwnerSession', re: /\brenewOwnerSession\s*\(/ },
  { name: 'getUser', re: /\bgetUser\s*\(/ },
  { name: 'supabaseAuthGetUser', re: /\.auth\.getUser\s*\(/ },
  { name: 'verifySupabaseJwt', re: /\bverifySupabaseJwt\s*\(/ },
  { name: 'getServerUser', re: /\b(getServerUser|requireServerAuth)\s*\(/ },
  { name: 'probeOrCronSecret', re: /\b(CRON_SECRET|verifyProbeTicket|verifyRelayTicket)\b/ },
  { name: 'webhookSignature', re: /\b(constructEvent|timingSafeEqual)\b/ },
];

// Documented rate-limit exemptions (Law 10: Stripe/Twilio webhooks verify
// cryptographic signatures first and must not reject burst retries with
// LIMITS.write; /api/health is polled by watchdogs with a 30s DB cache;
// /api/internal/login-bridge-probe is gated by CRON_SECRET / HMAC ticket;
// the cashier probe and cage reconciliation (2026-12-18) use the same gate
// through src/lib/probe/internalJobAuth.js and are fired once an hour / once a
// night by the hub dispatcher).
const RATE_LIMIT_EXEMPT_ROUTES = new Set([
  'pages/api/webhooks/stripe/events.js',
  'pages/api/webhooks/twilio/status.js',
  'pages/api/health.js',
  'pages/api/internal/login-bridge-probe.js',
  'pages/api/internal/cashier-probe.js',
  'pages/api/internal/cage-reconciliation.js',
]);

// Paths explicitly exempted from middleware PIN gate in middleware.ts
const MIDDLEWARE_PIN_PUBLIC_API_ROUTES = new Set([
  'pages/api/admin/pin-verify.js',
  'pages/api/admin/pin-setup.js',
  'pages/api/admin/pin-logout.js',
]);

function walkFiles(dir, extRe = ROUTE_EXT_RE, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '.next') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, extRe, out);
    } else if (extRe.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function toPosix(p) {
  return p.split('\\').join('/');
}

function fileToRoutePath(relPath) {
  let r = '/' + relPath.replace(/^pages\//, '').replace(ROUTE_EXT_RE, '');
  r = r.replace(/\/index$/, '') || '/';
  return r;
}

function detectMethods(src) {
  const methods = [];
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    const methodMentionRe = new RegExp(
      `req\\.method\\s*===\\s*['"]${method}['"]` +
        `|case\\s+['"]${method}['"]` +
        `|\\['${method}'\\]` +
        `|\\bhandle${method[0]}${method.slice(1).toLowerCase()}\\b` +
        `|req\\.method\\s*!==\\s*['"]${method}['"]`
    );
    if (methodMentionRe.test(src)) {
      methods.push(method);
    }
  }
  return methods;
}

function detectMutating(src, methods) {
  if (methods.some((m) => m !== 'GET')) return true;
  if (/\b(?:POST|PUT|PATCH|DELETE)\b/.test(src)) {
    // Distinguish actual write method handling from read-only `Only GET Allowed`
    const hasWriteCondition =
      /req\.method\s*===\s*['"](?:POST|PUT|PATCH|DELETE)['"]/.test(src) ||
      /case\s+['"](?:POST|PUT|PATCH|DELETE)['"]/.test(src) ||
      /req\.method\s*!==\s*['"](?:POST|PUT|PATCH|DELETE)['"]/.test(src) ||
      /\['POST',\s*'PUT',\s*'PATCH',\s*'DELETE'\]/.test(src);
    return hasWriteCondition;
  }
  return false;
}

function detectHandlesGet(src, methods) {
  if (methods.includes('GET')) return true;
  return /req\.method\s*===\s*['"]GET['"]|case\s+['"]GET['"]|req\.method\s*!==\s*['"]GET['"]|\bhandleGet\b/.test(src);
}

/**
 * Audit every page under `pages/commander/**` for inbound references and
 * unreferenced stub / placeholder / redirect-only pages.
 */
export function auditCommanderPages(rootDir = ROOT) {
  const commanderPagesDir = join(rootDir, 'pages', 'commander');
  const pageFiles = walkFiles(commanderPagesDir).sort();

  const searchDirs = [
    join(rootDir, 'pages'),
    join(rootDir, 'src'),
    join(rootDir, 'vendor', 'commander-shared', 'src'),
  ];
  const extraFiles = [
    join(rootDir, 'next.config.js'),
    join(rootDir, 'middleware.ts'),
  ].filter((f) => existsSync(f));

  const corpusFiles = [
    ...searchDirs.flatMap((d) => walkFiles(d)),
    ...extraFiles,
  ];

  const corpus = corpusFiles.map((abs) => ({
    rel: toPosix(relative(rootDir, abs)),
    src: readFileSync(abs, 'utf8'),
  }));

  const pageHeadersPath = join(rootDir, 'src', 'components', 'commander', 'shared', 'pageHeaders.js');
  const pageHeadersSrc = existsSync(pageHeadersPath) ? readFileSync(pageHeadersPath, 'utf8') : '';

  const pages = [];
  const unreferencedPages = [];
  const stubPages = [];
  const unreferencedStubPages = [];

  for (const abs of pageFiles) {
    const rel = toPosix(relative(rootDir, abs));
    const route = fileToRoutePath(rel);
    const src = readFileSync(abs, 'utf8');
    const lineCount = src.split('\n').length;

    const inPageHeaders =
      pageHeadersSrc.includes(`'${route}'`) || pageHeadersSrc.includes(`"${route}"`);

    // Fast substring pre-filter + bounded dynamic segment regex to avoid backtracking
    const isDynamic = route.includes('[');
    const staticParts = route.split(/\[[^\]]+\]/).filter(Boolean);
    const routeRe = isDynamic
      ? new RegExp(
          route
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            .replace(/\\\[[^\\\]]+\\\]/g, '(?:\\[[^\\]]{1,40}\\]|\\$\\{[^}]{1,80}\\}|[^/\'"`?\\s]{1,80})')
        )
      : null;

    // Match relative sibling navigation such as `navigateTo('color-up')` or `navigateTo('/color-up')`
    const lastSeg = route.split('/').filter(Boolean).pop() || '';
    const parentDir = toPosix(dirname(rel));
    const siblingNavRe = lastSeg
      ? new RegExp(`navigateTo\\(\\s*['"\`]/??${lastSeg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]\\s*\\)`)
      : null;

    const referencedBy = [];
    for (const item of corpus) {
      if (item.rel === rel) continue;
      if (item.rel === 'src/components/commander/shared/pageHeaders.js') continue;

      if (item.src.includes(route)) {
        referencedBy.push(item.rel);
        continue;
      }
      if (
        routeRe &&
        staticParts.every((part) => item.src.includes(part)) &&
        routeRe.test(item.src)
      ) {
        referencedBy.push(item.rel);
        continue;
      }
      if (siblingNavRe && toPosix(dirname(item.rel)) === parentDir && siblingNavRe.test(item.src)) {
        referencedBy.push(item.rel);
      }
    }

    const isReferenced = referencedBy.length > 0 || inPageHeaders;
    const isStub =
      lineCount < 50 ||
      /\b(?:Coming Soon|Status:\s*scaffolded|migration in progress)\b/i.test(src) ||
      (lineCount < 60 && /\brouter\.(?:replace|push)\s*\(/.test(src));

    const entry = {
      route,
      file: rel,
      lineCount,
      inPageHeaders,
      referenceCount: referencedBy.length,
      isReferenced,
      isStub,
    };
    pages.push(entry);

    if (!isReferenced) unreferencedPages.push(entry);
    if (isStub) stubPages.push(entry);
    if (!isReferenced && isStub) unreferencedStubPages.push(entry);
  }

  return {
    totalPages: pages.length,
    referencedPages: pages.filter((p) => p.isReferenced).length,
    unreferencedPages,
    stubPages,
    unreferencedStubPages,
    pages,
  };
}

/**
 * Audit all API routes under `pages/api/**` and Commander pages under `pages/commander/**`.
 *
 * @param {string} [rootDir] - Repository root directory (defaults to Commander repo root)
 */
export function auditAllApiRoutes(rootDir = ROOT) {
  const apiDir = join(rootDir, 'pages', 'api');
  const apiFiles = walkFiles(apiDir).sort();

  const routes = [];

  for (const abs of apiFiles) {
    const rel = toPosix(relative(rootDir, abs));
    const endpoint = fileToRoutePath(rel);
    const src = readFileSync(abs, 'utf8');

    const methods = detectMethods(src);
    const isMutating = detectMutating(src, methods);
    const handlesGet = detectHandlesGet(src, methods);

    // 1. Auth classification
    const matchedGuards = AUTH_GUARD_PATTERNS.filter((g) => g.re.test(src)).map((g) => g.name);
    const isMiddlewareAdminGated =
      rel.startsWith('pages/api/admin/') && !MIDDLEWARE_PIN_PUBLIC_API_ROUTES.has(rel);
    if (isMiddlewareAdminGated && !matchedGuards.includes('middlewareAdminPin')) {
      matchedGuards.push('middlewareAdminPin');
    }

    // Every unauthenticated route (GET or mutating) MUST carry an explicit
    // standalone `// Auth: PUBLIC` marker line. Prose comments and read-only GET
    // handlers never bypass the unguarded check.
    const hasExplicitPublicMarker = /^\s*\/\/\s*Auth:\s*PUBLIC\b/im.test(src);

    let authCategory = 'unguarded';
    if (matchedGuards.length > 0) {
      authCategory = 'guarded';
    } else if (hasExplicitPublicMarker) {
      authCategory = 'public_explicit';
    }

    // 2. Rate limiting
    const hasApplyRateLimit = /\bapplyRateLimit\s*\(/.test(src);
    const hasWrapperRateLimit = /\b(withRateLimit|checkMemoryRateLimit|rateLimit)\s*\(/.test(src);
    const isRateLimitExempt = RATE_LIMIT_EXEMPT_ROUTES.has(rel);
    const isRateLimited = hasApplyRateLimit || hasWrapperRateLimit;

    // 3. Cache-Control
    const hasExplicitCacheControl = /Cache-Control/i.test(src);
    const hasImplicitGuardCacheControl = IMPLICIT_CACHE_CONTROL_GUARDS_RE.test(src);
    const hasGuardWriteStaff = /\bguardWriteStaff\s*\(/.test(src);
    // `guardWriteStaff` sets Cache-Control via `guardStaff` on non-GET writes only.
    const hasImplicitWriteOnlyCacheControl = hasGuardWriteStaff && !handlesGet;
    const hasCacheControl =
      hasExplicitCacheControl ||
      hasImplicitGuardCacheControl ||
      hasImplicitWriteOnlyCacheControl;

    routes.push({
      file: rel,
      endpoint,
      methods,
      isMutating,
      handlesGet,
      auth: {
        category: authCategory,
        guards: matchedGuards,
        hasExplicitPublicMarker,
      },
      rateLimit: {
        covered: isRateLimited,
        applyRateLimit: hasApplyRateLimit,
        wrapperRateLimit: hasWrapperRateLimit,
        exempt: isRateLimitExempt,
      },
      cacheControl: {
        covered: hasCacheControl,
        explicit: hasExplicitCacheControl,
        implicitViaGuard: hasImplicitGuardCacheControl,
        implicitWriteOnly: hasImplicitWriteOnlyCacheControl,
      },
    });
  }

  const totalApis = routes.length;
  const guarded = routes.filter((r) => r.auth.category === 'guarded');
  const publicExplicit = routes.filter((r) => r.auth.category === 'public_explicit');
  const publicDocumented = routes.filter((r) => r.auth.category === 'public_documented');
  const unguarded = routes.filter((r) => r.auth.category === 'unguarded');

  const rateLimited = routes.filter((r) => r.rateLimit.covered);
  const rateLimitDirect = routes.filter((r) => r.rateLimit.applyRateLimit);
  const rateLimitExempt = routes.filter((r) => !r.rateLimit.covered && r.rateLimit.exempt);
  const rateLimitMissing = routes.filter((r) => !r.rateLimit.covered && !r.rateLimit.exempt);

  const cacheControlled = routes.filter((r) => r.cacheControl.covered);
  const cacheControlExplicit = routes.filter((r) => r.cacheControl.explicit);
  const cacheControlMissing = routes.filter((r) => !r.cacheControl.covered);
  const cacheControlMissingAuthOrMutating = cacheControlMissing.filter(
    (r) => r.auth.category === 'guarded' || r.isMutating
  );

  const pct = (n, d) => (d === 0 ? 100 : Number(((n / d) * 100).toFixed(2)));
  const pages = auditCommanderPages(rootDir);

  return {
    summary: {
      totalApis,
      guardedCount: guarded.length,
      publicCount: publicExplicit.length + publicDocumented.length,
      publicExplicitCount: publicExplicit.length,
      publicDocumentedCount: publicDocumented.length,
      unguardedCount: unguarded.length,
      rateLimitedCount: rateLimited.length,
      rateLimitedDirectApplyCount: rateLimitDirect.length,
      rateLimitExemptCount: rateLimitExempt.length,
      rateLimitMissingCount: rateLimitMissing.length,
      rateLimitedPct: pct(rateLimited.length, totalApis),
      rateLimitedNonExemptPct: pct(rateLimited.length, totalApis - rateLimitExempt.length),
      cacheControlledCount: cacheControlled.length,
      cacheControlExplicitCount: cacheControlExplicit.length,
      cacheControlMissingCount: cacheControlMissing.length,
      cacheControlMissingAuthOrMutatingCount: cacheControlMissingAuthOrMutating.length,
      cacheControlledPct: pct(cacheControlled.length, totalApis),
      totalCommanderPages: pages.totalPages,
      referencedCommanderPages: pages.referencedPages,
      unreferencedCommanderPagesCount: pages.unreferencedPages.length,
      stubCommanderPagesCount: pages.stubPages.length,
      unreferencedStubPagesCount: pages.unreferencedStubPages.length,
    },
    findings: {
      unguardedRoutes: unguarded.map((r) => r.file),
      publicRoutes: [...publicExplicit, ...publicDocumented].map((r) => ({
        file: r.file,
        explicitMarker: r.auth.hasExplicitPublicMarker,
        isMutating: r.isMutating,
      })),
      rateLimitExemptRoutes: rateLimitExempt.map((r) => r.file),
      rateLimitMissingRoutes: rateLimitMissing.map((r) => r.file),
      cacheControlMissingRoutes: cacheControlMissing.map((r) => ({
        file: r.file,
        authCategory: r.auth.category,
        isMutating: r.isMutating,
      })),
      cacheControlMissingAuthOrMutatingRoutes: cacheControlMissingAuthOrMutating.map((r) => r.file),
      unreferencedPages: pages.unreferencedPages.map((p) => p.file),
      stubPages: pages.stubPages.map((p) => p.file),
      unreferencedStubPages: pages.unreferencedStubPages.map((p) => p.file),
    },
    routes,
    pages,
  };
}

function printHumanReport(report) {
  const s = report.summary;
  const f = report.findings;

  console.log('=== Club Commander API Security, Rate-Limit, Cache-Control & Dead-Route Audit ===');
  console.log(`Total API Routes:                  ${s.totalApis}`);
  console.log(
    `Auth Coverage:                     ${s.guardedCount} guarded | ${s.publicCount} public (${s.publicExplicitCount} explicit // Auth: PUBLIC, ${s.publicDocumentedCount} documented) | ${s.unguardedCount} unguarded`
  );
  console.log(
    `Rate-Limit Coverage:               ${s.rateLimitedCount}/${s.totalApis} (${s.rateLimitedPct}%) [${s.rateLimitedDirectApplyCount} direct applyRateLimit, ${s.rateLimitedCount - s.rateLimitedDirectApplyCount} wrapper; ${s.rateLimitExemptCount} exempt, ${s.rateLimitMissingCount} missing; ${s.rateLimitedNonExemptPct}% of non-exempt]`
  );
  console.log(
    `Cache-Control Coverage:            ${s.cacheControlledCount}/${s.totalApis} (${s.cacheControlledPct}%) [${s.cacheControlExplicitCount} explicit, ${s.cacheControlledCount - s.cacheControlExplicitCount} implicit via guard; ${s.cacheControlMissingCount} missing total, ${s.cacheControlMissingAuthOrMutatingCount} missing on auth/mutating]`
  );
  console.log(
    `Commander UI Pages:                ${s.totalCommanderPages} total | ${s.referencedCommanderPages} referenced | ${s.unreferencedCommanderPagesCount} unreferenced | ${s.stubCommanderPagesCount} stubs | ${s.unreferencedStubPagesCount} unreferenced stubs`
  );

  if (f.unguardedRoutes.length > 0) {
    console.log('\nUnguarded Routes:');
    for (const r of f.unguardedRoutes) console.log(`  - ${r}`);
  }
  if (f.rateLimitMissingRoutes.length > 0) {
    console.log('\nMissing Rate Limit (non-exempt):');
    for (const r of f.rateLimitMissingRoutes) console.log(`  - ${r}`);
  }
  if (f.cacheControlMissingAuthOrMutatingRoutes.length > 0) {
    console.log('\nMissing Cache-Control (authenticated or mutating):');
    for (const r of f.cacheControlMissingAuthOrMutatingRoutes) console.log(`  - ${r}`);
  }
  if (f.cacheControlMissingRoutes.length > f.cacheControlMissingAuthOrMutatingRoutes.length) {
    const pubMissing = f.cacheControlMissingRoutes.filter(
      (r) => !f.cacheControlMissingAuthOrMutatingRoutes.includes(r.file)
    );
    console.log('\nMissing Cache-Control (public read-only):');
    for (const r of pubMissing) console.log(`  - ${r.file}`);
  }
  if (f.unreferencedPages.length > 0) {
    console.log('\nUnreferenced Commander Pages:');
    for (const p of f.unreferencedPages) console.log(`  - ${p}`);
  }
  if (f.unreferencedStubPages.length > 0) {
    console.log('\nUnreferenced Stub Commander Pages:');
    for (const p of f.unreferencedStubPages) console.log(`  - ${p}`);
  }
}

export default { auditAllApiRoutes, auditCommanderPages };

const isDirectRun =
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isDirectRun) {
  const report = auditAllApiRoutes(ROOT);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report.summary, null, 2));
    console.log(JSON.stringify(report.findings, null, 2));
  } else {
    printHumanReport(report);
  }
}
