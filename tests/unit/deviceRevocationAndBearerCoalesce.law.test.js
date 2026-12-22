/**
 * Wave 4 Device Revocation Single-Flight Cache, Bearer Token `getUser` Coalescer,
 * In-Flight PIN Invalidation Race Fix & Stripe Webhook `stripe_subscription_id`
 * Fallback Law Suite.
 *
 * Forensic Root-Cause Provenance:
 *  1. `0282cecdd` (PR #276, 2026-12-08) & `48144dacb` (PR #418, 2026-12-11):
 *     `checkDeviceCredential` called `readDeviceRevocationState(supabase, venueId, now)`
 *     live on every floor device poll (`x-device-credential`, 15-50 tablets/kiosks/TVs
 *     per room across 30+ endpoints), fetching the entire multi-MB `desk_customization`
 *     JSONB document uncached and uncoalesced on every request.
 *  2. `b964319a4` (PR #1, 2026-05-12) & `1578f1990` (PR #785, 2026-12-19):
 *     PR #785 added `_staffVerifyCache` inside `requireStaff` and `verifyStaffSession`,
 *     but `getUser(req, res)` still called `getAdminClient().auth.getUser(token)` over
 *     HTTP to Supabase GoTrue uncached and uncoalesced on every Bearer request before
 *     `requireStaff` ever reached `_staffVerifyCache`.
 *  3. `1578f1990` (PR #785, 2026-12-19) & `b2fbc95bc` / `7825981d6` (PR #193):
 *     - In `auth.js`, `verifyStaffSession` Path 1 seeded in-flight `pin:<staffId>`
 *       metadata with `userIds: Set {}` (`size === 0` until the DB row returned), so
 *       `invalidateCommanderStaffCache({ userId })` without `staffId`/`venueId` failed
 *       to detach the in-flight PIN promise, letting a post-invalidation caller share
 *       stale pre-invalidation results.
 *     - In `pages/api/webhooks/stripe/events.js`, `handleSubscriptionUpdate` and
 *       `handleSubscriptionCancelled` returned early on `if (!metadata?.venue_id) return;`
 *       before querying `commander_subscriptions` by `stripe_subscription_id`, silently
 *       dropping Stripe Billing Portal / Admin updates lacking subscription metadata
 *       and skipping `invalidateCommanderStaffCache`.
 */
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import Stripe from 'stripe';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/clubAccountLink', () => ({
  ensureVenueSocialPage: vi.fn(async () => ({ ok: true })),
}));

const deviceCred = await import('../../src/lib/commander/deviceCredential.js');
const deskWrite = await import('../../src/lib/commander/deskCustomizationWrite.js');
const auth = await import('../../src/lib/commander/auth.js');
const { default: stripeWebhookHandler } = await import('../../pages/api/webhooks/stripe/events.js');

const ROOT = path.resolve(import.meta.dirname, '../..');
const VENUE_A = 101;
const VENUE_B = 202;
const OWNER_USER = '11111111-1111-4111-8111-111111111111';
const MANAGER_USER = '22222222-2222-4222-8222-222222222222';
const SUB_ONLY_OWNER = '33333333-3333-4333-8333-333333333333';
const FLOOR_LINKED_USER = '44444444-4444-4444-8444-444444444444';

function makeJwtToken(claims = {}) {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: MANAGER_USER,
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...claims,
    })
  ).toString('base64url');
  const sig = crypto.randomBytes(32).toString('base64url');
  return `${header}.${payload}.${sig}`;
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(p) {
      this.body = p;
      this.headersSent = true;
      return this;
    },
  };
}

function installDeskPatchRpc(db) {
  db.rpcHandlers.fn_commander_desk_patch = ({ p_venue_id, p_path, p_value, p_expected_updated_at }) => {
    const rows = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
    let row = rows.find((r) => String(r.venue_id) === String(p_venue_id));
    if (p_expected_updated_at) {
      if (!row || String(row.updated_at || '') !== String(p_expected_updated_at)) {
        return { data: { ok: false, reason: 'desk_changed' }, error: null };
      }
    }
    const nextUpdatedAt = new Date(Date.now() + Math.floor(Math.random() * 1000) + 1).toISOString();
    if (!row) {
      row = { venue_id: p_venue_id, desk_customization: {}, updated_at: nextUpdatedAt };
      rows.push(row);
    }
    const desk = row.desk_customization && typeof row.desk_customization === 'object'
      ? JSON.parse(JSON.stringify(row.desk_customization))
      : {};
    if (p_path.length === 1) {
      if (p_value === null) delete desk[p_path[0]];
      else desk[p_path[0]] = p_value;
    } else if (p_path.length === 2) {
      const parent = desk[p_path[0]] && typeof desk[p_path[0]] === 'object' ? { ...desk[p_path[0]] } : {};
      if (p_value === null) delete parent[p_path[1]];
      else parent[p_path[1]] = p_value;
      desk[p_path[0]] = parent;
    }
    row.desk_customization = desk;
    row.updated_at = nextUpdatedAt;
    return { data: { ok: true, updated_at: nextUpdatedAt }, error: null };
  };
}

