/**
 * Single-Venue Logical Configuration Snapshot & Dual-Custody Restore API (P2-18)
 *
 * GET  /api/commander/admin/venue-snapshots?venue_id=<id>
 *   Lists logical snapshots for the venue (`id`, `label`, `row_counts`,
 *   `payload_sha256`, `created_at`, `restored_at`).
 *
 * POST /api/commander/admin/venue-snapshots
 *   - Default (`action: 'capture'`): captures `commander_venue_settings`,
 *     `commander_tables`, `commander_games`, `commander_membership_plans`,
 *     and `commander_promotions` with canonical SHA-256 `payload_sha256`
 *     into `commander_venue_snapshots`.
 *   - `action: 'preview'` (P6-19, dry run): verifies `payload_sha256` and
 *     returns, without writing anything and without dual custody, exactly
 *     what a restore would change: each allowlisted venue setting that
 *     differs, each membership plan that would be updated or re-created,
 *     plans the restore would leave in place (restore never deletes), and
 *     the captured tables/games/promotions that restore does not touch.
 *   - `action: 'restore'`: verifies `payload_sha256` integrity digest AND
 *     requires two-person dual custody (`verifyDualCustody`) before restoring
 *     `commander_venue_settings` and `commander_membership_plans`.
 *
 * Drill: docs/runbooks/venue-snapshot-restore-drill.md.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { resolveApprovingStaff, refuseWithoutDualCustody } from '../../../src/lib/commander/dualCustody';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const SNAPSHOT_ADMIN_ROLES = ['owner', 'admin'];
const STAFF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Allowlisted non-secret configuration columns on commander_venue_settings
const RESTORABLE_VENUE_SETTINGS_KEYS = Object.freeze([
  'auto_comp_rate',
  'auto_refresh_interval',
  'bulk_time_packages',
  'call_timeout_minutes',
  'club_logo_url',
  'default_game_type',
  'default_seats_per_table',
  'default_stakes',
  'default_starting_chips',
  'default_wait_time_per_player',
  'desk_customization',
  'hard_stop_enabled',
  'hard_stop_time',
  'house_rules',
  'late_reg_levels',
  'manual_time_manager_threshold_minutes',
  'max_tables',
  'max_waitlist_size',
  'push_notifications_enabled',
  'room_open',
  'security_gate_enabled',
  'show_player_names_on_display',
  'sms_notifications_enabled',
  'time_billing_rate',
  'venue_type',
  'club_bylaws_text',
  'required_waiver_version',
  'stream_likeness_required',
  'charity_max_buyin',
  'geofence_lat',
  'geofence_lng',
  'geofence_radius_meters',
  'rfid_delay_minutes',
  'texas_compliance_mode',
  'webpush_first_failover_seconds',
  'bomb_pot_config',
  'corporate_event_mode',
  'default_player_locale',
  'jurisdiction_preset',
  'rathole_hours',
  'rathole_lock_minutes',
  'shorthanded_comp_multiplier',
  'shorthanded_max_seats',
  'shorthanded_rate_discount_pct',
  'third_man_walking_limit_minutes',
  'third_man_walking_meal_minutes',
  'yield_pricing_rules',
]);

// Allowlisted writable columns on commander_membership_plans (excludes computed columns)
const RESTORABLE_MEMBERSHIP_PLAN_KEYS = Object.freeze([
  'id',
  'tier',
  'name',
  'description',
  'color',
  'price_daily',
  'price_weekly',
  'price_monthly',
  'price_yearly',
  'price_change_policy',
  'price_history',
  'seat_fee_override',
  'seat_fee_discount_pct',
  'tournament_discount_pct',
  'comp_multiplier',
  'duo_discount_pct',
  'priority_waitlist',
  'reserved_seating',
  'free_food_drinks',
  'free_parking',
  'guest_passes_per_month',
  'max_members',
  'sort_order',
  'custom_perks',
  'is_active',
]);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('admin/venue-snapshots');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function canonicalizeForHash(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForHash(item)).join(',')}]`;
  }
  const sortedKeys = Object.keys(value).sort();
  const pairs = sortedKeys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalizeForHash(value[k])}`);
  return `{${pairs.join(',')}}`;
}

export function computeSnapshotSha256(payload) {
  return crypto.createHash('sha256').update(canonicalizeForHash(payload), 'utf8').digest('hex');
}

export function verifySnapshotSha256(payload, expectedHex) {
  if (typeof expectedHex !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHex.trim())) return false;
  const actual = computeSnapshotSha256(payload);
  const bufA = Buffer.from(actual.toLowerCase(), 'utf8');
  const bufB = Buffer.from(expectedHex.trim().toLowerCase(), 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Enforces two-person supervisor dual custody before restoring venue configuration.
 */
