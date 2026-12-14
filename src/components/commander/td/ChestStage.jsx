import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiData } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { money } from './DirectorUI';
import styles from '../../../../styles/ChestStage.module.css';

// Every device reads the same short-lived server round. No local random draws,
// prize inventory, writes from spectator screens, or changes to the blind timer.
export default function ChestStage({ id, director = false }) {
  const [state, setState] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const revision = useRef(0);
  const url = '/api/commander/tournaments/' + encodeURIComponent(id) + '/mystery-bounty';
  const stage = state.stage;
  const accept = useCallback(data => {
    setState(prev => ({...prev,...data,until:Date.now()+(data.stage?.ttl || 0)}));
  }, []);
  useEffect(() => {
    let stopped = false, timer;
    const controller = new AbortController();
    async function poll() {
      const token = revision.current;
      if (!writing.current) {
        try {
          const res = await (director ? commanderFetch : fetch)(url + (director ? '?floor=1' : '?display=1'),
            {cache:'no-store',signal:controller.signal});
          const json = await res.json();
          if (!json.success) throw new Error();
          if (!stopped && token === revision.current) {
            accept(apiData(json));
            setError(old => old === 'Waiting For Connection' ? '' : old);
          }
        } catch {
          if (!stopped && director && token === revision.current) setError('Waiting For Connection');
        }
      }
      if (!stopped) timer = setTimeout(poll,1500);
    }
    poll();
    return () => { stopped = true; revision.current++; clearTimeout(timer); controller.abort(); };
  }, [accept,url,director]);
  useEffect(() => {
    if (!stage) return;
    const timer = setTimeout(() => setState(prev => prev.stage === stage ? {...prev,stage:null} : prev),
      Math.max(0,state.until-Date.now()));
    return () => clearTimeout(timer);
  },[state.until,stage]);

  async function submit(draw, pick) {
    if (!director || writing.current) return;
    writing.current = true;
    const token = ++revision.current;
    setBusy(true);
    setError('');
    try {
      const res = await commanderFetch(url,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:pick ? 'pick' : 'open',draw_id:draw,pick})
      });
      const json = await res.json();
      if (token !== revision.current) return;
      if (!json.success) setError(json.error?.message || 'Refresh To Confirm Draw Status');
      else accept({stage:apiData(json).stage});
    } catch {
      setError('Waiting For Connection');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  if (!stage) return director ? (
    <SatinPanel className={styles.queue}>
      <strong>Mystery Bounty · {state.remaining ?? '…'} Remaining</strong>
      {error && <span role="alert">{error}</span>}
      {state.locked && <span>Vault Locked · Unlock In Clock Controls</span>}
      {!state.queue?.length && <span>Waiting For A Dealer Knockout</span>}
      {state.queue?.map(d => (
        <div key={d.id}>
          <span>Table {d.table} · Seat {d.seat} · <b>{d.winner}</b> Eliminated {d.loser}</span>
          <SatinButton variant="primary" disabled={busy || state.locked} onClick={()=>submit(d.id)}>Pick A Chest</SatinButton>
        </div>
      ))}
    </SatinPanel>
  ) : null;
  const won = stage.picked;
  return createPortal(
    <section className={styles.stage} aria-label="Mystery Bounty" aria-live="polite">
      <div className={styles.show}>
        <p>Mystery Bounty · Table {stage.table} · Seat {stage.seat}</p>
        <h2>{won ? 'You Won ' + money(stage.amounts[won-1]) : 'Pick A Chest'}</h2>
        <div className={styles.row}>
          {[1,2,3].map(n => (
            <SatinButton key={n} className={styles.option} aria-label={'Chest '+n}
              data-winner={won === n} data-open={!!won} disabled={!director || !!won || busy}
              onClick={()=>submit(stage.id,n)}>
              <span className={styles.box} aria-hidden="true"><i /><b /></span>
              <strong>{won ? (stage.amounts[n-1] == null ? 'No Prize Left' : money(stage.amounts[n-1])) : n}</strong>
              <span>{won === n ? 'Winner' : won && stage.amounts[n-1] != null ? 'Still In Pool' : ''}</span>
            </SatinButton>
          ))}
        </div>
        <p>{won ? (director ? 'Prize Credited · Receipt Queued' : 'Congratulations') :
          director ? 'Tap One Chest To Reveal Your Prize' : 'Waiting For The Winner To Choose'}</p>
        {!won && director && error && <p role="alert">{error}</p>}
      </div>
    </section>,document.body
  );
}