let tableReads;
let queryDelayMs;
let failTables;
let goTrueCalls;
let goTrueDelayMs;

function seedHarness() {
  tableReads = {
    commander_venue_settings: 0,
    commander_staff: 0,
    commander_subscriptions: 0,
  };
  queryDelayMs = 0;
  failTables = new Set();
  goTrueCalls = 0;
  goTrueDelayMs = 0;

  const hugeBlob = 'X'.repeat(512 * 1024); // 512 KB synthetic desk_customization bloat

  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Alpha Poker Room', commander_tier: 'club', commander_enabled: true, claimed_by: OWNER_USER },
      { id: VENUE_B, name: 'Bravo Poker Room', commander_tier: 'charity', commander_enabled: true, claimed_by: SUB_ONLY_OWNER },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        updated_at: '2026-12-21T12:00:00.000Z',
        desk_customization: {
          heavy_slides_blob: hugeBlob,
          tc_config: {
            device_credential_version: 2,
            revoked_table_versions: {},
            revoked_device_ids: {},
          },
        },
      },
      {
        venue_id: VENUE_B,
        updated_at: '2026-12-21T12:00:00.000Z',
        desk_customization: {
          tc_config: {
            device_credential_version: 1,
            revoked_table_versions: {},
            revoked_device_ids: {},
          },
        },
      },
    ],
    commander_staff: [
      staffRow('staff-owner-a', VENUE_A, 'owner', {
        user_id: OWNER_USER,
        linked_user_id: OWNER_USER,
        permissions: { manage_staff: true },
      }),
      staffRow('staff-mgr-a', VENUE_A, 'manager', {
        user_id: MANAGER_USER,
        linked_user_id: MANAGER_USER,
        permissions: { manage_staff: true },
      }),
      staffRow('staff-floor-linked', VENUE_A, 'floor', {
        user_id: FLOOR_LINKED_USER,
        linked_user_id: FLOOR_LINKED_USER,
        permissions: { manage_waitlist: true },
      }),
    ],
    commander_subscriptions: [
      {
        id: 'sub-row-a',
        venue_id: VENUE_A,
        owner_id: OWNER_USER,
        tier: 'club',
        status: 'active',
        stripe_subscription_id: 'sub_live_venue_a',
      },
      {
        id: 'sub-row-b',
        venue_id: VENUE_B,
        owner_id: SUB_ONLY_OWNER,
        tier: 'charity',
        status: 'active',
        stripe_subscription_id: 'sub_live_venue_b',
      },
    ],
  });

  installDeskPatchRpc(db);
  db.rpcHandlers.claim_stripe_webhook_event = () => ({ data: { claimed: true, state: 'processing' }, error: null });
  db.rpcHandlers.complete_stripe_webhook_event = () => ({ data: { ok: true }, error: null });

  const origGetUser = db.client.auth.getUser.bind(db.client.auth);
  db.client.auth.getUser = async (token) => {
    goTrueCalls += 1;
    if (goTrueDelayMs > 0) {
      await new Promise((r) => setTimeout(r, goTrueDelayMs));
    }
    return origGetUser(token);
  };

  const rawFrom = db.client.from;
  db.client.from = (table) => {
    const builder = rawFrom(table);
    let op = 'select';
    for (const writeOp of ['insert', 'update', 'upsert', 'delete']) {
      const origWrite = builder[writeOp];
      if (typeof origWrite === 'function') {
        builder[writeOp] = (...a) => {
          op = writeOp;
          return origWrite.apply(builder, a);
        };
      }
    }

    const wrapTerminal = (origFn) => (...args) => {
      const isSelect = op === 'select';
      if (isSelect && Object.prototype.hasOwnProperty.call(tableReads, table)) {
        tableReads[table] += 1;
      }
      if (isSelect && failTables.has(table)) {
        const errRes = { data: null, error: { message: `${table} transient read failure` } };
        return {
          then: (ok, bad) =>
            (queryDelayMs > 0
              ? new Promise((r) => setTimeout(() => r(errRes), queryDelayMs))
              : Promise.resolve(errRes)
            ).then(ok, bad),
        };
      }
      const next = origFn.apply(builder, args);
      if (!isSelect || queryDelayMs <= 0) return next;
      return {
        then: (ok, bad) =>
          new Promise((resolve, reject) => {
            setTimeout(() => Promise.resolve(next).then(resolve, reject), queryDelayMs);
          }).then(ok, bad),
      };
    };

    const origMaybeSingle = builder.maybeSingle;
    builder.maybeSingle = (...a) => wrapTerminal(origMaybeSingle)(...a);
    const origThen = builder.then;
    builder.then = (ok, bad) => wrapTerminal(() => ({ then: origThen.bind(builder) }))().then(ok, bad);
    return builder;
  };

  if (typeof auth.clearCommanderStaffCacheForTests === 'function') {
    auth.clearCommanderStaffCacheForTests();
  }
  if (typeof deviceCred.clearDeviceRevocationCacheForTests === 'function') {
    deviceCred.clearDeviceRevocationCacheForTests();
  }
}