export async function verifyDualCustody(supabase, req, res, { venueId, staff }) {
  const resolved = await resolveApprovingStaff(req, staff);
  if (resolved.error) {
    res.status(resolved.error.status).json({
      success: false,
      error: { code: 'DUAL_CUSTODY_ERROR', message: resolved.error.message },
    });
    return { approved: false };
  }
  const approvalOut = {};
  const refused = await refuseWithoutDualCustody(supabase, res, {
    venueId,
    amount: 0,
    actorStaff: resolved.staff,
    terminalStaff: staff,
    req,
    what: 'Restoring Venue Configuration Snapshot',
    forceDualCustody: true,
    approvalOut,
  });
  return { approved: !refused, approval: approvalOut };
}

/**
 * The row a restore writes for one captured membership plan, or null when the
 * captured plan is not restorable (no name or tier). Shared by restore and
 * preview so the preview can never describe a different write.
 */
export function sanitizeSnapshotPlan(p, venueId, nowIso) {
  if (!p || typeof p !== 'object' || !p.name || !p.tier) return null;
  const row = { venue_id: venueId, updated_at: nowIso };
  for (const key of RESTORABLE_MEMBERSHIP_PLAN_KEYS) {
    if (p[key] !== undefined) row[key] = p[key];
  }
  if (!['grandfather_existing', 'apply_at_next_renewal'].includes(row.price_change_policy)) {
    delete row.price_change_policy;
  }
  return row;
}

function sameValue(a, b) {
  return canonicalizeForHash(a) === canonicalizeForHash(b);
}

/**
 * Dry-run diff of a restore. Pure: `current` is { settings, plans } as read
 * from the database now; `payload` is the verified snapshot payload.
 */
export function buildRestorePreview(payload, current, venueId) {
  const snap = payload && typeof payload === 'object' ? payload : {};
  const nowIso = '1970-01-01T00:00:00.000Z';

  const settingsChanges = [];
  let settingsUnchanged = 0;
  const snapSettings = snap.venue_settings && typeof snap.venue_settings === 'object'
    ? pickSettingsFields(snap.venue_settings)
    : null;
  const currentSettings = current?.settings && typeof current.settings === 'object' ? current.settings : null;
  if (snapSettings) {
    for (const key of Object.keys(snapSettings).sort()) {
      const now = currentSettings ? currentSettings[key] : undefined;
      if (sameValue(now, snapSettings[key])) {
        settingsUnchanged += 1;
      } else {
        settingsChanges.push({ field: key, current: now ?? null, snapshot: snapSettings[key] ?? null });
      }
    }
  }

  const currentPlans = Array.isArray(current?.plans) ? current.plans : [];
  const currentById = new Map(currentPlans.filter((p) => p && p.id).map((p) => [String(p.id), p]));
  const snapPlanRows = (Array.isArray(snap.membership_plans) ? snap.membership_plans : [])
    .map((p) => sanitizeSnapshotPlan(p, venueId, nowIso))
    .filter(Boolean);
  const snapIds = new Set();
  const willUpdate = [];
  const willInsert = [];
  let plansUnchanged = 0;
  for (const row of snapPlanRows) {
    const id = row.id ? String(row.id) : null;
    if (id) snapIds.add(id);
    const live = id ? currentById.get(id) : null;
    if (!live) {
      willInsert.push({ id, name: row.name, tier: row.tier });
      continue;
    }
    const changes = [];
    for (const key of RESTORABLE_MEMBERSHIP_PLAN_KEYS) {
      if (key === 'id' || row[key] === undefined) continue;
      if (!sameValue(live[key], row[key])) {
        changes.push({ field: key, current: live[key] ?? null, snapshot: row[key] });
      }
    }
    if (changes.length > 0) {
      willUpdate.push({ id, name: row.name, changes });
    } else {
      plansUnchanged += 1;
    }
  }
  const keptNotInSnapshot = currentPlans
    .filter((p) => p && p.id && !snapIds.has(String(p.id)))
    .map((p) => ({ id: p.id, name: p.name ?? null, tier: p.tier ?? null }));

  const notRestored = {
    tables: Array.isArray(snap.tables) ? snap.tables.length : 0,
    games: Array.isArray(snap.games) ? snap.games.length : 0,
    promotions: Array.isArray(snap.promotions) ? snap.promotions.length : 0,
  };

  return {
    venue_settings: { changes: settingsChanges, unchanged_count: settingsUnchanged, captured: Boolean(snapSettings) },
    membership_plans: {
      will_update: willUpdate,
      will_insert: willInsert,
      unchanged_count: plansUnchanged,
      kept_not_in_snapshot: keptNotInSnapshot,
    },
    not_restored: notRestored,
    change_count: settingsChanges.length + willUpdate.length + willInsert.length,
  };
}

