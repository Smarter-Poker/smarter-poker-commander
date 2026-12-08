/**
 * Interest List -> One-Tap Launch Table & Bulk-Notify API
 * POST /api/commander/games/launch-interest
 *
 * Atomically converts an active interest/waitlist queue into a live running
 * cash table: marks the chosen idle table `in_use`, creates the `commander_games`
 * record, advances up to `max_players` waiting players to `called` with
 * `last_called_at`, and records an audit trail entry.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { publishVenueSocialEvent } from '../../../src/lib/commander/socialAutoPost';
import {
  createServerTimer,
  validateRequestBody,
  extractIdempotencyKey,
  lookupIdempotentResponse,
  storeIdempotentResponse,
} from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/launch-interest');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const LAUNCH_SCHEMA = {
  table_id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
  game_type: { type: 'string', required: true, minLength: 2, maxLength: 32 },
  stakes: { type: 'string', required: true, minLength: 1, maxLength: 32 },
  max_players: { type: 'integer', min: 2, max: 10, default: 9 },
  min_buyin: { type: 'number', min: 0, max: 1000000, default: 100 },
  max_buyin: { type: 'number', min: 0, max: 1000000, default: 1000 },
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    // Floor opens games from the interest list (Table Captain parity); it used to
    // get 403 here because the route was manager-only (wave-2 QA A9).
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Launching A Game')) return;

    const venueId = Number(staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    const idempotencyKey = extractIdempotencyKey(req);
    const idempScope = `launch_interest:${venueId}`;
    if (idempotencyKey) {
      const cached = lookupIdempotentResponse(idempScope, idempotencyKey);
      if (cached) {
        res.setHeader('X-Idempotent-Replay', 'true');
        timer.flush();
        return res.status(cached.status).json(cached.payload);
      }
    }

    const parsed = validateRequestBody(req.body || {}, LAUNCH_SCHEMA);
    if (!parsed.ok) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.errors.join('; ') },
      });
    }

    const { table_id, game_type, stakes, max_players, min_buyin, max_buyin } = parsed.value;
    const supabase = getSupabase();

    // Verify table belongs to venue and is available
    const { data: tableRow, error: tableErr } = await supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, status')
      .eq('id', table_id)
      .maybeSingle();

    if (tableErr) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Target Table' },
      });
    }
    if (!tableRow || Number(tableRow.venue_id) !== venueId) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found For This Venue' },
      });
    }
    if (tableRow.status === 'in_use') {
      timer.flush();
      return res.status(409).json({
        success: false,
        error: { code: 'TABLE_BUSY', message: `Table ${tableRow.table_number} Already Has A Running Game` },
      });
    }

    const nowIso = new Date().toISOString();
    const { data: createdGame, error: gameErr } = await supabase
      .from('commander_games')
      .insert({
        venue_id: venueId,
        table_id: tableRow.id,
        game_type: game_type.toLowerCase(),
        stakes,
        max_players,
        min_buyin,
        max_buyin,
        current_players: 0,
        status: 'running',
        started_at: nowIso,
      })
      .select('id, venue_id, table_id, game_type, stakes, max_players, status')
      .maybeSingle();

    if (gameErr || !createdGame) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Open New Table Game' },
      });
    }

    const { error: tblUpdateErr } = await supabase
      .from('commander_tables')
      .update({
        status: 'in_use',
        game_type: game_type.toLowerCase(),
        stakes,
      })
      .eq('id', tableRow.id)
      .eq('venue_id', venueId);

    if (tblUpdateErr) {
      console.error('[launch-interest] table status update failed — rolling back created game', tblUpdateErr.message);
      const { error: rollbackErr } = await supabase
        .from('commander_games')
        .delete()
        .eq('id', createdGame.id)
        .eq('venue_id', venueId);
      if (rollbackErr) {
        console.error('[launch-interest] rollback delete failed', rollbackErr.message);
      }
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Reserve Table — Game Launch Rolled Back' },
      });
    }

    // Promote up to `max_players` waiting interest-list entries to `called`
    const { data: waitingRows, error: waitErr } = await supabase
      .from('commander_waitlist')
      .select('id, player_name, player_phone, call_count')
      .eq('venue_id', venueId)
      .ilike('game_type', game_type)
      .eq('stakes', stakes)
      .eq('status', 'waiting')
      .order('created_at', { ascending: true })
      .limit(max_players);

    const calledPlayers = [];
    let waitlistWarning = null;
    if (waitErr) {
      console.warn('[launch-interest] waitlist lookup warning:', waitErr.message || waitErr);
      waitlistWarning = 'Table Opened, But Interest List Could Not Be Queried';
    } else if (Array.isArray(waitingRows) && waitingRows.length > 0) {
      const ids = waitingRows.map((w) => w.id);
      const { error: callErr } = await supabase
        .from('commander_waitlist')
        .update({
          status: 'called',
          last_called_at: nowIso,
        })
        .in('id', ids)
        .eq('venue_id', venueId);

      if (callErr) {
        console.warn('[launch-interest] waitlist bulk call warning:', callErr.message || callErr);
        waitlistWarning = 'Table Opened, But Calling Waiting Players Failed';
      } else {
        for (const w of waitingRows) {
          calledPlayers.push({
            id: w.id,
            player_name: w.player_name,
            has_phone: Boolean(w.player_phone),
          });
        }
      }
    }

    try {
      await logAction(
        { action: 'interest_list_table_launched', category: 'game' },
        {
          venueId,
          staffId: staff.id,
          targetType: 'commander_games',
          targetId: String(createdGame.id),
          targetName: `Table ${tableRow.table_number} ${createdGame.stakes} ${createdGame.game_type}`,
          metadata: {
            table_number: tableRow.table_number,
            game_type: createdGame.game_type,
            stakes: createdGame.stakes,
            called_count: calledPlayers.length,
          },
          req,
        }
      );
    } catch (auditErr) {
      console.warn('[launch-interest] audit log warning:', auditErr?.message || auditErr);
    }

    const socialPublish = await publishVenueSocialEvent(supabase, {
      venueId,
      eventType: 'interest_launched',
      data: {
        game_id: createdGame.id,
        table_number: tableRow.table_number,
        game_type: createdGame.game_type,
        stakes: createdGame.stakes,
        called_count: calledPlayers.length,
      },
    }).catch(() => ({ published: false, reason: 'unexpected_error' }));

    const payload = {
      success: true,
      data: {
        game: createdGame,
        table_number: tableRow.table_number,
        called_count: calledPlayers.length,
        called_players: calledPlayers,
        social_post: socialPublish,
        ...(waitlistWarning ? { waitlist_warning: waitlistWarning } : {}),
      },
    };
    if (idempotencyKey) {
      storeIdempotentResponse(idempScope, idempotencyKey, 200, payload);
    }

    timer.flush();
    return res.status(200).json(payload);
  } catch (err) {
    reportApiError(err, req);
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
