/**
 * Get Single Hand API
 * GET /api/commander/hands/[handId]
 * Per API_REFERENCE.md: /hands/:handId
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { verifyStaffSession, guardUser } from '../../../../src/lib/commander/auth';
import { hasRole, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import {
  isRfidHandEmbargoCleared,
  extractEmbargoClearedShowdownCards,
} from '../../../../src/lib/commander/rfidHandEmbargo';

import { UUID_RE, isValidRouteUuid } from '../../../../src/lib/commander/uuidGuard';

export { UUID_RE };

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('hands/[handId]/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

/**
 * Resolve which seat(s) in `hand` belonged to `identityIds` (caller user.id + linked member_ids)
 * STRICTLY from `hand.player_seat_map` (or explicit per-hand `hand.players` records when
 * `player_seat_map` is absent). NEVER queries live `commander_seats` occupancy.
 */
export function resolveCallerSeatsInHand(hand, identityIds) {
  const idSet = new Set(
    (Array.isArray(identityIds) ? identityIds : [identityIds])
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim())
  );
  const seats = new Set();
  if (!hand || idSet.size === 0) return seats;

  const seatMap = hand.player_seat_map;
  if (seatMap && typeof seatMap === 'object' && !Array.isArray(seatMap)) {
    for (const [key, val] of Object.entries(seatMap)) {
      if (idSet.has(String(key).trim())) {
        const seatNum = Number(typeof val === 'object' && val !== null ? (val.seat ?? val.seat_number) : val);
        if (Number.isInteger(seatNum) && seatNum > 0) seats.add(seatNum);
      } else if (val !== null && val !== undefined) {
        if (typeof val === 'object') {
          const candIds = [val.player_id, val.user_id, val.member_id, val.id]
            .filter(Boolean)
            .map((x) => String(x).trim());
          if (candIds.some((cid) => idSet.has(cid))) {
            const seatNum = Number(val.seat ?? val.seat_number ?? key);
            if (Number.isInteger(seatNum) && seatNum > 0) seats.add(seatNum);
          }
        } else if (idSet.has(String(val).trim())) {
          const seatNum = Number(key);
          if (Number.isInteger(seatNum) && seatNum > 0) seats.add(seatNum);
        }
      }
    }
    return seats;
  }

  // Only when player_seat_map is completely absent on legacy rows, check immutable per-hand players list
  if (Array.isArray(hand.players)) {
    for (const p of hand.players) {
      if (!p || typeof p !== 'object') continue;
      const candIds = [p.player_id, p.user_id, p.member_id, p.id]
        .filter(Boolean)
        .map((x) => String(x).trim());
      if (candIds.some((cid) => idSet.has(cid))) {
        const seatNum = Number(p.seat ?? p.seat_number);
        if (Number.isInteger(seatNum) && seatNum > 0) seats.add(seatNum);
      }
    }
  }
  return seats;
}

/**
 * Determine which seats legitimately showed hole cards at showdown (excluding folded/mucked hands).
 */
