// @ts-check
/**
 * One Player's Entries Across Tournaments (read only)
 * GET /api/commander/tournaments/player-entries
 *       ?venue_id=<venue>&member_id=<member card id>&player_id=<platform user id>
 *       &tournament_ids=<id>,<id>,...   or   &open=1
 *
 * The Cashier's Tournament Registration dialog needs to know, for the player
 * in front of the cage, which of today's open tournaments they are already in
 * (so it offers Rebuy / Add-On / Re-Entry instead of a second registration).
 * It used to call /tournaments/[id]/floor-view once per open tournament and
 * search every field's entries in the browser, falling back to matching by
 * NAME. This answers the question in one request and by identity only.
 *
 * Matching: the entry's `player_id` (platform account) or the member card id
 * the cage stamped on the entry (`metadata.member_id`). Never by name: two
 * people called John Smith are two people.
 *
 * open=1 (2026-12-18) asks about every tournament of the room that can still take
 * or cancel a registration, and adds `tournaments: { [id]: { name, status } }`:
 * the Cashier's player card shows what the player in front of it is in.
 *
 * Scope: a verified staff session, its own venue only, and only tournaments
 * that belong to that venue. Ids for another venue's tournaments are ignored.
 *
 * Response: { success, data: { entries: { [tournament_id]: {
 *   entry_id, status, table_number, seat_number, addon_taken, rebuy_count } } } }
 * One entry per tournament: the live one if there is one, otherwise the most
 * recent eliminated one (eligible for re-entry). Cancelled and voided entries
 * are not returned. A tournament with no entry for the player has no key.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

// The dialog lists up to 500 open tournaments (2026-12-17: the cap was 100,
// so the 101st onward was never checked). 500 ids in ONE PostgREST `in` list
// is an 18 KB request address, so every read below goes in chunks of 100.
export const MAX_TOURNAMENT_IDS = 500;
const ID_CHUNK = 100;
const chunksOf = (list) => {
  const out = [];
  for (let start = 0; start < list.length; start += ID_CHUNK) out.push(list.slice(start, start + ID_CHUNK));
  return out;
};
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN_STATUSES = ['scheduled', 'registration', 'running', 'paused'];
const NOT_AN_ENTRY = new Set(['cancelled', 'voided']);
const ENTRY_COLUMNS = 'id, tournament_id, status, table_number, seat_number, addon_taken, rebuy_count, registered_at';

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/player-entries');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedEntries(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: sortRows(r.rows, [['registered_at', 'desc']]), error: null }),
    (error) => ({ data: null, error }),
  );
}

const one = (value) => (Array.isArray(value) ? value[0] : value);
const cleanId = (value) => {
  const text = typeof one(value) === 'string' ? one(value).trim() : '';
  return ID_RE.test(text) ? text : '';
};
const invalid = (res, message) => res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message } });
const dbError = (res) => res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Could Not Load Player Entries' } });

/** The live entry if there is one, otherwise the most recent eliminated one. */
export function pickEntryPerTournament(rows) {
  const byTournament = {};
  const rank = (row) => (String(row.status || '').toLowerCase() === 'eliminated' ? 1 : 0);
  const newer = (a, b) => String(a.registered_at || '') > String(b.registered_at || '');
  for (const row of rows) {
    if (!row || !row.tournament_id || NOT_AN_ENTRY.has(String(row.status || '').toLowerCase())) continue;
    const key = String(row.tournament_id);
    const held = byTournament[key];
    if (!held || rank(row) < rank(held) || (rank(row) === rank(held) && newer(row, held))) byTournament[key] = row;
  }
  const out = {};
  for (const [key, row] of Object.entries(byTournament)) {
    out[key] = {
      entry_id: row.id,
      status: row.status || null,
      table_number: row.table_number ?? null,
      seat_number: row.seat_number ?? null,
      addon_taken: Boolean(row.addon_taken),
      rebuy_count: Number(row.rebuy_count) || 0,
    };
  }
  return out;
}

