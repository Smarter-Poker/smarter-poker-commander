/**
 * 1-Tap Interest-List Threshold -> Live Table Launch API (P4-22)
 * POST /api/commander/waitlist/launch-interest-list
 *
 * Verifies an interest list has reached `min_players` threshold, opens/activates
 * the target `commander_games` / table assignment, promotes the top `max_seats`
 * (default 9) interested patrons to `called` with a 15-minute hold window,
 * batch-sends SMS notifications when configured, records staff audit, and fires
 * `fireServerVenuePulse(venueId, ['waitlist', 'tables', 'tv'])`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { sendSMS, isTwilioConfigured } from '../../../src/lib/commander/twilio';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

const INTEREST_ELIGIBLE_STATUSES = ['interest', 'interested', 'waiting'];
const DEFAULT_MAX_SEATS = 9;
const DEFAULT_HOLD_MINUTES = 15;
const DEFAULT_MIN_PLAYERS = 6;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('waitlist/launch-interest-list');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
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
    if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Launching Interest List Game')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Interest List Launch')) return;

    const gameType = typeof body.game_type === 'string' ? body.game_type.trim().toUpperCase() : '';
    const stakes = typeof body.stakes === 'string' ? body.stakes.trim() : '';
    if (!gameType) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'game_type Is Required' },
      });
    }

    const minPlayers = Math.max(2, Math.min(20, Number(body.min_players) || DEFAULT_MIN_PLAYERS));
    const maxSeats = Math.max(2, Math.min(12, Number(body.max_seats) || DEFAULT_MAX_SEATS));
    const holdMinutes = Math.max(1, Math.min(60, Number(body.hold_minutes) || DEFAULT_HOLD_MINUTES));
    const tableNumber = body.table_number != null ? Number(body.table_number) : null;
    const requestedTableId = body.table_id || null;
    const requestedGameId = body.game_id || null;

    const sb = getSupabase();
    const { data: candidates, error: listErr } = await sb
      .from('commander_waitlist')
      .select('*')
      .eq('venue_id', venueId)
      .eq('game_type', gameType)
      .in('status', INTEREST_ELIGIBLE_STATUSES);

    if (listErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Interest List Entries' },
      });
    }

    const targetStakesKey = stakes ? normalizeStakesKey(stakes) : '';
    const eligible = (Array.isArray(candidates) ? candidates : [])
      .filter((row) => {
        if (!row) return false;
        if (!targetStakesKey) return true;
        return normalizeStakesKey(row.stakes) === targetStakesKey;
      })
      .sort((a, b) => {
        const posA = Number.isFinite(Number(a.position)) ? Number(a.position) : Number.MAX_SAFE_INTEGER;
        const posB = Number.isFinite(Number(b.position)) ? Number(b.position) : Number.MAX_SAFE_INTEGER;
        if (posA !== posB) return posA - posB;
        const tsA = Date.parse(String(a.created_at || '')) || 0;
        const tsB = Date.parse(String(b.created_at || '')) || 0;
        return tsA - tsB;
      });

    if (eligible.length < minPlayers) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'INTEREST_THRESHOLD_NOT_MET',
          message: `Interest List Has ${eligible.length} Patron(s), Below Required Minimum Of ${minPlayers}`,
        },
        data: {
          current_interested: eligible.length,
          min_players: minPlayers,
        },
      });
    }

    // Resolve or activate physical table assignment
    let resolvedTableId = requestedTableId;
    let resolvedTableNumber = tableNumber;
    if (requestedTableId || (tableNumber != null && tableNumber > 0)) {
      let tableQuery = sb.from('commander_tables').select('id, venue_id, table_number, max_seats, status').eq('venue_id', venueId);
      tableQuery = requestedTableId ? tableQuery.eq('id', requestedTableId) : tableQuery.eq('table_number', tableNumber);
      const { data: tblRow, error: tblRowErr } = await tableQuery.maybeSingle();
      if (tblRowErr) {
        console.warn('[waitlist/launch-interest-list] table lookup warning:', tblRowErr.message || tblRowErr);
      }
      if (tblRow) {
        if (denyCrossVenue(res, staff, tblRow, 'Assigned Table')) return;
        resolvedTableId = tblRow.id;
        resolvedTableNumber = Number(tblRow.table_number);
        const { error: tblUpdateErr } = await sb
          .from('commander_tables')
          .update({
            status: 'in_use',
            game_type: gameType,
            ...(stakes ? { stakes } : {}),
            mode: 'cash',
          })
          .eq('id', tblRow.id)
          .eq('venue_id', venueId);
        if (tblUpdateErr) {
          console.warn('[waitlist/launch-interest-list] table status update warning:', tblUpdateErr.message || tblUpdateErr);
        }
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const callExpiresAt = new Date(nowMs + holdMinutes * 60 * 1000).toISOString();

    // Open or activate commander_games record
    let launchedGame = null;
    if (requestedGameId) {
      const { data: existingGame, error: existingGameErr } = await sb
        .from('commander_games')
        .select('*')
        .eq('id', requestedGameId)
        .maybeSingle();
      if (existingGameErr) {
        console.warn('[waitlist/launch-interest-list] existing game lookup warning:', existingGameErr.message || existingGameErr);
      }
      if (existingGame) {
        if (denyCrossVenue(res, staff, existingGame, 'Commander Game')) return;
        const { data: activated, error: activatedErr } = await sb
          .from('commander_games')
          .update({
            status: 'running',
            ...(resolvedTableId ? { table_id: resolvedTableId } : {}),
            started_at: existingGame.started_at || nowIso,
          })
          .eq('id', existingGame.id)
          .eq('venue_id', venueId)
          .select('*')
          .maybeSingle();
        if (activatedErr) {
          console.warn('[waitlist/launch-interest-list] game activation warning:', activatedErr.message || activatedErr);
        }
        launchedGame = activated || { ...existingGame, status: 'running' };
      }
    }

    if (!launchedGame) {
      const { data: createdGame, error: gameErr } = await sb
        .from('commander_games')
        .insert({
          venue_id: Number(venueId),
          table_id: resolvedTableId || null,
          game_type: gameType,
          stakes: stakes || 'Open',
          max_players: maxSeats,
          current_players: 0,
          status: 'running',
          started_at: nowIso,
        })
        .select('*')
        .maybeSingle();
      if (gameErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'GAME_OPEN_FAILED', message: 'Failed To Open Live Commander Game' },
        });
      }
      launchedGame = createdGame;
    }

    const toCall = eligible.slice(0, maxSeats);
    const remainingWaiting = eligible.slice(maxSeats);
    const calledPatrons = [];
    let smsSentCount = 0;
    const smsActive = isTwilioConfigured();

    let venueName = String(body.venue_name || '').trim();
    if (!venueName) {
      try {
        const { data: vRow, error: vRowErr } = await sb.from('poker_venues').select('name').eq('id', venueId).maybeSingle();
        if (vRowErr) {
          console.warn('[waitlist/launch-interest-list] venue name lookup warning:', vRowErr.message || vRowErr);
        }
        venueName = vRow?.name || 'Poker Room';
      } catch {
        venueName = 'Poker Room';
      }
    }

    for (const patron of toCall) {
      const nextCallCount = (Number(patron.call_count) || 0) + 1;
      const { data: updatedPatron, error: callErr } = await sb
        .from('commander_waitlist')
        .update({
          status: 'called',
          call_count: nextCallCount,
          last_called_at: nowIso,
          call_expires_at: callExpiresAt,
          ...(launchedGame?.id ? { game_id: launchedGame.id } : {}),
        })
        .eq('id', patron.id)
        .eq('venue_id', venueId)
        .select('*')
        .maybeSingle();

      if (!callErr && updatedPatron) {
        calledPatrons.push(updatedPatron);
        if (smsActive && updatedPatron.player_phone) {
          const tableNote = resolvedTableNumber ? ` At Table ${resolvedTableNumber}` : '';
          const gameLabel = [stakes, gameType].filter(Boolean).join(' ');
          const smsText = `${venueName}: New ${gameLabel} Game Is Launching${tableNote}. Your Seat Is Held For ${holdMinutes} Minutes.`;
          try {
            const smsRes = await sendSMS(updatedPatron.player_phone, smsText);
            if (smsRes?.success !== false) smsSentCount += 1;
          } catch {
            // Non-fatal SMS delivery warning
          }
        }
      }
    }

    // Move remaining interest-list patrons beyond max_seats onto active 'waiting' queue for this live game
    for (const overflow of remainingWaiting) {
      if (String(overflow.status || '').toLowerCase() !== 'waiting') {
        try {
          const { error: overflowErr } = await sb
            .from('commander_waitlist')
            .update({
              status: 'waiting',
              ...(launchedGame?.id ? { game_id: launchedGame.id } : {}),
            })
            .eq('id', overflow.id)
            .eq('venue_id', venueId);
          if (overflowErr) {
            console.warn('[waitlist/launch-interest-list] overflow status update warning:', overflowErr.message || overflowErr);
          }
        } catch {
          // Non-fatal overflow transition
        }
      }
    }

    await recordStaffAction({
      staff,
      req,
      category: 'waitlist',
      action: 'launch_interest_list_game',
      targetType: 'commander_games',
      targetId: launchedGame?.id || String(venueId),
      targetName: `${stakes ? `${stakes} ` : ''}${gameType}`,
      tableNumber: resolvedTableNumber,
      message: 'Launched Live Game From Interest List',
      detail: `Called Top ${calledPatrons.length} Patron(s) With ${holdMinutes}m Seat Hold`,
    });

    fireServerVenuePulse(venueId, ['waitlist', 'tables', 'tv']);

    return res.status(200).json({
      success: true,
      data: {
        game: launchedGame,
        table_id: resolvedTableId,
        table_number: resolvedTableNumber,
        called_count: calledPatrons.length,
        overflow_waiting_count: remainingWaiting.length,
        sms_sent_count: smsSentCount,
        hold_minutes: holdMinutes,
        call_expires_at: callExpiresAt,
        called_entries: calledPatrons,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[waitlist/launch-interest-list] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
