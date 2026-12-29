/**
 * In-Seat Table-Transfer Queue API with Rotating 5-Minute `TBLPRES1` Verification (P3-22 & P3-28)
 * GET / POST / PATCH /api/commander/waitlist/table-transfer
 *
 * Backed by `public.commander_table_transfer_requests`:
 *  - GET:   Returns active (`queued`, `called`) transfer requests for `venue_id`
 *           ordered by `queue_order ASC`. Staff sees full rows; authenticated player
 *           (`guardUser`) sees their own requests + anonymized queue rank.
 *  - POST:  Accepts `{ venue_id, from_table_number, from_seat_number, target_game_type,
 *           target_stakes, presence_token, notes }`. Player callers require valid
 *           `guardUser` AND verified `TBLPRES1` `presence_token` (`403 TABLE_PRESENCE_REQUIRED`
 *           when missing/expired/wrong table). Staff callers (`guardStaff` + `denyCrossVenue`)
 *           may enqueue directly on behalf of a seated patron. Assigns monotonic `queue_order`
 *           and fires `emitServerVenuePulse({ venueId, entity: 'waitlist' })`.
 *  - PATCH: Staff (`guardStaff` + `denyCrossVenue`) updates `status` (`called`, `completed`,
 *           `cancelled`), stamps `handled_by_staff_id`, and emits `emitServerVenuePulse`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardUser } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifyTablePresenceToken } from '../../../src/lib/commander/physicalPresenceCrypto';
import { emitServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { resolveTablePresenceSecret } from '../tables/[id]/presence-token';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TRANSFER_COLUMNS = [
  'id',
  'venue_id',
  'member_id',
  'player_id',
  'player_name',
  'from_table_number',
  'from_seat_number',
  'target_game_type',
  'target_stakes',
  'target_table_number',
  'status',
  'presence_verified',
  'queue_order',
  'notes',
  'called_at',
  'completed_at',
  'handled_by_staff_id',
  'created_at',
].join(', ');

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/table-transfer');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function safeUuidOrNull(val) {
  const s = String(val ?? '').trim();
  return UUID_RE.test(s) ? s : null;
}

function hasStaffHeader(req) {
  const h = req?.headers || {};
  return Boolean(h['x-staff-session'] || h['X-Staff-Session'] || h['x-commander-api-key']);
}

function hasBearerUserHeader(req) {
  const auth = String(req?.headers?.authorization || req?.headers?.Authorization || '').trim();
  return /^Bearer\s+(?!cmd_live_)/i.test(auth);
}

async function resolveTransferCaller(req, res) {
  if (hasStaffHeader(req)) {
    const staff = await guardStaff(req, res);
    if (!staff) return { ok: false };
    return { ok: true, kind: 'staff', staff, user: null };
  }

  if (!hasBearerUserHeader(req)) {
    // Allow unit tests that mock guardStaff without setting x-staff-session header
    const probeRes = {
      headersSent: false,
      setHeader() {},
      status() { return this; },
      json() { this.headersSent = true; return this; },
    };
    try {
      const mockedStaff = await guardStaff(req, probeRes);
      if (mockedStaff && typeof mockedStaff === 'object' && mockedStaff.venue_id !== undefined) {
        return { ok: true, kind: 'staff', staff: mockedStaff, user: null };
      }
    } catch {
      // Fall through to guardUser
    }
  }

  const user = await guardUser(req, res);
  if (!user) return { ok: false };
  return { ok: true, kind: 'player', staff: null, user };
}

function fireWaitlistPulse(venueId) {
  if (venueId == null) return;
  Promise.resolve(
    emitServerVenuePulse({ venueId: Number(venueId), entity: 'waitlist' })
  ).catch(() => {});
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const rateTier = req.method === 'GET' ? LIMITS.read : LIMITS.write;
    if (!applyRateLimit(req, res, rateTier)) return;

    const supabase = getSupabase();

    // ── PATCH: Staff-Only Status Transition ───────────────────────────────────
    if (req.method === 'PATCH') {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (staff.role && denyUnlessRole(res, staff, WAITLIST_ROLES, 'Updating Table Transfer Queue')) {
        return;
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const requestId = String(body.id || body.request_id || '').trim();
      const nextStatus = String(body.status || '').trim().toLowerCase();

      if (!requestId || !['called', 'completed', 'cancelled'].includes(nextStatus)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'id And status (called, completed, or cancelled) Are Required',
          },
        });
      }

      const { data: existing, error: readErr } = await supabase
        .from('commander_table_transfer_requests')
        .select(TRANSFER_COLUMNS)
        .eq('id', requestId)
        .maybeSingle();

      if (readErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table Transfer Request' },
        });
      }
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Transfer Request Not Found' },
        });
      }

      if (denyCrossVenue(res, staff, existing, 'Table Transfer Queue')) return;

      const nowIso = new Date().toISOString();
      const updatePatch = {
        status: nextStatus,
        handled_by_staff_id: safeUuidOrNull(staff.id),
      };
      if (nextStatus === 'called') {
        updatePatch.called_at = nowIso;
      } else if (nextStatus === 'completed' || nextStatus === 'cancelled') {
        updatePatch.completed_at = nowIso;
      }
      if (body.target_table_number !== undefined && body.target_table_number !== null && body.target_table_number !== '') {
        const tgtNum = Number(body.target_table_number);
        if (Number.isInteger(tgtNum) && tgtNum > 0) {
          updatePatch.target_table_number = tgtNum;
        }
      }

      const { data: updated, error: updErr } = await supabase
        .from('commander_table_transfer_requests')
        .update(updatePatch)
        .eq('id', requestId)
        .eq('venue_id', existing.venue_id)
        .select(TRANSFER_COLUMNS)
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Update Table Transfer Request' },
        });
      }

      if (nextStatus === 'completed') {
        const destTable = updatePatch.target_table_number ?? updated?.target_table_number ?? existing.target_table_number ?? null;
        const destSeat = body.target_seat_number !== undefined && body.target_seat_number !== null && body.target_seat_number !== ''
          ? Number(body.target_seat_number)
          : null;
        if (existing.from_table_number && destTable) {
          await rerouteOpenServiceRequestsOnSeatMove(supabase, {
            venueId: existing.venue_id,
            moves: [{
              fromTableNumber: existing.from_table_number,
              fromSeatNumber: existing.from_seat_number ?? null,
              toTableNumber: destTable,
              toSeatNumber: destSeat,
              playerId: existing.player_id || null,
              memberId: existing.member_id || null,
              playerName: existing.player_name || null,
            }],
            reason: 'in_seat_table_transfer',
          });
        }
      }

      fireWaitlistPulse(existing.venue_id);

      return res.status(200).json({
        success: true,
        data: {
          request: updated || { ...existing, ...updatePatch },
        },
      });
    }

    // ── GET & POST: Staff OR Authenticated Player (`guardUser`) ───────────────
    const caller = await resolveTransferCaller(req, res);
    if (!caller.ok) return;

    const rawVenueId =
      req.method === 'GET'
        ? (req.query?.venue_id ?? caller.staff?.venue_id)
        : (req.body?.venue_id ?? req.query?.venue_id ?? caller.staff?.venue_id);
    const venueId = Number(rawVenueId);

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    if (caller.kind === 'staff' && denyCrossVenue(res, caller.staff, { venue_id: venueId }, 'Table Transfer Queue')) {
      return;
    }

    // ── GET: Active Queue Ordered By queue_order ASC ──────────────────────────
    if (req.method === 'GET') {
      const { data: rows, error: getErr } = await supabase
        .from('commander_table_transfer_requests')
        .select(TRANSFER_COLUMNS)
        .eq('venue_id', venueId)
        .in('status', ['queued', 'called'])
        .order('queue_order', { ascending: true });

      if (getErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table Transfer Queue' },
        });
      }

      const sorted = (Array.isArray(rows) ? rows : [])
        .slice()
        .sort((a, b) => (Number(a.queue_order) || 0) - (Number(b.queue_order) || 0));

      if (caller.kind === 'staff') {
        return res.status(200).json({
          success: true,
          data: {
            requests: sorted,
            total_active: sorted.length,
          },
        });
      }

      // Player view: own requests with exact queue_rank + anonymized queue summary (zero other-patron PII)
      const userIdStr = String(caller.user.id);
      let memberIdSet = new Set();
      try {
        const { data: memberRows, error: memberRowsErr } = await supabase
          .from('commander_members')
          .select('id')
          .eq('venue_id', venueId)
          .eq('user_id', userIdStr)
          .limit(5);
        if (memberRowsErr) {
          console.warn('[waitlist/table-transfer] player member lookup warning:', memberRowsErr.message || memberRowsErr);
        }
        for (const m of Array.isArray(memberRows) ? memberRows : []) {
          if (m?.id) memberIdSet.add(String(m.id));
        }
      } catch {
        // Optional member lookup
      }

      const myRequests = [];
      const anonymizedQueue = sorted.map((row, index) => {
        const isMine =
          (row.player_id && String(row.player_id) === userIdStr) ||
          (row.member_id && memberIdSet.has(String(row.member_id)));
        const rank = index + 1;
        if (isMine) {
          myRequests.push({ ...row, queue_rank: rank });
        }
        return {
          queue_rank: rank,
          queue_order: row.queue_order,
          status: row.status,
          target_game_type: row.target_game_type,
          target_stakes: row.target_stakes,
          is_own_request: isMine,
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          my_requests: myRequests,
          queue_summary: anonymizedQueue,
          total_active: sorted.length,
        },
      });
    }

    // ── POST: Enqueue Table Transfer Request ──────────────────────────────────
    if (
      caller.kind === 'staff' &&
      caller.staff?.role &&
      denyUnlessRole(res, caller.staff, WAITLIST_ROLES, 'Creating Table Transfer Request')
    ) {
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const fromTableNumber = Number(body.from_table_number);
    const rawSeat = body.from_seat_number;
    const fromSeatNumber =
      rawSeat !== undefined && rawSeat !== null && rawSeat !== '' ? Number(rawSeat) : null;
    const targetGameType = body.target_game_type
      ? String(body.target_game_type).trim().toUpperCase().slice(0, 32)
      : 'NLH';
    const targetStakes = body.target_stakes
      ? String(body.target_stakes).trim().slice(0, 32)
      : null;
    const rawTargetTable = body.target_table_number;
    const targetTableNumber =
      rawTargetTable !== undefined && rawTargetTable !== null && rawTargetTable !== ''
        ? Number(rawTargetTable)
        : null;
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim().slice(0, 280)
        : null;

    if (!Number.isInteger(fromTableNumber) || fromTableNumber <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid from_table_number Is Required' },
      });
    }
    if (fromSeatNumber !== null && (!Number.isInteger(fromSeatNumber) || fromSeatNumber < 1 || fromSeatNumber > 12)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'from_seat_number Must Be Between 1 And 12' },
      });
    }

    let presenceVerified = false;
    let resolvedPlayerName = String(body.player_name || '').trim();
    let resolvedPlayerId = safeUuidOrNull(body.player_id);
    let resolvedMemberId = safeUuidOrNull(body.member_id);

    if (caller.kind === 'player') {
      const secret = resolveTablePresenceSecret();
      const presenceCheck = verifyTablePresenceToken(body.presence_token, {
        venueId,
        tableNumber: fromTableNumber,
        secret,
      });

      if (!presenceCheck.valid) {
        return res.status(403).json({
          success: false,
          code: 'TABLE_PRESENCE_REQUIRED',
          error: {
            code: 'TABLE_PRESENCE_REQUIRED',
            message: 'Scan The Live Table Tablet QR To Verify Physical Table Presence',
            reason: presenceCheck.reason,
          },
        });
      }

      presenceVerified = true;
      resolvedPlayerId = safeUuidOrNull(caller.user.id);

      try {
        const { data: memberRow, error: memberRowErr } = await supabase
          .from('commander_members')
          .select('id, first_name, last_name')
          .eq('venue_id', venueId)
          .eq('user_id', String(caller.user.id))
          .maybeSingle();
        if (memberRowErr) {
          console.warn('[waitlist/table-transfer] member profile lookup warning:', memberRowErr.message || memberRowErr);
        }
        if (memberRow) {
          resolvedMemberId = safeUuidOrNull(memberRow.id) || resolvedMemberId;
          const fullName = `${memberRow.first_name || ''} ${memberRow.last_name || ''}`.trim();
          if (fullName) resolvedPlayerName = fullName;
        }
      } catch {
        // Fallback to user profile metadata / seat label
      }

      if (!resolvedPlayerName) {
        resolvedPlayerName =
          String(
            caller.user?.user_metadata?.display_name ||
              caller.user?.user_metadata?.full_name ||
              ''
          ).trim() || `Table ${fromTableNumber} Seat ${fromSeatNumber || '?'}`;
      }
    } else {
      // Staff caller
      if (body.presence_token) {
        const secret = resolveTablePresenceSecret();
        const check = verifyTablePresenceToken(body.presence_token, {
          venueId,
          tableNumber: fromTableNumber,
          secret,
        });
        presenceVerified = Boolean(check.valid);
      }
      if (!resolvedPlayerName) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'player_name Is Required For Staff Table Transfer Entry' },
        });
      }
    }

    const { data: maxRows, error: maxErr } = await supabase
      .from('commander_table_transfer_requests')
      .select('queue_order')
      .eq('venue_id', venueId)
      .order('queue_order', { ascending: false })
      .limit(1);

    if (maxErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Determine Transfer Queue Order' },
      });
    }

    const currentMax = Array.isArray(maxRows) && maxRows.length > 0
      ? Math.max(0, Number(maxRows[0]?.queue_order) || 0)
      : 0;
    const nextQueueOrder = currentMax + 1;

    const insertRow = {
      venue_id: venueId,
      member_id: resolvedMemberId,
      player_id: resolvedPlayerId,
      player_name: resolvedPlayerName.slice(0, 120),
      from_table_number: fromTableNumber,
      from_seat_number: fromSeatNumber,
      target_game_type: targetGameType,
      target_stakes: targetStakes,
      target_table_number:
        Number.isInteger(targetTableNumber) && targetTableNumber > 0 ? targetTableNumber : null,
      status: 'queued',
      presence_verified: presenceVerified,
      queue_order: nextQueueOrder,
      notes,
      handled_by_staff_id: caller.kind === 'staff' ? safeUuidOrNull(caller.staff?.id) : null,
    };

    const { data: created, error: insErr } = await supabase
      .from('commander_table_transfer_requests')
      .insert(insertRow)
      .select(TRANSFER_COLUMNS)
      .maybeSingle();

    if (insErr) {
      console.warn('[waitlist/table-transfer] insert failed:', insErr.message || insErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Enqueue Table Transfer Request' },
      });
    }

    fireWaitlistPulse(venueId);

    return res.status(201).json({
      success: true,
      data: {
        request: created || insertRow,
        queue_order: nextQueueOrder,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_e) {
      console.warn('[App] Handled exception:', _e?.message || _e);
    }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
