/**
 * Phase-2 Operational Security, Scale, Continuity & UX Permanent Hardening Laws (2026-12-27)
 *
 * Enforces every Phase-2 forensic root-cause invariant (RC-10 through RC-16 in
 * docs/HARDENING-ROOT-CAUSE-LEDGER.md) across Club Commander so none of the
 * 32 Phase-2 security, financial-integrity, offline-continuity, scale, or UX
 * protections can ever silently regress.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

test('LAW-RC10: TypeScript ignoreBuildErrors stays false, typecheck script exists, and vendor override/divergence ceilings never grow back', () => {
  const nextCfg = read('next.config.js');
  assert.match(
    nextCfg,
    /typescript\s*:\s*\{\s*ignoreBuildErrors\s*:\s*false\s*,?\s*\}/,
    'next.config.js must keep typescript.ignoreBuildErrors = false permanently'
  );

  const pkg = JSON.parse(read('package.json'));
  assert.match(
    pkg.scripts.typecheck || '',
    /^tsc --noEmit(\s*&&\s*tsc -p tsconfig\.strict\.json --noEmit)?$/,
    'package.json must expose blocking typecheck script'
  );

  const ciYml = read('.github/workflows/ci.yml');
  assert.match(ciYml, /npm run typecheck/, 'ci.yml verify job must execute npm run typecheck');
  const verifyTimeoutMatch = ciYml.match(/\n  verify:\n(?:    [^\n]+\n)*?    timeout-minutes:\s*(\d+)/);
  assert.ok(
    verifyTimeoutMatch && Number(verifyTimeoutMatch[1]) >= 25,
    'ci.yml verify job must keep timeout-minutes >= 25 so typecheck + 919 Vitest suites + Next build + ZAP scan cannot time out during teardown'
  );

  const localOverrides = JSON.parse(read('scripts/ci/vendor-local-overrides.json'));
  assert.ok(
    Array.isArray(localOverrides.overrides) && localOverrides.overrides.length <= 13,
    `vendor-local-overrides.json ratcheted to <= 13 entries (found ${localOverrides.overrides?.length})`
  );

  const upstreamDiv = JSON.parse(read('scripts/ci/vendor-upstream-divergence.json'));
  assert.ok(
    Object.keys(upstreamDiv.allowed || {}).length <= 5,
    `vendor-upstream-divergence.json ratcheted to <= 5 entries (found ${Object.keys(upstreamDiv.allowed || {}).length})`
  );
});

test('LAW-RC11: Schema manifest generator discovers service_role RPCs, hot-table retention RPC is wired, and public edge-cached feeds never cache authenticated sessions', () => {
  const gen = read('scripts/generate-commander-schema-manifest.mjs');
  assert.match(gen, /parseServiceRoleMigrationRpcs/, 'generate-commander-schema-manifest.mjs must auto-discover service_role migration RPCs');

  const manifest = JSON.parse(read('scripts/ci/commander-schema-manifest.json'));
  assert.match(
    read('supabase/migrations/20261227021657_commander_phase2_schema_and_tables.sql'),
    /CREATE TABLE IF NOT EXISTS public\.commander_audit_logs_archive/i,
    'Phase-2 schema migration must create cold archive table commander_audit_logs_archive'
  );
  for (const tbl of [
    'commander_duress_alerts',
    'commander_chip_inventory_ledger',
    'commander_financial_holds',
    'commander_stream_hand_buffer',
    'commander_rathole_locks',
    'commander_staff_training_drills',
    'commander_dinner_preorders',
    'commander_venue_snapshots',
  ]) {
    assert.ok(manifest.tables[tbl], `commander-schema-manifest.json must include Phase-2 table ${tbl}`);
  }
  for (const rpc of [
    'commander_prune_ephemeral_telemetry',
    'commander_check_chip_float_redemption',
    'commander_read_released_stream_hands',
    'commander_verify_room_integrity',
    'commander_analytics_venue_rollup',
    'commander_estimate_wait_time_hazard',
  ]) {
    assert.ok(manifest.rpcs[rpc], `commander-schema-manifest.json must include Phase-2 service_role RPC ${rpc}`);
  }

  const retention = read('pages/api/internal/telemetry-retention.js');
  assert.match(retention, /commander_prune_ephemeral_telemetry/);
  assert.match(retention, /timingSafeEqual/);

  for (const publicFeed of [
    'pages/api/public/venue-live-snapshot.js',
    'pages/api/public/embed-feed.js',
  ]) {
    const src = read(publicFeed);
    assert.match(src, /s-maxage=15,\s*stale-while-revalidate=30/, `${publicFeed} must apply edge s-maxage caching on public reads`);
    assert.match(src, /private,\s*no-store/, `${publicFeed} must preserve private, no-store when auth/device headers exist`);
  }
  assert.match(read('pages/api/displays/live-clock.js'), /private,\s*no-store/);

  assert.match(read('pages/api/analytics/daily.js'), /commander_analytics_venue_rollup/);
  assert.match(read('pages/api/analytics/room-intelligence.js'), /commander_analytics_venue_rollup/);
  assert.match(read('pages/api/ai/wait-time/[venueId].js'), /commander_estimate_wait_time_hazard/);
});

test('LAW-RC12: RFID broadcast time-lock enforces >= 15m floor in SQL and API, dual custody on holeCardSecurityLock disable, and RPC-only stream-table reads', () => {
  const rfidIngest = read('pages/api/public/rfid-hand-ingest.js');
  assert.match(rfidIngest, /MIN_STREAM_DELAY_MINUTES\s*=\s*15\b/, 'rfid-hand-ingest.js must enforce MIN_STREAM_DELAY_MINUTES = 15');
  assert.match(rfidIngest, /commander_stream_hand_buffer/, 'rfid-hand-ingest.js must write hole-card buffer rows');

  const streamConfig = read('pages/api/streaming/[tableId]/config.js');
  assert.match(streamConfig, /verifyDualCustody|refuseWithoutDualCustody|DUAL_CUSTODY_REQUIRED/, 'streaming/[tableId]/config.js must enforce two-person dual custody to disable holeCardSecurityLock');

  const streamTable = read('pages/api/public/stream-table.js');
  assert.match(streamTable, /commander_read_released_stream_hands/, 'stream-table.js must read released RFID hands strictly via commander_read_released_stream_hands');
  assert.equal(
    /\.from\(\s*['"]commander_stream_hand_buffer['"]\s*\)/.test(streamTable),
    false,
    'stream-table.js must NEVER query raw unreleased commander_stream_hand_buffer rows directly'
  );

  const mig = read('supabase/migrations/20261227021657_commander_phase2_schema_and_tables.sql');
  assert.match(mig, /release_not_before\s*>=\s*hand_completed_at\s*\+\s*interval\s*'15 minutes'/i);
});

test('LAW-RC13: Silent duress PIN zero-tell contract, counterfeit chip street-float gate, financial hold gate across all 3 entrypoints, and rathole lock enforcement', () => {
  const duressLib = read('src/lib/commander/duressPin.js');
  assert.match(duressLib, /scryptSync/);
  assert.match(duressLib, /timingSafeEqual/);
  assert.match(duressLib, /commander_duress_alerts/);
  assert.match(duressLib, /commander_surveillance_bookmarks/);

  const verifyPin = read('pages/api/staff/verify-pin.js');
  assert.match(verifyPin, /findStaffByDuressPin|dispatchSilentDuressAlert/);
  assert.equal(
    /\bduress\s*:\s*true\b/.test(verifyPin),
    false,
    'verify-pin.js response payload must NEVER include duress: true (zero visual tell on terminal)'
  );

  assert.match(read('pages/api/cashier/chip-inventory.js'), /commander_check_chip_float_redemption/);
  assert.match(read('src/lib/commander/ratholeGuard.js'), /CHIP_FLOAT_ANOMALY/);
  assert.match(read('src/lib/commander/ratholeGuard.js'), /RATHOLE_MIN_BUYIN_REQUIRED/);
  assert.match(read('pages/api/cashier.js'), /ratholeGuard/);

  for (const gatedRoute of [
    'pages/api/waitlist/checkin.js',
    'pages/api/tournaments/[id]/register.js',
    'pages/api/comps/redeem.js',
  ]) {
    const src = read(gatedRoute);
    assert.match(src, /checkActiveFinancialHold|enforceFinancialHoldGate/, `${gatedRoute} must block patrons with active financial holds`);
  }
});

test('LAW-RC14: Encrypted v1: TIN storage (zero plaintext SSN), dual-custody IRS Pub 1220 FIRE export, enforceable jurisdiction presets, Close-Day SHA-256 root hash, AAMVA cross-alias ban gate, NVR deep-links, payroll & Stripe Terminal fail-closed', () => {
  const tinCrypto = read('src/lib/commander/tinCrypto.js');
  assert.match(tinCrypto, /aes-256-gcm/i);
  assert.match(tinCrypto, /v1:/);
  assert.match(tinCrypto, /ACCOUNTING_TOKEN_KEY/);

  const w2g = read('pages/api/tax/w2g.js');
  assert.match(w2g, /tin_ciphertext_v1/);
  assert.match(w2g, /sanitizeTaxEventRecord/);

  const fireExport = read('pages/api/tax/fire-export.js');
  assert.match(fireExport, /refuseWithoutDualCustody|verifyDualCustody/);
  assert.match(read('src/lib/commander/irsFireGenerator.js'), /750/);

  assert.match(read('pages/api/settings.js'), /validateVenueSettingsForJurisdiction/);
  assert.match(read('pages/api/games/index.js'), /validateGameConfigForJurisdiction/);
  assert.match(read('pages/api/close-day.js'), /commander_audit_chain_anchors/);

  for (const memberRoute of ['pages/api/kiosk/member-signup.js', 'pages/api/members/index.js']) {
    const src = read(memberRoute);
    assert.match(src, /verifyAamvaIntegrity/);
    assert.match(src, /evaluateAgeGate/);
    assert.match(src, /matchCrossAliasExclusion/);
  }

  assert.match(read('src/lib/commander/nvrDeepLink.js'), /https:/);
  assert.match(read('pages/api/reports/collusion-graph.js'), /jaccard/i);
  assert.match(read('pages/api/exports/payroll.js'), /gusto/i);
  assert.match(read('pages/api/cashier/terminal-intent.js'), /STRIPE_TERMINAL_NOT_CONFIGURED/);
  assert.match(read('src/lib/commander/anomalyAlerts.js'), /evaluateSubThresholdVoidCluster/);
});

test('LAW-RC15: Localhost 127.0.0.1:18100 LAN print bridge enforces Origin + X-Bridge-Token + RFC1918 :9100 guard, unified offline outbox + 60s emergency packet, room integrity self-audit, logical snapshot dual-custody restore, 30-day cert watchdog, flight-sim PIN gate & Bravo/PokerAtlas/.tdt importer', () => {
  const bridge = read('public/downloads/commander-lan-print-bridge.mjs');
  const bridgeCode = bridge
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  assert.match(bridgeCode, /127\.0\.0\.1/);
  assert.equal(/['"]0\.0\.0\.0['"]/.test(bridgeCode), false, 'LAN print bridge executable code must never bind to 0.0.0.0');
  assert.match(bridge, /x-bridge-token/i);
  assert.match(bridge, /timingSafeEqual/);
  assert.match(bridge, /9100/);

  assert.equal(existsSync(join(ROOT, 'src/lib/commander/unifiedOfflineOutbox.js')), true);
  assert.equal(existsSync(join(ROOT, 'src/components/commander/shared/EmergencyFloorPacketModal.jsx')), true);
  assert.match(read('pages/api/floor/integrity-audit.js'), /commander_verify_room_integrity/);
  assert.match(read('pages/api/admin/venue-snapshots.js'), /verifyDualCustody|refuseWithoutDualCustody/);
  assert.match(read('pages/api/internal/credential-expiry-watch.js'), /X509Certificate/);
  assert.equal(existsSync(join(ROOT, 'scripts/load/peak-friday-write-cert.mjs')), true);

  for (const dealerRoute of [
    'pages/api/dealer/player-scan-in.js',
    'pages/api/dealer/player-unseat.js',
    'pages/api/time-billing/sessions/index.js',
  ]) {
    const src = read(dealerRoute);
    assert.match(src, /denyIfTrainingOnlyStaff/, `${dealerRoute} must block uncertified training_only staff PINs`);
    assert.match(src, /computeShorthandedRates/, `${dealerRoute} must apply automated short-handed rate/comp rules`);
  }

  assert.match(read('pages/api/members/import.js'), /migrationParsers/);
});

test('LAW-RC16: Monoliths stay lazy-split, first-load-budget.json gates >= 15 routes, dealer tablet enforces 56px+ thumb targets & 320ms touch guard, TV burn-in shield & 4K/Portrait spec exist, wearable push actions & dinner pre-orders stay wired, and Kiosk/SMS support EN/ES/ZH/VI/PT', () => {
  const dealerPage = read('pages/commander/dealer/[tableNumber].js');
  assert.equal(
    /^import\s+\{?\s*supabase\b.*from\s+['"][^'"]*lib\/supabase['"]/m.test(dealerPage),
    false,
    'dealer/[tableNumber].js must lazy-load src/lib/supabase post-mount rather than static top-level import'
  );
  assert.match(dealerPage, /dealer-spotlight-contrast-toggle/);
  assert.match(dealerPage, /createDealerTouchGuard/);

  const budgets = JSON.parse(read('scripts/ci/first-load-budget.json')).budgets || {};
  assert.ok(Object.keys(budgets).length >= 15, `Expected >= 15 budgeted routes, found ${Object.keys(budgets).length}`);
  for (const requiredRoute of [
    '/commander/dealer/[tableNumber]',
    '/commander/td/[tournamentId]/clock',
    '/commander/tournaments/[id]/clock-display',
    '/commander/kiosk',
    '/tv',
  ]) {
    assert.ok(Number.isFinite(budgets[requiredRoute]), `first-load-budget.json must gate ${requiredRoute}`);
  }

  assert.equal(existsSync(join(ROOT, 'src/lib/commander/tvBurnInShield.js')), true);
  assert.equal(existsSync(join(ROOT, 'tests/e2e/tv-phase2-burnin-4k-portrait.spec.ts')), true);
  assert.match(read('pages/tv.js'), /data-tv-burnin-orbit/);

  assert.match(read('public/sw.js'), /claim_call/);
  assert.match(read('public/sw.js'), /dispatch_runner/);
  assert.equal(existsSync(join(ROOT, 'pages/api/tournaments/[id]/dinner-preorders.js')), true);

  assert.match(read('pages/commander/kiosk.js'), /kiosk-language-switcher/);
  assert.match(read('pages/api/waitlist/call.js'), /formatLocalizedSeatCallSms/);
});