function pickSettingsFields(row) {
  if (!row || typeof row !== 'object') return null;
  const out = {};
  for (const key of RESTORABLE_VENUE_SETTINGS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key];
    }
  }
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, SNAPSHOT_ADMIN_ROLES, 'Venue Snapshots')) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue Snapshots')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const { data: rows, error } = await sb
        .from('commander_venue_snapshots')
        .select('id, venue_id, label, row_counts, payload_sha256, created_by_staff_id, created_at, restored_at, restored_by_staff_id')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        console.error('[admin/venue-snapshots] list failed:', error.message || error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Venue Snapshots' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { snapshots: Array.isArray(rows) ? rows : [] },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'capture').trim().toLowerCase();
    const staffUuid = STAFF_UUID_RE.test(String(staff.id || '')) ? staff.id : null;

    if (action === 'restore' || action === 'preview') {
      const snapshotId = String(body.snapshot_id || body.id || '').trim();
      if (!STAFF_UUID_RE.test(snapshotId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Snapshot ID Is Required For Restore' },
        });
      }

      const { data: snapshotRow, error: snapErr } = await sb
        .from('commander_venue_snapshots')
        .select('id, venue_id, label, row_counts, snapshot_payload, payload_sha256, created_at, restored_at')
        .eq('id', snapshotId)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (snapErr) {
        console.error('[admin/venue-snapshots] snapshot load failed:', snapErr.message || snapErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Snapshot For Restore' },
        });
      }
      if (!snapshotRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Snapshot Not Found' },
        });
      }

      if (!verifySnapshotSha256(snapshotRow.snapshot_payload, snapshotRow.payload_sha256)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SNAPSHOT_INTEGRITY_MISMATCH',
            message: 'Snapshot SHA-256 Digest Verification Failed — Restore Refused',
          },
        });
      }

      if (action === 'preview') {
        const [curSettingsRes, curPlansRes] = await Promise.all([
          sb.from('commander_venue_settings').select('*').eq('venue_id', venueId).maybeSingle(),
          sb.from('commander_membership_plans').select('*').eq('venue_id', venueId).limit(100),
        ]);
        if (curSettingsRes.error || curPlansRes.error) {
          console.error('[admin/venue-snapshots] preview read failed:', (curSettingsRes.error || curPlansRes.error)?.message);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Read Current Configuration For Preview' },
          });
        }
        const preview = buildRestorePreview(
          snapshotRow.snapshot_payload,
          { settings: curSettingsRes.data, plans: curPlansRes.data },
          venueId,
        );
        return res.status(200).json({
          success: true,
          data: {
            dry_run: true,
            snapshot_id: snapshotRow.id,
            label: snapshotRow.label,
            payload_sha256: snapshotRow.payload_sha256,
            preview,
          },
        });
      }

      const custody = await verifyDualCustody(sb, req, res, { venueId, staff });
      if (!custody.approved) return;

      const payload = snapshotRow.snapshot_payload && typeof snapshotRow.snapshot_payload === 'object'
        ? snapshotRow.snapshot_payload
        : {};
      const nowIso = new Date().toISOString();

      let settingsRestored = false;
      if (payload.venue_settings && typeof payload.venue_settings === 'object') {
        const cleanSettings = pickSettingsFields(payload.venue_settings);
        if (cleanSettings && Object.keys(cleanSettings).length > 0) {
          const { error: setErr } = await sb
            .from('commander_venue_settings')
            .upsert({ venue_id: venueId, ...cleanSettings, updated_at: nowIso }, { onConflict: 'venue_id' });
          if (setErr) {
            console.error('[admin/venue-snapshots] settings restore failed:', setErr.message || setErr);
            return res.status(500).json({
              success: false,
              error: { code: 'RESTORE_FAILED', message: 'Failed To Restore Venue Settings' },
            });
          }
          settingsRestored = true;
        }
      }

      let plansRestoredCount = 0;
      if (Array.isArray(payload.membership_plans) && payload.membership_plans.length > 0) {
        const sanitizedPlans = payload.membership_plans
          .map((p) => sanitizeSnapshotPlan(p, venueId, nowIso))
          .filter(Boolean);

        if (sanitizedPlans.length > 0) {
          const { error: plansErr } = await sb
            .from('commander_membership_plans')
            .upsert(sanitizedPlans, { onConflict: 'id' });
          if (plansErr) {
            console.error('[admin/venue-snapshots] membership plans restore failed:', plansErr.message || plansErr);
            return res.status(500).json({
              success: false,
              error: { code: 'RESTORE_FAILED', message: 'Failed To Restore Membership Plans' },
            });
          }
          plansRestoredCount = sanitizedPlans.length;
        }
      }

      const { data: marked, error: markErr } = await sb
        .from('commander_venue_snapshots')
        .update({ restored_at: nowIso, restored_by_staff_id: staffUuid })
        .eq('id', snapshotRow.id)
        .eq('venue_id', venueId)
        .select('id, label, payload_sha256, restored_at, restored_by_staff_id')
        .maybeSingle();

      if (markErr) {
        console.warn('[admin/venue-snapshots] mark restored warning:', markErr.message || markErr);
      }

      const { error: auditErr } = await sb.from('commander_audit_logs').insert({
        venue_id: venueId,
        staff_id: staffUuid,
        user_id: STAFF_UUID_RE.test(String(staff.user_id || '')) ? staff.user_id : null,
        actor_type: 'staff',
        actor_name: staff.display_name || staff.name || 'Owner',
        action: 'venue_snapshot_restored',
        action_category: 'admin',
        target_type: 'commander_venue_snapshots',
        target_id: snapshotRow.id,
        target_name: snapshotRow.label,
        status: 'success',
        metadata: {
          payload_sha256: snapshotRow.payload_sha256,
          settings_restored: settingsRestored,
          membership_plans_restored: plansRestoredCount,
          dual_custody: custody.approval,
        },
      });
      if (auditErr) {
        console.warn('[admin/venue-snapshots] audit insert warning:', auditErr.message || auditErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          restored: true,
          snapshot_id: snapshotRow.id,
          label: snapshotRow.label,
          payload_sha256: snapshotRow.payload_sha256,
          settings_restored: settingsRestored,
          membership_plans_restored: plansRestoredCount,
          restored_at: marked?.restored_at || nowIso,
        },
      });
    }

    // Default POST action: capture logical venue snapshot
    const stampLabel = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Chicago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date()).replace(',', '');
    const label = String(body.label || `Venue Snapshot ${stampLabel}`)
      .trim()
      .slice(0, 120);

    const [settingsRes, tablesRes, gamesRes, plansRes, promosRes] = await Promise.all([
      sb.from('commander_venue_settings').select('*').eq('venue_id', venueId).maybeSingle(),
      sb.from('commander_tables').select('*').eq('venue_id', venueId).order('table_number', { ascending: true }).limit(250),
      sb.from('commander_games').select('*').eq('venue_id', venueId).in('status', ['waiting', 'running']).limit(250),
      sb.from('commander_membership_plans').select('*').eq('venue_id', venueId).order('sort_order', { ascending: true }).limit(100),
      sb.from('commander_promotions').select('*').eq('venue_id', venueId).limit(200),
    ]);

    for (const [name, qRes] of [
      ['venue_settings', settingsRes],
      ['tables', tablesRes],
      ['games', gamesRes],
      ['membership_plans', plansRes],
      ['promotions', promosRes],
    ]) {
      if (qRes.error) {
        console.error(`[admin/venue-snapshots] ${name} capture query failed:`, qRes.error.message || qRes.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Read Venue Configuration For Snapshot' },
        });
      }
    }

    const cleanSettings = pickSettingsFields(settingsRes.data);
    const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
    const games = Array.isArray(gamesRes.data) ? gamesRes.data : [];
    const membershipPlans = (Array.isArray(plansRes.data) ? plansRes.data : []).map((p) => {
      const copy = { ...p };
      delete copy.commander_membership_plan_term;
      return copy;
    });
    const promotions = Array.isArray(promosRes.data) ? promosRes.data : [];

    const snapshotPayload = {
      schema_version: 1,
      venue_id: venueId,
      venue_settings: cleanSettings,
      tables,
      games,
      membership_plans: membershipPlans,
      promotions,
    };

    const rowCounts = {
      venue_settings: cleanSettings ? 1 : 0,
      tables: tables.length,
      games: games.length,
      membership_plans: membershipPlans.length,
      promotions: promotions.length,
    };

    const payloadSha256 = computeSnapshotSha256(snapshotPayload);

    const { data: created, error: insertErr } = await sb
      .from('commander_venue_snapshots')
      .insert({
        id: crypto.randomUUID(),
        venue_id: venueId,
        label,
        created_by_staff_id: staffUuid,
        row_counts: rowCounts,
        snapshot_payload: snapshotPayload,
        payload_sha256: payloadSha256,
      })
      .select('id, venue_id, label, row_counts, payload_sha256, created_by_staff_id, created_at, restored_at')
      .maybeSingle();

    if (insertErr || !created) {
      console.error('[admin/venue-snapshots] insert failed:', insertErr?.message || insertErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Save Venue Snapshot' },
      });
    }

    return res.status(201).json({
      success: true,
      data: { snapshot: created },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[admin/venue-snapshots] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
