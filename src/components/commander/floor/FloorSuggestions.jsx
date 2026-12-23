/**
 * Floor suggestions on Tables (loaded after the page, outside its first-load
 * budget): a new table when a game's waitlist reaches the room threshold, and
 * the feeder player who moves next when a main game is short. Read-only:
 * every button only opens the screen where staff confirm the action.
 */
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync } from '../../../lib/commander/useCommanderSync';
import { apiData, asArray } from '../../../lib/commander/apiShape';
import { openTableSuggestions } from '../../../lib/commander/waitlistSuggestions';
import { nextFeederLine } from '../../../lib/commander/mustMoveChain';

const BUTTON = {
  minHeight: 44, padding: '0 12px', borderRadius: 8, background: '#0D192E', color: '#F2F7FF',
  border: '1px solid #445E77', fontSize: 12, fontWeight: 700, cursor: 'pointer', flexShrink: 0,
};

export default function FloorSuggestions({ venueId, games = [], onMoveGames }) {
  const router = useRouter();
  const go = (pathname, query) => router.push({ pathname, query }).catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
  const [waitlist, setWaitlist] = useState([]);
  const [alerts, setAlerts] = useState([]);

  const read = useCallback(async (signal) => {
    if (!venueId) return;
    const opts = signal ? { signal } : {};
    const [wl, mm] = await Promise.all([
      commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, opts).then(r => r.json()).catch(() => null),
      commanderFetch(`/api/commander/games/must-move-status?venue_id=${venueId}&view=attention`, opts).then(r => r.json()).catch(() => null),
    ]);
    if (signal?.aborted) return;
    if (wl?.success) {
      const data = apiData(wl);
      setWaitlist(Array.isArray(data) ? data : asArray(data?.entries || data?.waitlist));
    }
    if (mm?.success) {
      const next = asArray(apiData(mm)?.move_alerts);
      setAlerts(next);
      onMoveGames?.(next.flatMap(alert => [alert.must_move_game_id, alert.target_game_id]));
    }
  }, [venueId, onMoveGames]);

  useEffect(() => {
    const controller = new AbortController();
    read(controller.signal);
    const iv = setInterval(() => read(), 30000);
    return () => { controller.abort(); clearInterval(iv); };
  }, [read]);

  useCommanderSync(venueId, () => read(), { entities: ['waitlist', 'games', 'tables'] });

  const tables = openTableSuggestions({ waitlist, games });
  if (!tables.length && !alerts.length) return null;

  return (
    <section aria-label="Floor Suggestions" style={{
      marginBottom: 16, padding: '12px 16px', borderRadius: 12, background: '#0A1829',
      border: '1px solid #1054AE', display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      <div style={{ fontSize: 12, fontWeight: 800, color: '#F2F7FF' }}>Floor Suggestions: Staff Confirm Every Action</div>
      {tables.map(row => (
        <div key={row.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>{row.label}</span>
          <button type="button" style={BUTTON} onClick={() => go('/commander/open-game', { game_type: row.game_type, stakes: row.stakes })}>Open Cash Game</button>
        </div>
      ))}
      {alerts.map(alert => (
        <div key={`${alert.must_move_game_id}-${alert.target_game_id}-${alert.seat?.id ?? alert.from_seat}`}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#F2F7FF' }}>{nextFeederLine(alert)}</span>
          <button type="button" style={BUTTON} onClick={() => go('/commander/must-move', { gameId: alert.target_game_id })}>Open Must-Move</button>
        </div>
      ))}
    </section>
  );
}