export function resolveShowdownVisibleSeats(hand) {
  const foldedOrMucked = new Set();
  const explicitlyShown = new Set();

  if (!hand || typeof hand !== 'object') return explicitlyShown;

  if (Array.isArray(hand.mucked_seats)) {
    for (const s of hand.mucked_seats) {
      const n = Number(s);
      if (Number.isInteger(n)) foldedOrMucked.add(n);
    }
  }
  if (Array.isArray(hand.folded_seats)) {
    for (const s of hand.folded_seats) {
      const n = Number(s);
      if (Number.isInteger(n)) foldedOrMucked.add(n);
    }
  }

  if (Array.isArray(hand.actions)) {
    for (const act of hand.actions) {
      if (!act || typeof act !== 'object') continue;
      const seatNum = Number(act.seat ?? act.seat_number);
      const kind = String(act.action ?? act.type ?? '').trim().toLowerCase();
      if (Number.isInteger(seatNum)) {
        if (kind === 'fold' || kind === 'muck' || act.mucked === true || act.folded === true) {
          foldedOrMucked.add(seatNum);
        } else if ((kind === 'show' || kind === 'showdown' || act.shown === true) && act.mucked !== true) {
          explicitlyShown.add(seatNum);
        }
      }
    }
  }

  if (Array.isArray(hand.players)) {
    for (const p of hand.players) {
      if (!p || typeof p !== 'object') continue;
      const seatNum = Number(p.seat ?? p.seat_number);
      if (!Number.isInteger(seatNum)) continue;
      const st = String(p.status || '').trim().toLowerCase();
      if (p.folded === true || p.mucked === true || st === 'folded' || st === 'mucked') {
        foldedOrMucked.add(seatNum);
      } else if (p.shown === true || p.showed_cards === true || st === 'shown') {
        explicitlyShown.add(seatNum);
      }
    }
  }

  for (const list of [hand.shown_seats, hand.showdown_seats]) {
    if (Array.isArray(list)) {
      for (const s of list) {
        const n = Number(s);
        if (Number.isInteger(n) && !foldedOrMucked.has(n)) explicitlyShown.add(n);
      }
    }
  }

  if (Array.isArray(hand.winners)) {
    for (const w of hand.winners) {
      if (!w || typeof w !== 'object') continue;
      const seatNum = Number(w.seat ?? w.seat_number);
      if (!Number.isInteger(seatNum) || foldedOrMucked.has(seatNum) || w.mucked === true) continue;
      if (w.shown === true || (Boolean(w.hand_name) && w.mucked !== true && w.uncontested !== true)) {
        explicitlyShown.add(seatNum);
      }
    }
  }

  if (hand.player_cards && typeof hand.player_cards === 'object' && Array.isArray(hand.player_cards.seats)) {
    for (const s of hand.player_cards.seats) {
      if (!s || typeof s !== 'object') continue;
      const seatNum = Number(s.seat ?? s.seat_number);
      if (!Number.isInteger(seatNum) || seatNum <= 0) continue;
      const st = String(s.status || '').trim().toLowerCase();
      if (s.folded === true || s.mucked === true || st === 'folded' || st === 'mucked' || s.shown === false) {
        foldedOrMucked.add(seatNum);
      } else if (s.shown === true) {
        explicitlyShown.add(seatNum);
      }
    }
  }

  for (const s of foldedOrMucked) {
    explicitlyShown.delete(s);
  }
  return explicitlyShown;
}

/**
 * Extract an `Array<string>` of hole cards for `seatNum` from either plain seat-keyed
 * `{ "1": ["Ah", "Kh"] }` OR RFID `{ seats: [{ seat: 1, cards: ["Ah", "Kh"] }] }` envelopes.
 * Always returns an `Array<string>` (never an object, null, or undefined).
 */
export function extractSeatCardsArray(playerCardsEnvelope, seatNum) {
  if (
    seatNum === null
    || seatNum === undefined
    || !playerCardsEnvelope
    || typeof playerCardsEnvelope !== 'object'
    || Array.isArray(playerCardsEnvelope)
  ) {
    return [];
  }
  const target = Number(seatNum);
  if (!Number.isInteger(target) || target <= 0) return [];

  if (Array.isArray(playerCardsEnvelope.seats)) {
    const found = playerCardsEnvelope.seats.find(
      (s) => Number(s?.seat ?? s?.seat_number) === target
    );
    const raw = Array.isArray(found?.cards)
      ? found.cards
      : Array.isArray(found?.hole_cards)
        ? found.hole_cards
        : [];
    return raw.map((c) => String(c || '').trim()).filter(Boolean);
  }

  const direct = playerCardsEnvelope[target] ?? playerCardsEnvelope[String(target)];
  if (Array.isArray(direct)) {
    return direct.map((c) => String(c || '').trim()).filter(Boolean);
  }
  if (direct && typeof direct === 'object') {
    const nested = Array.isArray(direct.cards)
      ? direct.cards
      : Array.isArray(direct.hole_cards)
        ? direct.hole_cards
        : [];
    return nested.map((c) => String(c || '').trim()).filter(Boolean);
  }
  return [];
}

