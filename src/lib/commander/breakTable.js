import { floorOperationKey, finishFloorOperation } from './floorOperationKey';

/** One line for the floor's confirm dialog. */
export function describeBreakPlan(plan) {
  const parts = [];
  for (const m of plan?.moves || []) parts.push(`${m.player_name} To Table ${m.to_table} Seat ${m.to_seat}`);
  const list = (plan?.waitlist || []).map((w) => w.player_name);
  const label = `${String(plan?.game_type || '').toUpperCase()} ${plan?.stakes || ''}`.trim();
  if (list.length) parts.push(`${list.join(', ')} To The Top Of The ${label} List`);
  return parts.join('; ');
}

/** Review the server's seat plan, then apply that exact plan and close the game together. */
export async function breakTableThenClose({ fetcher, venueId, gameId, tableNumber, confirm, close, onClosed, onError, closeConfirmMessage }) {
  if (!gameId) return confirm(closeConfirmMessage, close, { confirmLabel: 'Close Table', variant: 'danger' });
  const action = `break-${gameId}`;
  const key = floorOperationKey(venueId, action, gameId);
  const request = async (body) => {
    const res = await fetcher(`/api/commander/games/${gameId}/break`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, request_id: key }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.success !== true || !json.data) throw new Error(json?.error?.message || 'Could Not Confirm The Table Break.');
    return json.data;
  };
  const acknowledge = async () => {
    finishFloorOperation(venueId, action);
    await onClosed();
  };
  try {
    const plan = await request({ dry_run: true });
    if (plan.closed === true && plan.game_id === gameId) return await acknowledge();
    if (!plan.preview || !Array.isArray(plan.moves) || !Array.isArray(plan.waitlist)) throw new Error('Could Not Verify The Table Break Preview.');
    const seated = plan.moves.length + plan.waitlist.length;
    return confirm(seated ? `Break Table ${tableNumber}: ${describeBreakPlan(plan)}. Then Close The Table?` : closeConfirmMessage, async () => {
      try {
        const result = await request({ expected: plan.preview });
        if (result.closed !== true || result.game_id !== gameId) throw new Error('Could Not Confirm Table Closure.');
        await acknowledge();
      } catch (err) {
        onError(err.message || 'Could Not Confirm The Break. Review The Table Before Retrying.');
      }
    }, { confirmLabel: seated ? 'Break And Close' : 'Close Table', variant: 'danger' });
  } catch (err) {
    onError(err.message || 'Network Error Planning The Table Break');
  }
}
