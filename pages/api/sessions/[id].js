/**
 * Commander Session API - GET/PATCH /api/commander/sessions/:id
 * Get or update a session (checkout)
 * Reference: Phase 2 - Session Tracking
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { fieldsError } from '../../../src/lib/commander/inputBounds';
import { guardStaff, guardCageSecondFactor } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';

const SESSION_FINANCIAL_OVERRIDE_ROLES = ['owner', 'manager', 'floor', 'gm', 'admin', 'dualrate'];

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sessions/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: was guardWriteStaff, which returns `true` for GET
    // without verifying anything - a session id leaked the player's identity,
    // buy-in totals and staff notes. The PATCH path (checkout / abandon /
    // buy-in edits) had no venue ownership check at all, so any staff member
    // could close out another venue's player sessions.
    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Session ID Required' }
      });
    }

    const { data: owner, error: ownerErr } = await getSupabase()
      .from('commander_player_sessions')
      .select('id, venue_id')
      .eq('id', id)
      .maybeSingle();
    if (ownerErr) throw ownerErr;

    if (!owner) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    // 2026-12-08 (F3.10): the shared fail-closed check; the hand-written one
    // skipped the comparison whenever the session carried no venue.
    if (denyCrossVenue(res, _authResult, owner, 'Session')) return;

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, id);
      case 'PATCH':
        return handlePatch(req, res, id, _authResult);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, sessionId) {
  try {
    const { data: session, error } = await getSupabase()
      .from('commander_player_sessions')
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .eq('id', sessionId)
      .maybeSingle();

    if (error || !session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { session }
    });
  } catch (error) {
    console.warn('Commander session GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function vacateSessionSeatsInVenue(supabase, session, sessionId) {
  if (!session?.venue_id) return;
  try {
    const venueId = session.venue_id;
    const { data: venueGames, error: gamesErr } = await supabase
      .from('commander_games')
      .select('id, table_id')
      .eq('venue_id', venueId);
    if (gamesErr || !Array.isArray(venueGames)) return;

    const gameIds = venueGames.map((g) => g.id).filter(Boolean);
    const affectedTableIds = new Set();
    const affectedGameIds = new Set();
    const vacatedSeatPairs = [];

    if (gameIds.length > 0) {
      const { data: activeSeats, error: seatsErr } = await supabase
        .from('commander_seats')
        .select('id, game_id, seat_number, player_id, player_name, session_id, status')
        .in('game_id', gameIds)
        .in('status', ['occupied', 'away', 'reserved']);

      if (!seatsErr && Array.isArray(activeSeats)) {
        const matchingSeats = activeSeats.filter((s) => {
          if (s.session_id && String(s.session_id) === String(sessionId)) return true;
          if (session.player_id && s.player_id && String(s.player_id) === String(session.player_id)) return true;
          return false;
        });

        if (matchingSeats.length > 0) {
          const seatIds = matchingSeats.map((s) => s.id);
          const { error: vacateSeatsErr } = await supabase
            .from('commander_seats')
            .update({
              status: 'empty',
              player_id: null,
              player_name: null,
              seated_at: null,
              away_since: null,
              session_id: null,
            })
            .in('id', seatIds);
          if (vacateSeatsErr) {
            console.warn('[sessions/[id]] commander_seats vacate warning:', vacateSeatsErr.message || vacateSeatsErr);
          }

          const tableIdByGame = new Map(venueGames.map((g) => [String(g.id), g.table_id]));
          for (const s of matchingSeats) {
            affectedGameIds.add(s.game_id);
            const tid = tableIdByGame.get(String(s.game_id));
            if (tid) {
              affectedTableIds.add(tid);
              vacatedSeatPairs.push({ tableId: tid, seatNumber: Number(s.seat_number) });
            }
          }

          for (const gid of affectedGameIds) {
            const { data: rem, error: remErr } = await supabase
              .from('commander_seats')
              .select('id')
              .eq('game_id', gid)
              .in('status', ['occupied', 'away']);
            if (remErr) {
              console.warn('[sessions/[id]] remaining seats count warning:', remErr.message || remErr);
            } else if (Array.isArray(rem)) {
              const { error: gameCntErr } = await supabase
                .from('commander_games')
                .update({ current_players: rem.length })
                .eq('id', gid)
                .eq('venue_id', venueId);
              if (gameCntErr) {
                console.warn('[sessions/[id]] commander_games player count warning:', gameCntErr.message || gameCntErr);
              }
            }
          }
        }
      }
    }

    let linkedMemberIds = [];
    if (session.player_id) {
      const { data: memberRows, error: mErr } = await supabase
        .from('commander_members')
        .select('id')
        .eq('venue_id', venueId)
        .eq('user_id', session.player_id);
      if (!mErr && Array.isArray(memberRows)) {
        linkedMemberIds = memberRows.map((m) => String(m.id)).filter(Boolean);
      }
    }

    let tableNumbersForVacated = new Map();
    if (affectedTableIds.size > 0) {
      const { data: tblRows, error: tblErr } = await supabase
        .from('commander_tables')
        .select('id, table_number')
        .eq('venue_id', venueId)
        .in('id', Array.from(affectedTableIds));
      if (!tblErr && Array.isArray(tblRows)) {
        tableNumbersForVacated = new Map(tblRows.map((t) => [String(t.id), Number(t.table_number)]));
      }
    }

    const exactTableSeatKeys = new Set(
      vacatedSeatPairs
        .map((p) => {
          const tn = tableNumbersForVacated.get(String(p.tableId));
          return Number.isInteger(tn) && Number.isInteger(p.seatNumber) ? `${tn}:${p.seatNumber}` : null;
        })
        .filter(Boolean)
    );

    if (linkedMemberIds.length > 0 || exactTableSeatKeys.size > 0 || session.player_name) {
      const { data: tableSeats, error: tsErr } = await supabase
        .from('commander_table_seats')
        .select('venue_id, table_number, seat_number, status, member_id, player_name')
        .eq('venue_id', venueId)
        .in('status', ['occupied', 'away', 'reserved']);

      if (!tsErr && Array.isArray(tableSeats)) {
        const normName = String(session.player_name || '').trim().toLowerCase();
        for (const ts of tableSeats) {
          const key = `${Number(ts.table_number)}:${Number(ts.seat_number)}`;
          const matchesExactSeat = exactTableSeatKeys.has(key);
          const matchesMember = ts.member_id && linkedMemberIds.includes(String(ts.member_id));
          const matchesNamedSeat =
            Boolean(normName) &&
            String(ts.player_name || '').trim().toLowerCase() === normName;
          if (matchesExactSeat || matchesMember || matchesNamedSeat) {
            const { error: tsVacateErr } = await supabase
              .from('commander_table_seats')
              .update({
                status: 'empty',
                player_name: null,
                member_id: null,
                seated_at: null,
                away_status: null,
                away_since: null,
              })
              .eq('venue_id', venueId)
              .eq('table_number', ts.table_number)
              .eq('seat_number', ts.seat_number);
            if (tsVacateErr) {
              console.warn('[sessions/[id]] commander_table_seats vacate warning:', tsVacateErr.message || tsVacateErr);
            }
          }
        }
      }
    }
  } catch (vacErr) {
    console.warn('[sessions/[id]] vacateSessionSeatsInVenue warning:', vacErr?.message || vacErr);
  }
}

async function handlePatch(req, res, sessionId, staff) {
  try {
    const { action, games_played, total_buyin, comps_earned, notes } = req.body || {};
    const hasFinancialOrOverrideFields =
      total_buyin !== undefined ||
      comps_earned !== undefined ||
      games_played !== undefined ||
      action === 'abandon';
    if (
      hasFinancialOrOverrideFields &&
      denyUnlessRole(res, staff, SESSION_FINANCIAL_OVERRIDE_ROLES, 'Modifying Session Financials')
    ) {
      return;
    }
    // 2026-12-10 (security leftovers): these were stored as sent (any type,
    // any size; a negative or text buy-in reached the player's history).
    const statsError = fieldsError(req.body, {
      games_played: { type: 'number', integer: true, min: 0, max: 10000 },
      total_buyin: { type: 'number', min: 0, max: 10000000 },
      comps_earned: { type: 'number', min: 0, max: 1000000 },
      notes: { type: 'text', max: 2000 },
    });
    if (statsError) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: statsError } });
    }

    // Get current session
    const { data: session, error: fetchError } = await getSupabase()
      .from('commander_player_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();

    if (fetchError || !session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Session Not Found' }
      });
    }

    // M-12: Enforce cage second-factor when settling money on checkout or modifying financials
    const isSettlingMoney =
      total_buyin !== undefined ||
      comps_earned !== undefined ||
      (action === 'checkout' && (Number(session.total_buyin) > 0 || Number(session.comps_earned) > 0));
    if ((action === 'checkout' || isSettlingMoney) && !(await guardCageSecondFactor(req, res, staff))) {
      return;
    }

    const updates = {};

    // Handle checkout action
    if (action === 'checkout') {
      if (session.check_out_at) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Session Already Checked Out' }
        });
      }

      const checkoutTime = new Date();
      const checkInTime = new Date(session.check_in_at);
      const totalMinutes = Math.round((checkoutTime - checkInTime) / (1000 * 60));
      const hoursPlayed = Math.floor(totalMinutes / 60);

      updates.check_out_at = checkoutTime.toISOString();
      updates.total_time_minutes = totalMinutes;

      // Award XP for session completion - stored in metadata JSONB
      // 50 XP base + 10 XP per hour played
      if (session.player_id && totalMinutes >= 30) {
        const XP_FOR_SESSION_COMPLETE = 50;
        const XP_PER_HOUR = 10;
        const bonusXP = XP_FOR_SESSION_COMPLETE + (hoursPlayed * XP_PER_HOUR);
        const currentMetadata = session.metadata || {};

        updates.metadata = {
          ...currentMetadata,
          xp_earned: (currentMetadata.xp_earned || 0) + bonusXP
        };
      }
    }

    // Handle abandon action
    if (action === 'abandon') {
      updates.status = 'abandoned';
      updates.check_out_at = new Date().toISOString();
    }

    // Update stats
    const num = (v) => (v === null || v === '' ? null : Number(v));
    if (games_played !== undefined) updates.games_played = num(games_played);
    if (total_buyin !== undefined) updates.total_buyin = num(total_buyin);
    if (comps_earned !== undefined) updates.comps_earned = num(comps_earned);
    if (notes !== undefined) updates.notes = notes;

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data: updated, error: updateError } = await getSupabase()
      .from('commander_player_sessions')
      .update(updates)
      .eq('id', sessionId)
      .select()
      .maybeSingle();

    if (updateError) {
      console.warn('Commander session PATCH error:', updateError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Session' }
      });
    }

    // M-12: Vacate any occupied commander_seats / commander_table_seats in this venue on checkout/abandon
    if (action === 'checkout' || action === 'abandon') {
      await vacateSessionSeatsInVenue(getSupabase(), session, sessionId);
    }

    return res.status(200).json({
      success: true,
      data: { session: updated }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander session PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
