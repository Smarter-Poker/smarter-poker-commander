/**
 * Swap Two Active Dealers API
 * POST /api/commander/dealers/swap
 *
 * Atomically (with explicit rollback on partial write failure) swaps the two
 * currently assigned dealers between Table A and Table B in the caller's venue.
 *
 * Security & Invariants:
 *  - Authenticated staff (`guardStaff`) with supervisor role (`SUPERVISOR_ROLES`:
 *    owner / manager / admin / dualrate / floor) and fail-closed venue scope.
 *  - Write rate-limited (`LIMITS.write`), `Cache-Control: private, no-store`.
 *  - Validates distinct UUIDs for `table_a` and `table_b`.
 *  - Optional `operation_key` (or `request_id`) idempotency via
 *    `commander_floor_operation_receipts` (`claimFloorReceipt` / `settleFloorReceipt`).
 *  - Verifies both active rotations exist for caller's venue (409 on missing/changed).
 *  - Checks dealer game certifications for the destination table; returns 409
 *    `CERTIFICATION_REQUIRED` unless `override_certification: true`.
 *  - Closes both active rotation rows BEFORE inserting the two swapped active rows
 *    (preserving one-open-row-per-table/dealer), rolling back cleanly if insert fails.
 *  - Writes `action: 'dealer_swap'` to `commander_audit_logs`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
  isFloorRequestId,
  invalidRequestId,
} from '../../../src/lib/commander/floorOperationServer';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/swap');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizeDealerGameFamily(gameType) {
  const raw = String(gameType || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'nlh' || raw === 'nlhe' || raw.includes('no limit') || raw.includes('hold')) {
    if (raw.includes('limit') && !raw.includes('no limit')) return 'limit';
    return 'nlh';
  }
  if (raw.startsWith('plo') || raw === 'o8' || raw === 'omaha' || raw === 'bigo' || raw.includes('omaha')) {
    return 'plo';
  }
  if (raw.includes('mix') || raw === 'horse' || raw === '8game' || raw === '8-game') return 'mixed';
  if (raw.includes('stud') || raw === 'razz') return 'stud';
  if (raw === 'limit' || raw === 'lhe' || raw === 'flhe') return 'limit';
  return raw;
}

export function isDealerCertifiedForTableGame(dealer, gameType) {
  const family = normalizeDealerGameFamily(gameType);
  if (!family) return true;
  const certs = Array.isArray(dealer?.certified_games) ? dealer.certified_games : [];
  if (certs.length === 0) return true;
  const normalized = new Set(certs.map(normalizeDealerGameFamily));
  return normalized.has(family);
}

function matchActiveRotationForTable(rotations, table) {
  return rotations.find((r) => (
    (r.table_id && String(r.table_id) === String(table.id))
    || (r.table_number != null && table.table_number != null && String(r.table_number) === String(table.table_number))
  )) || null;
}

function computeElapsedMinutes(startedAt, endMs) {
  if (!startedAt) return 0;
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return 0;
  return Math.max(0, Math.round((endMs - startMs) / 60000));
}

async function failClaimIfHeld(supabase, receipt) {
  if (!receipt) return;
  try {
    const settled = await settleFloorReceipt(supabase, receipt.venueId, receipt.key, { status: 'failed' });
    if (settled?.error) {
      console.warn('[dealers/swap] Failed to mark receipt failed:', settled.error.message || settled.error);
    }
  } catch (err) {
    console.warn('[dealers/swap] Receipt failure cleanup exception:', err?.message || err);
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  let receipt = null;

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Swapping Dealers')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenueId = body.venue_id ?? staff.venue_id;
    const venueId = Number(requestedVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    if (!(await enforceVenueFloorPermission(getSupabase(), res, staff, 'swap_dealers', 'Swapping Dealers'))) return;

    const tableAId = typeof body.table_a === 'string'
      ? body.table_a.trim()
      : (typeof body.table_a_id === 'string' ? body.table_a_id.trim() : '');
    const tableBId = typeof body.table_b === 'string'
      ? body.table_b.trim()
      : (typeof body.table_b_id === 'string' ? body.table_b_id.trim() : '');

    if (!UUID_RE.test(tableAId) || !UUID_RE.test(tableBId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Two Valid Table IDs Are Required' },
      });
    }

    if (tableAId.toLowerCase() === tableBId.toLowerCase()) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Choose Two Different Tables To Swap' },
      });
    }

    const opKey = typeof body.operation_key === 'string' && body.operation_key.trim()
      ? body.operation_key.trim()
      : (typeof body.request_id === 'string' && body.request_id.trim() ? body.request_id.trim() : null);

    if (opKey && !isFloorRequestId(opKey)) {
      return invalidRequestId(res);
    }

    const expectedRotA = typeof body.expected_rotation_a === 'string' && body.expected_rotation_a.trim()
      ? body.expected_rotation_a.trim()
      : null;
    const expectedRotB = typeof body.expected_rotation_b === 'string' && body.expected_rotation_b.trim()
      ? body.expected_rotation_b.trim()
      : null;
    if ((expectedRotA && !UUID_RE.test(expectedRotA)) || (expectedRotB && !UUID_RE.test(expectedRotB))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Expected Rotation ID' },
      });
    }

    const overrideCertification = body.override_certification === true;
    const supabase = getSupabase();

    if (opKey) {
      const intent = {
        table_a: tableAId.toLowerCase(),
        table_b: tableBId.toLowerCase(),
        override_certification: overrideCertification,
      };
      const claim = await claimFloorReceipt(supabase, venueId, opKey, 'dealer_swap', intent);
      if (claim.state === 'replay') {
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json({ success: true, data: claim.result });
      }
      if (claim.state !== 'claimed') {
        return receiptConflict(res, claim);
      }
      receipt = { venueId, key: opKey };
    }

    // 1. Load both tables, active games on them, and active rotations for this venue
    const [tablesRes, gamesRes, rotationsRes] = await Promise.all([
      supabase
        .from('commander_tables')
        .select('id, venue_id, table_number, game_type, stakes, status, mode, tournament_id')
        .eq('venue_id', venueId)
        .in('id', [tableAId, tableBId])
        .limit(10),
      supabase
        .from('commander_games')
        .select('id, table_id, game_type, stakes, status')
        .eq('venue_id', venueId)
        .in('table_id', [tableAId, tableBId])
        .in('status', ['waiting', 'running'])
        .limit(10),
      supabase
        .from('commander_dealer_rotations')
        .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, rotation_date')
        .eq('venue_id', venueId)
        .is('ended_at', null)
        .order('started_at', { ascending: false })
        .limit(200),
    ]);

    if (tablesRes.error || gamesRes.error || rotationsRes.error) {
      console.error(
        '[dealers/swap] Failed loading swap context:',
        tablesRes.error?.message,
        gamesRes.error?.message,
        rotationsRes.error?.message
      );
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Active Table Assignments' },
      });
    }

    const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
    const tblA = tables.find((t) => String(t.id).toLowerCase() === tableAId.toLowerCase()) || null;
    const tblB = tables.find((t) => String(t.id).toLowerCase() === tableBId.toLowerCase()) || null;

    if (!tblA || !tblB) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(404).json({
        success: false,
        error: { code: 'TABLE_NOT_FOUND', message: 'One Or Both Tables Were Not Found In This Venue' },
      });
    }

    const activeRotations = Array.isArray(rotationsRes.data) ? rotationsRes.data : [];
    const rotA = matchActiveRotationForTable(activeRotations, tblA);
    const rotB = matchActiveRotationForTable(activeRotations, tblB);

    if (!rotA || !rotB) {
      const missing = [];
      if (!rotA) missing.push(`Table ${tblA.table_number}`);
      if (!rotB) missing.push(`Table ${tblB.table_number}`);
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: 'NO_ACTIVE_DEALER',
          message: `Cannot Swap Because ${missing.join(' And ')} Has No Active Dealer`,
        },
      });
    }

    if (
      (expectedRotA && String(rotA.id).toLowerCase() !== expectedRotA.toLowerCase())
      || (expectedRotB && String(rotB.id).toLowerCase() !== expectedRotB.toLowerCase())
    ) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: 'ROTATION_CHANGED',
          message: 'Dealer Assignments Changed Since Your Preview. Refresh And Try Again.',
        },
      });
    }

    if (String(rotA.dealer_id) === String(rotB.dealer_id)) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: 'SAME_DEALER',
          message: 'Both Tables Currently Reference The Same Dealer',
        },
      });
    }

    // 2. Load both dealers to verify venue ownership, active status, and certifications
    const { data: dealerRows, error: dealersErr } = await supabase
      .from('commander_dealers')
      .select('id, venue_id, name, certified_games, current_status, is_active')
      .eq('venue_id', venueId)
      .in('id', [rotA.dealer_id, rotB.dealer_id])
      .limit(10);

    if (dealersErr) {
      console.error('[dealers/swap] Dealer lookup failed:', dealersErr.message || dealersErr);
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Dealer Records' },
      });
    }

    const dealersList = Array.isArray(dealerRows) ? dealerRows : [];
    const dealerA = dealersList.find((d) => String(d.id) === String(rotA.dealer_id)) || null;
    const dealerB = dealersList.find((d) => String(d.id) === String(rotB.dealer_id)) || null;

    if (!dealerA || !dealerB || dealerA.is_active === false || dealerB.is_active === false) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: 'DEALER_UNAVAILABLE',
          message: 'One Or Both Dealers Are No Longer Active In This Venue',
        },
      });
    }

    // 3. Check game certifications for the swapped destination tables
    const gamesList = Array.isArray(gamesRes.data) ? gamesRes.data : [];
    const gameA = gamesList.find((g) => String(g.table_id) === String(tblA.id)) || null;
    const gameB = gamesList.find((g) => String(g.table_id) === String(tblB.id)) || null;
    const gameTypeA = gameA?.game_type || tblA.game_type || '';
    const gameTypeB = gameB?.game_type || tblB.game_type || '';

    const certWarnings = [];
    if (!isDealerCertifiedForTableGame(dealerA, gameTypeB)) {
      certWarnings.push({
        dealer_id: dealerA.id,
        dealer_name: dealerA.name,
        target_table_id: tblB.id,
        target_table_number: tblB.table_number,
        game_type: String(gameTypeB).toUpperCase(),
        message: `${dealerA.name} Is Not Certified For ${String(gameTypeB).toUpperCase()} On Table ${tblB.table_number}`,
      });
    }
    if (!isDealerCertifiedForTableGame(dealerB, gameTypeA)) {
      certWarnings.push({
        dealer_id: dealerB.id,
        dealer_name: dealerB.name,
        target_table_id: tblA.id,
        target_table_number: tblA.table_number,
        game_type: String(gameTypeA).toUpperCase(),
        message: `${dealerB.name} Is Not Certified For ${String(gameTypeA).toUpperCase()} On Table ${tblA.table_number}`,
      });
    }

    if (certWarnings.length > 0 && !overrideCertification) {
      await failClaimIfHeld(supabase, receipt);
      receipt = null;
      return res.status(409).json({
        success: false,
        error: {
          code: 'CERTIFICATION_REQUIRED',
          message: certWarnings.map((w) => w.message).join('. '),
        },
        data: {
          certification_warnings: certWarnings,
          requires_override: true,
        },
      });
    }

    // 4. Close both current active rotation rows first (optimistic CAS on ended_at IS NULL)
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId)
      .catch(() => ({ timeZone: 'America/Chicago', rolloverHour: 0 }));
    const todayKey = businessDateKey(now, timeZone, rolloverHour);

    const durA = computeElapsedMinutes(rotA.started_at, nowMs);
    const durB = computeElapsedMinutes(rotB.started_at, nowMs);

    const [closeARes, closeBRes] = await Promise.all([
      supabase
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso, duration_minutes: durA })
        .eq('id', rotA.id)
        .eq('venue_id', venueId)
        .is('ended_at', null)
        .select('id')
        .maybeSingle(),
      supabase
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso, duration_minutes: durB })
        .eq('id', rotB.id)
        .eq('venue_id', venueId)
        .is('ended_at', null)
        .select('id')
        .maybeSingle(),
    ]);

    const closedA = !closeARes.error && Boolean(closeARes.data?.id);
    const closedB = !closeBRes.error && Boolean(closeBRes.data?.id);

    if (!closedA || !closedB) {
      const rollbackIds = [];
      if (closedA) rollbackIds.push(rotA.id);
      if (closedB) rollbackIds.push(rotB.id);
      let rollbackFailed = false;
      if (rollbackIds.length > 0) {
        const { error: rbErr } = await supabase
          .from('commander_dealer_rotations')
          .update({ ended_at: null, duration_minutes: null })
          .eq('venue_id', venueId)
          .in('id', rollbackIds);
        if (rbErr) {
          rollbackFailed = true;
          console.error('[dealers/swap] Rollback reopen after close conflict failed:', rbErr.message || rbErr);
        }
      }
      await failClaimIfHeld(supabase, receipt);
      receipt = null;

      if (closeARes.error || closeBRes.error || rollbackFailed) {
        return res.status(500).json({
          success: false,
          error: {
            code: rollbackFailed ? 'SWAP_PARTIAL_FAILURE' : 'DATABASE_ERROR',
            message: rollbackFailed
              ? 'Swap Interrupted With Partial Failure. Refresh Dealer Rotation Immediately.'
              : 'Failed To Close Current Dealer Assignments',
          },
          data: { partial_failure: rollbackFailed },
        });
      }

      return res.status(409).json({
        success: false,
        error: {
          code: 'ROTATION_CHANGED',
          message: 'One Or Both Dealer Assignments Changed Mid-Swap. Refresh And Try Again.',
        },
      });
    }

    // 5. Insert the two swapped active rotation rows
    const swappedPayload = [
      {
        venue_id: venueId,
        dealer_id: dealerA.id,
        dealer_name: dealerA.name || rotA.dealer_name || 'Dealer',
        table_id: tblB.id,
        table_number: tblB.table_number,
        started_at: nowIso,
        rotation_date: todayKey,
      },
      {
        venue_id: venueId,
        dealer_id: dealerB.id,
        dealer_name: dealerB.name || rotB.dealer_name || 'Dealer',
        table_id: tblA.id,
        table_number: tblA.table_number,
        started_at: nowIso,
        rotation_date: todayKey,
      },
    ];

    const { data: insertedRows, error: insertErr } = await supabase
      .from('commander_dealer_rotations')
      .insert(swappedPayload)
      .select('id, venue_id, dealer_id, dealer_name, table_id, table_number, started_at, ended_at, rotation_date');

    if (insertErr || !Array.isArray(insertedRows) || insertedRows.length !== 2) {
      console.error('[dealers/swap] Swapped rotation insert failed:', insertErr?.message || 'Incomplete insert');
      let rollbackFailed = false;
      const insertedIds = Array.isArray(insertedRows) ? insertedRows.map((r) => r.id).filter(Boolean) : [];
      if (insertedIds.length > 0) {
        const { error: delErr } = await supabase
          .from('commander_dealer_rotations')
          .delete()
          .eq('venue_id', venueId)
          .in('id', insertedIds);
        if (delErr) {
          rollbackFailed = true;
          console.error('[dealers/swap] Rollback delete of partial swapped rows failed:', delErr.message || delErr);
        }
      }
      const { error: reopenErr } = await supabase
        .from('commander_dealer_rotations')
        .update({ ended_at: null, duration_minutes: null })
        .eq('venue_id', venueId)
        .in('id', [rotA.id, rotB.id]);
      if (reopenErr) {
        rollbackFailed = true;
        console.error('[dealers/swap] Rollback reopen of original rows failed:', reopenErr.message || reopenErr);
      }

      await failClaimIfHeld(supabase, receipt);
      receipt = null;

      return res.status(500).json({
        success: false,
        error: {
          code: rollbackFailed ? 'SWAP_PARTIAL_FAILURE' : 'SWAP_INSERT_FAILED',
          message: rollbackFailed
            ? 'Swap Failed And Automatic Rollback Was Incomplete. Refresh Dealer Rotation Immediately.'
            : 'Swap Could Not Be Saved And Original Assignments Were Restored',
        },
        data: { partial_failure: rollbackFailed },
      });
    }

    // 6. Keep both dealers marked as dealing (non-fatal if status already dealing, error still logged)
    const { error: dealerStatusErr } = await supabase
      .from('commander_dealers')
      .update({ current_status: 'dealing', break_started_at: null })
      .eq('venue_id', venueId)
      .in('id', [dealerA.id, dealerB.id]);
    if (dealerStatusErr) {
      console.warn('[dealers/swap] Dealer status sync warning:', dealerStatusErr.message || dealerStatusErr);
    }

    // 7. Record immutable audit entry
    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staff.id || null,
      user_id: staff.user_id || staff.linked_user_id || null,
      actor_type: 'staff',
      actor_name: staff.display_name || staff.name || 'Floor Staff',
      action: 'dealer_swap',
      action_category: 'staff',
      target_type: 'commander_dealer_rotations',
      target_id: String(tblA.id),
      target_name: `Table ${tblA.table_number} And Table ${tblB.table_number}`,
      status: 'success',
      metadata: {
        category_detail: 'dealer',
        table_a_id: tblA.id,
        table_a_number: tblA.table_number,
        table_b_id: tblB.id,
        table_b_number: tblB.table_number,
        dealer_a_id: dealerA.id,
        dealer_a_name: dealerA.name,
        dealer_b_id: dealerB.id,
        dealer_b_name: dealerB.name,
        closed_rotation_ids: [rotA.id, rotB.id],
        new_rotation_ids: insertedRows.map((r) => r.id),
        override_certification: overrideCertification,
        certification_warnings: certWarnings,
        operation_key: opKey || null,
      },
    });
    if (auditErr) {
      console.warn('[dealers/swap] Audit insert warning:', auditErr.message || auditErr);
    }

    const answer = {
      swapped_at: nowIso,
      table_a: {
        table_id: tblA.id,
        table_number: tblA.table_number,
        previous_dealer_id: dealerA.id,
        previous_dealer_name: dealerA.name,
        dealer_id: dealerB.id,
        dealer_name: dealerB.name,
      },
      table_b: {
        table_id: tblB.id,
        table_number: tblB.table_number,
        previous_dealer_id: dealerB.id,
        previous_dealer_name: dealerB.name,
        dealer_id: dealerA.id,
        dealer_name: dealerA.name,
      },
      rotations: insertedRows,
      override_certification: overrideCertification,
      certification_warnings: certWarnings,
      message: `Swapped ${dealerA.name} To Table ${tblB.table_number} And ${dealerB.name} To Table ${tblA.table_number}`,
    };

    if (receipt) {
      const settled = await settleFloorReceipt(supabase, receipt.venueId, receipt.key, answer);
      if (settled?.error) {
        console.warn('[dealers/swap] Receipt settle warning:', settled.error.message || settled.error);
      }
      receipt = null;
    }

    return res.status(200).json({
      success: true,
      data: answer,
    });
  } catch (err) {
    if (receipt) {
      await failClaimIfHeld(getSupabase(), receipt);
    }
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[dealers/swap] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[dealers/swap] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
