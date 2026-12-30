/**
 * Wall TV Room Board Supplement API
 * GET /api/commander/displays/room-board?venue_id=...
 *
 * Returns a compact real-time room pulse for Wall TV lobby displays
 * (`displays/combined.js` and `displays/waitlist.js`):
 *  - Active progressive / Bad Beat jackpots (`commander_progressive_jackpots`)
 *  - Active Must-Move feeder -> main chains (`commander_games`)
 *  - Live Table Rule Tags per table (`commander_tables.features` + `commander_games.settings`)
 *  - Current verified High Hand leader (`commander_high_hands`)
 *  - `section=waitlist` (paired TV) and `section=board-extras` (staff screen): the room's
 *    game names (`game_catalog`) and feeder lists (`feeder_lists`) for the waiting-list board
 *
 * Auth: STAFF (`guardStaff` + `denyCrossVenue`)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { readTvWaitlistSettings, readTvWaitlistBoard, readTvBoardExtras } from '../../../src/lib/commander/tvWaitlistRead';
import { readRoomGameCatalog } from '../../../src/lib/commander/roomGameNames';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { extractTableRuleTags } from '../../../src/lib/commander/tableRuleTags';
import { redactPlayerNameForSocial } from '../../../src/lib/commander/socialAutoPost';
import { comparableHandScore, stripPaidTag } from '../../../src/lib/commander/handScore';
import { businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { buildDisplayFloorStatus } from '../../../src/lib/commander/displayFloorStatus';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/room-board');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MAX_ROOM_BOARD_INFLIGHT = 256;
const _roomBoardInFlight = new Map();

function cloneRoomBoardPayload(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // Fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(val));
}

async function coalesceRoomBoardRead(key, loader) {
  const existing = _roomBoardInFlight.get(key);
  if (existing) {
    return cloneRoomBoardPayload(await existing);
  }
  if (_roomBoardInFlight.size >= MAX_ROOM_BOARD_INFLIGHT) {
    const oldestKey = _roomBoardInFlight.keys().next().value;
    if (oldestKey !== undefined) _roomBoardInFlight.delete(oldestKey);
  }
  const promise = (async () => {
    try {
      return await loader();
    } finally {
      if (_roomBoardInFlight.get(key) === promise) {
        _roomBoardInFlight.delete(key);
      }
    }
  })();
  _roomBoardInFlight.set(key, promise);
  return cloneRoomBoardPayload(await promise);
}

const RANK_CODE_NAMES = {
  10: 'Royal Flush', 9: 'Straight Flush', 8: 'Four Of A Kind', 7: 'Full House', 6: 'Flush',
  5: 'Straight', 4: 'Three Of A Kind', 3: 'Two Pair', 2: 'One Pair', 1: 'High Card',
};

/** What a TV should print for a hand: the description, never the rank code. */
export function highHandLabel(hand) {
  const described = stripPaidTag(hand?.notes || '');
  if (described) return described;
  const raw = hand?.hand_rank;
  const code = Number(raw);
  if (Number.isFinite(code) && code > 0) {
    const category = code <= 10 ? code : Math.floor(code / 1000000);
    return RANK_CODE_NAMES[category] || 'High Hand';
  }
  return raw ? String(raw) : 'High Hand';
}

/**
 * Pure builder shaping Wall TV room board payload.
 */