beforeEach(() => {
  vi.useRealTimers();
  seedHarness();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('1. Bounded 15s single-flight device revocation cache (deviceCredential.js & deskCustomizationWrite.js)', () => {
  it('exports revocation cache constants and invalidation helpers while keeping readDeviceRevocationState live', async () => {
    expect(deviceCred.DEVICE_REVOCATION_CACHE_TTL_MS).toBe(15_000);
    expect(deviceCred.DEVICE_REVOCATION_CACHE_MAX_ENTRIES).toBe(512);
    expect(typeof deviceCred.readDeviceRevocationStateCached).toBe('function');
    expect(typeof deviceCred.invalidateDeviceRevocationCache).toBe('function');
    expect(typeof deviceCred.clearDeviceRevocationCacheForTests).toBe('function');

    // readDeviceRevocationState MUST remain 100% live and return `row` with `updated_at`
    const live1 = await deviceCred.readDeviceRevocationState(harness.client(), VENUE_A);
    const live2 = await deviceCred.readDeviceRevocationState(harness.client(), VENUE_A);
    expect(live1.row?.updated_at).toBe('2026-12-21T12:00:00.000Z');
    expect(live2.row?.updated_at).toBe('2026-12-21T12:00:00.000Z');
    expect(tableReads.commander_venue_settings).toBe(2);
  });

  it('coalesces 16 concurrent checkDeviceCredential requests into 1 DB query and rejects forged/expired HMAC tokens with 0 DB queries', async () => {
    const now = Date.now();
    const expiredToken = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 1,
      version: 2,
      issued_at: now - deviceCred.DEVICE_CREDENTIAL_TTL_MS - 5_000,
    });
    const pairingCode = deviceCred.signPairingCode({
      venueId: VENUE_A,
      tableNumber: 1,
      deviceId: 'ipad-table-1',
      version: 2,
      now,
    });
    const validTokens = Array.from({ length: 16 }, (_, idx) =>
      deviceCred.signDeviceCredential({
        kind: 'tablet',
        venue_id: VENUE_A,
        table_number: (idx % 8) + 1,
        version: 2,
        issued_at: now - 1000,
        pairing_id: `pad_wave4_${idx + 1}`,
      })
    );
    const tamperedToken = `${validTokens[0].split('.')[0]}.forgedSignatureBytes123456`;

    // Synchronous HMAC/TTL rejection: 0 DB queries
    for (const bad of ['', 'garbage', tamperedToken, expiredToken, pairingCode]) {
      const res = await deviceCred.checkDeviceCredential(bad, harness.client(), { now });
      expect(res.error?.status).toBe(401);
      expect(res.error?.code).toBe('DEVICE_CREDENTIAL_INVALID');
    }
    expect(tableReads.commander_venue_settings).toBe(0);

    // 16 concurrent valid tablet polls for VENUE_A -> 1 single-flight DB query
    queryDelayMs = 20;
    const verdicts = await Promise.all(
      validTokens.map((tok) => deviceCred.checkDeviceCredential(tok, harness.client(), { now }))
    );
    for (let i = 0; i < 16; i += 1) {
      expect(verdicts[i].error).toBeUndefined();
      expect(verdicts[i].device?.pairing_id).toBe(`pad_wave4_${i + 1}`);
    }
    expect(tableReads.commander_venue_settings).toBe(1);

    // Subsequent polls within 15s TTL -> 0 additional DB queries
    queryDelayMs = 0;
    for (let i = 0; i < 5; i += 1) {
      const hit = await deviceCred.checkDeviceCredential(validTokens[i], harness.client(), { now: now + 5_000 });
      expect(hit.error).toBeUndefined();
    }
    expect(tableReads.commander_venue_settings).toBe(1);

    // Advancing past 15s TTL -> re-queries DB
    const afterExpiry = await deviceCred.checkDeviceCredential(validTokens[0], harness.client(), {
      now: now + 15_001,
    });
    expect(afterExpiry.error).toBeUndefined();
    expect(tableReads.commander_venue_settings).toBe(2);
  });

  it('never retains row / multi-MB desk_customization in cache, defensively clones state, never caches errors, isolates distinct mock clients, and enforces 512 LRU ceiling', async () => {
    const now = Date.now();
    const snap = await deviceCred.readDeviceRevocationStateCached(harness.client(), VENUE_A, now);
    expect(snap.error).toBeUndefined();
    expect(snap).toEqual({
      version: 2,
      revoked_table_versions: {},
      revoked_device_ids: {},
    });
    expect('row' in snap).toBe(false);
    expect('desk_customization' in snap).toBe(false);

    // Mutating the returned snapshot must never poison subsequent cached reads
    snap.version = 999;
    snap.revoked_device_ids.pad_poison = new Date(now).toISOString();
    const snap2 = await deviceCred.readDeviceRevocationStateCached(harness.client(), VENUE_A, now + 100);
    expect(snap2.version).toBe(2);
    expect(snap2.revoked_device_ids).toEqual({});
    expect(tableReads.commander_venue_settings).toBe(1);

    // Distinct mock supabase clients never leak cached revocation state across tests
    let mockClientReads = 0;
    const customMockSupabase = {
      from() {
        mockClientReads += 1;
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return {
              data: {
                venue_id: VENUE_A,
                desk_customization: { tc_config: { device_credential_version: 77 } },
                updated_at: '2026-12-21T13:00:00.000Z',
              },
              error: null,
            };
          },
        };
      },
    };
    const isolatedSnap = await deviceCred.readDeviceRevocationStateCached(customMockSupabase, VENUE_A, now + 100);
    expect(isolatedSnap.version).toBe(77);
    expect(mockClientReads).toBe(1);

    // Transient DB read errors fail closed (503) and are NEVER cached
    deviceCred.clearDeviceRevocationCacheForTests();
    failTables.add('commander_venue_settings');
    const tok = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 1,
      version: 2,
      issued_at: now,
    });
    const failedCheck = await deviceCred.checkDeviceCredential(tok, harness.client(), { now });
    expect(failedCheck.error?.status).toBe(503);
    expect(failedCheck.error?.code).toBe('DEVICE_CHECK_UNAVAILABLE');

    failTables.delete('commander_venue_settings');
    const recoveredCheck = await deviceCred.checkDeviceCredential(tok, harness.client(), { now: now + 10 });
    expect(recoveredCheck.error).toBeUndefined();
    expect(recoveredCheck.device?.venue_id).toBe(String(VENUE_A));

    // Bounded LRU cap at 512 entries
    let bulkReads = 0;
    const bulkMock = {
      from() {
        bulkReads += 1;
        let queriedVenue = null;
        return {
          select() { return this; },
          eq(_col, v) { queriedVenue = v; return this; },
          async maybeSingle() {
            return {
              data: {
                venue_id: queriedVenue,
                desk_customization: { tc_config: { device_credential_version: 1 } },
              },
              error: null,
            };
          },
        };
      },
    };
    deviceCred.clearDeviceRevocationCacheForTests();
    for (let v = 1; v <= 520; v += 1) {
      await deviceCred.readDeviceRevocationStateCached(bulkMock, v, now);
    }
    expect(bulkReads).toBe(520);
    // Entry 520 (MRU) hits cache (0 reads), while Entry 1 (evicted LRU) re-queries (1 read)
    await deviceCred.readDeviceRevocationStateCached(bulkMock, 520, now + 100);
    expect(bulkReads).toBe(520);
    await deviceCred.readDeviceRevocationStateCached(bulkMock, 1, now + 100);
    expect(bulkReads).toBe(521);
  });

  it('immediately invalidates cached revocation state on revokeSingleDeviceCredential, revokeTableDeviceCredentials, raiseDeviceCredentialVersion, deskCustomizationWrite, and mid-flight invalidation', async () => {
    const now = Date.now();
    const tok1 = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 3,
      version: 2,
      issued_at: now - 1000,
      pairing_id: 'pad_revoke_single',
    });
    const tok2 = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 3,
      version: 2,
      issued_at: now - 1000,
      pairing_id: 'pad_revoke_table',
    });
    const tok3 = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 4,
      version: 2,
      issued_at: now - 1000,
      pairing_id: 'pad_other_table',
    });

    // Warm cache
    expect((await deviceCred.checkDeviceCredential(tok1, harness.client(), { now })).device?.pairing_id).toBe('pad_revoke_single');
    expect(tableReads.commander_venue_settings).toBe(1);

    // 1. revokeSingleDeviceCredential immediately evicts cache -> tok1 rejected <1ms later
    const revSingle = await deviceCred.revokeSingleDeviceCredential(harness.client(), VENUE_A, 'pad_revoke_single', { now });
    expect(revSingle.error).toBeUndefined();
    const afterSingle = await deviceCred.checkDeviceCredential(tok1, harness.client(), { now: now + 1 });
    expect(afterSingle.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(afterSingle.revokeReason).toBe('device');
    // Sibling tablet at same table still valid (and re-populates cache)
    expect((await deviceCred.checkDeviceCredential(tok2, harness.client(), { now: now + 1 })).error).toBeUndefined();

    // 2. revokeTableDeviceCredentials immediately evicts cache -> tok2 rejected <1ms later
    const revTable = await deviceCred.revokeTableDeviceCredentials(harness.client(), VENUE_A, 3, { now: now + 2 });
    expect(revTable.error).toBeUndefined();
    const afterTable = await deviceCred.checkDeviceCredential(tok2, harness.client(), { now: now + 3 });
    expect(afterTable.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(afterTable.revokeReason).toBe('table');
    // Tablet at table 4 still valid (and re-populates cache)
    expect((await deviceCred.checkDeviceCredential(tok3, harness.client(), { now: now + 3 })).error).toBeUndefined();

    // 3. raiseDeviceCredentialVersion immediately evicts cache -> tok3 rejected <1ms later
    const raised = await deviceCred.raiseDeviceCredentialVersion(harness.client(), VENUE_A);
    expect(raised.version).toBe(3);
    const afterRaise = await deviceCred.checkDeviceCredential(tok3, harness.client(), { now: now + 4 });
    expect(afterRaise.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(afterRaise.revokeReason).toBe('version');

    // 4. Direct setDeskKey via deskCustomizationWrite (fn_commander_desk_patch) immediately evicts cache
    const tokV3 = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 5,
      version: 3,
      issued_at: now,
      pairing_id: 'pad_v3_live',
    });
    expect((await deviceCred.checkDeviceCredential(tokV3, harness.client(), { now: now + 5 })).error).toBeUndefined();
    const readsBeforeDeskKey = tableReads.commander_venue_settings;
    const patchRes = await deskWrite.setDeskKey(harness.client(), {
      venueId: VENUE_A,
      path: ['tc_config', 'device_credential_version'],
      value: 4,
    });
    expect(patchRes.ok).toBe(true);
    const afterDeskWrite = await deviceCred.checkDeviceCredential(tokV3, harness.client(), { now: now + 6 });
    expect(afterDeskWrite.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');
    expect(tableReads.commander_venue_settings).toBe(readsBeforeDeskKey + 1);

    // 5. Mid-flight invalidation coherency: an in-flight pre-revocation read must NOT repopulate cache
    const tokV4 = deviceCred.signDeviceCredential({
      kind: 'tablet',
      venue_id: VENUE_A,
      table_number: 6,
      version: 4,
      issued_at: now,
      pairing_id: 'pad_midflight',
    });
    let releaseSlowRead;
    const slowGate = new Promise((r) => { releaseSlowRead = r; });
    let currentDbVersion = 4;
    let customReads = 0;
    let firstReadStarted = false;
    const slowClient = {
      from() {
        customReads += 1;
        const myReadNum = customReads;
        const snapshotVersion = currentDbVersion;
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            if (myReadNum === 1) {
              firstReadStarted = true;
              await slowGate;
            }
            return {
              data: {
                venue_id: VENUE_A,
                desk_customization: { tc_config: { device_credential_version: snapshotVersion } },
              },
              error: null,
            };
          },
        };
      },
    };

    const inFlightCheck = deviceCred.checkDeviceCredential(tokV4, slowClient, { now: now + 10 });
    await vi.waitFor(() => expect(firstReadStarted).toBe(true));

    // Room bumps version to 5 and invalidates cache WHILE first read (version=4) is still in flight
    currentDbVersion = 5;
    deviceCred.invalidateDeviceRevocationCache(VENUE_A);

    // Post-invalidation caller must NOT attach to the stale in-flight promise
    const postInvalidationCheck = await deviceCred.checkDeviceCredential(tokV4, slowClient, { now: now + 11 });
    expect(postInvalidationCheck.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    // Now let the slow pre-invalidation read finish; it must NOT overwrite cache with stale version=4
    releaseSlowRead();
    await inFlightCheck;

    const subsequentCheck = await deviceCred.checkDeviceCredential(tokV4, slowClient, { now: now + 12 });
    expect(subsequentCheck.error?.code).toBe('DEVICE_CREDENTIAL_REVOKED');

    // 6. renewTvHeartbeatCredential revalidates LIVE before minting a 180-day token even when 15s cache is warm
    const nearExpiryIssuedAt = now - deviceCred.DEVICE_CREDENTIAL_TTL_MS + 24 * 60 * 60 * 1000;
    const tvTok = deviceCred.signDeviceCredential({
      kind: 'tv',
      venue_id: VENUE_B,
      device_id: 'tv-wall-wave4',
      pairing_id: 'tvpair_wave4',
      version: 1,
      issued_at: nearExpiryIssuedAt,
    });
    const warmTv = await deviceCred.checkDeviceCredential(tvTok, harness.client(), { now });
    expect(warmTv.error).toBeUndefined();
    // Simulate a cross-instance revocation committed directly to DB without local cache invalidation
    const settingsB = harness.db.tables.commander_venue_settings.find((r) => r.venue_id === VENUE_B);
    settingsB.desk_customization.tc_config.device_credential_version = 2;
    const renewalAttempt = await deviceCred.renewTvHeartbeatCredential(
      { headers: { 'x-device-credential': tvTok } },
      { kind: 'device', device: warmTv.device, venue_id: String(VENUE_B) },
      'tv-wall-wave4',
      harness.client(),
      now + 50
    );
    expect(renewalAttempt).toBeNull();
  });

  it('static law: every writer of device revocation state, fn_commander_desk_patch, or non-empty commander_venue_settings.desk_customization invokes invalidateDeviceRevocationCache', () => {
    function walkJsFiles(dir, acc = []) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkJsFiles(full, acc);
        else if (/\.(js|mjs|ts)$/.test(entry.name)) acc.push(full);
      }
      return acc;
    }

    const candidates = [
      ...walkJsFiles(path.join(ROOT, 'src/lib/commander')),
      ...walkJsFiles(path.join(ROOT, 'pages/api')),
    ];

    const deskWriters = [];
    for (const fullPath of candidates) {
      const rel = path.relative(ROOT, fullPath).replace(/\\/g, '/');
      const src = fs.readFileSync(fullPath, 'utf8');
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');

      const callsDeskPatchRpc = /rpc\(\s*['"]fn_commander_desk_patch['"]/.test(code);
      const mutatesRevocationKeysDirectly =
        /path:\s*\[\s*['"]tc_config['"]\s*,\s*['"](?:device_credential_version|revoked_table_versions|revoked_device_ids)['"]\s*\]/.test(code);
      const writesNonEmptyDeskCustomizationDirectly =
        /from\(\s*['"]commander_venue_settings['"]\s*\)[\s\S]{0,260}?\.(?:insert|update|upsert)\s*\(\s*\{[\s\S]{0,220}?desk_customization:\s*(?!\{\s*\})/.test(code);

      if (callsDeskPatchRpc || mutatesRevocationKeysDirectly || writesNonEmptyDeskCustomizationDirectly) {
        deskWriters.push(rel);
        expect(
          code,
          `${rel} writes commander_venue_settings.desk_customization / device revocation state and MUST invoke invalidateDeviceRevocationCache(...)`
        ).toMatch(/\binvalidateDeviceRevocationCache\s*\(/);
      }
    }

    expect(deskWriters).toContain('src/lib/commander/deskCustomizationWrite.js');
    expect(deskWriters).toContain('src/lib/commander/deviceCredential.js');

    // Client-bundle safety: deskCustomizationWrite.js and deviceRevocationCache.js
    // must never import Node `crypto` or `deviceCredential.js`, preventing
    // `crypto-browserify` from entering any client Webpack chunk.
    for (const browserSafeRel of [
      'src/lib/commander/deviceRevocationCache.js',
      'src/lib/commander/deskCustomizationWrite.js',
    ]) {
      const browserSafeSrc = fs.readFileSync(path.join(ROOT, browserSafeRel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(browserSafeSrc, `${browserSafeRel} must stay free of Node crypto`).not.toMatch(/from\s+['"](?:node:)?crypto['"]/);
      expect(browserSafeSrc, `${browserSafeRel} must not import deviceCredential`).not.toMatch(/from\s+['"]\.\/deviceCredential(?:\.js)?['"]/);
    }
  });
});

describe('2. Bounded 15s single-flight Bearer token getUser coalescer & cache (auth.js)', () => {
  it('coalesces 12 concurrent Bearer getUser / requireStaff calls into 1 GoTrue auth.getUser call and serves cached clones within 15s', async () => {
    expect(auth.BEARER_USER_CACHE_TTL_MS).toBe(15_000);
    expect(auth.BEARER_USER_CACHE_MAX_ENTRIES).toBe(512);

    const jwt = makeJwtToken({ sub: MANAGER_USER, exp: Math.floor(Date.now() / 1000) + 3600 });
    harness.db.users[jwt] = {
      id: MANAGER_USER,
      email: 'manager@alpha.invalid',
      user_metadata: { role_hint: 'manager' },
    };

    goTrueDelayMs = 20;
    queryDelayMs = 15;

    const results = await Promise.all(
      Array.from({ length: 12 }, () => {
        const req = { headers: { Authorization: `Bearer ${jwt}` } };
        const res = makeRes();
        return auth.requireStaff(req, res, VENUE_A);
      })
    );

    for (const staff of results) {
      expect(staff?.id).toBe('staff-mgr-a');
    }
    expect(goTrueCalls).toBe(1);
    expect(tableReads.commander_staff).toBe(1);

    // Defensive clone proof on getUser: mutating returned user object never poisons cache
    goTrueDelayMs = 0;
    const u1 = await auth.getUser({ headers: { authorization: `Bearer ${jwt}` } }, makeRes());
    expect(u1?.id).toBe(MANAGER_USER);
    u1.email = 'tampered@evil.invalid';
    u1.user_metadata.role_hint = 'tampered';

    const u2 = await auth.getUser({ headers: { authorization: `Bearer ${jwt}` } }, makeRes());
    expect(u2?.email).toBe('manager@alpha.invalid');
    expect(u2?.user_metadata?.role_hint).toBe('manager');
    expect(goTrueCalls).toBe(1);
  });

  it('caps Bearer cache entry lifetime strictly at JWT exp (never outliving exp by even 1ms), never caches errors/null, and evicts on invalidateCommanderStaffCache({ userId })', async () => {
    const baseNow = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);

    // Token expires in 3 seconds (exp = floor(baseNow/1000) + 3), much shorter than 15s TTL
    const expSec = Math.floor(baseNow / 1000) + 3;
    const expMs = expSec * 1000;
    const shortJwt = makeJwtToken({ sub: MANAGER_USER, exp: expSec });
    const ownerJwt = makeJwtToken({ sub: OWNER_USER, exp: expSec + 3600 });

    harness.db.users[shortJwt] = { id: MANAGER_USER, email: 'mgr@alpha.invalid' };
    harness.db.users[ownerJwt] = { id: OWNER_USER, email: 'owner@alpha.invalid' };

    expect((await auth.getUser({ headers: { authorization: `Bearer ${shortJwt}` } }, makeRes()))?.id).toBe(MANAGER_USER);
    expect((await auth.getUser({ headers: { authorization: `Bearer ${ownerJwt}` } }, makeRes()))?.id).toBe(OWNER_USER);
    expect(goTrueCalls).toBe(2);

    // 1ms BEFORE expMs -> still served from cache (0 GoTrue calls)
    vi.setSystemTime(expMs - 1);
    expect((await auth.getUser({ headers: { authorization: `Bearer ${shortJwt}` } }, makeRes()))?.id).toBe(MANAGER_USER);
    expect(goTrueCalls).toBe(2);

    // Exactly AT expMs (and +1ms past expMs) -> NEVER served from cache; re-verifies with GoTrue
    delete harness.db.users[shortJwt]; // GoTrue now rejects expired token
    vi.setSystemTime(expMs);
    const expiredAtBoundary = await auth.getUser({ headers: { authorization: `Bearer ${shortJwt}` } }, makeRes());
    expect(expiredAtBoundary).toBeNull();
    expect(goTrueCalls).toBe(3);

    // Errors / null users are NEVER cached: re-registering token immediately succeeds on next call
    const badJwt = makeJwtToken({ sub: 'nobody', exp: expSec + 3600 });
    expect(await auth.getUser({ headers: { authorization: `Bearer ${badJwt}` } }, makeRes())).toBeNull();
    expect(goTrueCalls).toBe(4);
    harness.db.users[badJwt] = { id: FLOOR_LINKED_USER, email: 'floor@alpha.invalid' };
    expect((await auth.getUser({ headers: { authorization: `Bearer ${badJwt}` } }, makeRes()))?.id).toBe(FLOOR_LINKED_USER);
    expect(goTrueCalls).toBe(5);

    // invalidateCommanderStaffCache({ userId: OWNER_USER }) evicts OWNER_USER Bearer entry while keeping FLOOR_LINKED_USER cached
    auth.invalidateCommanderStaffCache({ userId: OWNER_USER });
    expect((await auth.getUser({ headers: { authorization: `Bearer ${badJwt}` } }, makeRes()))?.id).toBe(FLOOR_LINKED_USER);
    expect(goTrueCalls).toBe(5); // FLOOR_LINKED_USER still cached

    expect((await auth.getUser({ headers: { authorization: `Bearer ${ownerJwt}` } }, makeRes()))?.id).toBe(OWNER_USER);
    expect(goTrueCalls).toBe(6); // OWNER_USER re-verified with GoTrue
  });
});

describe('3. In-flight PIN selector race (auth.js) & Stripe webhook stripe_subscription_id fallback (events.js)', () => {
  it('detaches an in-flight pin:<staffId> query when invalidateCommanderStaffCache({ userId }) is called without staffId/venueId', async () => {
    const pinSession = auth.signStaffSession({
      id: 'staff-floor-linked',
      venue_id: VENUE_A,
      role: 'floor',
    });

    let releaseFirstPinRead;
    const firstPinGate = new Promise((r) => { releaseFirstPinRead = r; });
    let pinReads = 0;
    let firstPinStarted = false;

    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      const b = baseFrom(table);
      if (table !== 'commander_staff') return b;
      const origMaybe = b.maybeSingle;
      b.maybeSingle = (...args) => {
        pinReads += 1;
        const readNum = pinReads;
        const resPromise = Promise.resolve(origMaybe.apply(b, args));
        if (readNum === 1) {
          firstPinStarted = true;
          return {
            then: (ok, bad) => firstPinGate.then(() => resPromise).then(ok, bad),
          };
        }
        return resPromise;
      };
      return b;
    };

    // Start Request 1 (pre-invalidation PIN session lookup, snapshotting active staff row once released, or holding pre-mutation)
    // Snapshot the active row before deactivating so Request 1's pre-mutation DB read would return is_active: true!
    const staffTable = harness.db.tables.commander_staff;
    const targetIdx = staffTable.findIndex((s) => s.id === 'staff-floor-linked');
    const preMutationSnapshot = { ...staffTable[targetIdx] };

    // Override first read to return the pre-mutation snapshot (simulating Postgres MVCC snapshot started before UPDATE)
    pinReads = 0;
    firstPinStarted = false;
    harness.db.client.from = (table) => {
      const b = baseFrom(table);
      if (table !== 'commander_staff') return b;
      const origMaybe = b.maybeSingle;
      b.maybeSingle = (...args) => {
        pinReads += 1;
        const readNum = pinReads;
        if (readNum === 1) {
          firstPinStarted = true;
          return {
            then: (ok, bad) =>
              firstPinGate.then(() => ({ data: preMutationSnapshot, error: null })).then(ok, bad),
          };
        }
        return origMaybe.apply(b, args);
      };
      return b;
    };

    const req1Promise = auth.verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(pinSession) },
    });
    await vi.waitFor(() => expect(firstPinStarted).toBe(true));

    // Deactivate the linked user in DB and call invalidateCommanderStaffCache({ userId }) ONLY (no staffId/venueId)
    staffTable[targetIdx].is_active = false;
    auth.invalidateCommanderStaffCache({ userId: FLOOR_LINKED_USER });

    // Request 2 arrives AFTER invalidation while Request 1 is STILL in flight:
    // Request 2 MUST NOT share Request 1's pre-invalidation PIN promise!
    const req2Result = await auth.verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(pinSession) },
    });
    expect(req2Result.error?.status).toBe(401);
    expect(req2Result.error?.code).toBe('INVALID_STAFF');
    expect(pinReads).toBe(2);

    // Release Request 1 and verify cache remains unpoisoned afterward
    releaseFirstPinRead();
    await req1Promise;

    const req3Result = await auth.verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(pinSession) },
    });
    expect(req3Result.error?.status).toBe(401);
    expect(req3Result.error?.code).toBe('INVALID_STAFF');
  });

  it('Stripe webhook handleSubscriptionUpdate and handleSubscriptionCancelled resolve venue_id via stripe_subscription_id when metadata is {} and evict staff cache', async () => {
    const origStripeKey = process.env.STRIPE_SECRET_KEY;
    const origWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const webhookSecret = 'whsec_wave4_subscription_fallback_secret';
    process.env.STRIPE_SECRET_KEY = 'sk_test_wave4_subscription_fallback';
    process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;

    async function deliverStripeWebhook(eventPayload) {
      const raw = JSON.stringify(eventPayload);
      const sig = Stripe.webhooks.generateTestHeaderString({ payload: raw, secret: webhookSecret });
      const req = new EventEmitter();
      req.method = 'POST';
      req.headers = { 'stripe-signature': sig };
      const res = makeRes();
      const pending = stripeWebhookHandler(req, res);
      setImmediate(() => {
        req.emit('data', Buffer.from(raw, 'utf8'));
        req.emit('end');
      });
      await pending;
      return res;
    }

    try {
      // Warm subscription-only owner session cache for VENUE_B (`sub_live_venue_b`, tier='charity')
      const subOwnerSession = auth.signStaffSession({
        user_id: SUB_ONLY_OWNER,
        venue_id: VENUE_B,
        role: 'owner',
      });
      const warm1 = await auth.verifyStaffSession({
        headers: { 'x-staff-session': JSON.stringify(subOwnerSession) },
      });
      expect(warm1.staff?.venue_id).toBe(VENUE_B);
      const subReadsAfterWarm = tableReads.commander_subscriptions;

      // 1. customer.subscription.updated from Billing Portal with metadata: {} -> past_due
      const updRes = await deliverStripeWebhook({
        id: 'evt_wave4_portal_past_due',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_live_venue_b',
            customer: 'cus_portal_b',
            status: 'past_due',
            metadata: {},
          },
        },
      });
      expect(updRes.statusCode).toBe(200);

      const subRowAfterUpd = harness.db.tables.commander_subscriptions.find((s) => s.id === 'sub-row-b');
      const venueRowAfterUpd = harness.db.tables.poker_venues.find((v) => v.id === VENUE_B);
      expect(subRowAfterUpd?.status).toBe('past_due');
      expect(subRowAfterUpd?.tier).toBe('charity'); // preserved existing tier instead of dropping or overwriting to home_game
      expect(venueRowAfterUpd?.commander_enabled).toBe(false);

      // Verify staff cache was immediately evicted (<1ms later, subscription-only owner is rejected!)
      const checkAfterPastDue = await auth.verifyStaffSession({
        headers: { 'x-staff-session': JSON.stringify(subOwnerSession) },
      });
      expect(checkAfterPastDue.error?.status).toBe(401);
      expect(checkAfterPastDue.error?.code).toBe('INVALID_STAFF');
      expect(tableReads.commander_subscriptions).toBeGreaterThan(subReadsAfterWarm);

      // Reactivate via customer.subscription.updated with metadata: {} -> active, then warm cache again
      const reactivateRes = await deliverStripeWebhook({
        id: 'evt_wave4_portal_reactivate',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_live_venue_b',
            customer: 'cus_portal_b',
            status: 'active',
            metadata: {},
          },
        },
      });
      expect(reactivateRes.statusCode).toBe(200);
      expect(harness.db.tables.poker_venues.find((v) => v.id === VENUE_B)?.commander_enabled).toBe(true);
      expect(
        (await auth.verifyStaffSession({ headers: { 'x-staff-session': JSON.stringify(subOwnerSession) } })).staff?.venue_id
      ).toBe(VENUE_B);

      // 2. customer.subscription.deleted with metadata: {} -> cancels DB row, disables venue, and evicts cache!
      const delRes = await deliverStripeWebhook({
        id: 'evt_wave4_portal_deleted',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_live_venue_b',
            metadata: {},
          },
        },
      });
      expect(delRes.statusCode).toBe(200);
      expect(harness.db.tables.commander_subscriptions.find((s) => s.id === 'sub-row-b')?.status).toBe('canceled');
      expect(harness.db.tables.poker_venues.find((v) => v.id === VENUE_B)?.commander_tier).toBe('free');
      expect(harness.db.tables.poker_venues.find((v) => v.id === VENUE_B)?.commander_enabled).toBe(false);

      const checkAfterCancel = await auth.verifyStaffSession({
        headers: { 'x-staff-session': JSON.stringify(subOwnerSession) },
      });
      expect(checkAfterCancel.error?.status).toBe(401);
      expect(checkAfterCancel.error?.code).toBe('INVALID_STAFF');
    } finally {
      if (origStripeKey === undefined) delete process.env.STRIPE_SECRET_KEY;
      else process.env.STRIPE_SECRET_KEY = origStripeKey;
      if (origWebhookSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
      else process.env.STRIPE_WEBHOOK_SECRET = origWebhookSecret;
    }
  });
});
