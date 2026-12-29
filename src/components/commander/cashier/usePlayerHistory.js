/** Player History: one member's cage rows, read by member id. */
import { useState } from 'react';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, asArray } from '../../../lib/commander/apiShape';
import { extractErrorMessage } from './cashierPageBasics';

export async function fetchPlayerHistoryRows({ venueId, selectedPlayer }) {
  const historyMemberId = realMemberId(selectedPlayer);
  const historyName = selectedPlayer.player_name;
  const qs = new URLSearchParams({ venue_id: String(venueId), limit: '100' });
  if (historyMemberId) {
    qs.set('member_id', historyMemberId);
    qs.set('include_name_matches', '1');
  } else qs.set('player_name', historyName);
  const res = await commanderFetch(`/api/commander/cashier?${qs.toString()}`, {});
  const json = await readJson(res);
  if (res.ok && json?.success) {
    return {
      ok: true,
      rows: asArray(json?.data).map(row => ({
        ...row,
        player_name: row.player_name || historyName,
        matched_by: row.matched_by || (historyMemberId ? 'member' : 'name'),
      })),
    };
  }
  return { ok: false, error: extractErrorMessage(json, 'Could Not Load Player History') };
}

export function usePlayerHistory({ venueId, setMessage, selectedPlayer }) {
  const [showPlayerHistory, setShowPlayerHistory] = useState(false);

  const [playerHistory, setPlayerHistory] = useState([]);
  const [playerHistoryLoading, setPlayerHistoryLoading] = useState(false);

  // Load player transaction history
  const loadPlayerHistory = async () => {
    if (!selectedPlayer?.player_name) return;
    setPlayerHistoryLoading(true);
    setShowPlayerHistory(true);
    try {
      const out = await fetchPlayerHistoryRows({ venueId, selectedPlayer });
      if (out.ok) {
        setPlayerHistory(out.rows);
      } else {
        // A failed load is an error, never "No Transactions Found".
        setPlayerHistory([]);
        setShowPlayerHistory(false);
        setMessage({ type: 'error', text: out.error });
      }
    } catch {
      setPlayerHistory([]);
      setShowPlayerHistory(false);
      setMessage({ type: 'error', text: 'Could Not Load Player History' });
    } finally {
      setPlayerHistoryLoading(false);
    }
  };

  return {
    showPlayerHistory, setShowPlayerHistory, playerHistory, playerHistoryLoading, loadPlayerHistory,
  };
}
