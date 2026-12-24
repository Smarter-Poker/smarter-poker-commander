/** Player History: one member's cage rows, read by member id. */
import { useState } from 'react';
import { realMemberId } from '../../../lib/commander/cashierFlow';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { readJson, asArray } from '../../../lib/commander/apiShape';
import { extractErrorMessage } from './cashierPageBasics';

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
      // A member's history is read by member id and no name is sent: the
      // route finds same-name rows tied to no member from the member record
      // (include_name_matches=1) and marks them, and the dialog lists them in
      // their own unconfirmed section. A player with no member card (a
      // waitlist-only search result) has no record to read, so that one case
      // is still found by name; every such row is unconfirmed.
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
        setPlayerHistory(asArray(json?.data).map(row => ({
          ...row,
          player_name: row.player_name || historyName,
          matched_by: row.matched_by || (historyMemberId ? 'member' : 'name'),
        })));
      } else {
        // A failed load is an error, never "No Transactions Found".
        setPlayerHistory([]);
        setShowPlayerHistory(false);
        setMessage({ type: 'error', text: extractErrorMessage(json, 'Could Not Load Player History') });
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
