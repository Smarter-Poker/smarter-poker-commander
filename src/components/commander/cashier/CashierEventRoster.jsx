/** Who is in this event, for a rebuy, an add-on or a re-entry: a walk-up has no card to scan. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Search } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { ROSTER_STATUS as STATUS, rosterRows } from '../../../lib/commander/eventRosterRules';
import dlg from './CashierDialogs.module.css';

export default function CashierEventRoster({ tournament, onPick }) {
  const [entries, setEntries] = useState(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('');
  const request = useRef(0);
  const tournamentId = tournament.id;

  const load = useCallback(async () => {
    const mine = ++request.current;
    setFailed(false);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/entries?status=all`, {});
      const json = await readJson(res);
      if (mine !== request.current) return;
      const list = apiData(json)?.entries;
      if (apiFailed(res, json) || !Array.isArray(list)) { setFailed(true); return; }
      setEntries(list);
    } catch { if (mine === request.current) setFailed(true); }
  }, [tournamentId]);
  useEffect(() => { load(); return () => { request.current += 1; }; }, [load]);

  const rows = rosterRows(entries, { reentryOpen: tournament.registration_open, filter });
  return (
    <div className={dlg.group} data-testid="cashier-event-roster">
      <label htmlFor="cashier-event-roster-filter" className={dlg.labelPlain}>Or Choose A Player In {tournament.name || 'This Tournament'}</label>
      <div className={dlg.fieldIcon}>
        <Search className="w-4 h-4" aria-hidden="true" />
        <SatinInput id="cashier-event-roster-filter" type="search" autoComplete="off" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type A Name..." className={dlg.field} />
      </div>
      {failed ? (
        <div role="alert" className={`${dlg.notice} ${dlg.noticeDanger}`}>
          <span className={dlg.noticeDangerText}>Could Not Load The Players In This Tournament</span>
          <SatinButton size="sm" className={dlg.touch} onClick={load}><RefreshCw size={15} aria-hidden="true" /> Retry</SatinButton>
        </div>
      ) : entries === null ? <p className={dlg.status}><Loader2 className="w-5 h-5 animate-spin" aria-label="Loading Players" /></p>
        : rows.length === 0 ? <p className={dlg.hint}>No Players Found</p>
          : (
            <ul className={dlg.list} aria-label="Players In This Tournament">
              {rows.map((e) => (
                <li key={e.id}>
                  <SatinButton variant="card" className={dlg.result} data-testid="cashier-event-roster-row" onClick={() => onPick(e)}>
                    <span className={dlg.rowCopy}>
                      <span className={dlg.playerName}>{e.player_name || 'Player'}</span>
                      <span className={dlg.playerMeta}>{[STATUS[e.status], e.table_number && e.seat_number ? `Table ${e.table_number} Seat ${e.seat_number}` : ''].filter(Boolean).join(' · ')}</span>
                    </span>
                  </SatinButton>
                </li>
              ))}
            </ul>
          )}
    </div>
  );
}
