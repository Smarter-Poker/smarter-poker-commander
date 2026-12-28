/**
 * P6-19: Venue Snapshot Disaster-Recovery End-to-End Dry-Run & Dual-Custody Drill Test
 *
 * Exercises the complete disaster-recovery lifecycle against the real
 * `pages/api/admin/venue-snapshots.js` handler and `src/lib/commander/dualCustody.js`:
 *  1. Baseline capture (`action: 'capture'`) + canonical SHA-256 digest proof
 *  2. Live configuration drift (settings mutated, plan price altered, plan deleted,
 *     new post-snapshot plan added, and tables/promotions changed)
 *  3. Tamper-detection rejection (`409 SNAPSHOT_INTEGRITY_MISMATCH`) on corrupted
 *     `payload_sha256` or mutated `snapshot_payload` (zero writes)
 *  4. Read-only `action: 'preview'` dry-run diff verification (exact field diffs,
 *     will_update / will_insert / kept_not_in_snapshot / not_restored, zero writes)
 *  5. Single-person dual-custody rejection (`403 MANAGER_APPROVAL_REQUIRED` both
 *     without PIN and with self-PIN co-sign when >= 2 supervisors exist)
 *  6. Two-person dual-custody `action: 'restore'` + audit log verification
 *  7. Post-restore state equality & `preview.change_count === 0` proof
 *  8. Solo-owner break-glass self-approval when only 1 active owner is on roster
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
  LIMITS: { read: { kind: 'read' }, write: { kind: 'write' } },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const {
  default: venueSnapshotsHandler,
  computeSnapshotSha256,
  verifySnapshotSha256,
} = await import('../../pages/api/admin/venue-snapshots.js');

const VENUE_ID = 6190;
const OWNER_ID = '11111111-6190-4111-8111-000000000001';
const ADMIN_ID = '22222222-6190-4222-8222-000000000002';
const MANAGER_ID = '33333333-6190-4333-8333-000000000003';
const FLOOR_ID = '44444444-6190-4444-8444-000000000004';

const PLAN_GOLD_ID = 'aaaaaaaa-6190-4111-8111-000000000011';
const PLAN_VIP_ID = 'bbbbbbbb-6190-4111-8111-000000000022';
const PLAN_NEW_ID = 'cccccccc-6190-4111-8111-000000000033';

const ownerStaff = staffRow(OWNER_ID, VENUE_ID, 'owner', { display_name: 'Owner Drill Alpha' });
const adminStaff = staffRow(ADMIN_ID, VENUE_ID, 'admin', { display_name: 'Admin Drill Beta' });
const managerStaff = staffRow(MANAGER_ID, VENUE_ID, 'manager', { display_name: 'Manager Drill CoSign' });
const floorStaff = staffRow(FLOOR_ID, VENUE_ID, 'floor', { display_name: 'Floor Drill ReadOnly' });

beforeEach(() => {
  harness.reset({
    poker_venues: [
      {
        id: VENUE_ID,
        name: 'Lone Star DR Drill Club',
        city: 'Austin',
        state: 'TX',
        timezone: 'America/Chicago',
        is_active: true,
        is_suppressed: false,
      },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        room_open: true,
        time_billing_rate: 12,
        auto_comp_rate: 1.5,
        max_tables: 18,
        max_waitlist_size: 80,
        hard_stop_enabled: true,
        hard_stop_time: '03:45',
        rfid_delay_minutes: 15,
        webpush_first_failover_seconds: 45,
        desk_customization: {
          tc_config: {
            dual_custody_threshold: 500,
          },
        },
      },
    ],
    commander_staff: [
      ownerStaff,
      adminStaff,
      managerStaff,
      floorStaff,
    ],
    commander_tables: [
      { id: 'tbl-6190-1', venue_id: VENUE_ID, table_number: 1, max_seats: 9, status: 'in_use' },
      { id: 'tbl-6190-2', venue_id: VENUE_ID, table_number: 2, max_seats: 9, status: 'available' },
    ],
    commander_games: [
      { id: 'gm-6190-1', venue_id: VENUE_ID, table_id: 'tbl-6190-1', game_type: 'NLH', stakes: '1/3', status: 'running' },
    ],
    commander_membership_plans: [
      {
        id: PLAN_GOLD_ID,
        venue_id: VENUE_ID,
        tier: 'gold',
        name: 'Gold Monthly',
        price_monthly: 59,
        comp_multiplier: 1.25,
        sort_order: 1,
        is_active: true,
      },
      {
        id: PLAN_VIP_ID,
        venue_id: VENUE_ID,
        tier: 'vip',
        name: 'VIP Annual',
        price_yearly: 499,
        comp_multiplier: 2,
        sort_order: 2,
        is_active: true,
      },
    ],
    commander_promotions: [
      { id: 'promo-6190-1', venue_id: VENUE_ID, name: 'Hourly High Hand', prize_amount: 300, is_active: true },
    ],
    commander_venue_snapshots: [],
    commander_audit_logs: [],
  });

  // Wire memoryDb upsert array support for commander_membership_plans onConflict: 'id'
  const origFrom = harness.db.client.from;
  harness.db.client.from = (tableName) => {
    const builder = origFrom(tableName);
    if (tableName === 'commander_membership_plans') {
      const origUpsert = builder.upsert.bind(builder);
      builder.upsert = (payload, options) => {
        if (Array.isArray(payload) && options?.onConflict === 'id') {
          const table = (harness.db.tables.commander_membership_plans = harness.db.tables.commander_membership_plans || []);
          const out = [];
          for (const item of payload) {
            const existing = table.find((r) => String(r.id) === String(item.id));
            if (existing) {
              Object.assign(existing, item);
              out.push({ ...existing });
            } else {
              const copy = { ...item };
              table.push(copy);
              out.push({ ...copy });
            }
          }
          harness.db.writes.push({ table: 'commander_membership_plans', op: 'upsert', payload });
          const done = { data: out, error: null };
          const settled = {
            select: () => settled,
            then: (ok, bad) => Promise.resolve(done).then(ok, bad),
          };
          return settled;
        }
        return origUpsert(payload, options);
      };
    }
    return builder;
  };

  harness.db.rpcHandlers.fn_verify_staff_pin = ({ p_venue_id, p_pin }) => {
    if (String(p_venue_id) !== String(VENUE_ID)) return { data: null, error: null };
    if (p_pin === '9999') return { data: OWNER_ID, error: null };
    if (p_pin === '3333') return { data: MANAGER_ID, error: null };
    if (p_pin === '4444') return { data: FLOOR_ID, error: null };
    return { data: null, error: null };
  };
});

describe('P6-19: Venue Snapshot Disaster-Recovery End-to-End Drill', () => {
  it('executes capture -> config drift -> tamper 409 rejection -> zero-write preview diff -> single-person 403 refusal -> two-person dual-custody restore -> post-restore state equality', async () => {
    // 0. Non-admin roles (floor, manager) cannot capture or list snapshots
    const floorDenied = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(floorStaff),
      body: { venue_id: VENUE_ID, action: 'capture', label: 'Unauthorized Attempt' },
    });
    expect(floorDenied.statusCode).toBe(403);

    // 1. Capture baseline logical venue snapshot as Admin
    const captureRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'capture',
        label: 'Pre-Weekend Championship Baseline',
      },
    });
    expect(captureRes.statusCode).toBe(201);
    const captured = captureRes.body.data.snapshot;
    expect(captured.label).toBe('Pre-Weekend Championship Baseline');
    expect(captured.payload_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(captured.row_counts).toEqual({
      venue_settings: 1,
      tables: 2,
      games: 1,
      membership_plans: 2,
      promotions: 1,
    });

    const storedSnap = harness.db.tables.commander_venue_snapshots[0];
    expect(verifySnapshotSha256(storedSnap.snapshot_payload, storedSnap.payload_sha256)).toBe(true);
    expect(computeSnapshotSha256(storedSnap.snapshot_payload)).toBe(storedSnap.payload_sha256);

    // 2. Simulate accidental live configuration mutation:
    //    - Mutate 3 venue settings
    //    - Mutate Gold plan monthly price (59 -> 199)
    //    - Delete VIP Annual plan (to verify restore re-creates it)
    //    - Insert a brand-new Weekend Pass plan (to verify restore keeps post-snapshot plans)
    //    - Mutate live table status & promotion amount (to verify restore does NOT touch them)
    const liveSettings = harness.db.tables.commander_venue_settings[0];
    liveSettings.time_billing_rate = 45;
    liveSettings.max_waitlist_size = 15;
    liveSettings.hard_stop_enabled = false;

    harness.db.tables.commander_membership_plans = [
      {
        ...harness.db.tables.commander_membership_plans[0],
        price_monthly: 199,
      },
      {
        id: PLAN_NEW_ID,
        venue_id: VENUE_ID,
        tier: 'daily',
        name: 'Post-Snapshot Day Pass',
        price_daily: 15,
        sort_order: 3,
        is_active: true,
      },
    ];
    harness.db.tables.commander_tables[1].status = 'maintenance';
    harness.db.tables.commander_promotions[0].prize_amount = 750;

    // 3. Tamper-detection rejection: corrupt payload_sha256 by 1 hex character
    const validSha = storedSnap.payload_sha256;
    storedSnap.payload_sha256 = (validSha.startsWith('a') ? 'b' : 'a') + validSha.slice(1);
    const writesBeforeTamper = harness.db.writes.length;

    const tamperedPreview = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_ID, action: 'preview', snapshot_id: captured.id },
    });
    expect(tamperedPreview.statusCode).toBe(409);
    expect(tamperedPreview.body.error.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');

    const tamperedRestore = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'restore',
        snapshot_id: captured.id,
        approver_pin: '9999',
      },
    });
    expect(tamperedRestore.statusCode).toBe(409);
    expect(tamperedRestore.body.error.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');
    expect(harness.db.writes.length).toBe(writesBeforeTamper);

    // Restore authentic SHA-256 digest, then test payload-side tampering as well
    storedSnap.payload_sha256 = validSha;
    const origBillingRateInSnap = storedSnap.snapshot_payload.venue_settings.time_billing_rate;
    storedSnap.snapshot_payload.venue_settings.time_billing_rate = 1;
    const payloadTamperedRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'restore',
        snapshot_id: captured.id,
        approver_pin: '9999',
      },
    });
    expect(payloadTamperedRes.statusCode).toBe(409);
    expect(payloadTamperedRes.body.error.code).toBe('SNAPSHOT_INTEGRITY_MISMATCH');
    storedSnap.snapshot_payload.venue_settings.time_billing_rate = origBillingRateInSnap;

    // 4. Read-only `action: 'preview'` dry-run diff verification (zero writes!)
    const writesBeforePreview = harness.db.writes.length;
    const previewRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_ID, action: 'preview', snapshot_id: captured.id },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(harness.db.writes.length).toBe(writesBeforePreview);
    expect(previewRes.body.data.dry_run).toBe(true);
    expect(previewRes.body.data.payload_sha256).toBe(validSha);

    const preview = previewRes.body.data.preview;
    expect(preview.venue_settings.changes).toEqual([
      { field: 'hard_stop_enabled', current: false, snapshot: true },
      { field: 'max_waitlist_size', current: 15, snapshot: 80 },
      { field: 'time_billing_rate', current: 45, snapshot: 12 },
    ]);
    expect(preview.membership_plans.will_update).toEqual([
      {
        id: PLAN_GOLD_ID,
        name: 'Gold Monthly',
        changes: [{ field: 'price_monthly', current: 199, snapshot: 59 }],
      },
    ]);
    expect(preview.membership_plans.will_insert).toEqual([
      { id: PLAN_VIP_ID, name: 'VIP Annual', tier: 'vip' },
    ]);
    expect(preview.membership_plans.kept_not_in_snapshot).toEqual([
      { id: PLAN_NEW_ID, name: 'Post-Snapshot Day Pass', tier: 'daily' },
    ]);
    expect(preview.not_restored).toEqual({
      tables: 2,
      games: 1,
      promotions: 1,
    });
    expect(preview.change_count).toBe(5);

    // 5. Single-person dual-custody rejections:
    //    5a. Admin attempting restore with no second supervisor PIN -> 403
    const writesBeforeCustodyRefusal = harness.db.writes.length;
    const noPinRestore = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_ID, action: 'restore', snapshot_id: captured.id },
    });
    expect(noPinRestore.statusCode).toBe(403);
    expect(noPinRestore.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    //    5b. Owner attempting unilateral self-PIN co-sign ('9999') while Manager CoSign is active -> 403
    const ownerSelfPinRefused = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(ownerStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'restore',
        snapshot_id: captured.id,
        approver_pin: '9999',
      },
    });
    expect(ownerSelfPinRefused.statusCode).toBe(403);
    expect(ownerSelfPinRefused.body.code).toBe('MANAGER_APPROVAL_REQUIRED');

    //    5c. Non-manager floor PIN ('4444') cannot co-sign dual custody -> 403
    const floorPinRefused = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'restore',
        snapshot_id: captured.id,
        approver_pin: '4444',
      },
    });
    expect(floorPinRefused.statusCode).toBe(403);
    expect(harness.db.tables.commander_venue_settings[0].time_billing_rate).toBe(45);
    expect(harness.db.writes.length).toBe(writesBeforeCustodyRefusal);

    // 6. Two-person dual-custody restore: Admin initiates + Manager CoSign ('3333') approves -> 200
    const restoreRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: {
        venue_id: VENUE_ID,
        action: 'restore',
        snapshot_id: captured.id,
        approver_pin: '3333',
      },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.body.data).toMatchObject({
      restored: true,
      snapshot_id: captured.id,
      label: 'Pre-Weekend Championship Baseline',
      payload_sha256: validSha,
      settings_restored: true,
      membership_plans_restored: 2,
    });

    // 7. Post-restore state equality & audit witness proof
    const restoredSettings = harness.db.tables.commander_venue_settings[0];
    expect(restoredSettings.time_billing_rate).toBe(12);
    expect(restoredSettings.max_waitlist_size).toBe(80);
    expect(restoredSettings.hard_stop_enabled).toBe(true);
    expect(restoredSettings.hard_stop_time).toBe('03:45');

    const plansAfter = harness.db.tables.commander_membership_plans;
    expect(plansAfter).toHaveLength(3);
    expect(plansAfter.find((p) => p.id === PLAN_GOLD_ID)?.price_monthly).toBe(59);
    expect(plansAfter.find((p) => p.id === PLAN_VIP_ID)?.price_yearly).toBe(499);
    expect(plansAfter.find((p) => p.id === PLAN_NEW_ID)?.name).toBe('Post-Snapshot Day Pass');

    // Non-restored operational tables/promotions remain untouched
    expect(harness.db.tables.commander_tables[1].status).toBe('maintenance');
    expect(harness.db.tables.commander_promotions[0].prize_amount).toBe(750);

    // Audit log records dual-custody approval metadata and SHA-256 digest
    const auditEntry = harness.db.tables.commander_audit_logs.find(
      (a) => a.action === 'venue_snapshot_restored'
    );
    expect(auditEntry).toBeTruthy();
    expect(auditEntry.staff_id).toBe(ADMIN_ID);
    expect(auditEntry.target_id).toBe(captured.id);
    expect(auditEntry.metadata).toMatchObject({
      payload_sha256: validSha,
      settings_restored: true,
      membership_plans_restored: 2,
      dual_custody: {
        dual_custody_verified: true,
        approver_id: MANAGER_ID,
        approver_role: 'manager',
      },
    });

    // Post-restore preview confirms zero remaining drift against the snapshot
    const postPreviewRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(adminStaff),
      body: { venue_id: VENUE_ID, action: 'preview', snapshot_id: captured.id },
    });
    expect(postPreviewRes.statusCode).toBe(200);
    expect(postPreviewRes.body.data.preview.change_count).toBe(0);
    expect(postPreviewRes.body.data.preview.venue_settings.changes).toEqual([]);
    expect(postPreviewRes.body.data.preview.membership_plans.will_update).toEqual([]);
    expect(postPreviewRes.body.data.preview.membership_plans.will_insert).toEqual([]);
  });

  it('permits solo-owner break-glass self-approval ONLY when <= 1 active owner/manager exists on roster', async () => {
    const captureRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(ownerStaff),
      body: { venue_id: VENUE_ID, action: 'capture', label: 'Solo Owner Checkpoint' },
    });
    expect(captureRes.statusCode).toBe(201);
    const snapId = captureRes.body.data.snapshot.id;

    // Deactivate managerStaff so ownerStaff is the sole active supervisor on roster
    harness.db.tables.commander_staff.find((s) => s.id === MANAGER_ID).is_active = false;
    harness.db.tables.commander_venue_settings[0].time_billing_rate = 33;

    const soloRestoreRes = await call(venueSnapshotsHandler, {
      method: 'POST',
      headers: await staffHeader(ownerStaff),
      body: { venue_id: VENUE_ID, action: 'restore', snapshot_id: snapId },
    });
    expect(soloRestoreRes.statusCode).toBe(200);
    expect(soloRestoreRes.body.data.restored).toBe(true);
    expect(harness.db.tables.commander_venue_settings[0].time_billing_rate).toBe(12);

    const auditEntry = harness.db.tables.commander_audit_logs.find(
      (a) => a.action === 'venue_snapshot_restored'
    );
    expect(auditEntry?.metadata?.dual_custody).toMatchObject({
      dual_custody_verified: true,
      approver_id: OWNER_ID,
      approver_role: 'owner',
      solo_owner_self_approval: true,
    });
  });
});