export function buildRoomBoardPayload({
  jackpots = [],
  tables = [],
  games = [],
  highHands = [],
} = {}) {
  const activeJackpots = (Array.isArray(jackpots) ? jackpots : [])
    .filter((j) => j && String(j.status || 'active').toLowerCase() === 'active')
    .map((j) => ({
      id: j.id,
      name: j.name || 'Bad Beat Jackpot',
      current_amount: Number(j.current_amount ?? j.seed_amount ?? 0),
    }))
    .sort((a, b) => b.current_amount - a.current_amount);

  const tableById = new Map();
  for (const t of Array.isArray(tables) ? tables : []) {
    if (t && t.id) tableById.set(String(t.id), t);
  }

  const gameById = new Map();
  const gameByTable = new Map();
  for (const g of Array.isArray(games) ? games : []) {
    if (!g) continue;
    if (g.id) gameById.set(String(g.id), g);
    if (g.table_id) gameByTable.set(String(g.table_id), g);
  }

  const mustMoveChains = [];
  for (const g of Array.isArray(games) ? games : []) {
    if (!g || !g.is_must_move) continue;
    const feederTable = g.table_id ? tableById.get(String(g.table_id)) : null;
    const parentGame = g.parent_game_id ? gameById.get(String(g.parent_game_id)) : null;
    const parentTable = parentGame && parentGame.table_id ? tableById.get(String(parentGame.table_id)) : null;
    mustMoveChains.push({
      feeder_game_id: g.id,
      feeder_table_number: feederTable?.table_number ?? null,
      main_table_number: parentTable?.table_number ?? null,
      game_type: g.game_type || feederTable?.game_type || 'NLH',
      stakes: g.stakes || feederTable?.stakes || '',
    });
  }

  const tableTags = [];
  for (const t of Array.isArray(tables) ? tables : []) {
    if (!t) continue;
    const g = (t.current_game_id && gameById.get(String(t.current_game_id))) || gameByTable.get(String(t.id)) || null;
    const tags = extractTableRuleTags(t, g);
    if (tags.length > 0) {
      tableTags.push({
        table_id: t.id,
        table_number: t.table_number,
        game_type: t.game_type || g?.game_type || '',
        stakes: t.stakes || g?.stakes || '',
        tags,
      });
    }
  }

  // The leader is the strongest unpaid hand, not the newest row (the TV showed
  // the latest hand typed in, unverified, labelled with its rank code "8").
  const topHand = (Array.isArray(highHands) ? highHands : [])
    .filter((h) => h && !(typeof h.notes === 'string' && h.notes.includes('[PAID')))
    .reduce((best, h) => (!best || comparableHandScore(h.hand_rank) > comparableHandScore(best.hand_rank) ? h : best), null);
  const highHandLeader = topHand
    ? {
        id: topHand.id,
        player_display: redactPlayerNameForSocial(topHand.player_name || 'Player'),
        hand_rank: topHand.hand_rank || '',
        hand_label: highHandLabel(topHand),
        prize_amount: Number(topHand.prize_amount) || 0,
        table_number: topHand.table_number ?? null,
        created_at: topHand.created_at || null,
      }
    : null;

  return {
    jackpots: activeJackpots,
    must_move_chains: mustMoveChains,
    table_tags: tableTags,
    high_hand_leader: highHandLeader,
  };
}

