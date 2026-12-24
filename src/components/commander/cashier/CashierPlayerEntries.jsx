/**
 * What the player in front of the cage is registered in, on their own card
 * (2026-12-18), with Cancel Registration beside it. Matched by member card or
 * account on the server, never by name. A failed read says so: it never looks
 * like "not registered".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, TicketX, Trophy } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asObject, readJson } from '../../../lib/commander/apiShape';
import { playerEntryLines } from '../../../lib/commander/cancelRegistrationRules';
import styles from './CobaltCashier.module.css';

export default function CashierPlayerEntries({ venueId, player, refreshKey, onCancel }) {
  const [lines, setLines] = useState([]);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const playerId = String(player?.id || '');

  const load = useCallback(async () => {
    const mine = ++request.current;
    if (!venueId || !playerId || playerId.startsWith('wl-')) { setLines([]); setFailed(false); return; }
    try {
      const res = await commanderFetch(`/api/commander/tournaments/player-entries?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(playerId)}&open=1`, {});
      const json = await readJson(res);
      if (mine !== request.current) return;
      const data = apiData(json);
      if (apiFailed(res, json) || !data?.entries) { setLines([]); setFailed(true); return; }
      setLines(playerEntryLines(asObject(data.entries), asObject(data.tournaments)));
      setFailed(false);
    } catch {
      if (mine === request.current) { setLines([]); setFailed(true); }
    }
  }, [venueId, playerId]);

  useEffect(() => { setLines([]); }, [playerId]);
  useEffect(() => { load(); return () => { request.current += 1; }; }, [load, refreshKey]);

  if (failed) return (
    <div className={styles.playerEntries} role="alert">
      <span>Could Not Check Tournament Registrations</span>
      <SatinButton size="sm" className="px-3 py-1.5" onClick={load}><RefreshCw size={15} /> Retry</SatinButton>
    </div>
  );
  if (!lines.length) return null;
  return (
    <ul className={styles.playerEntries} aria-label="Tournament Registrations" data-testid="cashier-player-entries">
      {lines.map((line) => (
        <li key={line.entryId}>
          <Trophy size={15} aria-hidden="true" />
          <span><strong>{line.tournament}</strong> <span>{line.detail}</span></span>
          <SatinButton size="sm" className="px-3 py-1.5" aria-label={`Cancel Registration For ${line.tournament}`}
            onClick={() => onCancel({ tournamentId: line.tournamentId, entryId: line.entryId })}>
            <TicketX size={15} aria-hidden="true" /> Cancel Registration
          </SatinButton>
        </li>
      ))}
    </ul>
  );
}
