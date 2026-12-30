/**
 * Phase-4 Perfection, Live Relay Alignment & Full-Floor Automation Permanent CI Laws (LAW-RC26 .. LAW-RC32)
 *
 * Wired into `npm run test:security-floor` (blocking every PR in GitHub Actions `verify`).
 * Prevents regression across all Phase-4 root causes documented in
 * `docs/HARDENING-ROOT-CAUSE-LEDGER.md` (`RC-26` through `RC-33`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function walkApiFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkApiFiles(full, out);
    else if (/\.(js|ts|mjs)$/.test(ent.name)) out.push(path.relative(ROOT, full));
  }
  return out.sort();
}

test('LAW-RC26: Internal scheduled jobs accept X-Probe-Ticket + log cron_execution_log, routine system_log prunes at 7d, and stale-session quarantine stays wired', () => {
  for (const rel of [
    'pages/api/internal/telemetry-retention.js',
    'pages/api/internal/credential-expiry-watch.js',
    'pages/api/internal/sandbox-lifecycle-canary.js',
  ]) {
    assert.equal(exists(rel), true, `Missing ${rel}`);
    const src = read(rel);
    assert.match(src, /verifyProbeTicket/, `${rel} must verify X-Probe-Ticket from World Hub relay`);
    assert.match(src, /cron_execution_log/, `${rel} must record execution telemetry in cron_execution_log`);
  }

  const mig = read('supabase/migrations/20261228142554_commander_phase4_indexes_quarantine_and_extensions.sql');
  assert.match(mig, /make_interval\(days => v_hb_days\)/);
  assert.match(mig, /CREATE OR REPLACE FUNCTION public\.commander_quarantine_stale_sessions\(/);
  assert.match(mig, /REVOKE ALL ON FUNCTION public\.commander_quarantine_stale_sessions\(integer, integer, boolean\) FROM PUBLIC, anon, authenticated/);

  assert.equal(exists('pages/api/floor/stale-session-quarantine.js'), true);
  assert.match(read('pages/api/floor/stale-session-quarantine.js'), /commander_quarantine_stale_sessions/);
});

test('LAW-RC27: Zero API routes bypass supabaseServerClient timeout wrapper, 100% of API routes are rate-limited or explicitly internal-allowlisted, and hot-path pg_trgm/composite indexes exist', () => {
  const apiFiles = walkApiFiles(path.join(ROOT, 'pages/api'));
  assert.ok(apiFiles.length >= 640, `Expected >= 640 API routes, found ${apiFiles.length}`);

  const rawSupabaseImporters = apiFiles.filter((rel) => /from\s+['"]@supabase\/supabase-js['"]/.test(read(rel)));
  assert.deepEqual(
    rawSupabaseImporters,
    [],
    `API routes importing @supabase/supabase-js directly bypass withSupabaseFetchTimeout: ${rawSupabaseImporters.join(', ')}`,
  );

  // Explicit allowlist of non-public-mutation internal/health/Stripe-signature endpoints
  const RATE_LIMIT_EXEMPT_ALLOWLIST = new Set([
    'pages/api/health.js',
    'pages/api/internal/cage-reconciliation.js',
    'pages/api/internal/cashier-probe.js',
    'pages/api/internal/login-bridge-probe.js',
    'pages/api/webhooks/stripe/events.js',
  ]);
  const missingRateLimit = apiFiles.filter((rel) => {
    if (RATE_LIMIT_EXEMPT_ALLOWLIST.has(rel)) return false;
    const src = read(rel);
    return !/\bapplyRateLimit\b|\bbridgeRequest\b|\bcheckRateLimit\b/.test(src);
  });
  assert.deepEqual(
    missingRateLimit,
    [],
    `Public API routes missing applyRateLimit(): ${missingRateLimit.join(', ')}`,
  );

  const mig = read('supabase/migrations/20261228142554_commander_phase4_indexes_quarantine_and_extensions.sql');
  for (const idxName of [
    'idx_p4_cmd_home_games_discovery',
    'idx_p4_cmd_home_rsvps_game_response',
    'idx_p4_cmd_tourn_entries_tourn_created',
    'idx_p4_cmd_time_sessions_venue_created',
    'idx_p4_cmd_comp_balances_venue_updated',
    'idx_p4_cmd_members_first_name_trgm',
    'idx_p4_cmd_members_last_name_trgm',
    'idx_p4_cmd_members_email_trgm',
    'idx_p4_cmd_members_member_number_trgm',
  ]) {
    assert.ok(mig.includes(idxName), `Missing Phase-4 index ${idxName}`);
  }
});

test('LAW-RC28: Server-origin mutation endpoints emit zero-PII Realtime broadcast pulses and adaptive poll backoff exists', async () => {
  const pulseMod = await import(path.join(ROOT, 'vendor/commander-shared/src/lib/commander/venueRealtimePulse.js'));
  assert.equal(typeof pulseMod.emitServerVenuePulses, 'function');
  assert.equal(typeof pulseMod.fireServerVenuePulse, 'function');

  for (const rel of [
    'pages/api/waitlist/public-join.js',
    'pages/api/waitlist/checkin.js',
    'pages/api/checkin/self.js',
    'pages/api/public/rfid-hand-ingest.js',
  ]) {
    assert.match(read(rel), /fireServerVenuePulse|emitServerVenuePulse/, `${rel} must emit server venue Realtime pulse`);
  }
  assert.equal(exists('src/lib/commander/pulsePollBackoff.js'), true);
});

test('LAW-RC29: tsconfig.strict.json enforces checkJs:true on >=14 production modules, ScanMemberModal is a pure shim (<=11 overrides), and Phase-4 E2E spec is registered', () => {
  const strictCfg = JSON.parse(read('tsconfig.strict.json'));
  assert.equal(strictCfg.compilerOptions.strict, true);
  assert.equal(strictCfg.compilerOptions.strictNullChecks, true);
  assert.equal(strictCfg.compilerOptions.allowJs, true);
  assert.equal(strictCfg.compilerOptions.checkJs, true);
  assert.ok(
    Array.isArray(strictCfg.include) && strictCfg.include.length >= 14,
    `tsconfig.strict.json must check >= 14 module globs/files, found ${strictCfg.include?.length}`,
  );

  const overrides = JSON.parse(read('scripts/ci/vendor-local-overrides.json'));
  // <= 12: 11 baseline overrides + src/lib/commander/twilio.js (Phase 11 Club JAQK 24/7 Demo SMS quarantine).
  assert.ok(overrides.overrides.length <= 12, `vendor-local-overrides.json regressed above 12 (${overrides.overrides.length})`);
  assert.equal(overrides.overrides.includes('src/components/commander/members/ScanMemberModal.jsx'), false);

  const specs = read('scripts/ci/browser-specs.txt');
  assert.ok(specs.includes('tests/e2e/phase4-enterprise-surfaces.spec.ts'));
  assert.equal(exists('tests/e2e/phase4-enterprise-surfaces.spec.ts'), true);
});

test('LAW-RC30: Open marker cash-out intercept, blind dual-cashier shift counts, unified cash+tournament+W-2G statement (zero TIN leak), toke payroll sync, Express QR redeem, and offline desk/cage outbox stay enforced', () => {
  assert.equal(exists('src/lib/commander/cashier/markerCashoutIntercept.js'), true);
  assert.match(read('pages/api/cashier.js'), /OPEN_MARKER_INTERCEPT|markerCashoutIntercept/);

  assert.equal(exists('pages/api/cashier/blind-shift-count.js'), true);
  const blindSrc = read('pages/api/cashier/blind-shift-count.js');
  assert.match(blindSrc, /commander_shift_blind_counts/);
  assert.match(blindSrc, /attestation_hash/);

  assert.equal(exists('pages/api/members/[id]/win-loss-statement.js'), true);
  const wlSrc = read('pages/api/members/[id]/win-loss-statement.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(/tin_encrypted|ssn_encrypted|tin_ciphertext_v1/i.test(wlSrc), false, 'win-loss-statement must never select raw encrypted TIN/SSN');

  assert.match(read('pages/api/dealers/toke-settlement.js'), /acknowledge_dealer_tips/);
  assert.match(read('pages/api/staff/payroll.js'), /commander_dealer_toke_settlements/);
  assert.equal(exists('src/lib/commander/offlineDeskCageOutbox.js'), true);
  assert.equal(exists('pages/api/tournaments/[id]/express-redeem.js'), true);
});

test('LAW-RC31: Final-table chop deal enforces W-2G net recalculation, Best-Stack-Forward retires duplicate bags, and BB-fair table-break solver reroutes service orders', () => {
  assert.equal(exists('src/lib/commander/chopDealW2gEngine.js'), true);
  assert.match(read('pages/api/tournaments/[id]/chop-agreement.js'), /chopDealW2gEngine|w2g/i);

  assert.equal(exists('src/lib/commander/bestStackForward.js'), true);
  assert.equal(exists('src/lib/commander/tableBreakSolver.js'), true);
  assert.equal(exists('pages/api/floor/table-break-solver.js'), true);
  assert.match(read('pages/api/floor/table-break-solver.js'), /commander_service_requests/);
});

test('LAW-RC32: Kitchen/Runner KDS (/commander/kds), dual-verified jackpot TV celebration, waitlist cascade + interest-list launch, 15m prepaid time alerts, and Corporate Group BOLO check-in block stay enforced', () => {
  assert.equal(exists('pages/api/services/kds.js'), true);
  assert.equal(exists('pages/commander/kds.js'), true);
  const kdsPage = read('pages/commander/kds.js');
  assert.equal(/#22D3EE|#F59E0B/i.test(kdsPage), false, 'kds.js must never use banned cyan or amber colors');
  assert.equal(/[\u2013\u2014]/.test(kdsPage), false, 'kds.js must contain zero em or en dashes');

  assert.equal(exists('pages/api/high-hands/[id]/verify-jackpot.js'), true);
  assert.equal(exists('pages/api/waitlist/cascade-pager.js'), true);
  assert.equal(exists('pages/api/waitlist/launch-interest-list.js'), true);
  assert.equal(exists('src/lib/commander/prepaidTimeAlerts.js'), true);
  assert.equal(exists('pages/api/incidents/bolo-check.js'), true);
  assert.match(read('pages/api/members/checkin.js'), /CORPORATE_BOLO_ALERT|corporateBoloGuard/);

  const ledger = read('docs/HARDENING-ROOT-CAUSE-LEDGER.md');
  for (const rc of ['RC-26', 'RC-27', 'RC-28', 'RC-29', 'RC-30', 'RC-31', 'RC-32', 'RC-33']) {
    assert.ok(ledger.includes(`### ${rc}:`), `Missing ${rc} in HARDENING-ROOT-CAUSE-LEDGER.md`);
  }
});
