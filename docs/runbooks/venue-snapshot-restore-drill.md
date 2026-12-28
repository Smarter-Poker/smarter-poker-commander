# Venue Configuration Snapshot Disaster-Recovery Practice Runbook (P6-19)

**Owner Scope:** Venue Owners & Designated Platform Admins (`SNAPSHOT_ADMIN_ROLES = ['owner', 'admin']`)  
**Primary API Route:** `/api/commander/admin/venue-snapshots` (`pages/api/admin/venue-snapshots.js`)  
**UI Panels:** `src/components/commander/system/VenueSnapshotsPanel.jsx` (mounted inside `SystemInfoDetails.jsx` and `SettingsMorePanel.jsx`) and `src/components/commander/ops/CloseDayPreflightCard.jsx`  
**Dual-Custody Authority:** `src/lib/commander/dualCustody.js`  
**Audit Witness Verifier:** `src/lib/commander/auditWitness.js`  
**Automated Harness Proof:** `tests/unit/phase6VenueSnapshotDrill.test.js`

---

## 1. Purpose & Non-Destructive Safety Boundary

Logical venue configuration snapshots protect a poker room against accidental or unauthorized changes to room rules, time-billing rates, yield-pricing tiers, compliance flags, or membership pricing plans without requiring a database-wide point-in-time recovery (PITR) that would roll back live financial ledgers.

A logical restore writes **only** allowlisted configuration rows:
- **`commander_venue_settings`**: 46 allowlisted non-secret operational columns (`RESTORABLE_VENUE_SETTINGS_KEYS` in `pages/api/admin/venue-snapshots.js`). Encrypted OAuth tokens, RFID ingest key hashes, and Stripe credentials are never exported or overwritten.
- **`commander_membership_plans`**: 25 allowlisted plan columns (`RESTORABLE_MEMBERSHIP_PLAN_KEYS`). Existing plans in the snapshot are updated; plans deleted after the snapshot are re-created; newer plans created after the snapshot are **left in place** (restore never deletes rows).
- **Captured Reference Context Only (Never Overwritten By Restore):** `commander_tables`, active `commander_games` (`waiting` / `running`), and `commander_promotions` are recorded inside `snapshot_payload` for forensic comparison, and `action: 'preview'` explicitly reports their counts under `not_restored`. Cash transactions, tournament entries, payouts, player balances, and audit logs are never touched.

> **Production Drill Rule:** Never run destructive restore drills against an active live room during player hours without an explicit change request. Run routine operator practice drills against the automated in-memory harness (`npx vitest run tests/unit/phase6VenueSnapshotDrill.test.js`) or in an isolated sandbox venue, and use `action: 'preview'` (zero writes) whenever assessing impact on a live room.

---

## 2. Step 1: Pre-Incident Snapshot Capture & SHA-256 Digest Verification

### 2.1 Scheduled / Pre-Close & Manual Capture
1. **Close-Day Pre-Flight Capture:** Before closing the business day on `/commander/close-day`, `src/components/commander/ops/CloseDayPreflightCard.jsx` displays the latest snapshot timestamp and provides a 1-click **Capture Pre-Close Snapshot** button (`label: 'Pre-Close Shift Snapshot'`).
2. **Manual Checkpoint Capture (Before Pricing or Rule Changes):**
   - Open **System Info** (`/commander/system-info`) or **Settings -> More** (`/commander/settings`) as an authenticated `owner` or `admin`.
   - Locate **Logical Venue Configuration Snapshots** (`data-testid="venue-snapshots-panel"`). Lower roles (`manager`, `cashier`, `floor`, `brush`, `dealer`) see `data-testid="venue-snapshots-readonly-notice"` and are refused with `403` by `denyUnlessRole`.
   - Enter a descriptive label (for example, `Pre-Series Pricing Checkpoint 2026-12-28`) and press **Capture Configuration Snapshot** (`data-testid="venue-snapshots-capture-btn"`).

### 2.2 API Contract (`action: 'capture'`)
```json
POST /api/commander/admin/venue-snapshots
{
  "venue_id": 5101,
  "action": "capture",
  "label": "Pre-Series Pricing Checkpoint 2026-12-28"
}
```
- The handler reads `commander_venue_settings`, `commander_tables`, active `commander_games`, `commander_membership_plans`, and `commander_promotions` scoped strictly to `venue_id`.
- `canonicalizeForHash` recursively sorts all object keys deterministically, and `computeSnapshotSha256` computes a 64-character lowercase hex SHA-256 digest (`payload_sha256`).
- Expected response: HTTP `201` with `data.snapshot.id`, `data.snapshot.payload_sha256` matching `/^[a-f0-9]{64}$/`, and `data.snapshot.row_counts`.

### 2.3 Digest Verification Check
- Confirm in the UI row (`data-testid="venue-snapshot-row"`) or `GET /api/commander/admin/venue-snapshots?venue_id=<id>` response that:
  - `payload_sha256` is a 64-character hex digest.
  - `row_counts.venue_settings` is `1` and `row_counts.membership_plans` matches the active plan catalog.

---

## 3. Step 2: Read-Only Impact Assessment (`action: 'preview'`)

Before requesting a second supervisor PIN or writing a single byte, run a dry-run preview to verify snapshot integrity and inspect every field that would change.

