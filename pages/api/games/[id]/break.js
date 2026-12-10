/**
 * Break A Cash Table - POST /api/commander/games/[id]/break
 * (QA wave 2 A22, 2026-12-07)
 *
 * Body: { dry_run?: boolean }
 * Moves every player seated at this game's table to open seats in other
 * running games of the same game and stakes, and puts anyone left over at the
 * top of that game's waitlist. dry_run returns the plan without writing. The
 * caller then closes the game as before (DELETE /games/[id]), which now finds
 * the table empty instead of silently dropping the players.
 *
 * A player on a timed (time-billing) seat who cannot be moved is not put on
 * the list: their unused time is settled on the tablet, so the break is
 * refused with their names until they are unseated there.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { planTableBreak, normalizeStakesKey } from '../../../../src/lib/commander/breakTable';
import { releaseTableSeat, releaseGameSeatForTableSeat, occupyGameSeatForTableSeat } from '../../../../src/lib/commander/tableSeatMirror';
import { normalizePlayerName } from '../../../../src/lib/commander/playerIdentity';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/[id]/break');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const LIVE_SESSION = ['active', 'paused', 'meal_break'];

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff) return;
    // 2026-12-10 route audit (CMD-F): this stopped at a staff session, while
    // opening, changing and closing a game need a supervisor role
    // (POST /api/games, PATCH and DELETE /api/games/[id]). Breaking a
    // table moves every player; Tables and Floor send it.
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Breaking A Table')) return;

    const gameId = req.query.id;
    const dryRun = req.body?.dry_run === true;
    const sb = getSupabase();

    const { data: game, error: gameErr } = await sb
      .from('commander_games')
      .select('id, venue_id, table_id, game_type, stakes, status')
      .eq('id', gameId)
      .maybeSingle();
    if (gameErr) throw gameErr;
    if (!game) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Game Not Found' } });
    if (denyCrossVenue(res, staff, game, 'Game')) return;
    if (!['waiting', 'running', 'breaking'].includes(game.status)) {
      return res.status(400).json({ success: false, error: { code: 'GAME_CLOSED', message: 'This Game Is Already Closed' } });
    }

    const { data: tables, error: tablesErr } = await sb
      .from('commander_tables')
      .select('id, table_number, max_seats, mode, table_purpose')
      .eq('venue_id', game.venue_id);
    if (tablesErr) throw tablesErr;
    const table = (tables || []).find((t) => String(t.id) === String(game.table_id));
    if (!table) return res.status(400).json({ success: false, error: { code: 'NO_TABLE', message: 'This Game Has No Table' } });
    if (table.mode === 'tournament' || table.table_purpose === 'tournament') {
      return res.status(400).json({ success: false, error: { code: 'TOURNAMENT_TABLE', message: 'Tournament Tables Are Broken From The Tournament Screen' } });
    }

    const [{ data: seats, error: seatsErr }, { data: sessions, error: sessErr }, { data: games, error: gamesErr }] = await Promise.all([
      sb.from('commander_table_seats').select('table_number, seat_number, player_name, member_id')
        .eq('venue_id', game.venue_id).eq('status', 'occupied').limit(1000),
      sb.from('commander_table_sessions').select('id, table_number, seat_number, player_name')
        .eq('venue_id', game.venue_id).in('status', LIVE_SESSION).limit(1000),
      sb.from('commander_games').select('id, table_id, game_type, stakes, status')
        .eq('venue_id', game.venue_id).in('status', ['running', 'waiting']).limit(200),
    ]);
    if (seatsErr) throw seatsErr;
    if (sessErr) throw sessErr;
    if (gamesErr) throw gamesErr;

    // Who sits at the breaking table (seat rows plus any timed session).
    const here = new Map();
    for (const s of seats || []) if (s.table_number === table.table_number) here.set(s.seat_number, { seat_number: s.seat_number, player_name: s.player_name || 'Player', member_id: s.member_id || null, timed: false });
    for (const s of sessions || []) if (s.table_number === table.table_number) {
      const prev = here.get(s.seat_number);
      here.set(s.seat_number, { seat_number: s.seat_number, player_name: s.player_name || prev?.player_name || 'Player', member_id: prev?.member_id || null, timed: true, session_id: s.id });
    }
    const players = [...here.values()];

    // Open seats in other tables running the same game and stakes.
    const occupied = new Set([
      ...(seats || []).map((s) => `${s.table_number}:${s.seat_number}`),
      ...(sessions || []).map((s) => `${s.table_number}:${s.seat_number}`),
    ]);
    const gameKey = `${String(game.game_type || '').trim().toLowerCase()}|${normalizeStakesKey(game.stakes)}`;
    const tableById = new Map((tables || []).map((t) => [String(t.id), t]));
    const destinations = (games || [])
      .filter((g) => g.id !== game.id && g.table_id && `${String(g.game_type || '').trim().toLowerCase()}|${normalizeStakesKey(g.stakes)}` === gameKey)
      .map((g) => {
        const t = tableById.get(String(g.table_id));
        if (!t) return null;
        const open = [];
        for (let n = 1; n <= (t.max_seats || 9); n++) if (!occupied.has(`${t.table_number}:${n}`)) open.push(n);
        return { table_number: t.table_number, game_id: g.id, open_seats: open };
      })
      .filter(Boolean);

    const plan = planTableBreak(players, destinations);
    const blocked = plan.waitlist.filter((w) => w.timed);
    const summary = {
      table_number: table.table_number,
      game_type: game.game_type,
      stakes: game.stakes,
      moves: plan.moves,
      waitlist: plan.waitlist.map(({ from_seat, player_name }) => ({ from_seat, player_name })),
      blocked: blocked.map(({ from_seat, player_name }) => ({ from_seat, player_name })),
    };
    if (blocked.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'TIMED_PLAYERS_NEED_UNSEAT',
          message: `No Open Seat For Timed Player${blocked.length === 1 ? '' : 's'} ${blocked.map((b) => b.player_name).join(', ')} - Unseat On The Tablet First`,
        },
        data: summary,
      });
    }
    if (dryRun) return res.status(200).json({ success: true, data: { ...summary, dry_run: true } });

    // 1. Moves: the same three records every seat move writes.
    for (const m of plan.moves) {
      const p = here.get(m.from_seat);
      if (p.timed && p.session_id) {
        noteWrite(await sb.from('commander_table_sessions')
          .update({ table_number: m.to_table, seat_number: m.to_seat, updated_at: new Date().toISOString() })
          .eq('id', p.session_id), 'games/break:commander_table_sessions.move', { venueId: game.venue_id });
      }
      const out = await releaseGameSeatForTableSeat(sb, { venueId: game.venue_id, tableNumber: table.table_number, seatNumber: m.from_seat });
      noteWrite(out, 'games/break:commander_seats.release', { venueId: game.venue_id });
      noteWrite(await releaseTableSeat(sb, { venueId: game.venue_id, tableNumber: table.table_number, seatNumber: m.from_seat }),
        'games/break:commander_table_seats.release', { venueId: game.venue_id });
      const gamePlayer = out.previous?.[0] || { player_id: null, player_name: p.player_name, buyin_amount: null };
      noteWrite(await occupyGameSeatForTableSeat(sb, { venueId: game.venue_id, tableNumber: m.to_table, seatNumber: m.to_seat, player: gamePlayer }),
        'games/break:commander_seats.occupy', { venueId: game.venue_id });
      noteWrite(await sb.from('commander_table_seats').upsert({
        venue_id: game.venue_id, table_number: m.to_table, seat_number: m.to_seat, status: 'occupied',
        player_name: p.player_name, member_id: p.member_id, seated_at: new Date().toISOString(),
      }, { onConflict: 'venue_id,table_number,seat_number' }), 'games/break:commander_table_seats.occupy', { venueId: game.venue_id });
    }

    // 2. Overflow: top of this game's list, in seat order, ahead of everyone waiting.
    let listed = 0;
    if (plan.waitlist.length > 0) {
      const { data: waiting, error: wErr } = await sb.from('commander_waitlist')
        .select('id, position, stakes, game_type')
        .eq('venue_id', game.venue_id).eq('status', 'waiting').ilike('game_type', game.game_type || '').limit(500);
      if (wErr) throw wErr;
      const sameList = (waiting || []).filter((w) => normalizeStakesKey(w.stakes) === normalizeStakesKey(game.stakes));
      const shift = plan.waitlist.length;
      for (const w of sameList) {
        noteWrite(await sb.from('commander_waitlist').update({ position: (Number(w.position) || 0) + shift }).eq('id', w.id),
          'games/break:commander_waitlist.shift', { venueId: game.venue_id });
      }
      // Recover phone / account from the row that seated them today, so a
      // call from the list still reaches them.
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: seatedRows, error: seatedErr } = await sb.from('commander_waitlist')
        .select('player_name, player_phone, player_id, seated_at')
        .eq('venue_id', game.venue_id).eq('status', 'seated').gte('seated_at', since)
        .order('seated_at', { ascending: false }).limit(500);
      if (seatedErr) throw seatedErr;
      const destGame = destinations[0]?.game_id || null;
      for (let i = 0; i < plan.waitlist.length; i++) {
        const w = plan.waitlist[i];
        const p = here.get(w.from_seat);
        const known = (seatedRows || []).find((r) => normalizePlayerName(r.player_name) === normalizePlayerName(p.player_name));
        const out = await releaseGameSeatForTableSeat(sb, { venueId: game.venue_id, tableNumber: table.table_number, seatNumber: w.from_seat });
        noteWrite(out, 'games/break:commander_seats.release', { venueId: game.venue_id });
        noteWrite(await releaseTableSeat(sb, { venueId: game.venue_id, tableNumber: table.table_number, seatNumber: w.from_seat }),
          'games/break:commander_table_seats.release', { venueId: game.venue_id });
        const { error: insErr } = await sb.from('commander_waitlist').insert({
          venue_id: game.venue_id,
          game_id: destGame,
          game_type: game.game_type,
          stakes: game.stakes,
          player_name: p.player_name,
          player_phone: known?.player_phone || null,
          player_id: out.previous?.[0]?.player_id || known?.player_id || null,
          position: i + 1,
          signup_method: 'staff',
          status: 'waiting',
          notes: `[Table Break] From Table ${table.table_number} Seat ${w.from_seat}`,
        });
        if (insErr) throw insErr;
        listed++;
      }
    }

    return res.status(200).json({ success: true, data: { ...summary, moved: plan.moves.length, listed } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[games/break] report failed'); }
    console.warn('[games/break] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed To Break Table' } });
  }
}
