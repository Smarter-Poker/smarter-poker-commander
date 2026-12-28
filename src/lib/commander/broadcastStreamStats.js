/**
 * Pure Broadcast GFX & Delay-Locked Commentator Booth Helpers (P3-18).
 *
 * Operates exclusively on delay-released broadcast hand snapshots (`T - delay_minutes`)
 * returned by `/api/commander/public/stream-table`.
 */

const VOLUNTARY_ACTIONS = new Set(['call', 'bet', 'raise', 'all_in', 'all-in', 'straddle']);

export function parseBroadcastCardCode(rawCard) {
  const clean = String(rawCard || '').trim();
  if (!clean) return null;
  const upper = clean.toUpperCase();
  const suitChar = upper.slice(-1);
  const rankRaw = upper.slice(0, -1);
  const rank = rankRaw === 'T' ? '10' : rankRaw;
  if (!['S', 'H', 'D', 'C'].includes(suitChar) || !rank) {
    return { rank: upper.slice(0, 2), suit: 'S', isRed: false };
  }
  return {
    rank,
    suit: suitChar,
    isRed: suitChar === 'H' || suitChar === 'D',
  };
}

export function formatBroadcastCurrency(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

export function computeCommentatorBoothStats(releasedHands = []) {
  const byPlayer = new Map();
  const orderedOldestFirst = (Array.isArray(releasedHands) ? releasedHands : [])
    .filter((h) => h && typeof h === 'object')
    .slice()
    .sort((a, b) => (Number(a.hand_number) || 0) - (Number(b.hand_number) || 0));

  for (const hand of orderedOldestFirst) {
    const seats = Array.isArray(hand.hole_cards) ? hand.hole_cards : [];
    const actions = Array.isArray(hand.action_summary) ? hand.action_summary : [];

    const vpipSeatsInHand = new Set();
    for (const act of actions) {
      if (!act || typeof act !== 'object') continue;
      const actType = String(act.action || act.type || '').trim().toLowerCase();
      if (VOLUNTARY_ACTIONS.has(actType)) {
        const key = act.seat_number != null ? `seat:${act.seat_number}` : String(act.player_name || '');
        if (key) vpipSeatsInHand.add(key);
      }
    }

    for (const seat of seats) {
      if (!seat || typeof seat !== 'object') continue;
      const seatNum = Number(seat.seat_number) || 0;
      const name = String(seat.player_name || (seatNum ? `Seat ${seatNum}` : 'Player')).trim();
      const playerKey = `${seatNum}:${name}`;
      if (!byPlayer.has(playerKey)) {
        byPlayer.set(playerKey, {
          seat_number: seatNum || null,
          player_name: name,
          hands_dealt: 0,
          vpip_hands: 0,
          first_stack: null,
          latest_stack: null,
          pko_bounty: 0,
        });
      }
      const rec = byPlayer.get(playerKey);
      rec.hands_dealt += 1;

      const seatAction = String(seat.action || '').trim().toLowerCase();
      const didVpip =
        seat.vpip === true ||
        VOLUNTARY_ACTIONS.has(seatAction) ||
        vpipSeatsInHand.has(`seat:${seatNum}`) ||
        vpipSeatsInHand.has(name);
      if (didVpip) rec.vpip_hands += 1;

      const stackVal = Number(seat.stack ?? seat.chips);
      if (Number.isFinite(stackVal) && stackVal >= 0) {
        if (rec.first_stack === null) rec.first_stack = stackVal;
        rec.latest_stack = stackVal;
      }
      const bountyVal = Number(seat.pko_bounty ?? seat.bounty_value);
      if (Number.isFinite(bountyVal) && bountyVal > 0) {
        rec.pko_bounty = bountyVal;
      }
    }
  }

  return Array.from(byPlayer.values())
    .map((r) => ({
      ...r,
      vpip_pct: r.hands_dealt > 0 ? Math.round((r.vpip_hands / r.hands_dealt) * 100) : 0,
      stack_delta:
        r.first_stack !== null && r.latest_stack !== null ? r.latest_stack - r.first_stack : 0,
    }))
    .sort((a, b) => (a.seat_number || 99) - (b.seat_number || 99));
}
