/**
 * Pre-Launch Forensic Hardening & Permanent Regression Law Suite (2026-12-26)
 *
 * Enforces every root-cause bug class cataloged in docs/HARDENING-ROOT-CAUSE-LEDGER.md
 * across the entire Club Commander repository so none of the 94 pre-launch security,
 * financial-integrity, Responsible Gaming, privacy, or multi-tenant isolation fixes
 * can silently regress in future pull requests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..', '..');

function read(relPath) {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function walkFiles(dir, extRe = /\.(js|jsx|ts|tsx|mjs)$/, out = []) {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === '.next') continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, extRe, out);
    else if (extRe.test(ent.name)) out.push(full);
  }
  return out;
}

test('LAW-RC01: Staff session minting forbids member-number fallback, PIN-less elevated/override badges, and temporary-override staff mutations', () => {
  const resolver = read('src/lib/commander/staffQrResolver.js');
  assert.match(resolver, /allowMemberNumber\s*[:=]\s*false/, 'staffQrResolver must default allowMemberNumber to false');

  const verifyPin = read('pages/api/staff/verify-pin.js');
  assert.match(verifyPin, /PIN_REQUIRED_FOR_OVERRIDE/, 'verify-pin.js must block PIN-less override badge scans');
  assert.match(verifyPin, /PIN_REQUIRED_FOR_ELEVATED_ROLE/, 'verify-pin.js must block PIN-less owner/manager badge scans');
  assert.match(verifyPin, /allowMemberNumber\s*:\s*false/, 'verify-pin.js must pass allowMemberNumber: false');

  for (const staffRoute of [
    'pages/api/staff/index.js',
    'pages/api/staff/[id].js',
    'pages/api/staff/generate-claim.js',
  ]) {
    const src = read(staffRoute);
    assert.match(src, /override/, `${staffRoute} must reject temporary override staff sessions`);
  }
});

test('LAW-RC02: Admin PIN uses memory-hard scryptSync, resolveAdminScope binds PIN cookie + owner role, production secrets refuse legacy fallbacks, and manual-deploy hook stays retired', () => {
  for (const pinFile of ['pages/api/admin/pin-setup.js', 'pages/api/admin/pin-verify.js']) {
    const src = read(pinFile);
    assert.match(src, /scryptSync/, `${pinFile} must use memory-hard scryptSync derivation`);
  }

  const adminAuth = read('src/lib/commander/adminAuth.js');
  assert.match(adminAuth, /verifyPinSession/, 'resolveAdminScope must verify commander_admin_session cookie');
  assert.match(adminAuth, /OWNER_ROLE_REQUIRED|role\s*===\s*['"]owner['"]/, 'resolveAdminScope must enforce owner-only venue scope');

  const auth = read('src/lib/commander/auth.js');
  assert.match(auth, /VERCEL_ENV\s*===\s*['"]production['"]/, 'auth.js must refuse legacy secret fallback in Vercel production');

  const pinSession = read('src/lib/auth/pinSession.js');
  assert.match(pinSession, /VERCEL_ENV\s*===\s*['"]production['"]/, 'pinSession.js must refuse legacy secret fallback in Vercel production');

  const accountingTokens = read('src/lib/commander/accountingTokens.js');
  assert.match(accountingTokens, /v1[:.]/, 'accountingTokens.js must version-tag AES-256-GCM ciphertexts');
  assert.match(read('pages/api/accounting/connect.js'), /commander_accounting_oauth_nonce/);
  assert.match(read('pages/api/accounting/callback.js'), /commander_accounting_oauth_nonce/);

  assert.equal(
    existsSync(join(ROOT, '.github/workflows/manual-deploy.yml')),
    false,
    '.github/workflows/manual-deploy.yml (VERCEL_DEPLOY_HOOK) must remain permanently retired'
  );
  for (const wf of walkFiles(join(ROOT, '.github/workflows'), /\.(yml|yaml)$/)) {
    const wfSrc = readFileSync(wf, 'utf8');
    assert.equal(
      wfSrc.includes('VERCEL_DEPLOY_HOOK'),
      false,
      `${relative(ROOT, wf)} must never reference retired VERCEL_DEPLOY_HOOK`
    );
  }
});

test('LAW-RC03 (A6 Cross-Tenant Isolation Gate): Cross-venue vouchers, regional leagues, multi-venue rollups, Twilio inbound, and all mutating API routes enforce tenant boundaries', () => {
  for (const crossVenueFile of [
    'src/lib/commander/crossVenueVouchers.js',
    'pages/api/tournaments/templates.js',
    'pages/api/tournaments/satellite-voucher.js',
    'src/lib/commander/leagueBoard.js',
    'pages/api/leagues/[id]/index.js',
    'pages/api/leagues/[id]/season.js',
  ]) {
    const src = read(crossVenueFile);
    assert.match(
      src,
      /sameOperatorVenueIds|verifySharedVenueOperator/,
      `${crossVenueFile} must verify shared active operator ownership across venues`
    );
  }

  assert.match(
    read('pages/api/tournaments/satellite-voucher.js'),
    /VOUCHER_VALUE_INSUFFICIENT|buyin_value/,
    'satellite-voucher.js must enforce buyin_value >= target buyin + fee'
  );

  const twilioInbound = read('pages/api/webhooks/twilio/inbound.js');
  assert.match(twilioInbound, /commander_lookup_phone_last10/, 'Twilio inbound must use indexed commander_lookup_phone_last10 RPC');

  // Every API route under pages/api/** that performs mutating HTTP verbs must carry an auth/signature/token guard.
  const PUBLIC_MUTATING_ALLOWLIST = new Set([
    'pages/api/leads.js',
    'pages/api/onboarding/request.js',
    'pages/api/public/member-prefill.js',
    'pages/api/waitlist/public-join.js',
    'pages/api/waitlist/sms-reply.js',
    'pages/api/freerolls/sms-reply.js',
    'pages/api/webhooks/stripe/events.js',
    'pages/api/webhooks/twilio/inbound.js',
    'pages/api/webhooks/twilio/status.js',
    'pages/api/auth/sso-exchange.js',
    'pages/api/displays/pair.js',
    'pages/api/dealer/device-token.js',
    'pages/api/members/prefill.js',
    'pages/api/memberships/mobile-checkout.js',
    'pages/api/print-jobs/cloudprnt.js',
    'pages/api/public/venue-inquiry.js',
    'pages/api/verify-sms.js',
    'pages/api/demo/jaqk-launch.js',
    'pages/api/demo/jaqk-onboarding-lead.js',
  ]);
  const walletLivePush = read('src/lib/commander/walletLivePush.js');
  assert.match(walletLivePush, /timingSafeEqual/, 'walletLivePush.js verifyApplePassRequestAuth must enforce constant-time timingSafeEqual');

  const AUTH_TOKEN_RE =
    /\b(guardStaff|guardManager|guardWriteStaff|guardOwnerStaff|guardUser|guardKioskOrStaff|guardStaffOrTvRead|resolveTableTabletCaller|resolveFloorCaller|requireAuth|requireStaff|requireManager|requireFloor|verifyStaffSession|verifyManagerSession|resolveAdminScope|verifyPinSession|verifyPin|fn_verify_staff_pin|verifyOAuthState|verifyWaitlistSelfToken|verifyMemberPassToken|lookupPublicMemberPass|verifyReceiptVerificationToken|verifyApplePassRequestAuth|sso_bridge_tokens|renewOwnerSession|getUser|verifySupabaseJwt|getServerUser|requireServerAuth|CRON_SECRET|INTERNAL_API_KEY|verifyProbeTicket|verifyRelayTicket|verifyInternalJobRequest|constructEvent|validateRequest|verifyTwilioSignature|timingSafeEqual|checkDeviceCredential)\b/;

  const apiFiles = walkFiles(join(ROOT, 'pages/api'));
  assert.ok(apiFiles.length >= 550, `Expected >= 550 API routes, found ${apiFiles.length}`);
  const unguardedMutating = [];
  for (const full of apiFiles) {
    const rel = relative(ROOT, full).replace(/\\/g, '/');
    if (PUBLIC_MUTATING_ALLOWLIST.has(rel)) continue;
    const src = readFileSync(full, 'utf8');
    const handlesWrite =
      /req\.method\s*===\s*['"](?:POST|PUT|PATCH|DELETE)['"]/.test(src) ||
      /case\s+['"](?:POST|PUT|PATCH|DELETE)['"]/.test(src) ||
      /\['POST',\s*'PUT'/.test(src);
    if (handlesWrite && !AUTH_TOKEN_RE.test(src)) {
      unguardedMutating.push(rel);
    }
  }
  assert.deepEqual(
    unguardedMutating,
    [],
    `Mutating API routes missing recognized server auth/signature guard: ${unguardedMutating.join(', ')}`
  );
});

test('LAW-RC04: Authoritative tournament chips, eliminations, unpaid entry comps, clock auto-advance, and mystery-bounty draws reject unverified client/table-staff writes', () => {
  const myChips = read('pages/api/tournaments/[id]/my-chips.js');
  assert.match(myChips, /self_reported_chips/, 'my-chips.js must write to metadata.self_reported_chips');
  assert.equal(
    /\.update\(\s*\{[^}]*\bcurrent_chips\s*:/.test(myChips),
    false,
    'my-chips.js must NEVER directly update commander_tournament_entries.current_chips'
  );

  for (const tdRoute of [
    'pages/api/tournaments/[id]/bag-and-tag.js',
    'pages/api/tournaments/[id]/eliminate.js',
    'pages/api/tournaments/[id]/entries.js',
    'pages/api/tournaments/[id]/register.js',
    'pages/api/tournaments/[id]/entries/[entryId]/addon.js',
    'pages/api/tournaments/[id]/entries/[entryId]/rebuy.js',
  ]) {
    const src = read(tdRoute);
    assert.match(
      src,
      /denyTableStaff|CASHIER_VIEW_ROLES|TOURNAMENT_DIRECTOR_ROLES|denyUnlessRole/,
      `${tdRoute} must enforce non-table-staff RBAC`
    );
  }

  assert.match(read('pages/api/tournaments/[id]/clock.js'), /LEVEL_NOT_ELAPSED|serverAdvanceDue/);
  assert.match(read('pages/api/tournaments/[id]/mystery-bounty.js'), /BOUNTY1\.|manual_override/);
  assert.match(read('pages/api/sync-tournament-to-club.js'), /await publishTournamentCoverage\(/);
  assert.match(read('src/lib/commander/tournamentCoverage.js'), /isEntryPrivacyOptOut\(/);
  assert.match(read('src/lib/commander/entryPrivacy.js'), /privacy_opt_out/);
});

test('LAW-RC05: Dual custody enforces two distinct human staff identities (with bounded Solo-Owner exception) and cage 2FA runs on effective actorStaff', () => {
  const dualCustody = read('src/lib/commander/dualCustody.js');
  assert.match(
    dualCustody,
    /solo_owner_self_approval/,
    'dualCustody.js must enforce two distinct staff identities with explicit audited solo_owner_self_approval exception'
  );
  assert.equal(
    /if\s*\(\s*hasRole\(\s*actorStaff\s*,\s*MANAGER_ROLES\s*\)\s*\)\s*return\s+false\s*;/.test(dualCustody),
    false,
    'dualCustody.js must NEVER short-circuit to false solely because actorStaff holds MANAGER_ROLES'
  );
});

test('LAW-RC06: Kiosk confinement, paired cashier customer mirror, live device revocation, RFID mucked-card scrubbing, and /tv poll_secret stay wired', () => {
  const layout = read('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
  assert.match(layout, /commander_kiosk_locked/);
  assert.match(layout, /commander_offline_qr_cache_v1_/);

  const mirror = read('src/components/commander/cashier/useCustomerDisplayMirror.js');
  const mirrorCode = mirror
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(mirrorCode, /signCashierMirrorEnvelope|verifyCashierMirrorEnvelope|pairing/i);
  assert.equal(
    /`commander-cashier-mirror-\$\{venueId\}`/.test(mirrorCode),
    false,
    'useCustomerDisplayMirror.js must never broadcast over predictable unpaired commander-cashier-mirror-${venueId}'
  );

  assert.match(read('pages/api/devices/revoke.js'), /revoked_device_ids/);
  assert.match(read('pages/api/hands/[handId]/index.js'), /player_seat_map/);
  assert.match(read('pages/api/hands/[handId]/analyze.js'), /player_seat_map/);
  assert.match(read('pages/api/displays/pair.js'), /poll_secret/);
  assert.match(read('pages/tv.js'), /poll_secret/);
});

test('LAW-RC07: Repo-wide prohibition of .ilike() on invite_code and mandatory durable Postgres OTP verify + single-use burn budget', () => {
  for (const full of walkFiles(join(ROOT, 'pages/api'))) {
    const src = readFileSync(full, 'utf8');
    assert.equal(
      /\.ilike\(\s*['"]invite_code['"]/.test(src),
      false,
      `${relative(ROOT, full)} must NEVER match invite_code with .ilike() (%/_ wildcard injection)`
    );
  }

  const verifySms = read('pages/api/verify-sms.js');
  assert.match(verifySms, /verify-sms:verify-phone/);
  assert.match(verifySms, /verify-sms:verify-token/);
  assert.match(verifySms, /verify-sms:consumed/);
});

test('LAW-RC08: Responsible Gaming permanent exclusions, 24h unified spending-limit cooling-off, and SQL self-exclusion guards stay enforced', () => {
  const exclusion = read('pages/api/responsible-gaming/exclusion.js');
  assert.match(exclusion, /permanent/);
  assert.match(exclusion, /commander_audit_logs/);

  const limits = read('pages/api/responsible-gaming/limits.js');
  assert.match(limits, /session_duration_limit/);
  assert.match(limits, /time_limit_hours/);

  const mig = read('supabase/migrations/20261226002738_commander_prelaunch_rls_rpc_storage_and_phone_indexes.sql');
  assert.match(mig, /fn_commander_member_is_self_excluded/);
  assert.match(mig, /commander_public_buckets_no_client_insert/);
  assert.match(mig, /fn_policy_function_grant_gaps/);
});

test('LAW-RC09: Repo-wide JSON-LD <script> escape, non-/commander/* CSP headers, offlineQueue secret scrubbing, errorMonitoring redaction, and homeGameLocation host-only shield', () => {
  // Scan EVERY file in pages/, src/, and vendor/ rendering application/ld+json
  const dirs = [join(ROOT, 'pages'), join(ROOT, 'src'), join(ROOT, 'vendor/commander-shared/src')];
  let checkedJsonLdFiles = 0;
  for (const d of dirs) {
    for (const full of walkFiles(d)) {
      const src = readFileSync(full, 'utf8');
      if (!src.includes('application/ld+json')) continue;
      checkedJsonLdFiles++;
      assert.equal(
        /dangerouslySetInnerHTML=\{\{\s*__html:\s*JSON\.stringify\([^)]*\)\s*\}\}/.test(src),
        false,
        `${relative(ROOT, full)} renders raw unescaped JSON.stringify inside <script type="application/ld+json"> (use serializeJsonLd or .replace(/</g, '\\\\u003c'))`
      );
    }
  }
  assert.ok(checkedJsonLdFiles >= 2, 'Expected at least 2 application/ld+json files scanned');

  const nextCfg = read('next.config.js');
  assert.match(nextCfg, /\/auth\/:path\*/);
  assert.match(nextCfg, /['"]\/tv['"]/);
  assert.match(nextCfg, /league-embed/);

  const ssoPage = read('pages/auth/sso.js');
  assert.match(ssoPage, /replaceState/);
  assert.match(ssoPage, /sso-exchange/);

  const offlineQueue = read('src/lib/commander/offlineQueue.js');
  assert.match(offlineQueue, /x-staff-session/i);

  const errorMon = read('vendor/commander-shared/src/lib/commander/errorMonitoring.js');
  assert.match(errorMon, /sanitizeErrorRequestContext/);

  const homeLoc = read('src/lib/commander/homeGameLocation.js');
  assert.match(homeLoc, /String\(event\.host_id\) === String\(userId\)/);
  assert.doesNotMatch(homeLoc, /is_confirmed|address_visible_to/);
});