// Auth: STAFF - Wall TV displays present signed staff session scoped to venue
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    // Dedicated 'tv' credentials can read room-board projections; general 'kiosk'
    // device credentials are restricted to explicit TV sections only.
    const deviceSection = ['floor', 'waitlist', 'waitlist-settings', 'supplement'].includes(req.query.section);
    let staff;
    if (req.headers[DEVICE_CREDENTIAL_HEADER]) {
      const caller = await resolveFloorCaller(req, getSupabase);
      if (caller.kind === 'error') {
        return res.status(caller.error.status).json({ success: false, error: caller.error });
      }
      if (caller.kind === 'staff') {
        staff = caller.staff;
      } else if (caller.kind === 'device' && (caller.device.kind === 'tv' || deviceSection)) {
        staff = { venue_id: caller.venue_id, role: 'tv_display', isTvDevice: true, device: caller.device };
      }
    }
    if (!staff) staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = req.query.venue_id || (staff && staff !== true ? staff.venue_id : null);
    if (!venueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Room Board Display')) return;

    const supabase = getSupabase();
    const rawSection = Array.isArray(req.query.section) ? req.query.section[0] : req.query.section;
    const sectionKey = String(rawSection || 'default').trim().toLowerCase().slice(0, 32) || 'default';
    const authScope = staff?.isTvDevice
      ? `device:${String(staff.device?.kind || 'tv')}`
      : `staff:${String(staff?.role || 'staff')}`;
    const flightKey = `${String(venueId)}:${authScope}:${sectionKey}`;

    if (rawSection === 'waitlist-settings') {
      const settings = await coalesceRoomBoardRead(flightKey, async () => {
        const resSettings = await readTvWaitlistSettings(supabase, venueId);
        return resSettings.settings;
      });
      return res.status(200).json({ success: true, data: settings });
    }
    if (rawSection === 'waitlist') {
      const board = await coalesceRoomBoardRead(flightKey, () =>
        readTvWaitlistBoard(supabase, venueId)
      );
      return res.status(200).json({ success: true, data: board });
    }
    // The room's game names and feeder lists for a signed-in staff screen; a paired TV reads both with its lists.
    if (rawSection === 'game-names') {
      const names = await coalesceRoomBoardRead(flightKey, async () => ({ game_catalog: await readRoomGameCatalog(supabase, venueId) }));
      return res.status(200).json({ success: true, data: names });
    }
    if (rawSection === 'board-extras') {
      const extras = await coalesceRoomBoardRead(flightKey, () => readTvBoardExtras(supabase, venueId));
      return res.status(200).json({ success: true, data: extras });
    }
    if (rawSection === 'floor') {
      const floorData = await coalesceRoomBoardRead(flightKey, async () => {
        const [tables, games, rotations] = await Promise.all([
          supabase.from('commander_tables').select('id, table_number, status').eq('venue_id', venueId),
          supabase.from('commander_games').select('table_id, status').eq('venue_id', venueId).eq('status', 'breaking'),
          supabase.from('commander_dealer_rotations').select('table_id, table_number').eq('venue_id', venueId).is('ended_at', null),
        ]);
        for (const result of [tables, games, rotations]) if (result.error) throw result.error;
        return buildDisplayFloorStatus(tables.data, games.data, rotations.data);
      });
      return res.status(200).json({ success: true, data: floorData });
    }

    const data = await coalesceRoomBoardRead(flightKey, async () => {
      const { timeZone: venueTz, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);
      const [jackpotsRes, tablesRes, gamesRes, highHandsRes] = await Promise.all([
        supabase
          .from('commander_progressive_jackpots')
          .select('id, name, current_amount, seed_amount, status')
          .eq('venue_id', venueId)
          .eq('status', 'active')
          .limit(20),
        supabase
          .from('commander_tables')
          .select('id, table_number, table_name, game_type, stakes, status, features, current_game_id')
          .eq('venue_id', venueId)
          .order('table_number', { ascending: true })
          .limit(120),
        supabase
          .from('commander_games')
          .select('id, table_id, game_type, stakes, status, is_must_move, parent_game_id, settings')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'running'])
          .limit(120),
        supabase
          .from('commander_high_hands')
          .select('id, player_name, hand_rank, notes, prize_amount, table_number, created_at, status, verified_at').neq('commander_unlisted', true)
          .eq('venue_id', venueId)
          .not('verified_at', 'is', null)
          .gte('created_at', businessDayStartISO(new Date(), venueTz, rolloverHour))
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

      for (const queryRes of [jackpotsRes, tablesRes, gamesRes, highHandsRes]) {
        if (queryRes?.error) throw queryRes.error;
      }

      const payload = buildRoomBoardPayload({
        jackpots: jackpotsRes.data || [],
        tables: tablesRes.data || [],
        games: gamesRes.data || [],
        highHands: highHandsRes.data || [],
      });

      return rawSection === 'supplement'
        ? {
            jackpots: payload.jackpots,
            must_move_chains: payload.must_move_chains,
            table_tags: payload.table_tags,
            high_hand_leader: payload.high_hand_leader,
          }
        : payload;
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* non-fatal */ }
    console.warn('[API Error /displays/room-board]', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Load Room Board Display Data' });
    }
  }
}
