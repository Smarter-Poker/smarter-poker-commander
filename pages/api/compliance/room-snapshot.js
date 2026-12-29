// @ts-check
/**
 * One-Click Full-Room DR Snapshot API (Phase 5 - P5-20)
 * POST /api/compliance/room-snapshot
 *
 * Collects the venue's live operational & financial liability snapshot:
 *  - Active members count
 *  - Open table sessions
 *  - Active waitlist entries
 *  - Active tournaments
 *  - Open player-box / front-money / escrow liabilities
 * Signs the canonical bundle with a SHA-256 integrity manifest and returns it
 * for offline Emergency Paper Floor Sheet printing and DR archival.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/room-snapshot');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function stableJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

export function computeRoomSnapshotManifestSha256(snapshotBody) {
  return crypto
    .createHash('sha256')
    .update(stableJson(snapshotBody), 'utf8')
    .digest('hex');
}

/**
 * @param {() => any} buildQuery
 * @returns {Promise<Array<Record<string, any>>>}
 */
async function safeQueryRows(buildQuery) {
  try {
    const out = await readAllPages(buildQuery);
    return Array.isArray(out?.rows) ? out.rows : [];
  } catch {
    return [];
  }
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
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Room DR Snapshot')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Room DR Snapshot')) return;

    const sb = getSupabase();
    const generatedAt = new Date().toISOString();

    const [
      membersRows,
      openSessions,
      activeWaitlist,
      activeTournaments,
      escrowLiabilities,
      playerBoxes,
    ] = await Promise.all([
      safeQueryRows(() =>
        sb
          .from('commander_members')
          .select('id, membership_status, membership_active')
          .eq('venue_id', venueId)
          .eq('membership_active', true),
      ),
      safeQueryRows(() =>
        sb
          .from('commander_table_sessions')
          .select('id, table_number, seat_number, member_id, player_name, status, started_at, time_allocated_minutes, duration_minutes')
          .eq('venue_id', venueId)
          .in('status', ['active', 'paused', 'meal_break']),
      ),
      safeQueryRows(() =>
        sb
          .from('commander_waitlist')
          .select('id, player_name, game_type, stakes, position, status, created_at')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called']),
      ).then((rows) => sortRows([...rows], [['position', 'asc']])),
      safeQueryRows(() =>
        sb
          .from('commander_tournaments')
          .select('id, name, status, buyin_amount, current_level, players_remaining, current_entries, scheduled_start')
          .eq('venue_id', venueId)
          .in('status', ['registration', 'running', 'paused', 'final_table']),
      ),
      safeQueryRows(() =>
        sb
          .from('commander_unclaimed_prize_escrow')
          .select('id, member_id, player_name, amount_dollars, status')
          .eq('venue_id', venueId)
          .eq('status', 'escrowed'),
      ),
      safeQueryRows(() =>
        sb
          .from('commander_player_boxes')
          .select('id, box_number, member_id, holder_name, deposit_balance_cents, status')
          .eq('venue_id', venueId)
          .eq('status', 'open'),
      ),
    ]);

    const totalEscrowCents = escrowLiabilities.reduce(
      (sum, r) => sum + Math.round((Number(r.amount_dollars) || 0) * 100),
      0,
    );
    const totalBoxCents = playerBoxes.reduce(
      (sum, r) => sum + (Number(r.deposit_balance_cents) || 0),
      0,
    );

    const snapshotPayload = {
      schema: 'commander.room_dr_snapshot.v1',
      snapshot_id: crypto.randomUUID(),
      venue_id: venueId,
      generated_at: generatedAt,
      generated_by_staff_id: staff.id || null,
      counts: {
        active_members: membersRows.length,
        open_sessions: openSessions.length,
        active_waitlist: activeWaitlist.length,
        active_tournaments: activeTournaments.length,
        open_escrow_accounts: escrowLiabilities.length,
        open_player_boxes: playerBoxes.length,
      },
      liabilities: {
        escrow_total_cents: totalEscrowCents,
        player_box_total_cents: totalBoxCents,
        combined_total_cents: totalEscrowCents + totalBoxCents,
        escrow_accounts: escrowLiabilities,
        player_boxes: playerBoxes,
      },
      open_sessions: openSessions,
      active_waitlist: activeWaitlist,
      active_tournaments: activeTournaments,
    };

    const manifestSha256 = computeRoomSnapshotManifestSha256(snapshotPayload);

    // Best-effort audit log of DR snapshot generation
    try {
      await logAudit({
        venueId,
        staffId: staff.id || null,
        actorType: 'staff',
        action: 'room_dr_snapshot_generated',
        actionCategory: 'compliance',
        targetType: 'venue',
        targetId: String(venueId),
        metadata: {
          snapshot_id: snapshotPayload.snapshot_id,
          generated_at: generatedAt,
          manifest_sha256: manifestSha256,
          counts: snapshotPayload.counts,
          combined_liability_cents: snapshotPayload.liabilities.combined_total_cents,
        },
        req,
      });
    } catch {
      // Audit logging is non-fatal; signed bundle is still returned
    }

    return res.status(200).json({
      success: true,
      data: {
        snapshot: snapshotPayload,
        integrity: {
          algorithm: 'SHA-256',
          manifest_sha256: manifestSha256,
          signed_at: generatedAt,
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/compliance/room-snapshot] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
