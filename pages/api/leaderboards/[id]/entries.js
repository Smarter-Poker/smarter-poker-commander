/**
 * Leaderboard Entries API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 5
 * GET    /api/commander/leaderboards/[id]/entries - List entries
 * POST   /api/commander/leaderboards/[id]/entries - Add/update/adjust/calculate/finalize entries
 * DELETE /api/commander/leaderboards/[id]/entries - Remove an entry
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { businessDayRange } from '../../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../../src/lib/commander/venueTimeZone';
import { readAllPages, sortRows } from '../../../../src/lib/commander/pagedRead';
import { runInBatches } from '../../../../src/lib/commander/batchAsync';
import { comparableHandScore } from '../../../../src/lib/commander/handScore';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { entryIdentity, profileKey, memberKey, parsePlayerKey } from '../../../../src/lib/commander/playerIdentity';
import { aggregateHighHands } from '../../../../src/lib/commander/leaderboardHighHands';
import { readAutoLedger, droppedAutoKeys, removableAutoRows, nextAutoLedger, AUTO_LEDGER_KEY } from '../../../../src/lib/commander/leaderboardAutoEntries';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { canDo, denyUnless } from '../../../../src/lib/commander/promotionRoles';
import { getExcludedPlayerIdsForVenue } from '../../../../src/lib/commander/selfExclusionGuard';
import { isLawfullyErasedMember } from '../../../../src/lib/commander/erasedMember';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('leaderboards/[id]/entries');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * B-27 (2026-12-07): a board row is keyed on player_key, not player_id.
 * player_id is a foreign key to profiles, so venue members (commander_members
 * ids, which every table session carries) and tournament walk-ins could never
 * be stored and never appeared. See src/lib/commander/playerIdentity.js.
 *
 * An id from the venue's own member list is a member; anything else is taken
 * as a platform profile id.
 */
async function classifyIds(ids, venueId) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))];
  const members = {};
  for (let i = 0; i < unique.length; i += 200) {
    const { data, error } = await getSupabase()
      .from('commander_members')
      .select('id, first_name, last_name, venue_id')
      .in('id', unique.slice(i, i + 200));
    if (error) throw error;
    (data || []).forEach(m => {
      if (venueId == null || String(m.venue_id) === String(venueId)) members[m.id] = m;
    });
  }
  return members;
}

function memberName(m) {
  return m ? `${m.first_name || ''} ${m.last_name || ''}`.trim() || null : null;
}

function identityForId(id, members) {
  if (!id) return null;
  const m = members[id];
  if (m) return { player_key: memberKey(id), player_id: null, member_id: id, player_name: memberName(m) };
  return { player_key: profileKey(id), player_id: id, member_id: null, player_name: null };
}

/** Identity from a request body: player_key, member_id or player_id. */
async function identityFromBody(body, venueId) {
  if (body.player_key) {
    const parsed = parsePlayerKey(body.player_key);
    if (!parsed) return null;
    return { player_key: String(body.player_key), player_id: parsed.player_id, member_id: parsed.member_id, player_name: body.player_name || null };
  }
  const id = body.member_id || body.player_id;
  if (!id) return null;
  const members = await classifyIds([id], venueId);
  return identityForId(String(id), members);
}

const TOURNAMENT_FINISH_POINTS = {
  1: 100,
  2: 75,
  3: 55,
  4: 40,
  5: 30,
  6: 25,
  7: 20,
  8: 15,
  9: 10,
};

function normalizeGameName(raw) {
  return String(raw || '').trim().toLowerCase();
}

/** One session counts for at most one day of play (matches pages/api/analytics/daily.js). */
export const LONGEST_SESSION_MINUTES = 24 * 60;

