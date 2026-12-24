/**
 * Alternates In Order: the Tournament Director's list (owner ruling 2026-12-23).
 *
 * The Director sees who is next, clicks a player, picks the chair and seats
 * them. The player then shows on that table's tablet as Pending Verify, and the
 * dealer verifies them when they sit down. Used by the Control Center, Players
 * and Tables so there is one list and one way to seat from it.
 */
import { useEffect, useMemo, useState } from 'react';
import { Loader2, UserPlus, Users } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import DirectorActionSheet from '../tournaments/DirectorActionSheet';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { suggestChair } from '../../../lib/commander/alternateChair';
import styles from './AlternatesDesk.module.css';

const BEFORE_START = ['scheduled', 'registration', 'registering'];

function waited(since, now) {
  const minutes = Math.floor((now - Date.parse(since)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  if (minutes < 60) return `Waiting ${minutes} Min`;
  if (minutes < 1440) return `Waiting ${Math.floor(minutes / 60)} Hr ${minutes % 60} Min`;
  return `Waiting ${Math.floor(minutes / 1440)} Day${minutes < 2880 ? '' : 's'}`;
}

export default function AlternatesDesk({ tournament, alternates = [], room, freedChair = null, write, onSeated, onToast, onOpenPlayer }) {
  const [picked, setPicked] = useState(null);
  const [chair, setChair] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [now, setNow] = useState(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const list = useMemo(() => [...alternates].sort((a, b) => (a.queue_position || 9999) - (b.queue_position || 9999)), [alternates]);
  const tables = room?.destinations || [];
  const open = tables.reduce((sum, t) => sum + t.open.length, 0);
  const player = picked && list.find((a) => a.entry_id === picked);
  const noTables = !room?.loading && !room?.failed && tables.length === 0;
  const joinsField = noTables && BEFORE_START.includes(tournament?.status);
  const chosen = chair && tables.find((t) => Number(t.table_number) === chair.table && t.open.includes(chair.seat));

  const pick = (entry) => {
    setPicked(entry.entry_id);
    setChair(suggestChair(tables, freedChair));
    setProblem('');
  };
  const close = () => { setPicked(null); setChair(null); setProblem(''); };

  const seat = async () => {
    if (busy || !player || !(chosen || joinsField)) return;
    setBusy(true);
    setProblem('');
    try {
      const res = await write(`/api/commander/tournaments/${tournament.id}/entries/${player.entry_id}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chosen ? { table_number: chair.table, seat_number: chair.seat, expected_table_id: chosen.id } : {}),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setProblem(json?.error?.message || 'That Player Was Not Seated. Try Again.');
        setChair(null);
        await onSeated?.(null);
        return;
      }
      close();
      onToast?.({ type: 'success', text: apiData(json).message });
      await onSeated?.(apiData(json).entry);
    } catch (err) {
      console.warn('[AlternatesDesk]', err);
      setProblem('The Answer Was Lost. Check The List Before Trying Again.');
      await onSeated?.(null);
    } finally {
      setBusy(false);
    }
  };

  if (!list.length) return null;

  return (
    <SatinPanel as="section" className={styles.desk} aria-label="Alternates In Order" data-testid="alternates-desk">
      <div className={styles.head}>
        <Users aria-hidden="true" />
        <h2>Alternates In Order</h2>
        <small role="status">
          {list.length.toLocaleString()} Waiting · {room?.loading ? 'Checking Seats' : room?.failed ? 'Seats Unavailable' : `${open.toLocaleString()} Open Seat${open === 1 ? '' : 's'}`}
        </small>
      </div>
      <ol className={styles.list}>
        {list.map((entry, index) => (
          <li key={entry.entry_id} className={styles.row} data-next={index === 0 || undefined}>
            <b className={styles.place}>{index + 1}</b>
            <button type="button" className={styles.who} disabled={!onOpenPlayer} onClick={() => onOpenPlayer?.(entry)}>
              <strong data-no-translate>{entry.player_name}</strong>
              <small>
                {index === 0 ? 'Next Up' : `${index} Ahead`}
                {now && waited(entry.waiting_since, now) ? ` · ${waited(entry.waiting_since, now)}` : ''}
              </small>
            </button>
            {entry.seat_paid === false ? (
              <span className={styles.unpaid}>Not Paid. Send To The Cage</span>
            ) : (
              <SatinButton variant={index === 0 ? 'primary' : 'secondary'} className={styles.seat} onClick={() => pick(entry)}
                aria-label={`Seat ${entry.player_name}`}>
                <UserPlus aria-hidden="true" /> Seat
              </SatinButton>
            )}
          </li>
        ))}
      </ol>

      {player && (
        <DirectorActionSheet label="Seat Alternate" onClose={close} busy={busy}>
          <h3 className={styles.title}>Seat <span data-no-translate>{player.player_name}</span></h3>
          {list[0].entry_id !== player.entry_id && (
            <p className={styles.note}>Ahead In Line: <span data-no-translate>{list.slice(0, list.indexOf(player)).slice(0, 3).map((a) => a.player_name).join(', ')}</span></p>
          )}
          {joinsField ? (
            <p className={styles.note}>No Tables Are Assigned Yet. They Join The Field Now And Get A Seat At The Draw.</p>
          ) : (
            <>
              {room?.loading && <p role="status" className={styles.note}>Checking Open Seats...</p>}
              {room?.failed && <p role="alert" className={styles.note}>Open Seats Could Not Be Read. Refresh And Try Again.</p>}
              {!room?.loading && !room?.failed && open === 0 && (
                <p role="status" className={styles.note}>No Open Seats. A Player Has To Bust, Or Assign Another Table.</p>
              )}
              {tables.filter((t) => t.open.length).map((t) => (
                <fieldset key={t.id || t.table_number} className={styles.table}>
                  <legend>Table {t.table_number} · {t.open.length} Open</legend>
                  <div className={styles.seats}>
                    {t.open.map((n) => {
                      const on = chair?.table === Number(t.table_number) && chair?.seat === n;
                      return (
                        <SatinButton key={n} variant={on ? 'primary' : 'secondary'} pressed={on} disabled={busy}
                          aria-label={`Table ${t.table_number}, Seat ${n}`}
                          onClick={() => setChair({ table: Number(t.table_number), seat: n })}>
                          Seat {n}
                        </SatinButton>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </>
          )}
          {problem && <p role="alert" className={styles.problem}>{problem}</p>}
          <div className={styles.actions}>
            <SatinButton variant="secondary" onClick={close} disabled={busy}>Cancel</SatinButton>
            <SatinButton variant="primary" onClick={seat} disabled={busy || !(chosen || joinsField)}>
              {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
              {busy ? 'Seating...' : joinsField ? 'Put In The Field' : chosen ? `Seat At Table ${chair.table}, Seat ${chair.seat}` : 'Choose A Seat'}
            </SatinButton>
          </div>
        </DirectorActionSheet>
      )}
    </SatinPanel>
  );
}
