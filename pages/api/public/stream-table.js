/**
 * Public Feature Table Stream Overlay Feed API
 * GET /api/public/stream-table?venue_id=<id>&table=<tableNumber>
 * (Also reachable via /api/commander/public/stream-table?venue_id=<id>&table=<tableNumber>)
 *
 * Read-only, zero-PII public feed powering unauthenticated OBS / vMix
 * feature table browser sources (/commander/displays/tables?overlay=1).
 * Only responds for tables with an explicit commander_streams record.
 */
// Auth: PUBLIC - read-only feature table broadcast overlay feed (strictly zero PII).
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { lookupOutcome, sendLookupFailure } from '../../../src/lib/commander/publicLookup';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { publicAlias } from '../../../src/lib/commander/publicAlias';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/stream-table');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const PUBLIC_HOUSE_RULE_KEYS = new Set([
  'straddle',
  'bomb_pots',
  'run_it_twice',
  'kill_pot',
  'no_chop',
  'mississippi_straddle',
  'double_board_bomb_pot',
  'seven_two_game',
  'ante_rock',
]);

const SAFE_OVERLAY_CONFIG_KEYS = [
  'showPotSize',
  'showPlayerNames',
  'showChipCounts',
  'showBlinds',
  'showClubLogo',
  'showHighHandTicker',
  'showHoleCards',
  'rfidEnabled',
  'overlayTheme',
  'overlay_theme',
  'streamTitle',
];

function redactBroadcastName(rawName, fallback = 'Player') {
  const cleaned = String(rawName || '')
    .replace(/\S+@\S+\.\S+/g, '')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return publicAlias(cleaned);
}

function sanitizeOverlayConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const key of SAFE_OVERLAY_CONFIG_KEYS) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