export function sessionDurationMinutes(row) {
  const cap = (mins) => Math.min(Math.max(0, mins), LONGEST_SESSION_MINUTES);
  const pausedMinutes = Math.max(0, Number(row.total_paused_minutes || 0));
  const direct = Number(row.duration_minutes ?? row.total_time_minutes);
  if (Number.isFinite(direct) && direct > 0) {
    return cap(direct - pausedMinutes);
  }
  if (row.started_at && row.ended_at) {
    const diffMs = new Date(row.ended_at).getTime() - new Date(row.started_at).getTime();
    if (Number.isFinite(diffMs) && diffMs > 0) {
      return cap((diffMs / 60000) - pausedMinutes);
    }
  }
  if (row.check_in_at && row.check_out_at) {
    const diffMs = new Date(row.check_out_at).getTime() - new Date(row.check_in_at).getTime();
    if (Number.isFinite(diffMs) && diffMs > 0) {
      return cap((diffMs / 60000) - pausedMinutes);
    }
  }
  return 0;
}

// Auth: STAFF - works for PIN staff and venue owners
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = req.method === 'GET'
      ? await guardStaffOrTvRead(req, res, getSupabase)
      : await guardStaff(req, res);
    if (!_g) return;

    const { id: leaderboardId } = req.query;
    if (!leaderboardId) {
      return res.status(400).json({ success: false, error: 'Leaderboard ID Required' });
    }

    if (req.method === 'GET') {
      return listEntries(req, res, leaderboardId, _g);
    }

    if (req.method === 'POST') {
      return addOrUpdateEntry(req, res, leaderboardId, _g);
    }

    if (req.method === 'DELETE') {
      return deleteEntry(req, res, leaderboardId, _g);
    }

    res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listEntries(req, res, leaderboardId, staff) {
  try {
    const { data: board, error: boardErr } = await getSupabase()
      .from('commander_leaderboards')
      .select('id, venue_id')
      .eq('id', leaderboardId)
      .maybeSingle();
    if (boardErr) throw boardErr;
    if (!board) return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    if (denyCrossVenue(res, staff, board, 'Leaderboard')) return;

    const { data: entries, error } = await getSupabase()
      .from('commander_leaderboard_entries')
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url)
      `).neq('commander_unlisted', true)
      .eq('leaderboard_id', leaderboardId)
      .order('rank', { ascending: true, nullsFirst: false })
      .order('score', { ascending: false })
      .limit(500);

    if (error) throw error;

    const playerIds = [...new Set((entries || []).flatMap(e => [e.member_id, e.player_id]).filter(Boolean))];
    const [excludedIds, membersRes] = await Promise.all([
      getExcludedPlayerIdsForVenue(getSupabase(), board.venue_id),
      playerIds.length > 0
        ? getSupabase()
            .from('commander_members')
            .select('id, first_name, last_name, photo_url, membership_tier, membership_status, notes')
            .eq('venue_id', board.venue_id)
            .in('id', playerIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    const excludedSet = new Set((excludedIds || []).map(String));
    const memberMap = {};
    if (membersRes.error) {
      console.error('[leaderboards/entries] members enrichment error:', membersRes.error.message || membersRes.error);
    }
    (membersRes.data || []).forEach(m => { memberMap[m.id] = m; });

    const enriched = (entries || [])
      .filter((e) => {
        if (e.player_id && excludedSet.has(String(e.player_id))) return false;
        if (e.member_id && excludedSet.has(String(e.member_id))) return false;
        const member = memberMap[e.member_id] || memberMap[e.player_id];
        if (member && isLawfullyErasedMember(member)) return false;
        return true;
      })
      .map((e, idx) => {
        const member = memberMap[e.member_id] || memberMap[e.player_id];
        const profileName = e.profiles?.display_name;
        const memberName = member ? `${member.first_name || ''} ${member.last_name || ''}`.trim() : null;
        return {
          ...e,
          rank: idx + 1,
          player_name: memberName || profileName || e.player_name || 'Player',
          photo_url: member?.photo_url || e.profiles?.avatar_url || null,
          membership_tier: member?.membership_tier || null,
        };
      });

    return res.status(200).json({
      success: true,
      entries: enriched,
      data: { entries: enriched },
    });
  } catch (error) {
    console.warn('List entries error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function addOrUpdateEntry(req, res, leaderboardId, staff) {
  try {
    const { data: leaderboard, error: lbErr } = await getSupabase()
      .from('commander_leaderboards')
      .select('id, venue_id, leaderboard_type, status, start_date, end_date, min_hours, min_sessions, eligible_games, settings')
      .eq('id', leaderboardId)
      .maybeSingle();

    if (lbErr) throw lbErr;
    if (!leaderboard) {
      return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    }

    if (denyCrossVenue(res, staff, leaderboard, 'Leaderboard')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { action = 'update' } = body;

    if (action === 'finalize') {
      if (!canDo(staff, 'leaderboard.finalize')) {
        return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Finalize' });
      }
      const nowIso = new Date().toISOString();
      const nextSettings = {
        ...(leaderboard.settings && typeof leaderboard.settings === 'object' ? leaderboard.settings : {}),
        prizes_paid_at: nowIso,
        prizes_paid_by: staff.id || staff.user_id || null,
      };
      const { data: updatedBoard, error: finErr } = await getSupabase()
        .from('commander_leaderboards')
        .update({ status: 'completed', settings: nextSettings })
        .eq('id', leaderboardId)
        .select('*')
        .maybeSingle();
      if (finErr) throw finErr;
      return res.status(200).json({
        success: true,
        leaderboard: updatedBoard,
        data: { leaderboard: updatedBoard },
        message: 'Leaderboard Finalized And Prizes Marked Paid',
      });
    }

    if (leaderboard.status === 'completed') {
      return res.status(400).json({ success: false, error: 'Cannot Modify Completed Leaderboard' });
    }

    // Auto-calculate, manual score adjustments, and direct entry upserts require Owner/Manager role
    if (!canDo(staff, 'leaderboard.entries')) {
      if (denyUnless(res, staff, 'leaderboard.entries')) return;
    }

    if (action === 'calculate') {
      return calculateAllEntries(req, res, leaderboard);
    }

    if (action === 'adjust') {
      const { score_delta = 0, hours_delta = 0, sessions_delta = 0 } = body;
      const who = await identityFromBody(body, leaderboard.venue_id);
      if (!who) {
        return res.status(400).json({ success: false, error: 'Player ID Required' });
      }
      const result = await adjustEntryCompareAndSet(leaderboardId, who, {
        score: Number(score_delta || 0),
        hours: Number(hours_delta || 0),
        sessions: Number(sessions_delta || 0),
      });
      if (result.conflict) {
        return res.status(409).json({ success: false, error: 'Score Changed While Adjusting. Refresh And Try Again.' });
      }
      await updateRankings(leaderboardId);
      return res.status(200).json({ success: true, entry: result.entry, data: { entry: result.entry } });
    }

    // Manual entry add / update
    const {
      score,
      hours_played,
      sessions_count,
      points_earned,
      qualifying_events,
    } = body;

    const who = await identityFromBody(body, leaderboard.venue_id);
    if (!who) {
      return res.status(400).json({ success: false, error: 'Player ID Required' });
    }

    const numericScore = Number(score) || 0;
    const entryData = {
      leaderboard_id: leaderboardId,
      player_key: who.player_key,
      player_id: who.player_id,
      member_id: who.member_id,
      player_name: who.player_name,
      score: numericScore,
      hours_played: Number(hours_played) || 0,
      sessions_count: parseInt(sessions_count, 10) || 0,
      points_earned: points_earned !== undefined ? (Number(points_earned) || 0) : numericScore,
      qualifying_events: parseInt(qualifying_events, 10) || 0,
      last_updated: new Date().toISOString(),
    };

    const { data: entry, error } = await getSupabase()
      .from('commander_leaderboard_entries')
      .upsert(entryData, { onConflict: 'leaderboard_id,player_key' })
      .select(`
        *,
        profiles:player_id (id, display_name, avatar_url)
      `)
      .maybeSingle();

    if (error) throw error;

    await updateRankings(leaderboardId);

    return res.status(200).json({
      success: true,
      entry,
      data: { entry },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Add/update entry error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * +10 / -10 (2026-12-11). The adjust read the score and wrote back the sum,
 * so two adjustments of one player at the same moment could both read 100
 * and both write 110: one was lost. The client library cannot send
 * "score = score + 10", so this is a compare-and-set: the write only lands
 * where the row still holds the values that were read, and a write that
 * matched nothing reads again and retries. A row that does not exist yet is
 * inserted, and an insert that loses to another insert retries as an update.
 * After ADJUST_ATTEMPTS the caller answers 409 and nothing was written.
 */
const ADJUST_ATTEMPTS = 5;

function sameAs(query, column, value) {
  return value === null || value === undefined ? query.is(column, null) : query.eq(column, value);
}

const round2 = (n) => Math.round(n * 100) / 100;

async function adjustEntryCompareAndSet(leaderboardId, who, delta) {
  for (let attempt = 0; attempt < ADJUST_ATTEMPTS; attempt += 1) {
    const { data: current, error: currentErr } = await getSupabase()
      .from('commander_leaderboard_entries')
      .select('*')
      .eq('leaderboard_id', leaderboardId)
      .eq('player_key', who.player_key)
      .maybeSingle();
    if (currentErr) {
      console.error('[leaderboards/entries] current entry lookup error:', currentErr.message || currentErr);
      throw currentErr;
    }

    const nextScore = round2(Math.max(0, Number(current?.score || 0) + delta.score));
    const nextHours = round2(Math.max(0, Number(current?.hours_played || 0) + delta.hours));
    const nextSessions = Math.round(Math.max(0, Number(current?.sessions_count || 0) + delta.sessions));
    const nowIso = new Date().toISOString();

    if (!current) {
      const { data: inserted, error: insErr } = await getSupabase()
        .from('commander_leaderboard_entries')
        .insert({
          leaderboard_id: leaderboardId,
          player_key: who.player_key,
          player_id: who.player_id,
          member_id: who.member_id,
          player_name: who.player_name || null,
          score: nextScore,
          hours_played: nextHours,
          sessions_count: nextSessions,
          points_earned: nextScore,
          qualifying_events: 0,
          last_updated: nowIso,
        })
        .select('*');
      if (insErr) {
        // Another write created the row first: read it and add to it.
        if (String(insErr.code) === '23505') continue;
        throw insErr;
      }
      return { entry: Array.isArray(inserted) ? inserted[0] || null : inserted };
    }

    let write = getSupabase()
      .from('commander_leaderboard_entries')
      .update({
        player_name: who.player_name || current.player_name || null,
        score: nextScore,
        hours_played: nextHours,
        sessions_count: nextSessions,
        points_earned: nextScore,
        last_updated: nowIso,
      })
      .eq('id', current.id);
    write = sameAs(write, 'score', current.score);
    write = sameAs(write, 'hours_played', current.hours_played);
    write = sameAs(write, 'sessions_count', current.sessions_count);
    const { data: updated, error: updErr } = await write.select('*');
    if (updErr) throw updErr;
    const row = Array.isArray(updated) ? updated[0] : updated;
    if (row) return { entry: row };
    // The row changed between the read and the write: read it again.
  }
  return { conflict: true };
}

async function deleteEntry(req, res, leaderboardId, staff) {
  try {
    const { data: leaderboard, error: lbErr } = await getSupabase()
      .from('commander_leaderboards')
      .select('id, venue_id, status')
      .eq('id', leaderboardId)
      .maybeSingle();

    if (lbErr) throw lbErr;
    if (!leaderboard) {
      return res.status(404).json({ success: false, error: 'Leaderboard Not Found' });
    }

    if (denyCrossVenue(res, staff, leaderboard, 'Leaderboard')) return;

    if (!canDo(staff, 'leaderboard.entries')) {
      return res.status(403).json({ success: false, error: 'Owner Or Manager Role Required To Remove Leaderboard Entries' });
    }

    if (leaderboard.status === 'completed') {
      return res.status(400).json({ success: false, error: 'Cannot Modify Completed Leaderboard' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const entryId = req.query.entry_id || body.entry_id;
    const playerId = req.query.player_id || body.player_id;
    const playerKey = req.query.player_key || body.player_key;

    if (!entryId && !playerId && !playerKey) {
      return res.status(400).json({ success: false, error: 'Entry ID Or Player ID Required' });
    }

    let delQuery = getSupabase()
      .from('commander_leaderboard_entries')
      .delete()
      .eq('leaderboard_id', leaderboardId);

    if (entryId) {
      delQuery = delQuery.eq('id', entryId);
    } else if (playerKey) {
      delQuery = delQuery.eq('player_key', String(playerKey));
    } else {
      if (!/^[0-9a-f-]{36}$/i.test(String(playerId))) {
        return res.status(400).json({ success: false, error: 'Invalid Player ID' });
      }
      delQuery = delQuery.or(`player_id.eq.${playerId},member_id.eq.${playerId}`);
    }

    const { error } = await delQuery;
    if (error) throw error;

    await updateRankings(leaderboardId);

    return res.status(200).json({ success: true, message: 'Leaderboard Entry Removed' });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Delete entry error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * LB-P0-1 + LB-P1-2:
 * Compute entries directly from live venue tables without requiring
 * commander_player_stats and without any .limit(100) truncation!
 * Supports: hours_played, sessions, high_hand, tournament_points.
 */
async function calculateAllEntries(req, res, leaderboard) {
  try {
    const { timeZone: boardTimeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), leaderboard.venue_id);
    const periodStart = leaderboard.start_date
      ? businessDayRange(String(leaderboard.start_date).slice(0, 10), boardTimeZone, rolloverHour)?.start
      : null;
    const periodEnd = leaderboard.end_date
      ? businessDayRange(String(leaderboard.end_date).slice(0, 10), boardTimeZone, rolloverHour)?.end
      : null;

    const minHours = Number(leaderboard.min_hours || 0);
    const minSessions = Number(leaderboard.min_sessions || 0);
    const eligibleGames = Array.isArray(leaderboard.eligible_games)
      ? leaderboard.eligible_games.map(normalizeGameName).filter(Boolean)
      : [];

    // Keyed on player_key (B-27): p:<profile>, m:<member>, n:<walk-in name>.
    const playerData = {};
    const identities = {};
    const ensureIdentity = (who) => {
      if (!who?.player_key) return null;
      if (!identities[who.player_key]) identities[who.player_key] = { ...who };
      else if (!identities[who.player_key].player_name && who.player_name) identities[who.player_key].player_name = who.player_name;
      return ensurePlayer(who.player_key);
    };
    const ensurePlayer = (playerId) => {
      if (!playerData[playerId]) {
        playerData[playerId] = {
          hours_played: 0,
          sessions_count: 0,
          points_earned: 0,
          qualifying_events: 0,
          best_rank: 0,
        };
      }
      return playerData[playerId];
    };

    const type = leaderboard.leaderboard_type;

    if (type === 'high_hand') {
      // Aggregate verified high hands in the venue business period using ordered keyset pagination
      const { rows: hands } = await readAllPages(() => {
        let hhQuery = getSupabase()
          .from('commander_high_hands')
          .select('id, player_id, player_name, hand_rank, prize_amount, verified_at, created_at')
          .eq('venue_id', leaderboard.venue_id)
          .not('verified_at', 'is', null);
        if (periodStart) hhQuery = hhQuery.gte('created_at', periodStart);
        if (periodEnd) hhQuery = hhQuery.lt('created_at', periodEnd);
        return hhQuery;
      }, { keyColumn: 'id', maxRows: 50000 });

      // A hand counts for the account it names, or for the name staff typed
      // (leaderboardHighHands.js): most hands are recorded by name only.
      Object.values(aggregateHighHands(hands, comparableHandScore)).forEach(row => {
        const p = ensureIdentity(row.who);
        p.qualifying_events += row.qualifying_events;
        p.points_earned += row.points_earned;
        if (row.best_rank > p.best_rank) p.best_rank = row.best_rank;
      });
    } else if (type === 'tournament_points') {
      // Aggregate tournament finishes for this venue in the leaderboard period
      const { rows: tournaments } = await readAllPages(() => {
        let tQuery = getSupabase()
          .from('commander_tournaments')
          .select('id, scheduled_start, created_at')
          .eq('venue_id', leaderboard.venue_id);
        if (periodStart) tQuery = tQuery.gte('scheduled_start', periodStart);
        if (periodEnd) tQuery = tQuery.lt('scheduled_start', periodEnd);
        return tQuery;
      }, { keyColumn: 'id', maxRows: 20000 });

      const tournamentIds = (tournaments || []).map(t => t.id).filter(Boolean);
      if (tournamentIds.length > 0) {
        const tEntries = [];
        for (let i = 0; i < tournamentIds.length; i += 100) {
          const chunk = tournamentIds.slice(i, i + 100);
          const { rows: chunkEntries } = await readAllPages(() => (
            getSupabase()
              .from('commander_tournament_entries')
              .select('id, player_id, player_name, metadata, status, tournament_id, finish_position, payout_amount')
              .in('tournament_id', chunk)
          ), { keyColumn: 'id', maxRows: 50000 });
          tEntries.push(...chunkEntries);
        }

        // Every player counts: account holders, venue members and walk-ins.
        // A player with re-entries played ONE event: their best place counts.
        const perEvent = {};
        tEntries.forEach(entry => {
          if (entry.status === 'cancelled' || entry.status === 'alternate') return;
          const who = entryIdentity(entry);
          if (!who) return;
          const k = `${entry.tournament_id}|${who.player_key}`;
          const pos = parseInt(entry.finish_position, 10);
          const prev = perEvent[k];
          if (!prev) perEvent[k] = { who, pos: Number.isFinite(pos) ? pos : null };
          else if (Number.isFinite(pos) && (prev.pos == null || pos < prev.pos)) prev.pos = pos;
        });
        Object.values(perEvent).forEach(({ who, pos }) => {
          const p = ensureIdentity(who);
          p.qualifying_events += 1;
          p.sessions_count += 1;
          const finishBonus = pos != null && TOURNAMENT_FINISH_POINTS[pos] ? TOURNAMENT_FINISH_POINTS[pos] : 0;
          p.points_earned += 10 + finishBonus;
        });
      }
    } else {
      // hours_played / sessions (or default session-backed boards):
      // Query real commander_table_sessions columns (NO nonexistent game_type column!)
      // Ordered keyset pagination via readAllPages prevents boundary drift and 1,000-row truncation.
      const { rows: tableSessions } = await readAllPages(() => {
        let tableSessQuery = getSupabase()
          .from('commander_table_sessions')
          .select('id, member_id, table_number, duration_minutes, started_at, ended_at, paused_at, total_paused_minutes, status')
          .eq('venue_id', leaderboard.venue_id)
          .in('status', ['ended']);
        if (periodStart) tableSessQuery = tableSessQuery.gte('started_at', periodStart);
        if (periodEnd) tableSessQuery = tableSessQuery.lt('started_at', periodEnd);
        return tableSessQuery;
      }, { keyColumn: 'id', maxRows: 20000 });

      // If eligible_games filter is set, map venue table_number -> game_type from commander_tables
      const tableGameTypeMap = {};
      if (eligibleGames.length > 0) {
        const { data: venueTables, error: vtErr } = await getSupabase()
          .from('commander_tables')
          .select('table_number, game_type')
          .eq('venue_id', leaderboard.venue_id);
        if (vtErr) throw vtErr;
        (venueTables || []).forEach(t => {
          if (t.table_number != null && t.game_type) {
            tableGameTypeMap[t.table_number] = t.game_type;
          }
        });
      }

      let playerSessions = [];
      try {
        const { rows: psRows } = await readAllPages(() => {
          let playerSessQuery = getSupabase()
            .from('commander_player_sessions')
            .select('id, player_id, total_time_minutes, check_in_at, check_out_at, status, games_played')
            .eq('venue_id', leaderboard.venue_id)
            .eq('status', 'completed');
          if (periodStart) playerSessQuery = playerSessQuery.gte('check_in_at', periodStart);
          if (periodEnd) playerSessQuery = playerSessQuery.lt('check_in_at', periodEnd);
          return playerSessQuery;
        }, { keyColumn: 'id', maxRows: 20000 });
        playerSessions = psRows;
      } catch (psErr) {
        // commander_player_sessions is optional in some deployments
        if (psErr?.code !== '42P01' && psErr?.code !== 'PGRST205') throw psErr;
      }

      const matchesGame = (row, fallbackGameType = '') => {
        if (eligibleGames.length === 0) return true;
        const rowGame = row.game_type || (Array.isArray(row.games_played) && row.games_played[0]) || fallbackGameType;
        const g = normalizeGameName(rowGame);
        if (!g) return true;
        return eligibleGames.some(eg => g.includes(eg) || eg.includes(g));
      };

      // Prefer commander_table_sessions rows; merge commander_player_sessions for any
      // player not already represented by table sessions to avoid double counting.
      // Table sessions carry commander_members ids; player sessions may carry
      // either, so both are classified against the venue's member list.
      const sessionMembers = await classifyIds(
        [...tableSessions.map(s => s.member_id), ...playerSessions.map(s => s.player_id)],
        leaderboard.venue_id
      );
      const tablePlayersSeen = new Set();
      tableSessions.forEach(s => {
        const inferredGame = s.table_number != null ? tableGameTypeMap[s.table_number] : '';
        if (!s.member_id || !matchesGame(s, inferredGame)) return;
        tablePlayersSeen.add(String(s.member_id));
        const p = ensureIdentity(identityForId(String(s.member_id), sessionMembers));
        p.hours_played += sessionDurationMinutes(s) / 60;
        p.sessions_count += 1;
      });

      playerSessions.forEach(s => {
        if (!s.player_id || !matchesGame(s)) return;
        if (tablePlayersSeen.has(String(s.player_id))) return;
        const p = ensureIdentity(identityForId(String(s.player_id), sessionMembers));
        p.hours_played += sessionDurationMinutes(s) / 60;
        p.sessions_count += 1;
      });
    }

    const nowIso = new Date().toISOString();
    const entries = Object.entries(playerData)
      .filter(([, data]) => {
        if (minHours > 0 && data.hours_played < minHours) return false;
        if (minSessions > 0 && data.sessions_count < minSessions) return false;
        return true;
      })
      .map(([playerId, data]) => {
        let score = 0;
        switch (type) {
          case 'hours_played':
            score = Math.round(data.hours_played * 100) / 100;
            break;
          case 'sessions':
            score = data.sessions_count;
            break;
          case 'high_hand':
            score = data.qualifying_events;
            break;
          case 'tournament_points':
            score = data.points_earned;
            break;
          default:
            score = Math.round(data.hours_played * 100) / 100;
        }

        const who = identities[playerId] || {};
        return {
          leaderboard_id: leaderboard.id,
          player_key: playerId,
          player_id: who.player_id || null,
          member_id: who.member_id || null,
          player_name: who.player_name || null,
          score,
          hours_played: Math.round(data.hours_played * 100) / 100,
          sessions_count: data.sessions_count,
          points_earned: Math.round(data.points_earned * 100) / 100,
          qualifying_events: data.qualifying_events,
          last_updated: nowIso,
        };
      });

    if (entries.length > 0) {
      const { error } = await getSupabase()
        .from('commander_leaderboard_entries')
        .upsert(entries, { onConflict: 'leaderboard_id,player_key' });
      if (error) throw error;
    }

    // Remove rows this calculation wrote before for players who no longer
    // qualify, and only those (leaderboardAutoEntries.js): hand-added rows,
    // rows edited by hand since, and rows from before the ledger stay.
    const autoLedger = readAutoLedger(leaderboard.settings);
    const dropped = droppedAutoKeys(autoLedger, entries.map(e => e.player_key));
    let entriesRemoved = 0;
    if (dropped.length > 0) {
      const { data: storedRows, error: storedErr } = await getSupabase()
        .from('commander_leaderboard_entries')
        .select('id, player_key, last_updated')
        .eq('leaderboard_id', leaderboard.id)
        .in('player_key', dropped);
      if (storedErr) throw storedErr;
      for (const row of removableAutoRows(storedRows, autoLedger, dropped)) {
        const { data: gone, error: delErr } = await getSupabase()
          .from('commander_leaderboard_entries')
          .delete()
          .eq('id', row.id)
          .eq('last_updated', row.last_updated)
          .select('id');
        if (delErr) throw delErr;
        entriesRemoved += Array.isArray(gone) ? gone.length : 0;
      }
    }

    if (entries.length > 0 || entriesRemoved > 0) await updateRankings(leaderboard.id);

    // Record last_calculated_at and the Auto-Calculate ledger in board settings
    const nextSettings = {
      ...(leaderboard.settings && typeof leaderboard.settings === 'object' ? leaderboard.settings : {}),
      last_calculated_at: nowIso,
      [AUTO_LEDGER_KEY]: nextAutoLedger(entries, nowIso),
    };
    noteWrite(await getSupabase()
      .from('commander_leaderboards')
      .update({ settings: nextSettings })
      .eq('id', leaderboard.id), 'leaderboards/[id]/entries:commander_leaderboards.update');

    return res.status(200).json({
      success: true,
      message: 'Leaderboard Entries Calculated',
      entries_updated: entries.length,
      entries_removed: entriesRemoved,
      last_calculated_at: nowIso,
      data: {
        entries_updated: entries.length,
        entries_removed: entriesRemoved,
        last_calculated_at: nowIso,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Calculate entries error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateRankings(leaderboardId) {
  const { error: rpcErr } = await getSupabase().rpc('update_leaderboard_rankings', { lb_id: leaderboardId });
  if (!rpcErr) return;

  let entries = [];
  try {
    const paged = await readAllPages(
      () => getSupabase()
        .from('commander_leaderboard_entries')
        .select('id, score')
        .eq('leaderboard_id', leaderboardId),
      { maxRows: 50000 }
    );
    entries = sortRows(paged.rows, [['score', 'desc'], ['id', 'asc']]);
  } catch (entriesErr) {
    console.error('[leaderboards/entries] updateRankings query error:', entriesErr?.message || entriesErr);
    return;
  }

  if (entries.length === 0) return;

  await runInBatches(
    entries.map((entry, idx) => ({ id: entry.id, rank: idx + 1 })),
    10,
    async ({ id, rank }) => {
      noteWrite(await getSupabase()
        .from('commander_leaderboard_entries')
        .update({ rank })
        .eq('id', id), 'leaderboards/[id]/entries:commander_leaderboard_entries.update');
    }
  );
}