/**
 * Normalize full supervisor seat-to-cards map across plain object and `{ seats: [...] }` envelopes.
 */
export function normalizeSupervisorSeatCards(playerCardsEnvelope) {
  const out = {};
  if (!playerCardsEnvelope || typeof playerCardsEnvelope !== 'object' || Array.isArray(playerCardsEnvelope)) {
    return out;
  }
  if (Array.isArray(playerCardsEnvelope.seats)) {
    for (const s of playerCardsEnvelope.seats) {
      if (!s || typeof s !== 'object') continue;
      const sn = Number(s.seat ?? s.seat_number);
      if (!Number.isInteger(sn) || sn <= 0) continue;
      const raw = Array.isArray(s.cards) ? s.cards : Array.isArray(s.hole_cards) ? s.hole_cards : [];
      out[String(sn)] = raw.map((c) => String(c || '').trim()).filter(Boolean);
    }
    return out;
  }
  for (const [k, v] of Object.entries(playerCardsEnvelope)) {
    const sn = Number(k);
    if (!Number.isInteger(sn) || sn <= 0) continue;
    if (Array.isArray(v)) {
      out[String(sn)] = v.map((c) => String(c || '').trim()).filter(Boolean);
    } else if (v && typeof v === 'object') {
      const raw = Array.isArray(v.cards) ? v.cards : Array.isArray(v.hole_cards) ? v.hole_cards : [];
      out[String(sn)] = raw.map((c) => String(c || '').trim()).filter(Boolean);
    }
  }
  return out;
}

/**
 * Scrubs unshown / mucked / folded opponent hole cards from a hand object for player-facing views.
 */
export function scrubHandForPlayer(hand, callerSeats) {
  if (!hand || typeof hand !== 'object') return hand;
  const ownSeats = callerSeats instanceof Set ? callerSeats : new Set(callerSeats || []);
  const shownSeats = resolveShowdownVisibleSeats(hand);
  const canSeeSeat = (seat) => {
    const n = Number(seat);
    return Number.isInteger(n) && (ownSeats.has(n) || shownSeats.has(n));
  };

  const scrubbedPlayerCards = {};
  if (hand.player_cards && typeof hand.player_cards === 'object' && !Array.isArray(hand.player_cards)) {
    if (Array.isArray(hand.player_cards.seats)) {
      const scrubbedSeats = [];
      for (const s of hand.player_cards.seats) {
        if (!s || typeof s !== 'object') continue;
        const sn = Number(s.seat ?? s.seat_number);
        if (!canSeeSeat(sn)) continue;
        const rawCards = Array.isArray(s.cards)
          ? s.cards
          : Array.isArray(s.hole_cards)
            ? s.hole_cards
            : [];
        const cleanCards = rawCards.map((c) => String(c || '').trim()).filter(Boolean);
        scrubbedSeats.push({
          seat: sn,
          cards: cleanCards,
          ...(s.shown !== undefined ? { shown: Boolean(s.shown) } : {}),
        });
        scrubbedPlayerCards[String(sn)] = cleanCards;
      }
      scrubbedPlayerCards.seats = scrubbedSeats;
    } else {
      for (const [seatKey, cards] of Object.entries(hand.player_cards)) {
        if (canSeeSeat(seatKey)) {
          scrubbedPlayerCards[seatKey] = cards;
        }
      }
    }
  }

  const scrubEntry = (item) => {
    if (!item || typeof item !== 'object') return item;
    const seatNum = item.seat ?? item.seat_number;
    if (seatNum !== undefined && seatNum !== null && canSeeSeat(seatNum)) {
      return { ...item };
    }
    const copy = { ...item };
    delete copy.cards;
    delete copy.hole_cards;
    delete copy.hand_cards;
    return copy;
  };

  const out = {
    ...hand,
    player_cards: scrubbedPlayerCards,
  };
  if (Array.isArray(hand.actions)) out.actions = hand.actions.map(scrubEntry);
  if (Array.isArray(hand.players)) out.players = hand.players.map(scrubEntry);
  if (Array.isArray(hand.winners)) out.winners = hand.winners.map(scrubEntry);
  if (hand.mucked_cards) delete out.mucked_cards;
  return out;
}