### 3.1 UI Procedure
1. On the target snapshot row, press **Restore Snapshot (Dual Custody)** (`data-testid="venue-snapshot-open-restore-btn"`).
2. Inside the dialog (`id="venue-snapshot-restore-dual-custody"`), press **Preview Changes (Dry Run)** (`data-testid="venue-snapshot-preview-btn"`).
3. Review the inset summary panel (`data-testid="venue-snapshot-preview"`):
   - **`<N> Change(s) Would Be Written`**: total count of `venue_settings.changes.length + membership_plans.will_update.length + membership_plans.will_insert.length`.
   - **`Venue Settings Changed`**: comma-separated list of allowlisted `commander_venue_settings` columns whose live value differs from the snapshot (or `None`).
   - **`Membership Plans`**: exact counts of plans `Updated`, `Re-Created` (deleted since snapshot capture), and `Left In Place` (added after snapshot capture and preserved untouched).
   - **`Not Restored`**: captured counts of `Tables`, `Games`, and `Promotions` that restore intentionally leaves untouched.

### 3.2 API Contract & Tamper Rejection (`action: 'preview'`)
```json
POST /api/commander/admin/venue-snapshots
{
  "venue_id": 5101,
  "action": "preview",
  "snapshot_id": "<uuid>"
}
```
- **Cryptographic Integrity Gate:** `verifySnapshotSha256` recomputes the canonical SHA-256 of `snapshot_payload` and compares it against `payload_sha256` using `crypto.timingSafeEqual`. If the stored JSON payload or digest has been altered by even 1 bit, **both** `preview` and `restore` immediately abort with HTTP `409` (`error.code = 'SNAPSHOT_INTEGRITY_MISMATCH'`).
- **Zero Writes, Zero PIN Required:** `preview` executes zero `insert`, `update`, `upsert`, or `delete` statements and does not consume PIN rate-limit budget.

---

## 4. Step 3: Two-Person Dual-Custody Restore (`action: 'restore'`) & Break-Glass Safeguards

### 4.1 Standard Two-Person Dual-Custody Restore
Restoring venue configuration always passes `forceDualCustody: true` into `refuseWithoutDualCustody` (`src/lib/commander/dualCustody.js`).

1. **Initiating Operator (Person 1):** Signed in on the terminal as an active `owner` or `admin` for the venue.
2. **Co-Signing Supervisor (Person 2):** A **second distinct** human operator (`!isSameStaffIdentity(approver, actorStaff)`) holding an active `owner` or `manager` role at the same `venue_id` enters their 4-6 digit PIN into **Second Distinct Manager Or Owner PIN (4-6 Digits)** (`data-testid="venue-snapshot-approver-pin-input"`) or supplies a verified second supervisor session.
3. Press **Verify Dual Custody & Restore** (`data-testid="venue-snapshot-confirm-restore-btn"`).
4. **Refusal Checks Enforced Server-Side:**
   - Missing PIN when 2+ active supervisors exist on `commander_staff`: refused with HTTP `403` (`code: 'MANAGER_APPROVAL_REQUIRED'`).
   - Initiator entering their own PIN (`isSameStaffIdentity === true`): refused with HTTP `403` (`code: 'MANAGER_APPROVAL_REQUIRED'`).
   - Invalid PIN or PIN belonging to a non-manager role (`cashier`, `floor`, `dealer`): refused with HTTP `403` and counted against the PIN guess budget (`openPinGate` in `src/lib/commander/pinGuessBudget.js`).
   - Cross-venue staff or cross-venue `snapshot_id`: refused with HTTP `403` / `404`.

### 4.2 Solo-Owner Roster Break-Glass Self-Approval Safeguard
Single-proprietor poker clubs that have **no other active `owner` or `manager` on roster** are not deadlocked during an emergency rollback:
- `checkSoloOwnerException` (`src/lib/commander/dualCustody.js`) queries `commander_staff` for `venue_id = <venueId>`, `is_active = true`, and `role IN ('owner', 'manager')`.
- Self-approval is permitted **only** when:
  1. `actorStaff.role === 'owner'`, **and**
  2. Active `commander_staff` with `role IN ('owner', 'manager')` has `<= 1` row (no second active manager or co-owner exists at the venue).
- In the UI, an `owner` toggles **Solo-Owner Roster Self-Approval: Enabled** and submits. If a second active manager exists in `commander_staff`, the server still rejects unilateral self-approval with HTTP `403` regardless of the client toggle.
- Every break-glass restore explicitly stamps `solo_owner_self_approval: true` inside `commander_audit_logs.metadata.dual_custody`.

---

## 5. Step 4: Post-Restore Live Verification & Audit-Witness Inspection

Immediately after HTTP `200` (`data.restored === true`):

1. **Zero-Diff Re-Preview Check:**
   - Re-open the same snapshot and run **Preview Changes (Dry Run)** (`action: 'preview'`).
   - Confirm `preview.change_count === 0` and `Venue Settings Changed: None`.
2. **Snapshot Timestamp Check:**
   - Confirm the snapshot row now displays `Last Restored: <timestamp>` (`restored_at` and `restored_by_staff_id` populated on `commander_venue_snapshots`).
3. **Audit Log & Witness Verification:**
   - Open **Activity / Audit Logs** (`/commander/activity`) or inspect `commander_audit_logs` for:
     - `action = 'venue_snapshot_restored'`
     - `action_category = 'admin'`
     - `target_type = 'commander_venue_snapshots'`
     - `target_id = <snapshot_id>`
     - `metadata.payload_sha256` matching the snapshot's 64-hex SHA-256 digest
     - `metadata.dual_custody.dual_custody_verified === true`, `approver_id`, `approver_role`, and (when applicable) `solo_owner_self_approval: true`.
   - Verify audit hash-chain continuity via `src/lib/commander/auditWitness.js`.

---

## 6. Automated Quarterly Practice Command

Operators and CI verify the complete capture -> mutation -> tamper `409` refusal -> zero-write `preview` diff -> unilateral `403` refusal -> two-person `restore` -> post-restore equality & solo-owner break-glass sequence locally with zero production database contact:

```bash
npx vitest run tests/unit/phase6VenueSnapshotDrill.test.js
```
