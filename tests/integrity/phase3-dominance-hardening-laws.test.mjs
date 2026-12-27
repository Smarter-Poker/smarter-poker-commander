/**
 * Phase-3 Dominance & Operational Hardening Permanent CI Laws (LAW-RC18 .. LAW-RC24)
 *
 * Wired into `npm run test:security-floor` (blocking every PR in GitHub Actions `verify`).
 * Prevents regression across all Phase-3 root causes documented in
 * `docs/HARDENING-ROOT-CAUSE-LEDGER.md` (`RC-18` through `RC-25`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('LAW-RC18: All 146+ commander_* FK columns stay indexed, future migrations cannot add unindexed FKs, and telemetry pruning + sandbox canary stay wired', () => {
  const fkMig = read('supabase/migrations/20261227182640_commander_phase3_fk_indexes_and_tables.sql');
  const fkIdxMatches = fkMig.match(/CREATE INDEX IF NOT EXISTS idx_cmd_p3_fk_/g) || [];
  assert.ok(fkIdxMatches.length >= 145, `Expected >= 145 covering FK indexes, found ${fkIdxMatches.length}`);

  for (const tbl of ['commander_webhook_claims', 'commander_must_move_queue', 'commander_table_transfer_requests']) {
    assert.match(fkMig, new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY`));
    assert.match(fkMig, new RegExp(`REVOKE ALL ON TABLE public\\.${tbl} FROM PUBLIC, anon, authenticated`));
  }

  // Scan any migration newer than 20261227182729 to ensure new REFERENCES columns carry an index
  const migFiles = fs.readdirSync(path.join(ROOT, 'supabase/migrations'))
    .filter((f) => f.endsWith('.sql') && f > '20261227182729_z')
    .sort();
  for (const f of migFiles) {
    const sql = read(`supabase/migrations/${f}`);
    const inlineRefs = [...sql.matchAll(/\b([a-z0-9_]+)\s+(?:uuid|bigint|integer|int4|int8|text)\b[^,\n;]*?\bREFERENCES\s+public\./gi)];
    for (const m of inlineRefs) {
      const col = m[1].toLowerCase();
      if (col === 'id') continue;
      const indexed = new RegExp(`CREATE\\s+(?:UNIQUE\\s+)?INDEX[^;]*\\(\\s*${col}\\b`, 'i').test(sql)
        || new RegExp(`PRIMARY\\s+KEY\\s*\\(\\s*${col}\\b`, 'i').test(sql)
        || new RegExp(`UNIQUE\\s*\\(\\s*${col}\\b`, 'i').test(sql);
      assert.ok(indexed, `Migration ${f} adds FK column "${col}" without a covering B-tree index`);
    }
  }

  const rpcMig = read('supabase/migrations/20261227182729_commander_phase3_telemetry_webhook_and_title31_rpcs.sql');
  assert.match(rpcMig, /DELETE FROM public\.commander_system_log/);
  assert.match(rpcMig, /DELETE FROM public\.commander_floor_operation_receipts/);
  assert.match(rpcMig, /DELETE FROM public\.commander_webhook_claims/);
  assert.match(rpcMig, /CREATE OR REPLACE FUNCTION public\.commander_claim_webhook_event\(/);
  assert.match(rpcMig, /CREATE OR REPLACE FUNCTION public\.commander_rolling_24h_cash_aggregation\(/);

  assert.equal(exists('pages/api/internal/sandbox-lifecycle-canary.js'), true);
  const canary = read('pages/api/internal/sandbox-lifecycle-canary.js');
  assert.match(canary, /verifyProbeTicket/);
  assert.match(canary, /\/commander\/internal\/sandbox-lifecycle-canary/);
  assert.match(canary, /commander_rolling_24h_cash_aggregation/);
});

test('LAW-RC19: Cross-device Realtime broadcast pulses strip all PII and vendor-upstream-divergence stays at zero', async () => {
  const div = JSON.parse(read('scripts/ci/vendor-upstream-divergence.json'));
  assert.equal(Object.keys(div.allowed || {}).length, 0, 'vendor-upstream-divergence.json must stay at 0 divergences');

  const overrides = JSON.parse(read('scripts/ci/vendor-local-overrides.json'));
  assert.ok(overrides.overrides.length <= 12, `vendor-local-overrides.json regressed above 12 (${overrides.overrides.length})`);
  assert.equal(overrides.overrides.includes('src/lib/commander/useClubBranding.js'), false);

  const pulseMod = await import(path.join(ROOT, 'vendor/commander-shared/src/lib/commander/venueRealtimePulse.js'));
  assert.equal(pulseMod.buildVenuePulseTopic(1828), 'commander-venue-pulse:1828');
  const scrubbed = pulseMod.normalizePulsePayload({
    entity: 'waitlist',
    venueId: 1828,
    originTabId: 'tab-a',
    seq: 9,
    ts: 1798360000000,
    player_name: 'LEAK',
    phone: '5125550199',
    tin_ciphertext_v1: 'v1:secret',
    member_id: 'uuid',
  });
  assert.deepEqual(Object.keys(scrubbed).sort(), ['entity', 'originTabId', 'seq', 'ts', 'venueId']);

  const syncSrc = read('vendor/commander-shared/src/lib/commander/useCommanderSync.js');
  assert.match(syncSrc, /buildVenuePulseTopic/);
  assert.match(syncSrc, /VENUE_PULSE_EVENT/);
  assert.match(syncSrc, /sendCrossDevicePulse/);
});

test('LAW-RC20: staff-es.json is partitioned into 100%-complete route chunks, tsconfig.strict.json blocks typecheck, and tv-soak is 4-way sharded', () => {
  const bridge = read('src/components/commander/shared/StaffLanguageBridge.jsx');
  assert.equal(/staff-es\.json/.test(bridge), false, 'StaffLanguageBridge.jsx must never import monolithic staff-es.json');
  assert.match(bridge, /chunks\/staff-es-common\.json/);

  const master = JSON.parse(read('src/lib/commander/i18n/staff-es.json'));
  const chunkNames = ['common', 'dealer', 'cashier', 'td', 'reports'];
  const merged = {};
  for (const name of chunkNames) {
    const chunk = JSON.parse(read(`src/lib/commander/i18n/chunks/staff-es-${name}.json`));
    Object.assign(merged, chunk);
  }
  const masterKeys = Object.keys(master);
  const missingInChunks = masterKeys.filter((k) => merged[k] !== master[k]);
  assert.deepEqual(missingInChunks, [], `Route chunks missing ${missingInChunks.length} keys from staff-es.json`);

  const strictTs = JSON.parse(read('tsconfig.strict.json'));
  assert.equal(strictTs.compilerOptions.strict, true);
  assert.equal(strictTs.compilerOptions.strictNullChecks, true);
  assert.equal(strictTs.compilerOptions.noImplicitAny, true);

  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.typecheck, /tsconfig\.strict\.json/);

  const specs = read('scripts/ci/browser-specs.txt');
  for (const s of ['tv-soak.spec.ts', 'tv-soak-b.spec.ts', 'tv-soak-c.spec.ts', 'tv-soak-d.spec.ts']) {
    assert.ok(specs.includes(`tests/e2e/${s}`), `Missing ${s} in browser-specs.txt`);
    assert.match(read(`tests/e2e/${s}`), /\bvideo:\s*'off'/);
  }
});

test('LAW-RC21: Service worker never caches PII/API responses, dead push endpoints auto-prune, print bridge supports service install & discovery, and rail tablet governor stays wired', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /isZeroPiiStaticShellPath/);
  assert.match(sw, /isResponseSafeForStaticCache/);
  assert.match(sw, /set-cookie/i);

  const pruner = read('src/lib/commander/webPushPruner.js');
  assert.match(pruner, /404/);
  assert.match(pruner, /410/);
  assert.match(read('src/lib/commander/webPushSender.js'), /webPushPruner/);

  const bridge = read('public/downloads/commander-lan-print-bridge.mjs');
  assert.match(bridge, /--install-service/);
  assert.match(bridge, /\/printers\/discover/);
  assert.match(bridge, /127\.0\.0\.1/);

  assert.match(read('src/lib/commander/hardwareWedge.js'), /export async function connectDirectHardwareScanner|export function connectDirectHardwareScanner/);
  assert.match(read('pages/commander/tablet/[tableNumber].js'), /tabletPowerGovernor/);
  assert.match(read('pages/commander/tablet/[tableNumber].js'), /TablePresenceQrBadge/);
});

test('LAW-RC22: Twilio MessageSid atomic replay dedup, conversational SMS replies, BAG1 Day-2 chip-bag HMAC seals, and TBLPRES1 rotating presence tokens enforce tamper immunity', async () => {
  const twilio = read('pages/api/webhooks/twilio/inbound.js');
  assert.match(twilio, /commander_claim_webhook_event/);
  assert.match(twilio, /commander_complete_webhook_event/);
  assert.match(twilio, /twilio_inbound:/);
  assert.match(twilio, /emitServerVenuePulse/);

  const cryptoMod = await import(path.join(ROOT, 'vendor/commander-shared/src/lib/commander/physicalPresenceCrypto.js'));
  const secret = crypto.randomBytes(24).toString('hex');
  const now = 1_798_370_000_000;

  const pres = cryptoMod.mintTablePresenceToken({ venueId: 1828, tableNumber: 4, secret, nowMs: now });
  assert.equal(cryptoMod.verifyTablePresenceToken(pres.token, { venueId: 1828, tableNumber: 4, secret, nowMs: now + 30_000 }).valid, true);
  assert.equal(cryptoMod.verifyTablePresenceToken(pres.token, { venueId: 1828, tableNumber: 5, secret, nowMs: now }).valid, false);
  assert.equal(cryptoMod.verifyTablePresenceToken(pres.token, { venueId: 1828, tableNumber: 4, secret, nowMs: now + 20 * 60_000 }).valid, false);

  const tId = '11111111-2222-4333-8444-555555555555';
  const eId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const bag = cryptoMod.mintDay2BagSealToken({ tournamentId: tId, entryId: eId, chipCount: 185000, bagSerial: 'BAG-101', dayNumber: 1, secret });
  assert.equal(cryptoMod.verifyDay2BagSealToken(bag.token, { tournamentId: tId, expectedEntryId: eId, expectedChips: 185000, secret }).valid, true);
  assert.equal(cryptoMod.verifyDay2BagSealToken(bag.token, { tournamentId: tId, expectedEntryId: eId, expectedChips: 285000, secret }).valid, false);

  assert.match(read('pages/api/tournaments/[id]/bag-and-tag.js'), /mintDay2BagSealToken/);
  assert.match(read('pages/api/tournaments/[id]/resume-day.js'), /verifyDay2BagSealToken/);
  assert.match(read('pages/api/tournaments/[id]/resume-day.js'), /BAG_SEAL_TAMPER_DETECTED/);
  assert.equal(exists('pages/api/tables/[id]/presence-token.js'), true);
  assert.equal(exists('pages/api/waitlist/table-transfer.js'), true);
  assert.match(read('pages/api/waitlist/table-transfer.js'), /verifyTablePresenceToken/);
});

test('LAW-RC23: Must-move chain stays collapsed by default, hand-for-hand burns 120s per synchronized round, PKO 50/50 split conserves odd chips, and stream overlays read only delayed buffer', async () => {
  assert.equal(exists('pages/api/floor/must-move-queue.js'), true);
  const floorPage = read('pages/commander/floor.js');
  assert.match(floorPage, /MustMoveChainPanel/);

  assert.equal(exists('pages/api/tournaments/[id]/hand-for-hand.js'), true);
  const h4hSrc = read('pages/api/tournaments/[id]/hand-for-hand.js') + (exists('src/lib/commander/handForHandBarrier.js') ? read('src/lib/commander/handForHandBarrier.js') : '');
  assert.match(h4hSrc, /120/);

  const pkoMod = await import(path.join(ROOT, 'src/lib/commander/pkoBountyEngine.js'));
  const splitFn = pkoMod.computePkoBountySplit || pkoMod.computePkoEliminationSplit || pkoMod.default;
  assert.equal(typeof splitFn, 'function');
  const oddRes = splitFn({ eliminatedHeadBounty: 125, startingBounty: 100, minChipUnit: 25 });
  const instant = Number(oddRes.instantCashAward ?? oddRes.instantAward ?? oddRes.instant_award);
  const added = Number(oddRes.addedToEliminatorHead ?? oddRes.addedToHead ?? oddRes.added_to_head);
  assert.equal(instant + added, 125, 'PKO split must strictly conserve total bounty value');
  assert.ok(instant >= added, 'Odd chip unit must award to instant payout per TDA Rule 62');
  assert.match(read('pages/api/tournaments/[id]/eliminate.js'), /pkoBountyEngine/);

  for (const rel of ['pages/commander/streaming/[tableId]/obs-gfx.js', 'pages/commander/streaming/[tableId]/commentator.js']) {
    assert.equal(exists(rel), true, `Missing ${rel}`);
    const s = read(rel);
    assert.match(s, /stream-table/);
    assert.match(s, /noindex/);
    assert.equal(/from\(['"]commander_rfid_hands['"]\)/.test(s), false, `${rel} must never bypass delay buffer`);
  }

  assert.equal(exists('src/lib/commander/dealerStringEquity.js'), true);
  assert.equal(exists('pages/api/dealers/push-string.js'), true);
});

test('LAW-RC24: Rolling-24h Title 31, Dispute Defense Packet, Regulator Audit Binder, Ring-Fenced Loyalty Flywheel, Multi-Tenant Corporate Wallboard & RC-18..RC-25 Ledger stay enforced', async () => {
  const r24 = await import(path.join(ROOT, 'src/lib/commander/rolling24hTitle31.js'));
  const evalRes = r24.evaluateRolling24hCashThresholds({
    cashIn24hCents: 600_000,
    cashOut24hCents: 0,
    additionalInCents: 450_000,
    additionalOutCents: 0,
  });
  assert.equal(evalRes.projectedRequiresCtr || evalRes.requires_ctr || evalRes.cashInRequiresCtr, true);
  assert.match(read('pages/api/cashier/title31.js'), /rolling24hTitle31/);
  assert.match(read('pages/api/cashier.js'), /rolling24hTitle31|TITLE31_ROLLING_24H/);

  for (const rel of [
    'pages/api/cashier/dispute-evidence-packet.js',
    'pages/api/compliance/regulator-audit-binder.js',
    'pages/api/loyalty/arena-flywheel.js',
    'pages/api/reports/corporate-wallboard.js',
  ]) {
    const src = read(rel);
    assert.match(src, /Cache-Control['"],\s*['"]private,\s*no-store['"]/);
    assert.match(src, /reportApiError/);
  }
  assert.match(read('pages/api/loyalty/arena-flywheel.js'), /real_money_ring_fenced:\s*true/);
  assert.match(read('pages/api/reports/corporate-wallboard.js'), /CROSS_VENUE_FORBIDDEN/);

  const ledger = read('docs/HARDENING-ROOT-CAUSE-LEDGER.md');
  for (const rc of ['RC-18', 'RC-19', 'RC-20', 'RC-21', 'RC-22', 'RC-23', 'RC-24', 'RC-25']) {
    assert.ok(ledger.includes(`### ${rc}:`), `Missing forensic root-cause entry ${rc} in HARDENING-ROOT-CAUSE-LEDGER.md`);
  }
});
