// This app's own named Supabase secret key (SUPABASE_SECRET_KEY), when set,
// replaces the shared legacy service key for the build; the running server
// does the same in instrumentation.js (src/lib/supabaseSecretKey.cjs).
require('./src/lib/supabaseSecretKey.cjs').installSupabaseSecretKey(process.env);
const COMMANDER_ASSET_PREFIX =
  process.env.VERCEL_ENV === 'production' ? 'https://commander.smarter.poker' : '';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // `swcMinify: true` was removed here on 2026-12-08 with the Next 16 upgrade:
  // SWC has been the only minifier since Next 15 and the key no longer exists
  // (Next 16 rejects it as an unrecognized option). Minification is unchanged.
  // ⚠️  CRITICAL — DO NOT REMOVE. @smarter-poker/commander-shared ships raw
  // JSX source (no pre-compilation). Without this line the build crashes:
  //   "Module parse failed: Unexpected token" on any .jsx in node_modules.
  // See failed deploys 4xJcGVy2N / DWyP5RYRT (April 2026).
  transpilePackages: ['@smarter-poker/commander-shared'],

  // ─── Assets must load from THIS origin, even when the page is proxied ───────
  // The World Hub rewrites smarter.poker/commander/* to this app. Without an
  // absolute assetPrefix the proxied HTML references /_next/static/... and the
  // browser fetches them from smarter.poker - the HUB's Next build - which
  // 404s every chunk ("Refused to execute script ... MIME type text/plain").
  // Every Commander page opened through the hub origin therefore rendered an
  // infinite spinner, and the same-origin SSO path the login design relies on
  // never executed. commander.smarter.poker answers _next/static and
  // _next/data with explicit allowed Smarter.Poker origins (never wildcard *),
  // so pinning the prefix in production makes the proxied pages run safely.
  // Previews keep relative assets so their chunk hashes stay self-consistent
  // with their own build.
  // (2026-09-03)
  //
  // 2026-11-28: Next's `assetPrefix` only rewrites `/_next/*`, not raw
  // `/images/*` paths in JSX. Commander-only WebP header assets (such as
  // `/images/global-header/global-header-*.webp` and `*-scene-640.webp`) 404'd
  // when a page was proxied via `https://smarter.poker/commander/*`, breaking
  // the header image on all browsers and causing WebKit to inflate `<header>`
  // into a 1:1 square that intercepted clicks on `/commander/login?bridge=1`.
  // Expose the same production origin prefix to client components via `env`.
  assetPrefix: COMMANDER_ASSET_PREFIX || undefined,
  env: {
    NEXT_PUBLIC_COMMANDER_ASSET_PREFIX: COMMANDER_ASSET_PREFIX,
    NEXT_PUBLIC_COMMANDER_VERSION: (process.env.VERCEL_GIT_COMMIT_SHA || 'local').substring(0, 8),
  },

  // ─── Serverless Bundle Slimming ────────────────────────────────────────────────────
  // 'standalone' output makes Next trace actual require()s and copies ONLY
  // what each API route / page needs into .next/standalone. Cuts the
  // serverless function zipped bundle ~40% and reduces the build tracing
  // phase CPU significantly. Safe for Pages Router.
  // Matches World Hub Phase 1.1 optimisation already shipping in production.
  output: 'standalone',

  // ─── Build Safety ─────────────────────────────────────────────────────────────────
  // Zero-error TypeScript build gate enforced at build time (P2-05).
  typescript: {
    ignoreBuildErrors: false,
  },

  // Cookie domain — shared with World Hub for cross-subdomain auth.
  // Supabase SSR sets cookies with domain=.smarter.poker in prod.
  poweredByHeader: false,

  // ─── AGENTS.md belongs to the owner policy, not to the framework ───────────
  // From Next 16, `next dev` writes two managed blocks into the root AGENTS.md
  // (agent rules and upgrade reminders) and re-adds them on every run. Here
  // AGENTS.md is the owner-policy entrypoint every agent reads first; a dev
  // server must not edit it or leave it modified in a working tree. Both
  // writers are switched off. The bundled docs the block pointed at are still
  // in node_modules/next/dist/docs/. The version floor that replaces the
  // upgrade reminder is tests/integrity/next-security-floor.test.mjs.
  // (2026-12-08)
  agentRules: false,

  // ─── Server External Packages ────────────────────────────────────────────────
  // Keep heavy runtime-only packages out of the webpack bundle.
  // These must be require()d at runtime but must NOT be compiled into
  // the serverless function chunk — doing so inflates the webpack
  // analysis phase and cold-start latency.
  // NOTE: In Next.js 14 this lived under
  // `experimental.serverComponentsExternalPackages`; it was promoted to the
  // top-level key `serverExternalPackages` in Next.js 15+. Moved 2026-12-08
  // with the Next 16 upgrade (the experimental name is no longer read).
  serverExternalPackages: [
    'twilio',
    'stripe',
    'openai',
  ],

  // ─── Output File Tracing Exclusions ──────────────────────────────────────────
  // Explicitly exclude large dev-only packages from the file-system
  // tracer so they are never included in the deployed serverless bundle.
  // Match Phase 1.1 of World Hub.
  // Top-level since Next.js 15 (was `experimental.outputFileTracingExcludes`
  // in Next.js 14). Moved 2026-12-08 with the Next 16 upgrade.
  outputFileTracingExcludes: {
    '*': [
      'node_modules/puppeteer/**',
      'node_modules/canvas/**',
      'node_modules/three/examples/**',
    ],
  },

  experimental: {
    // ─── Parallel webpack workers ──────────────────────────────────────────────────
    // Two parallel workers each compile half the pages, cutting wall-clock
    // build time ~50% and reducing Vercel Build Minutes billed.
    // Matches World Hub cpus:2 already in production.
    // Revert to cpus: 1 if Commander deploys OOM.
    // Still `experimental.cpus` in Next.js 16. The production build stays on
    // webpack (`next build --webpack` in package.json and vercel.json; Next 16
    // defaults to Turbopack), so this keeps applying.
    cpus: 2,

    // See `agentRules` above: the second AGENTS.md writer. (2026-12-08)
    agentUpgrade: false,
  },

  // ─── One file per piece of code ───────────────────────────────────────────────
  // webpack merges identical chunks BEFORE splitChunks runs, and splitChunks then
  // leaves several chunks holding the same modules: six copies of the QR helper,
  // three of one icon, 19 spare files in all (2026-12-24). Every copy is one more
  // entry in the chunk list each page downloads first, so new lazy windows slowly
  // pushed unrelated pages over their first-load limit. A second merge after the
  // split leaves one. scripts/check-first-load-budget.mjs fails if copies return.
  webpack(config, { dev, isServer, webpack }) {
    // Importing a name a file does not export is `undefined` at run time and was
    // only a warning: the Add Member tournament list would have crashed on three of
    // them (2026-12-24). It now fails the build.
    config.module.rules.push({ test: /\.jsx?$/, exclude: /node_modules/, parser: { exportsPresence: 'error' } });
    if (!dev && !isServer) {
      const AFTER_SPLIT_CHUNKS = 20; // splitChunks runs at stage 10
      config.plugins.push(new webpack.optimize.MergeDuplicateChunksPlugin({ stage: AFTER_SPLIT_CHUNKS }));
    }
    return config;
  },

  // ───────────────────────────────────────────────────────────────────────────────
  // API PATH COMPATIBILITY REWRITE
  // All Commander pages call /api/commander/* (World Hub path convention).
  // In this standalone repo, API files live at /api/* (no commander prefix).
  // This rewrite transparently maps the old paths to the real handlers so
  // all 70+ pages work without modifying a single fetch call.
  // ───────────────────────────────────────────────────────────────────────────────
  async rewrites() {
    return [
      {
        source: '/api/commander/:path*',
        destination: '/api/:path*',
      },
      // ── 2026-07-25 audit: cross-app API forwarding ────────────────────────
      // Several Commander pages (and commander-shared components) call World
      // Hub APIs with bare paths (/api/promo/*, /api/social/*, ...). Those
      // routes only exist on smarter.poker, so on the commander origin they
      // 404'd (register promo codes, promotions Promo Codes tab, club-page
      // detection, social posting, /hub profile data). Forward them
      // server-side to the main origin — no CORS involved, headers pass
      // through.
      { source: '/api/promo/:path*', destination: 'https://smarter.poker/api/promo/:path*' },
      { source: '/api/social/:path*', destination: 'https://smarter.poker/api/social/:path*' },
      { source: '/api/friends', destination: 'https://smarter.poker/api/friends' },
      { source: '/api/friends/:path*', destination: 'https://smarter.poker/api/friends/:path*' },
      { source: '/api/hub/:path*', destination: 'https://smarter.poker/api/hub/:path*' },
      { source: '/api/public/:path*', destination: 'https://smarter.poker/api/public/:path*' },
      { source: '/api/vip/:path*', destination: 'https://smarter.poker/api/vip/:path*' },
      { source: '/api/training/:path*', destination: 'https://smarter.poker/api/training/:path*' },
      { source: '/api/club-arena/:path*', destination: 'https://smarter.poker/api/club-arena/:path*' },
    ];
  },
  async redirects() {
    return [
      // 2026-09-04: the root of the commander origin was a scaffold stub
      // ("Status: scaffolded, migration in progress"). Nothing links to it -
      // smarter.poker/commander rewrites to /commander since hub #1344 - but
      // a typed URL or an old bookmark landed on it. Send it to the real
      // landing page. A redirect, on this origin only, from a path the hub
      // never rewrites to, so it cannot loop with the hub.
      {
        source: '/',
        destination: '/commander',
        permanent: false,
      },
      { source: '/commander/cashier-practice', destination: '/commander/cashier/practice', permanent: false },
      // 2026-07-25 audit: /hub/* pages only exist on smarter.poker — staff
      // clicking "Back To Hub" (or any club-page link) on the commander
      // origin previously hit a 404. Send them to the real origin.
      {
        source: '/hub',
        destination: 'https://smarter.poker/hub',
        permanent: false,
      },
      {
        source: '/hub/:path*',
        destination: 'https://smarter.poker/hub/:path*',
        permanent: false,
      },
      // ── Retired staff screens (retired 2026-08-20, pages deleted 2026-11-28) ─
      // Each was consolidated into a newer screen and kept alive as a client
      // redirect page so floor-tablet bookmarks never 404 mid-event. The page
      // files are gone; the bookmarks are honoured here instead, as a server
      // redirect that never renders a page. Temporary (307) on purpose, so the
      // targets stay free to move. The query string passes through. The
      // retirement notes (what replaced what, what was ported first) live in
      // docs/changelog/2026-11-28-retired-routes-config-redirects.md and the
      // git history of the deleted files. tests/unit/retiredRoutes.law.test.js
      // pins these four and that the old page files stay deleted.
      {
        source: '/commander/tournament-clocks',
        destination: '/commander/displays',
        permanent: false,
      },
      {
        source: '/commander/tournament-registration',
        destination: '/commander/tournament-controls',
        permanent: false,
      },
      {
        source: '/commander/tournaments/:id/break-manager',
        destination: '/commander/td/:id/tables',
        permanent: false,
      },
      {
        source: '/commander/tournaments/:id',
        destination: '/commander/td/:id',
        permanent: false,
      },
    ];
  },
  async headers() {
    const version = (process.env.VERCEL_GIT_COMMIT_SHA || 'local').substring(0, 8);
    // script-src carries NO 'unsafe-inline' and NO 'unsafe-eval' in production
    // (2026-12-10, OWASP ZAP medium "CSP: script-src unsafe-inline/unsafe-eval").
    // Measured against the source, not assumed:
    //   - the production build is webpack (`next build --webpack`), whose Pages
    //     Router document emits only <script src> tags and the JSON
    //     __NEXT_DATA__ block (type application/json, never executed). The one
    //     inline executable script Next emits in Pages Router is Turbopack's
    //     chunk bootstrap, and that is only a `next dev` / Turbopack build;
    //   - Next's own guide (node_modules/next/dist/docs/app/guides/
    //     content-security-policy.md): "unsafe-eval is not required for
    //     production. Neither React nor Next.js use eval in production";
    //   - no Commander source calls eval or new Function, and no page renders
    //     an inline <script> other than JSON-LD (not executed). The one inline
    //     event handler (the staff QR badge print window) now attaches its
    //     handler from the opener instead.
    // 'wasm-unsafe-eval' stays: ZXing PDF417 and Tesseract compile WebAssembly.
    // `next dev` keeps both keywords, because React Refresh and the Turbopack
    // dev bootstrap need them; that branch never reaches a deployment.
    // Pinned by tests/unit/scriptSrcHasNoInlineOrEval.law.test.js.
    const isDevServer = process.env.NODE_ENV !== 'production';
    const scriptSrc = [
      "script-src 'self'",
      ...(isDevServer ? ["'unsafe-inline'", "'unsafe-eval'"] : []),
      "'wasm-unsafe-eval' https://commander.smarter.poker https://smarter.poker https://js.stripe.com",
    ].join(' ');
    const sharedCspDirectives = [
      "default-src 'self' https://commander.smarter.poker https://smarter.poker",
      scriptSrc,
      // Inline event-handler attributes (onerror=, onload=) are the usual
      // payload of injected markup. Nothing in Commander uses one.
      "script-src-attr 'none'",
      "object-src 'none'",
      "worker-src 'self' blob: https://commander.smarter.poker",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://commander.smarter.poker https://smarter.poker",
      "font-src 'self' data: https://fonts.gstatic.com https://commander.smarter.poker",
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https://commander.smarter.poker https://smarter.poker",
      "connect-src 'self' blob: data: https://*.supabase.co wss://*.supabase.co https://commander.smarter.poker https://smarter.poker https://api.stripe.com http://127.0.0.1:18100",
      "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://commander.smarter.poker https://smarter.poker",
      "base-uri 'self'",
      "form-action 'self' https://commander.smarter.poker https://smarter.poker",
    ];
    const strictCspPolicy = [
      ...sharedCspDirectives,
      "frame-ancestors 'self' https://smarter.poker https://*.smarter.poker",
    ].join('; ');
    const unframedCspPolicy = [
      ...sharedCspDirectives,
      "frame-ancestors 'none'",
    ].join('; ');
    // Public embed board (/commander/displays/embed) is intentionally framed on
    // external poker room websites (copyable <iframe> snippet on /commander/qr-code).
    const embedCspPolicy = [
      ...sharedCspDirectives,
      "frame-ancestors 'self' https: http:",
    ].join('; ');
    // League standings embed board (/commander/displays/league-embed/*) allows
    // controlled HTTPS framing only.
    const leagueEmbedCspPolicy = [
      ...sharedCspDirectives,
      "frame-ancestors 'self' https:",
    ].join('; ');
    // Geolocation MUST be `(self)` so Wave T Haversine GPS waitlist check-in on
    // /commander/waitlist/status/[id] can call navigator.geolocation.getCurrentPosition.
    // Camera, serial and usb stay `(self)` for QR/ID scanners and ESC/POS thermal
    // receipt printers (LAW U.1). Microphone and payment are unused in client
    // source (all getUserMedia calls are video-only; Stripe runs server-side
    // Checkout/Portal redirects), so both are explicitly disabled.
    const permissionsPolicy = 'camera=(self), microphone=(), usb=(self), serial=(self), geolocation=(self), payment=()';

    // Explicit Smarter.Poker origins allowed to read cross-origin responses
    // (e.g. World Hub proxying smarter.poker/commander/* and loading
    // commander.smarter.poker/_next/static/*, /_next/data/*, and artwork).
    // Overrides Vercel's static CDN default `Access-Control-Allow-Origin: *`
    // and bare `Strict-Transport-Security: max-age=63072000`.
    const globalSecurityHeaders = [
      { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
      { key: 'Cross-Origin-Resource-Policy', value: 'same-site' },
      { key: 'Access-Control-Allow-Origin', value: 'https://commander.smarter.poker' },
      { key: 'Vary', value: 'Origin' },
    ];
    const allowedCrossOriginRules = [
      {
        origin: 'https://smarter.poker',
        pattern: '^https://smarter\\.poker$',
      },
      {
        origin: 'https://www.smarter.poker',
        pattern: '^https://www\\.smarter\\.poker$',
      },
    ].map(({ origin, pattern }) => ({
      source: '/(.*)',
      has: [{ type: 'header', key: 'origin', value: pattern }],
      headers: [
        { key: 'Access-Control-Allow-Origin', value: origin },
        { key: 'Vary', value: 'Origin' },
      ],
    }));

    const strictPageHeaders = [
      { key: 'Content-Security-Policy', value: strictCspPolicy },
      { key: 'Permissions-Policy', value: permissionsPolicy },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ];
    const authPageHeaders = [
      { key: 'Content-Security-Policy', value: unframedCspPolicy },
      { key: 'Permissions-Policy', value: permissionsPolicy },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Cache-Control', value: 'private, no-store' },
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    ];
    const unframedStandaloneHeaders = [
      { key: 'Content-Security-Policy', value: unframedCspPolicy },
      { key: 'Permissions-Policy', value: permissionsPolicy },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
    ];
    const embedPageHeaders = [
      { key: 'Content-Security-Policy', value: embedCspPolicy },
      { key: 'Permissions-Policy', value: permissionsPolicy },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ];
    const leagueEmbedPageHeaders = [
      { key: 'Content-Security-Policy', value: leagueEmbedCspPolicy },
      { key: 'Permissions-Policy', value: permissionsPolicy },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ];

    return [
      {
        source: '/(.*)',
        headers: globalSecurityHeaders,
      },
      {
        source: '/_next/static/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: 'https://smarter.poker' },
          { key: 'Vary', value: 'Origin' },
        ],
      },
      {
        source: '/fonts/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: 'https://smarter.poker' },
          { key: 'Vary', value: 'Origin' },
        ],
      },
      ...allowedCrossOriginRules,
      // Content-hashed immutable global header atlases and prebuilt WASM/OCR
      // assets (cached aggressively on both commander.smarter.poker and proxied
      // smarter.poker/commander/* routes).
      {
        source: '/images/global-header/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/zxing/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/tesseract/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
      {
        source: '/audio/announcements/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
          { key: 'Access-Control-Allow-Origin', value: 'https://smarter.poker' },
          { key: 'Vary', value: 'Origin' },
        ],
      },
      {
        source: '/images/smarterdesign/headers/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ],
      },
      {
        source: '/images/commander/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ],
      },
      {
        source: '/api/:path*',
        headers: [
          { key: 'x-commander-version', value: version },
          { key: 'Permissions-Policy', value: permissionsPolicy },
        ],
      },
      {
        source: '/auth/:path*',
        headers: authPageHeaders,
      },
      {
        source: '/tv',
        headers: unframedStandaloneHeaders,
      },
      {
        source: '/404',
        headers: unframedStandaloneHeaders,
      },
      {
        source: '/500',
        headers: unframedStandaloneHeaders,
      },
      {
        source: '/commander',
        headers: strictPageHeaders,
      },
      {
        source: '/commander/:path((?!displays/embed(?:/|$))(?!displays/league-embed(?:/|$)).*)',
        headers: strictPageHeaders,
      },
      {
        source: '/commander/pass/:path*',
        headers: [
          ...strictPageHeaders,
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        source: '/commander/prefill',
        headers: [
          ...strictPageHeaders,
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        // Counter-facing iPad paired to a staff desk: never indexed.
        source: '/commander/desk-display',
        headers: [
          ...strictPageHeaders,
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      {
        source: '/commander/displays/embed',
        headers: embedPageHeaders,
      },
      {
        source: '/commander/displays/embed/:path*',
        headers: embedPageHeaders,
      },
      {
        // The league standings widget rooms put on their own websites.
        source: '/commander/displays/league-embed',
        headers: leagueEmbedPageHeaders,
      },
      {
        source: '/commander/displays/league-embed/:path*',
        headers: leagueEmbedPageHeaders,
      },
    ];
  },
};

module.exports = nextConfig;
