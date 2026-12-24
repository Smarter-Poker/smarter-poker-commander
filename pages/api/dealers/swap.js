/**
 * Swap Two Active Dealers API
 * POST /api/commander/dealers/swap
 *
 * Atomically swaps the two currently assigned dealers between Table A and
 * Table B in the caller's venue via `commander_floor_swap_dealers`.
 *
 * Security & Invariants:
 *  - Authenticated staff (`guardStaff`) with supervisor role (`SUPERVISOR_ROLES`:
 *    owner / manager / admin / dualrate / floor), venue scope (`denyCrossVenue`),
 *    and granular floor permission (`enforceVenueFloorPermission(..., 'swap_dealers')`).
 *  - Write rate-limited (`LIMITS.write`), `Cache-Control: private, no-store`.
 *  - Validates distinct UUIDs for `table_a` and `table_b`.
 *  - Optional `operation_key` (or `request_id`) idempotency passed as `p_key`
 *    into `commander_floor_swap_dealers` (stored atomically in
 *    `commander_floor_operation_receipts`).
 *  - Checks dealer game certifications for the destination table; returns 409
 *    `CERTIFICATION_REQUIRED` unless `override_certification: true`.
 *  - Executes the close + insert + dealer status sync inside a single atomic
 *    PostgreSQL transaction (`commander_floor_swap_dealers`).
 *  - Writes `action: 'dealer_swap'` to `commander_audit_logs`.
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  floorRejection,
  isFloorRequestId,
  invalidRequestId,
} from '../../../src/lib/commander/floorOperationServer';
import { resolveAuditActor } from '../../../src/lib/commander/auditActor';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation } from '../../../src/lib/commander/dealerRotationSync';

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

function buildSwapAnswer(rpcData, { tblA, tblB, dealerA, dealerB, overrideCertification, certWarnings } = {}) {
  const swappedAt = rpcData?.swapped_at || new Date().toISOString();
  const rpcTableA = rpcData?.table_a && typeof rpcData.table_a === 'object' ? rpcData.table_a : {};
  const rpcTableB = rpcData?.table_b && typeof rpcData.table_b === 'object' ? rpcData.table_b : {};

  const tableAId = rpcTableA.id || tblA?.id || null;
  const tableANumber = rpcTableA.table_number ?? tblA?.table_number ?? null;
  const prevDealerAId = rpcTableA.previous_dealer_id ?? dealerA?.id ?? null;
  const prevDealerAName = rpcTableA.previous_dealer_name ?? dealerA?.name ?? 'Dealer';
  const newDealerAId = rpcTableA.new_dealer_id ?? dealerB?.id ?? null;
  const newDealerAName = rpcTableA.new_dealer_name ?? dealerB?.name ?? 'Dealer';
  const newRotAId = rpcTableA.new_rotation_id || null;

  const tableBId = rpcTableB.id || tblB?.id || null;
  const tableBNumber = rpcTableB.table_number ?? tblB?.table_number ?? null;
  const prevDealerBId = rpcTableB.previous_dealer_id ?? dealerB?.id ?? null;
  const prevDealerBName = rpcTableB.previous_dealer_name ?? dealerB?.name ?? 'Dealer';
  const newDealerBId = rpcTableB.new_dealer_id ?? dealerA?.id ?? null;
  const newDealerBName = rpcTableB.new_dealer_name ?? dealerA?.name ?? 'Dealer';
  const newRotBId = rpcTableB.new_rotation_id || null;

  const rotations = [
    {
      id: newRotBId,
      dealer_id: newDealerBId,
      dealer_name: newDealerBName,
      table_id: tableBId,
      table_number: tableBNumber,
      started_at: swappedAt,
      ended_at: null,
    },
    {
      id: newRotAId,
      dealer_id: newDealerAId,
      dealer_name: newDealerAName,
      table_id: tableAId,
      table_number: tableANumber,
      started_at: swappedAt,
      ended_at: null,
    },
  ].filter((r) => r.table_id && r.dealer_id);

  return {
    swapped_at: swappedAt,
    table_a: {
      id: tableAId,
      table_id: tableAId,
      table_number: tableANumber,
      previous_dealer_id: prevDealerAId,
      previous_dealer_name: prevDealerAName,
      new_dealer_id: newDealerAId,
      new_dealer_name: newDealerAName,
      dealer_id: newDealerAId,
      dealer_name: newDealerAName,
      new_rotation_id: newRotAId,
    },
    table_b: {
      id: tableBId,
      table_id: tableBId,
      table_number: tableBNumber,
      previous_dealer_id: prevDealerBId,
      previous_dealer_name: prevDealerBName,
      new_dealer_id: newDealerBId,
      new_dealer_name: newDealerBName,
      dealer_id: newDealerBId,
      dealer_name: newDealerBName,
      new_rotation_id: newRotBId,
    },
    rotations,
    override_certification: Boolean(overrideCertification),
    certification_warnings: Array.isArray(certWarnings) ? certWarnings : [],
    message: rpcData?.message
      || `Swapped ${prevDealerAName} To Table ${tableBNumber} And ${prevDealerBName} To Table ${tableANumber}`,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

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

    const supabase = getSupabase();
    if (!(await enforceVenueFloorPermission(supabase, res, staff, 'swap_dealers', 'Swapping Dealers'))) return;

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

    const rawExpectedRotA = body.expected_rotation_a ?? body.expected_rotation_a_id ?? null;
    const rawExpectedRotB = body.expected_rotation_b ?? body.expected_rotation_b_id ?? null;
    const expectedRotA = typeof rawExpectedRotA === 'string' && rawExpectedRotA.trim()
      ? rawExpectedRotA.trim()
      : null;
    const expectedRotB = typeof rawExpectedRotB === 'string' && rawExpectedRotB.trim()
      ? rawExpectedRotB.trim()
      : null;
    if ((expectedRotA && !UUID_RE.test(expectedRotA)) || (expectedRotB && !UUID_RE.test(expectedRotB))) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Expected Rotation ID' },
      });
    }

    const overrideCertification = body.override_certification === true;
    const actorId = staff.id && UUID_RE.test(String(staff.id)) ? String(staff.id) : null;

    // If caller supplied an operation key that already settled in floor receipts,
    // route straight to the atomic RPC so PostgreSQL validates intent and replays
    // without tripping stale pre-flight rotation checks or writing duplicate audits.
    if (opKey) {
      const { data: priorReceipt, error: receiptReadErr } = await supabase
        .from('commander_floor_operation_receipts')
        .select('operation, intent, result')
        .eq('venue_id', venueId)
        .eq('request_id', opKey)
        .maybeSingle();

      if (receiptReadErr) {
        console.warn('[dealers/swap] Receipt pre-read warning:', receiptReadErr.message || receiptReadErr);
      } else if (priorReceipt?.result && priorReceipt.result.status !== 'failed') {
        const replayChange = {
          table_a_id: tableAId,
          table_b_id: tableBId,
          ...(expectedRotA ? { expected_rotation_a_id: expectedRotA } : {}),
          ...(expectedRotB ? { expected_rotation_b_id: expectedRotB } : {}),
          ...(actorId ? { actor: actorId } : {}),
        };
        const { data: replayData, error: replayErr } = await supabase.rpc('commander_floor_swap_dealers', {
          p_venue: venueId,
          p_key: opKey,
          p_change: replayChange,
        });
        if (replayErr) {
          const rejected = floorRejection(replayErr, 'DEALER_SWAP_CONFLICT');
          if (rejected) {
            return res.status(rejected.status).json({ success: false, error: rejected.error });
          }
          console.error('[dealers/swap] Replay RPC failed:', replayErr.message || replayErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Replay Dealer Swap' },
          });
        }
        const replaySource = replayData && typeof replayData === 'object' ? replayData : priorReceipt.result;
        res.setHeader('X-Idempotent-Replay', 'true');
        return res.status(200).json({
          success: true,
          data: buildSwapAnswer(replaySource, { overrideCertification, certWarnings: [] }),
        });
      }
    }

    // 1. Load both tables, active games on them, and active rotations for pre-flight certification check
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
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Active Table Assignments' },
      });
    }

    const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
    const tblA = tables.find((t) => String(t.id).toLowerCase() === tableAId.toLowerCase()) || null;
    const tblB = tables.find((t) => String(t.id).toLowerCase() === tableBId.toLowerCase()) || null;

    if (!tblA || !tblB) {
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
      return res.status(409).json({
        success: false,
        error: {
          code: 'ROTATION_CHANGED',
          message: 'Dealer Assignments Changed Since Your Preview. Refresh And Try Again.',
        },
      });
    }

    if (String(rotA.dealer_id) === String(rotB.dealer_id)) {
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
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Dealer Records' },
      });
    }

    const dealersList = Array.isArray(dealerRows) ? dealerRows : [];
    const dealerA = dealersList.find((d) => String(d.id) === String(rotA.dealer_id)) || null;
    const dealerB = dealersList.find((d) => String(d.id) === String(rotB.dealer_id)) || null;

    if (!dealerA || !dealerB || dealerA.is_active === false || dealerB.is_active === false) {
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

    // 4. Execute atomic PostgreSQL swap transaction (close both active rows, insert swapped rows, sync status)
    const requestKey = opKey || randomUUID();
    const pinnedRotA = expectedRotA || (!opKey && UUID_RE.test(String(rotA.id || '')) ? rotA.id : null);
    const pinnedRotB = expectedRotB || (!opKey && UUID_RE.test(String(rotB.id || '')) ? rotB.id : null);
    const pChange = {
      table_a_id: tblA.id,
      table_b_id: tblB.id,
      ...(pinnedRotA ? { expected_rotation_a_id: pinnedRotA } : {}),
      ...(pinnedRotB ? { expected_rotation_b_id: pinnedRotB } : {}),
      ...(actorId ? { actor: actorId } : {}),
    };

    const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_floor_swap_dealers', {
      p_venue: venueId,
      p_key: requestKey,
      p_change: pChange,
    });

    if (rpcErr) {
      const rejected = floorRejection(rpcErr, 'DEALER_SWAP_CONFLICT');
      if (rejected) {
        return res.status(rejected.status).json({ success: false, error: rejected.error });
      }
      console.error('[dealers/swap] Atomic swap RPC failed:', rpcErr.message || rpcErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Swap Dealers' },
      });
    }

    const answer = buildSwapAnswer(rpcData, {
      tblA,
      tblB,
      dealerA,
      dealerB,
      overrideCertification,
      certWarnings,
    });

    // 5. Record immutable audit entry (FK-safe for owner-only Path-2 accounts)
    const { staffId, userId, actorType } = await resolveAuditActor(supabase, staff);
    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: actorType,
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
        new_rotation_ids: [answer.table_a.new_rotation_id, answer.table_b.new_rotation_id].filter(Boolean),
        override_certification: overrideCertification,
        certification_warnings: certWarnings,
        operation_key: requestKey,
      },
    });
    if (auditErr) {
      console.warn('[dealers/swap] Audit insert warning:', auditErr.message || auditErr);
    }

    broadcastTableSync({
      venueId,
      tableNumber: tblA.table_number,
      toTable: tblB.table_number,
      reason: 'dealer_swap',
      event_type: 'dealer_swap',
    });
    broadcastTableSync({
      venueId,
      tableNumber: tblB.table_number,
      toTable: tblA.table_number,
      reason: 'dealer_swap',
      event_type: 'dealer_swap',
    });
    // Wall TVs: the same change, on the channel they listen to. Awaited (2 s cap):
    // a serverless function can stop as soon as its handler returns.
    await broadcastTvDealerRotation({ venueId, reason: 'dealer_swap' });

    return res.status(200).json({
      success: true,
      data: answer,
    });
  } catch (err) {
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
