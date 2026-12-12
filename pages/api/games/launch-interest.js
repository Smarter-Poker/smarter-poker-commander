import { deliverClaimedSeatCall } from '../waitlist/[id]/call';
import { createHash, randomUUID } from 'node:crypto';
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
} from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { floorRejection } from '../../../src/lib/commander/floorOperationServer';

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

    // Older clients used a prefixed request ID. PostgreSQL owns its durable receipt.
    const key = idempotencyKey
      ? createHash('sha256').update(String(idempotencyKey)).digest('hex').slice(0, 32)
      : randomUUID();
    const normalizedGameType = String(game_type || '').trim().toLowerCase().replace(/\s+/g, '_');
    const { data: launch, error } = await supabase.rpc('commander_floor_open', {
      p_venue: venueId, p_key: key, p_game: {
        launch_interest: true, actor: staff.id, table_id, game_type: normalizedGameType, stakes, max_players, min_buyin, max_buyin,
        ...(Array.isArray(req.body.waitlist_ids) ? { waitlist_ids: req.body.waitlist_ids } : {}),
      },
    });
    if (error) {
      const rejected = floorRejection(error, 'LAUNCH_CONFLICT');
      if (rejected) {
        timer.flush();
        return res.status(rejected.status).json({ success: false, error: rejected.error });
      }
      throw error;
    }
    if (launch.replayed) {
      res.setHeader('X-Idempotent-Replay', 'true');
      timer.flush();
      return res.status(200).json({ success: true, data: launch });
    }
    const createdGame = launch.game;
    const calledPlayers = launch.called_players;
    const tableRow = { table_number: launch.table_number };
    // The RPC is the sole claimant. Lost replies replay its receipt without sending another notification.
    const delivery = await Promise.all(calledPlayers.map(async claimed => {
      try {
        const { data: row, error } = await supabase.from('commander_waitlist')
          .select('*, poker_venues(id,name,auto_text_enabled)').eq('venue_id', venueId).eq('id', claimed.id)
          .eq('status', 'called').eq('last_called_at', claimed.last_called_at).maybeSingle();
        if (error || !row) return { id: claimed.id, notifications_sent: 0, status: 'unconfirmed' };
        const result = await deliverClaimedSeatCall({
          entry: { ...row, status: 'waiting', last_called_at: claimed.previous_called_at, call_count: claimed.call_count - 1 },
          updatedEntry: row, staff, req, resolvedTableNumber: launch.table_number, now: claimed.last_called_at,
          nextCallCount: claimed.call_count, id: claimed.id,
        });
        return { id: claimed.id, notifications_sent: result.notifications_sent, sms_status: result.call_delivery.sms_status };
      } catch (err) {
        console.warn('[launch-interest] seat call delivery could not be confirmed', err?.message);
        return { id: claimed.id, notifications_sent: 0, status: 'unconfirmed' };
      }
    }));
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
        players_notified: delivery.filter(item => item.notifications_sent > 0).length,
        delivery,
        social_post: socialPublish,
      },
    };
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
