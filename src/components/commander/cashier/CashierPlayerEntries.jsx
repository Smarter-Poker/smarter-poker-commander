/**
 * What the player in front of the cage is registered in, on their own card
 * (2026-12-18), with Cancel Registration beside it, and one Register key per live
 * tournament they are not in (2026-12-24). Matched by member card or account on
 * the server, never by name. A failed read says so: it never looks like "not
 * registered", and offers no Register key until it is known.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, TicketX, Trophy } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asObject, readJson } from '../../../lib/commander/apiShape';
import { playerEntryLines } from '../../../lib/commander/cancelRegistrationRules';
import { buyBack, dollars, totalBuyIn } from '../../../lib/commander/liveTournaments';
import styles from './CobaltCashier.module.css';

const NOTHING = { entries: {}, tournaments: {} };

export default function CashierPlayerEntries({ venueId, player, refreshKey, onCancel, liveTournaments = [], onRegister, onRebuy }) {
  const [answer, setAnswer] = useState(null);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const playerId = String(player?.id || '');

  const load = useCallback(async () => {
    const mine = ++request.current;
    if (!venueId || !playerId || playerId.startsWith('wl-')) { setAnswer(NOTHING); setFailed(false); return; }
    try {
      const res = await commanderFetch(`/api/commander/tournaments/player-entries?venue_id=${encodeURIComponent(venueId)}&member_id=${encodeURIComponent(playerId)}&open=1`, {});
      const json = await readJson(res);
      if (mine !== request.current) return;
      const data = apiData(json);
      if (apiFailed(res, json) || !data?.entries) { setAnswer(null); setFailed(true); return; }
      setAnswer({ entries: asObject(data.entries), tournaments: asObject(data.tournaments) });
      setFailed(false);
    } catch {
      if (mine === request.current) { setAnswer(null); setFailed(true); }
    }
  }, [venueId, playerId]);

  useEffect(() => { setAnswer(null); }, [playerId]);
  useEffect(() => { load(); return () => { request.current += 1; }; }, [load, refreshKey]);

  if (failed) return (
    <div className={styles.playerEntries} role="alert">
      <span>Could Not Check Tournament Registrations</span>
      <SatinButton size="sm" className="px-3 py-1.5" onClick={load}><RefreshCw size={15} /> Retry</SatinButton>
    </div>
  );
  if (!answer) return null;
  const lines = playerEntryLines(answer.entries, answer.tournaments);
  const liveById = new Map(liveTournaments.map((t) => [String(t.id), t]));
  const entered = (t) => answer.entries[t.id];
  const open = onRegister ? liveTournaments.filter((t) => t.registration_open && !entered(t)) : [];
  // Out of an event that still sells a way back in: the Cancel list above leaves busted players out.
  const out = onRebuy ? liveTournaments.filter((t) => entered(t)?.status === 'eliminated' && buyBack(t, entered(t))) : [];
  return (
    <>
      {lines.length > 0 && (
        <ul className={styles.playerEntries} aria-label="Tournament Registrations" data-testid="cashier-player-entries">
          {lines.map((line) => {
            const live = liveById.get(String(line.tournamentId));
            const back = live && onRebuy ? buyBack(live, entered(live)) : null;
            return (
              <li key={line.entryId}>
                <Trophy size={15} aria-hidden="true" />
                <span><strong>{line.tournament}</strong> <span>{line.detail}</span></span>
                {back && (
                  <SatinButton size="sm" variant="primary" className="px-3 py-1.5" aria-label={`Rebuy In ${line.tournament}`} onClick={() => onRebuy(live)}>
                    <RefreshCw size={15} aria-hidden="true" /> {`Rebuy · ${dollars(back.price)}`}
                  </SatinButton>
                )}
                <SatinButton size="sm" className="px-3 py-1.5" aria-label={`Cancel Registration For ${line.tournament}`}
                  onClick={() => onCancel({ tournamentId: line.tournamentId, entryId: line.entryId })}>
                  <TicketX size={15} aria-hidden="true" /> Cancel Registration
                </SatinButton>
              </li>
            );
          })}
        </ul>
      )}
      {(open.length > 0 || out.length > 0) && (
        <div className={styles.playerRegister} role="group" aria-label="Register This Player" data-testid="cashier-player-register">
          {out.map((t) => (
            <SatinButton key={t.id} variant="primary" className="px-3 py-2" onClick={() => onRebuy(t)}>
              <RefreshCw size={16} aria-hidden="true" /> {`Rebuy In ${t.name || 'Tournament'} · ${dollars(buyBack(t, entered(t)).price)}`}
            </SatinButton>
          ))}
          {open.map((t) => (
            <SatinButton key={t.id} variant="primary" className="px-3 py-2" onClick={() => onRegister(t)}>
              <Trophy size={16} aria-hidden="true" /> {`Register For ${t.name || 'Tournament'} · ${dollars(totalBuyIn(t))}`}
            </SatinButton>
          ))}
        </div>
      )}
    </>
  );
}
