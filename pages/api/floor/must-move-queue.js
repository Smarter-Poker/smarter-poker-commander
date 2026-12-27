/**
 * Automated Multi-Table Must-Move Chain & Main-Game Balancing Queue API (P3-15)
 * GET / POST / PATCH /api/commander/floor/must-move-queue
 *
 * Backed by `public.commander_must_move_queue`:
 *  - GET:   Lists active (`queued`, `called`) must-move chain entries for `venue_id`
 *           ordered strictly by `must_move_order ASC`.
 *  - POST:  Enqueues one or more feeder players onto the must-move chain with
 *           strictly monotonic `must_move_order` (`max + 1`).
 *  - PATCH: Supports `action: 'call_next' | 'complete_move' | 'exempt' | 'cancel'`,
 *           moving the #1 `must_move_order` player into `main_table_id` (and optionally
 *           updating `commander_table_seats` when `target_seat_number` is supplied) +
 *           firing `emitServerVenuePulse({ venueId, entity: 'tables' })`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { emitServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import {
  releaseGameSeatForTableSeat,
  occupyGameSeatForTableSeat,
} from '../../../src/lib/commander/tableSeatMirror';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MUST_MOVE_COLUMNS = [
  'id',
  'venue_id',
  'game_type',
  'stakes',
  'feeder_table_id',
  'main_table_id',
  'feeder_game_id',
  'main_game_id',
  'member_id',
  'player_id',
  'player_name',
  'feeder_seat_number',
  'must_move_order',
  'status',
  'called_at',
  'completed_at',
  'created_by_staff_id',
  'created_at',
].join(', ');

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/must-move-queue');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function safeUuidOrNull(val) {
  const s = String(val ?? '').trim();
  return UUID_RE.test(s) ? s : null;
}

function fireTablesPulse(venueId) {
  if (venueId == null) return;
  Promise.resolve(
    emitServerVenuePulse({ venueId: Number(venueId), entity: 'tables' })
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

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'GET' && staff.role && denyUnlessRole(res, staff, WAITLIST_ROLES, 'Managing Must-Move Chain')) {
      return;
    }

    const rawVenueId =
      req.method === 'GET'
        ? (req.query?.venue_id ?? staff.venue_id)
        : (req.body?.venue_id ?? req.query?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Must-Move Queue')) return;

    const supabase = getSupabase();

    // ── GET: Active Must-Move Chain Ordered By must_move_order ASC ────────────
    if (req.method === 'GET') {
      let query = supabase
        .from('commander_must_move_queue')
        .select(MUST_MOVE_COLUMNS)
        .eq('venue_id', venueId)
        .in('status', ['queued', 'called'])
        .order('must_move_order', { ascending: true });

      const mainTableId = String(req.query?.main_table_id || '').trim();
      const feederTableId = String(req.query?.feeder_table_id || '').trim();
      const gameType = String(req.query?.game_type || '').trim();
      const stakes = String(req.query?.stakes || '').trim();

      if (mainTableId) query = query.eq('main_table_id', mainTableId);
      if (feederTableId) query = query.eq('feeder_table_id', feederTableId);
      if (gameType) query = query.eq('game_type', gameType);
      if (stakes) query = query.eq('stakes', stakes);

      const { data: rows, error } = await query;
      if (error) {
        console.warn('[floor/must-move-queue] GET failed:', error.message || error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Must-Move Queue' },
        });
      }

      const queue = (Array.isArray(rows) ? rows : [])
        .slice()
        .sort((a, b) => (Number(a.must_move_order) || 0) - (Number(b.must_move_order) || 0));

      return res.status(200).json({
        success: true,
        data: {
          queue,
          next_to_move: queue[0] || null,
          total_active: queue.length,
        },
      });
    }

    // ── POST: Enqueue One Or More Feeder Players With Monotonic must_move_order
    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const defaultGameType = String(body.game_type || 'NLH').trim().toUpperCase();
      const defaultStakes = String(body.stakes || '').trim();
      const defaultFeederTableId = String(body.feeder_table_id || '').trim();
      const defaultMainTableId = String(body.main_table_id || '').trim();
      const defaultFeederGameId = safeUuidOrNull(body.feeder_game_id);
      const defaultMainGameId = safeUuidOrNull(body.main_game_id);

      const rawPlayers = Array.isArray(body.players) && body.players.length > 0
        ? body.players
        : [body];

      const validInputs = [];
      for (const p of rawPlayers) {
        if (!p || typeof p !== 'object') continue;
        const playerName = String(p.player_name || '').trim();
        const feederTableId = String(p.feeder_table_id || defaultFeederTableId || '').trim();
        const mainTableId = String(p.main_table_id || defaultMainTableId || '').trim();
        const gameType = String(p.game_type || defaultGameType || 'NLH').trim().toUpperCase();
        const stakes = String(p.stakes ?? defaultStakes ?? '').trim();

        if (!playerName || !feederTableId || !mainTableId || !stakes) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'player_name, feeder_table_id, main_table_id, and stakes Are Required For Every Must-Move Entry',
            },
          });
        }
        if (feederTableId === mainTableId) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'feeder_table_id And main_table_id Must Be Distinct Tables',
            },
          });
        }

        const seatRaw = p.feeder_seat_number;
        const seatNum = seatRaw !== undefined && seatRaw !== null && seatRaw !== ''
          ? Number(seatRaw)
          : null;

        validInputs.push({
          player_name: playerName.slice(0, 120),
          feeder_table_id: feederTableId,
          main_table_id: mainTableId,
          feeder_game_id: safeUuidOrNull(p.feeder_game_id) ?? defaultFeederGameId,
          main_game_id: safeUuidOrNull(p.main_game_id) ?? defaultMainGameId,
          game_type: gameType,
          stakes,
          member_id: safeUuidOrNull(p.member_id),
          player_id: safeUuidOrNull(p.player_id),
          feeder_seat_number: Number.isInteger(seatNum) && seatNum >= 1 && seatNum <= 12 ? seatNum : null,
        });
      }

      if (validInputs.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'At Least One Feeder Player Is Required' },
        });
      }

      const { data: maxRows, error: maxErr } = await supabase
        .from('commander_must_move_queue')
        .select('must_move_order')
        .eq('venue_id', venueId)
        .order('must_move_order', { ascending: false })
        .limit(1);

      if (maxErr) {
        console.warn('[floor/must-move-queue] max order read failed:', maxErr.message || maxErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Compute Must-Move Order' },
        });
      }

      const currentMaxOrder = Array.isArray(maxRows) && maxRows.length > 0
        ? Math.max(0, Number(maxRows[0]?.must_move_order) || 0)
        : 0;

      const createdByStaffId = safeUuidOrNull(staff?.id);
      const rowsToInsert = validInputs.map((item, idx) => ({
        venue_id: venueId,
        game_type: item.game_type,
        stakes: item.stakes,
        feeder_table_id: item.feeder_table_id,
        main_table_id: item.main_table_id,
        feeder_game_id: item.feeder_game_id,
        main_game_id: item.main_game_id,
        member_id: item.member_id,
        player_id: item.player_id,
        player_name: item.player_name,
        feeder_seat_number: item.feeder_seat_number,
        must_move_order: currentMaxOrder + idx + 1,
        status: 'queued',
        created_by_staff_id: createdByStaffId,
      }));

      const { data: inserted, error: insertErr } = await supabase
        .from('commander_must_move_queue')
        .insert(rowsToInsert)
        .select(MUST_MOVE_COLUMNS);

      if (insertErr) {
        console.warn('[floor/must-move-queue] POST insert failed:', insertErr.message || insertErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Enqueue Must-Move Players' },
        });
      }

      fireTablesPulse(venueId);

      const insertedList = Array.isArray(inserted) ? inserted : (inserted ? [inserted] : rowsToInsert);
      return res.status(201).json({
        success: true,
        data: {
          inserted: insertedList,
          queue_count: insertedList.length,
        },
      });
    }

    // ── PATCH: call_next | complete_move | exempt | cancel ────────────────────
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (!['call_next', 'complete_move', 'exempt', 'cancel'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_ACTION',
          message: 'action Must Be One Of: call_next, complete_move, exempt, cancel',
        },
      });
    }

    const explicitId = String(body.id || body.queue_id || '').trim();
    const filterMainTableId = String(body.main_table_id || '').trim();

    let activeQuery = supabase
      .from('commander_must_move_queue')
      .select(MUST_MOVE_COLUMNS)
      .eq('venue_id', venueId)
      .in('status', ['queued', 'called'])
      .order('must_move_order', { ascending: true });

    if (filterMainTableId) {
      activeQuery = activeQuery.eq('main_table_id', filterMainTableId);
    }

    const { data: activeRows, error: activeErr } = await activeQuery;
    if (activeErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Read Must-Move Chain' },
      });
    }

    const sortedActive = (Array.isArray(activeRows) ? activeRows : [])
      .slice()
      .sort((a, b) => (Number(a.must_move_order) || 0) - (Number(b.must_move_order) || 0));

    if (sortedActive.length === 0) {
      return res.status(404).json({
        success: false,
        error: { code: 'EMPTY_QUEUE', message: 'No Active Must-Move Players In Queue' },
      });
    }

    const firstInChain = sortedActive[0];
    const targetEntry = explicitId
      ? sortedActive.find((r) => String(r.id) === explicitId)
      : firstInChain;

    if (!targetEntry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Must-Move Entry Not Found In Active Queue' },
      });
    }

    // Strict FIFO Must-Move Rule: call_next & complete_move operate on #1 must_move_order
    // for that main_table_id unless preceding players were already exempted/cancelled.
    const firstForSameMain = sortedActive.find(
      (r) => String(r.main_table_id) === String(targetEntry.main_table_id)
    ) || firstInChain;

    if (
      ['call_next', 'complete_move'].includes(action) &&
      String(firstForSameMain.id) !== String(targetEntry.id)
    ) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'MUST_MOVE_ORDER_VIOLATION',
          message: `${firstForSameMain.player_name} (#${firstForSameMain.must_move_order}) Must Move Before ${targetEntry.player_name}`,
          next_required_entry_id: firstForSameMain.id,
        },
      });
    }

    const nowIso = new Date().toISOString();
    let patchPayload;
    if (action === 'call_next') {
      patchPayload = { status: 'called', called_at: nowIso };
    } else if (action === 'complete_move') {
      patchPayload = {
        status: 'completed',
        called_at: targetEntry.called_at || nowIso,
        completed_at: nowIso,
      };
    } else if (action === 'exempt') {
      patchPayload = { status: 'exempt', completed_at: nowIso };
    } else {
      patchPayload = { status: 'cancelled', completed_at: nowIso };
    }

    const { data: updatedRow, error: updErr } = await supabase
      .from('commander_must_move_queue')
      .update(patchPayload)
      .eq('id', targetEntry.id)
      .eq('venue_id', venueId)
      .select(MUST_MOVE_COLUMNS)
      .maybeSingle();

    if (updErr) {
      console.warn('[floor/must-move-queue] PATCH update failed:', updErr.message || updErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Must-Move Entry' },
      });
    }

    let seatedRecord = null;
    const rawTargetSeat = body.target_seat_number;
    const targetSeatNumber =
      rawTargetSeat !== undefined && rawTargetSeat !== null && rawTargetSeat !== ''
        ? Number(rawTargetSeat)
        : null;

    if (
      action === 'complete_move' &&
      Number.isInteger(targetSeatNumber) &&
      targetSeatNumber >= 1 &&
      targetSeatNumber <= 12
    ) {
      let mainTableNumber = Number(body.target_table_number);
      let feederTableNumber = Number(body.feeder_table_number);

      if (!Number.isInteger(mainTableNumber) || mainTableNumber <= 0) {
        const tableIdsToLookup = [targetEntry.main_table_id, targetEntry.feeder_table_id].filter(Boolean);
        const { data: tableRows, error: tableRowsErr } = await supabase
          .from('commander_tables')
          .select('id, table_number')
          .eq('venue_id', venueId)
          .in('id', tableIdsToLookup);
        if (tableRowsErr) {
          console.warn('[floor/must-move-queue] table number lookup warning:', tableRowsErr.message || tableRowsErr);
        }

        for (const t of Array.isArray(tableRows) ? tableRows : []) {
          if (String(t.id) === String(targetEntry.main_table_id)) {
            mainTableNumber = Number(t.table_number);
          }
          if (String(t.id) === String(targetEntry.feeder_table_id)) {
            feederTableNumber = Number(t.table_number);
          }
        }
      }

      if (
        Number.isInteger(feederTableNumber) &&
        feederTableNumber > 0 &&
        Number.isInteger(Number(targetEntry.feeder_seat_number)) &&
        Number(targetEntry.feeder_seat_number) > 0
      ) {
        const feederSeatNum = Number(targetEntry.feeder_seat_number);
        const { error: clearFeederErr } = await supabase
          .from('commander_table_seats')
          .update({
            status: 'empty',
            player_name: null,
            member_id: null,
          })
          .eq('venue_id', venueId)
          .eq('table_number', feederTableNumber)
          .eq('seat_number', feederSeatNum);
        if (clearFeederErr) {
          console.warn('[floor/must-move-queue] clear feeder seat warning:', clearFeederErr.message || clearFeederErr);
        }
        try {
          await releaseGameSeatForTableSeat(supabase, {
            venueId,
            tableNumber: feederTableNumber,
            seatNumber: feederSeatNum,
            memberId: targetEntry.member_id || null,
            moving: true,
          });
        } catch (mirrorReleaseErr) {
          console.warn('[floor/must-move-queue] mirror release warning:', mirrorReleaseErr?.message || mirrorReleaseErr);
        }
      }

      if (Number.isInteger(mainTableNumber) && mainTableNumber > 0) {
        const seatPayload = {
          venue_id: venueId,
          table_number: mainTableNumber,
          seat_number: targetSeatNumber,
          player_name: targetEntry.player_name,
          member_id: targetEntry.member_id || null,
          status: 'occupied',
          seated_at: nowIso,
        };
        const { data: upsertedSeat, error: seatErr } = await supabase
          .from('commander_table_seats')
          .upsert(seatPayload, { onConflict: 'venue_id,table_number,seat_number' })
          .select('venue_id, table_number, seat_number, player_name, member_id, status')
          .maybeSingle();
        if (!seatErr) {
          seatedRecord = upsertedSeat || seatPayload;
          try {
            await occupyGameSeatForTableSeat(supabase, {
              venueId,
              tableNumber: mainTableNumber,
              seatNumber: targetSeatNumber,
              player: {
                player_id: targetEntry.player_id || null,
                player_name: targetEntry.player_name,
              },
              seatedAt: nowIso,
            });
          } catch (mirrorOccupyErr) {
            console.warn('[floor/must-move-queue] mirror occupy warning:', mirrorOccupyErr?.message || mirrorOccupyErr);
          }
        }
      }
    }

    fireTablesPulse(venueId);

    return res.status(200).json({
      success: true,
      data: {
        action,
        entry: updatedRow || { ...targetEntry, ...patchPayload },
        ...(seatedRecord ? { target_seat: seatedRecord } : {}),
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
