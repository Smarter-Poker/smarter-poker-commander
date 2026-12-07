/**
 * Cash-game table break (QA wave 2 A22, 2026-12-07).
 *
 * Closing a cash table used to empty every seat: the players simply vanished
 * from the floor. A floor person breaking a table moves those players to open
 * seats in the same game, and anyone who cannot be seated goes to the TOP of
 * that game's list. planTableBreak is the pure part (who goes where).
 */
export function normalizeStakesKey(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * players:      [{ seat_number, player_name, timed }] at the breaking table
 * destinations: [{ table_number, game_id, open_seats: [n, ...] }] same game elsewhere
 * Each player, in seat order, goes to the destination with the most open
 * seats left (keeps the remaining tables balanced), lowest seat first.
 * Returns { moves: [{ from_seat, player_name, to_table, to_seat, game_id }],
 *           waitlist: [{ from_seat, player_name, timed }] }.
 */
export function planTableBreak(players, destinations) {
  const pools = (destinations || []).map((d) => ({
    table_number: d.table_number,
    game_id: d.game_id,
    open: [...(d.open_seats || [])].sort((a, b) => a - b),
  }));
  const moves = [];
  const waitlist = [];
  const ordered = [...(players || [])].sort((a, b) => a.seat_number - b.seat_number);
  for (const p of ordered) {
    const best = pools
      .filter((d) => d.open.length > 0)
      .sort((a, b) => b.open.length - a.open.length || a.table_number - b.table_number)[0];
    if (!best) {
      waitlist.push({ from_seat: p.seat_number, player_name: p.player_name, timed: Boolean(p.timed) });
      continue;
    }
    const seat = best.open.shift();
    moves.push({ from_seat: p.seat_number, player_name: p.player_name, to_table: best.table_number, to_seat: seat, game_id: best.game_id });
  }
  return { moves, waitlist };
}

/** One line for the floor's confirm dialog. */
export function describeBreakPlan(plan) {
  const parts = [];
  for (const m of plan?.moves || []) parts.push(`${m.player_name} To Table ${m.to_table} Seat ${m.to_seat}`);
  const list = (plan?.waitlist || []).map((w) => w.player_name);
  const label = `${String(plan?.game_type || '').toUpperCase()} ${plan?.stakes || ''}`.trim();
  if (list.length) parts.push(`${list.join(', ')} To The Top Of The ${label} List`);
  return parts.join('; ');
}

/**
 * Close a cash table the way a floor person breaks one: ask the server for
 * the plan, confirm it, move/list the players, then run the normal close.
 * fetcher: commanderFetch. confirm(message, onYes, opts). close(): the
 * existing close. onError(msg).
 */
export async function breakTableThenClose({ fetcher, gameId, tableNumber, confirm, close, onError, closeConfirmMessage }) {
  if (!gameId) return confirm(closeConfirmMessage, close, { confirmLabel: 'Close Table', variant: 'danger' });
  let plan;
  try {
    const res = await fetcher(`/api/commander/games/${gameId}/break`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dry_run: true }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      onError(json?.error?.message || 'Failed To Plan The Table Break');
      return undefined;
    }
    plan = json.data || {};
  } catch {
    onError('Network Error Planning The Table Break');
    return undefined;
  }
  const seated = (plan.moves || []).length + (plan.waitlist || []).length;
  if (seated === 0) return confirm(closeConfirmMessage, close, { confirmLabel: 'Close Table', variant: 'danger' });
  return confirm(
    `Break Table ${tableNumber}: ${describeBreakPlan(plan)}. Then Close The Table?`,
    async () => {
      try {
        const res = await fetcher(`/api/commander/games/${gameId}/break`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || json.success === false) {
          onError(json?.error?.message || 'Failed To Break Table');
          return;
        }
      } catch {
        onError('Network Error Breaking Table');
        return;
      }
      await close();
    },
    { confirmLabel: 'Break And Close', variant: 'danger' }
  );
}