function sanitizeHouseRuleKeys(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const key = String(item || '').trim().toLowerCase();
    if (PUBLIC_HOUSE_RULE_KEYS.has(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function resolveEffectiveStreamDelayMinutes(stream) {
  return Number.isFinite(Number(stream?.delay_minutes))
    ? Math.max(0, Number(stream.delay_minutes))
    : 15;
}

export function shouldSuppressStreamLiveSeats(stream) {
  const delayMinutes = resolveEffectiveStreamDelayMinutes(stream);
  if (delayMinutes <= 0) return false;
  const safeCfg = sanitizeOverlayConfig(stream?.overlay_config);
  if (safeCfg.showPlayerNames === false) return true;
  if (
    safeCfg.showPlayerNames === true
    || Boolean(safeCfg.overlayTheme || safeCfg.overlay_theme || safeCfg.rfidEnabled)
  ) {
    return false;
  }
  return true;
}

export function sanitizeReleasedRfidHands(rows = []) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && typeof r === 'object')
    .slice(0, 5)
    .map((r) => {
      const rawHole = Array.isArray(r.hole_cards) ? r.hole_cards : [];
      const holeCards = rawHole.map((seat) => {
        if (!seat || typeof seat !== 'object') return seat;
        const {
          email: _e,
          phone: _p,
          member_id: _m,
          player_id: _pid,
          user_id: _uid,
          name: _rawName,
          seat: rawSeat,
          ...rest
        } = seat;
        const seatNum = Number(rest.seat_number ?? rawSeat);
        const normalizedSeatNum = Number.isFinite(seatNum) && seatNum > 0 ? Math.trunc(seatNum) : null;
        const candidateName = rest.player_name || _rawName || '';
        return {
          ...rest,
          seat_number: normalizedSeatNum,
          player_name: redactBroadcastName(candidateName, normalizedSeatNum ? `Seat ${normalizedSeatNum}` : 'Player'),
        };
      });
      const rawActions = Array.isArray(r.action_summary) ? r.action_summary.slice(0, 50) : [];
      const actionSummary = rawActions.map((act) => {
        if (!act || typeof act !== 'object') return act;
        const {
          email: _e,
          phone: _p,
          member_id: _m,
          player_id: _pid,
          user_id: _uid,
          name: _rawName,
          seat: rawSeat,
          ...rest
        } = act;
        const seatNum = Number(rest.seat_number ?? rawSeat);
        const normalizedSeatNum = Number.isFinite(seatNum) && seatNum > 0 ? Math.trunc(seatNum) : null;
        const candidateName = rest.player_name || _rawName || '';
        return {
          ...rest,
          seat_number: normalizedSeatNum,
          ...(candidateName ? { player_name: redactBroadcastName(candidateName, 'Player') } : {}),
        };
      });
      return {
        hand_number: Number(r.hand_number) || 0,
        hole_cards: holeCards,
        board_cards: Array.isArray(r.board_cards) ? r.board_cards : [],
        pot_amount: Number(r.pot_amount) || 0,
        action_summary: actionSummary,
        delay_minutes: Math.max(15, Number(r.delay_minutes) || 15),
        hand_completed_at: r.hand_completed_at || null,
        release_not_before: r.release_not_before || null,
      };
    });
}

export function sanitizePublicStreamTablePayload({
  venue,
  table,
  stream,
  activeGame = null,
  seatRows = [],
  dealerName = '',
  clubLogoUrl = null,
  houseRules = [],
  releasedRfidHands = [],
} = {}) {
  const maxSeats = Math.max(2, Math.min(12, Math.floor(Number(table?.max_seats) || 9)));
  const delayMinutes = resolveEffectiveStreamDelayMinutes(stream);
  const suppressLiveSeats = shouldSuppressStreamLiveSeats(stream);
  const bySeat = new Map();
  if (!suppressLiveSeats) {
    for (const row of Array.isArray(seatRows) ? seatRows : []) {
      const seatNum = Number(row?.seat_number);
      if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > maxSeats) continue;
      if (bySeat.has(seatNum)) continue;
      bySeat.set(seatNum, {
        seat_number: seatNum,
        player_name: redactBroadcastName(row.player_name, `Seat ${seatNum}`),
        status: 'occupied',
      });
    }
  }
  const seats = Array.from(bySeat.values()).sort((a, b) => a.seat_number - b.seat_number);

  const safeVenue = {
    id: venue?.id ?? null,
    name: String(venue?.name || 'Poker Room'),
    logo_url: clubLogoUrl || (venue?.logo_url ? String(venue.logo_url) : null),
  };

  const safeReleasedHands = sanitizeReleasedRfidHands(releasedRfidHands);

  return {
    venue: safeVenue,
    table: {
      table_number: Number(table?.table_number),
      table_name: table?.table_name ? String(table.table_name) : null,
      max_seats: maxSeats,
      status: String(table?.status || 'in_use'),
      game_type: String(activeGame?.game_type || table?.game_type || 'NLH').toUpperCase(),
      stakes: String(activeGame?.stakes || table?.stakes || '').trim(),
      dealer_name: dealerName ? redactBroadcastName(dealerName, '') : '',
      house_rules: sanitizeHouseRuleKeys(houseRules),
      seats,
    },
    stream: {
      status: String(stream?.status || 'offline'),
      delay_minutes: delayMinutes,
      roster_suppressed_for_delay: suppressLiveSeats,
      overlay_config: sanitizeOverlayConfig(stream?.overlay_config),
      released_rfid_hands: safeReleasedHands,
    },
    released_rfid_hands: safeReleasedHands,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const rawVenueId = Array.isArray(req.query.venue_id) ? req.query.venue_id[0] : (req.query.venue_id ?? req.query.venue);
    const rawTable = Array.isArray(req.query.table)
      ? req.query.table[0]
      : (req.query.table ?? req.query.table_number ?? req.query.table_id);
    const venueId = String(rawVenueId ?? '').trim();
    const rawTableStr = String(rawTable ?? '').trim();
    const isUuidTableId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawTableStr);
    const tableNum = Number(rawTableStr);

    if (!venueId || !/^[0-9a-zA-Z_-]{1,64}$/.test(venueId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Required' },
      });
    }

    if (!isUuidTableId && (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 500)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Required' },
      });
    }

    const supabase = getSupabase();

    let tableLookupQuery = supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name, status, max_seats, game_type, stakes, current_game_id, features')
      .eq('venue_id', venueId);
    tableLookupQuery = isUuidTableId
      ? tableLookupQuery.eq('id', rawTableStr)
      : tableLookupQuery.eq('table_number', tableNum);

    const [venueRes, tableRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, logo_url, is_active, is_suppressed')
        .eq('id', venueId)
        .maybeSingle(),
      tableLookupQuery.maybeSingle(),
    ]);

    const venueRecord = venueRes.data && venueRes.data.is_active !== false && venueRes.data.is_suppressed !== true
      ? venueRes.data
      : null;
    const venueOutcome = lookupOutcome({ error: venueRes.error, record: venueRecord, noun: 'Venue' });
    if (sendLookupFailure(res, venueOutcome)) return;

    const tableOutcome = lookupOutcome({ error: tableRes.error, record: tableRes.data, noun: 'Table' });
    if (sendLookupFailure(res, tableOutcome)) return;

    const table = tableRes.data;

    // Require an explicit commander_streams record before exposing table overlay metadata
    const { data: stream, error: streamError } = await supabase
      .from('commander_streams')
      .select('id, table_id, venue_id, status, delay_minutes, overlay_config')
      .eq('venue_id', venueId)
      .eq('table_id', table.id)
      .maybeSingle();

    if (streamError) {
      console.warn('[public/stream-table] stream query error:', streamError?.message || streamError);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Load Stream Table' },
      });
    }

    if (!stream || String(stream.status || '').trim().toLowerCase() === 'disabled') {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Stream Not Configured For Table' },
      });
    }

    const suppressLiveSeats = shouldSuppressStreamLiveSeats(stream);

    const [gamesRes, sessionsRes, tableSeatsRes, rotationsRes, settingsRes] = await Promise.all([
      supabase
        .from('commander_games')
        .select('id, table_id, game_type, stakes, status, current_players, max_players')
        .eq('venue_id', venueId)
        .eq('table_id', table.id)
        .in('status', ['waiting', 'running'])
        .limit(5),
      suppressLiveSeats
        ? Promise.resolve({ data: [], error: null })
        : supabase
            .from('commander_table_sessions')
            .select('seat_number, player_name, status')
            .eq('venue_id', venueId)
            .eq('table_number', table.table_number)
            .in('status', ['active', 'paused', 'meal_break'])
            .limit(20),
      suppressLiveSeats
        ? Promise.resolve({ data: [], error: null })
        : supabase
            .from('commander_table_seats')
            .select('seat_number, player_name, status')
            .eq('venue_id', venueId)
            .eq('table_number', table.table_number)
            .eq('status', 'occupied')
            .limit(20),
      supabase
        .from('commander_dealer_rotations')
        .select('dealer_name, ended_at')
        .eq('venue_id', venueId)
        .eq('table_number', table.table_number)
        .is('ended_at', null)
        .limit(5),
      supabase
        .from('commander_venue_settings')
        .select('club_logo_url, desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
    ]);

    for (const [label, result] of [
      ['games', gamesRes],
      ['table_sessions', sessionsRes],
      ['table_seats', tableSeatsRes],
      ['dealer_rotations', rotationsRes],
      ['venue_settings', settingsRes],
    ]) {
      if (result.error) {
        console.warn(`[public/stream-table] ${label} query error:`, result.error?.message || result.error);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Stream Table Data' },
        });
      }
    }

    const activeGame = (gamesRes.data || []).find((g) => g.status === 'running') || (gamesRes.data || [])[0] || null;
    let seatRows = suppressLiveSeats
      ? []
      : (Array.isArray(sessionsRes.data) && sessionsRes.data.length > 0
          ? sessionsRes.data
          : (Array.isArray(tableSeatsRes.data) ? tableSeatsRes.data : []));

    if (!suppressLiveSeats && seatRows.length === 0 && activeGame?.id) {
      const { data: gameSeats, error: gameSeatsErr } = await supabase
        .from('commander_seats')
        .select('seat_number, player_name, status')
        .eq('game_id', activeGame.id)
        .eq('status', 'occupied')
        .order('seat_number', { ascending: true })
        .limit(20);
      if (gameSeatsErr) {
        console.warn('[public/stream-table] seats query error:', gameSeatsErr?.message || gameSeatsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Load Stream Table Roster' },
        });
      }
      seatRows = Array.isArray(gameSeats) ? gameSeats : [];
    }

    const activeDealer = (rotationsRes.data || []).find((r) => r && !r.ended_at && r.dealer_name) || null;
    const rawRulesByTable = settingsRes.data?.desk_customization?.tc_config?.table_house_rules || {};
    const houseRules = rawRulesByTable[String(table.table_number)] || rawRulesByTable[table.table_number] || [];

    // P2-11: Query time-lock released RFID hands EXCLUSIVELY via server-enforced RPC
    let releasedRfidHands = [];
    if (typeof supabase.rpc === 'function' && Number.isInteger(Number(venueId)) && Number(venueId) > 0) {
      try {
        const rpcRes = await supabase.rpc('commander_read_released_stream_hands', {
          p_venue_id: Number(venueId),
          p_table_id: table.id,
          p_limit: 5,
        });
        if (!rpcRes?.error && Array.isArray(rpcRes?.data)) {
          releasedRfidHands = rpcRes.data;
        }
      } catch { /* non-fatal in isolated legacy mocks */ }
    }

    const payload = sanitizePublicStreamTablePayload({
      venue: venueRecord,
      table,
      stream,
      activeGame,
      seatRows,
      dealerName: activeDealer?.dealer_name || '',
      clubLogoUrl: settingsRes.data?.club_logo_url || null,
      houseRules,
      releasedRfidHands,
    });

    res.setHeader('Cache-Control', 'public, s-maxage=5, stale-while-revalidate=15');
    return res.status(200).json({
      success: true,
      data: payload,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[public/stream-table] API error:', err?.message || err);
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