// Auth: STAFF - any verified staff session, own venue only (same as the entry list the dialog used to read).
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const venueId = one(req.query.venue_id) ?? staff.venue_id;
    if (!venueId) return invalid(res, 'venue_id Is Required');
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Tournament Entries')) return;

    const rawMember = one(req.query.member_id);
    const rawPlayer = one(req.query.player_id);
    const memberId = cleanId(rawMember);
    const playerId = cleanId(rawPlayer);
    if ((rawMember && !memberId) || (rawPlayer && !playerId)) return invalid(res, 'member_id Or player_id Is Not Valid');
    if (!memberId && !playerId) return invalid(res, 'member_id Or player_id Is Required');

    const openEvents = one(req.query.open) === '1';
    /** @type {Record<string, { name: string, status: string }>} */
    const tournaments = {};
    let rawIds = String(one(req.query.tournament_ids) || '').split(',').map((id) => id.trim()).filter(Boolean);
    if (openEvents) {
      const { data: openRows, error: openErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, name, status')
        .eq('venue_id', venueId)
        .in('status', OPEN_STATUSES)
        .order('scheduled_start', { ascending: false })
        .limit(MAX_TOURNAMENT_IDS);
      if (openErr) {
        console.error('[tournaments/player-entries] open tournament read failed:', openErr.message || openErr);
        return dbError(res);
      }
      for (const row of openRows || []) tournaments[row.id] = { name: row.name || 'Tournament', status: row.status };
      rawIds = Object.keys(tournaments);
      if (rawIds.length === 0) return res.status(200).json({ success: true, data: { entries: {}, tournaments } });
    }
    if (rawIds.length === 0) return invalid(res, 'tournament_ids Is Required');
    if (rawIds.length > MAX_TOURNAMENT_IDS) return invalid(res, `tournament_ids Accepts At Most ${MAX_TOURNAMENT_IDS} Tournaments`);
    if (rawIds.some((id) => !ID_RE.test(id))) return invalid(res, 'tournament_ids Is Not Valid');
    const requestedIds = [...new Set(rawIds)];

    // Venue scope is decided by the database: only this venue's tournaments are read at all.
    // Any chunk that fails fails the whole answer: a partial one would tell
    // the cage a player is not entered when the read simply did not happen.
    const scopeReads = await Promise.all(chunksOf(requestedIds).map((ids) => getSupabase()
      .from('commander_tournaments')
      .select('id')
      .eq('venue_id', venueId)
      .in('id', ids)
      .limit(ID_CHUNK)));
    const tournamentsErr = scopeReads.find((read) => read.error)?.error;
    if (tournamentsErr) {
      console.error('[tournaments/player-entries] tournament scope read failed:', tournamentsErr.message || tournamentsErr);
      return dbError(res);
    }
    const tournamentIds = scopeReads.flatMap((read) => (read.data || []).map((row) => row.id));
    if (tournamentIds.length === 0) return res.status(200).json({ success: true, data: { entries: {}, ...(openEvents ? { tournaments } : {}) } });

    // The member card must be this venue's. Its linked platform account is
    // matched too, so an entry made from the app and one made at the cage are
    // the same person. An unknown card (or one from another venue) matches nothing.
    const playerIds = new Set();
    let venueMemberId = null;
    if (playerId && UUID_RE.test(playerId)) playerIds.add(playerId);
    if (memberId && UUID_RE.test(memberId)) {
      const { data: member, error: memberErr } = await getSupabase()
        .from('commander_members')
        .select('id, venue_id, user_id').neq('commander_unlisted', true)
        .eq('id', memberId)
        .maybeSingle();
      if (memberErr) {
        console.error('[tournaments/player-entries] member read failed:', memberErr.message || memberErr);
        return dbError(res);
      }
      if (member && String(member.venue_id) === String(venueId)) {
        venueMemberId = String(member.id);
        if (member.user_id && UUID_RE.test(String(member.user_id))) playerIds.add(String(member.user_id));
      }
    }
    if (!venueMemberId && playerIds.size === 0) return res.status(200).json({ success: true, data: { entries: {}, ...(openEvents ? { tournaments } : {}) } });

    const entryReads = await Promise.all(chunksOf(tournamentIds).flatMap((ids) => {
      const entryRead = () => getSupabase()
        .from('commander_tournament_entries')
        .select(ENTRY_COLUMNS).neq('commander_unlisted', true)
        .in('tournament_id', ids);
      return [
        playerIds.size > 0
          ? pagedEntries(() => entryRead().in('player_id', [...playerIds]))
          : Promise.resolve({ data: [], error: null }),
        venueMemberId
          ? pagedEntries(() => entryRead().eq('metadata->>member_id', venueMemberId))
          : Promise.resolve({ data: [], error: null }),
      ];
    }));
    const entryErr = entryReads.find((read) => read.error)?.error;
    if (entryErr) {
      console.error('[tournaments/player-entries] entry read failed:', entryErr.message || entryErr);
      return dbError(res);
    }

    const seen = new Set();
    const rows = entryReads.flatMap((read) => read.data || []).filter((row) => {
      if (!row || seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
    return res.status(200).json({ success: true, data: { entries: pickEntryPerTournament(rows), ...(openEvents ? { tournaments } : {}) } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    return undefined;
  }
}