export async function resolveHandAccess(req, res, supabase, hand) {
  const venueId = hand?.venue_id ?? hand?.commander_tables?.venue_id ?? hand?.commander_tables?.poker_venues?.id ?? null;

  // 1. Check signed supervisor staff session for this venue
  const staffRes = await verifyStaffSession(req);
  if (!staffRes.error && staffRes.staff) {
    const staff = staffRes.staff;
    if (
      venueId !== null &&
      String(staff.venue_id) === String(venueId) &&
      hasRole(staff, SUPERVISOR_ROLES)
    ) {
      const staffIds = [staff.user_id, staff.linked_user_id, staff.id].filter(Boolean).map(String);
      return {
        authorized: true,
        isSupervisor: true,
        user: null,
        callerSeats: resolveCallerSeatsInHand(hand, staffIds),
      };
    }
  }

  // 2. Otherwise require authenticated user JWT
  const user = await guardUser(req, res);
  if (!user) return { authorized: false, responseSent: true };

  // Check if user is active supervisor staff (or venue owner) at hand.venue_id
  if (venueId !== null) {
    const [byUser, byLinked, venueOwner] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('id, role')
        .eq('venue_id', venueId)
        .eq('user_id', String(user.id))
        .eq('is_active', true),
      supabase
        .from('commander_staff')
        .select('id, role')
        .eq('venue_id', venueId)
        .eq('linked_user_id', String(user.id))
        .eq('is_active', true),
      supabase
        .from('poker_venues')
        .select('id, claimed_by, primary_contact_id')
        .eq('id', venueId)
        .maybeSingle(),
    ]);
    if (byUser.error || byLinked.error || venueOwner.error) {
      throw byUser.error || byLinked.error || venueOwner.error;
    }
    const staffRows = [...(byUser.data || []), ...(byLinked.data || [])];
    const hasSupervisorStaff = staffRows.some((s) => hasRole(s, SUPERVISOR_ROLES));
    const isOwner = Boolean(
      venueOwner.data &&
      (String(venueOwner.data.claimed_by || '') === String(user.id) ||
        String(venueOwner.data.primary_contact_id || '') === String(user.id))
    );
    if (hasSupervisorStaff || isOwner) {
      const supIdentityIds = [String(user.id)];
      const { data: supMembers, error: supMemErr } = await supabase
        .from('commander_members')
        .select('id')
        .eq('venue_id', venueId)
        .eq('user_id', String(user.id));
      if (supMemErr) {
        console.warn('[hands/[handId]] supervisor member lookup warning:', supMemErr.message || supMemErr);
      }
      for (const sm of supMembers || []) {
        if (sm?.id) supIdentityIds.push(String(sm.id));
      }
      return {
        authorized: true,
        isSupervisor: true,
        user,
        callerSeats: resolveCallerSeatsInHand(hand, supIdentityIds),
      };
    }
  }

  // 3. Look up caller's linked commander_members IDs at hand.venue_id and verify hand.player_seat_map
  const identityIds = [String(user.id)];
  if (venueId !== null) {
    const { data: memberRows, error: memberErr } = await supabase
      .from('commander_members')
      .select('id')
      .eq('venue_id', venueId)
      .eq('user_id', String(user.id));
    if (memberErr) throw memberErr;
    for (const m of memberRows || []) {
      if (m?.id) identityIds.push(String(m.id));
    }
  }

  const callerSeats = resolveCallerSeatsInHand(hand, identityIds);
  if (callerSeats.size === 0) {
    return { authorized: false, isSupervisor: false, user, callerSeats };
  }

  return { authorized: true, isSupervisor: false, user, callerSeats };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const rawHandId = Array.isArray(req.query?.handId) ? req.query.handId[0] : req.query?.handId;
    const handId = typeof rawHandId === 'string' ? rawHandId.trim() : '';
    if (!handId || !isValidRouteUuid(handId, { allowLegacyTestStub: true })) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Hand UUID Is Required' }
      });
    }

    try {
      const supabase = getSupabase();

      // Get hand with related data
      const { data: hand, error } = await supabase
        .from('commander_hand_history')
        .select(`
          *,
          commander_games(id, game_type, stakes),
          commander_tables(
            id,
            table_number,
            poker_venues(id, name)
          )
        `)
        .eq('id', handId)
        .maybeSingle();

      if (error || !hand) {
        if (!req.headers.authorization && !req.headers['x-staff-session']) {
          return res.status(401).json({
            success: false,
            error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
          });
        }
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Hand Not Found' }
        });
      }

      const access = await resolveHandAccess(req, res, supabase, hand);
      if (access.responseSent) return;
      if (!access.authorized) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'You Were Not Seated In This Hand' }
        });
      }

      // P6-17: Block player access to RFID stream hands until broadcast delay embargo clears
      const nowMs = Date.now();
      if (!access.isSupervisor && !isRfidHandEmbargoCleared(hand, nowMs)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'RFID_EMBARGO_ACTIVE',
            message: 'RFID Stream Hand Is Under Broadcast Delay Embargo',
          },
        });
      }

      const viewHand = access.isSupervisor
        ? hand
        : scrubHandForPlayer(hand, access.callerSeats);

      // Format actions by street (using scrubbed actions for non-supervisors)
      const actionsByStreet = {
        preflop: [],
        flop: [],
        turn: [],
        river: []
      };

      if (Array.isArray(viewHand.actions)) {
        viewHand.actions.forEach(action => {
          const street = action.street || 'preflop';
          if (actionsByStreet[street]) {
            actionsByStreet[street].push(action);
          }
        });
      }

      const ownSeatList = Array.from(access.callerSeats);
      const playerSeat = ownSeatList.length > 0 ? ownSeatList[0] : null;
      const playerCards = extractSeatCardsArray(viewHand.player_cards, playerSeat);
      const supervisorSeatCards = access.isSupervisor
        ? normalizeSupervisorSeatCards(viewHand.player_cards)
        : null;

      // Determine winner info
      const winners = viewHand.winners || [];
      const isWinner = winners.some(
        w => (playerSeat != null && Number(w.seat) === Number(playerSeat)) || (access.user && String(w.player_id) === String(access.user.id))
      );
      const profit = null;
      const winningHand = winners[0]?.hand_name || null;

      const showdownCards = hand.rfid_captured === true
        ? extractEmbargoClearedShowdownCards(hand, nowMs)
        : [];

      const formattedHand = {
        id: viewHand.id,
        hand_number: viewHand.hand_number,
        game_type: `${hand.commander_games?.stakes || ''} ${hand.commander_games?.game_type || 'NLH'}`.trim(),
        venue_name: hand.commander_tables?.poker_venues?.name || 'Unknown Venue',
        player_seat: playerSeat,
        player_cards: playerCards,
        shown_cards: access.isSupervisor
          ? { ...supervisorSeatCards, ...(viewHand.player_cards && typeof viewHand.player_cards === 'object' ? viewHand.player_cards : {}) }
          : (viewHand.player_cards || {}),
        ...(access.isSupervisor ? { supervisor_seat_cards: supervisorSeatCards } : {}),
        showdown_cards: showdownCards,
        has_showdown_cards: showdownCards.length > 0,
        board: viewHand.board || [],
        pot_size: viewHand.pot_size || 0,
        profit: profit,
        result: isWinner ? 'won' : 'lost',
        winning_hand: winningHand,
        actions_by_street: actionsByStreet,
        winners,
        rfid_captured: viewHand.rfid_captured,
        embargo_cleared: true,
        created_at: viewHand.created_at
      };

      return res.status(200).json({
        success: true,
        data: { hand: formattedHand }
      });

    } catch (error) {
      console.warn('Hand detail API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Hand' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
