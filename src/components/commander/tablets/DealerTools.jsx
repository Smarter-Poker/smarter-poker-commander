import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { membershipPlanStatus } from '../../../lib/commander/memberDefaults';
import { playClockWarning } from '../../../lib/commander/soundEngine';

const ChipCount = dynamic(() => import('./DealerChipCountModal'), { ssr: false });

function playerKey(p) {
  return [p.seat_number, p.entry_id || p.session_id || p.id || p.player_name].join('/');
}

function playerLabel(p) {
  return 'Seat ' + p.seat_number + (p.player_name ? ' · ' + p.player_name : '');
}

// Keep the table and player fixed for a decision, independent of the hand
// timer and tournament level. Use elapsed wall time across a suspended tab.
export function CallClock({ players, tableNumber }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [duration, setDuration] = useState(60);
  const [decision, setDecision] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const choices = players.filter(p => p.seat_number && !p.pending_verification && p.verified !== false)
    .sort((a, b) => a.seat_number - b.seat_number);
  const selected = choices.find(p => playerKey(p) === target);

  useEffect(() => {
    if (!decision) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((decision.end - Date.now()) / 1000));
      setSeconds(left);
      if (!left) {
        clearInterval(timer);
        playClockWarning();
      }
    };
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [decision]);

  function close() {
    setOpen(false);
    setDecision(null);
    setTarget('');
    setDuration(60);
  }

  return <>
    <SatinButton variant="primary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>Call Clock</SatinButton>
    {open && createPortal(
      <SatinDialog id="tablet-decision" label="Call Clock" onDismiss={decision ? undefined : close}
        className={decision ? 'tt-counting' : ''} sheetClassName="tt-decision">
        <p className="tt-eyebrow">Table {tableNumber} · Call Clock</p>
        {decision ? <>
          <h2>{decision.label}</h2>
          <div role="timer" className="tt-dial" data-urgent={seconds <= 10}
            style={{ '--remaining': (seconds / duration * 360) + 'deg' }}>
            <b>{seconds}</b><span>{seconds ? 'Seconds' : "Time’s Up"}</span>
          </div>
          <SatinButton variant="primary" size="lg" onClick={close}>{seconds ? 'End Clock' : 'Back To Table'}</SatinButton>
        </> : <>
          <label>Player
            <select value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">Entire Table</option>
              {choices.map(p => <option key={playerKey(p)} value={playerKey(p)}>{playerLabel(p)}</option>)}
              {target && !selected && <option value={target} disabled>Seat Changed</option>}
            </select>
          </label>
          <label>Duration
            <select value={duration} onChange={e => setDuration(Number(e.target.value))}>
              {[30, 60, 90, 120].map(s => <option key={s} value={s}>{s} Seconds</option>)}
            </select>
          </label>
          <div className="tt-decision-buttons">
            <SatinButton variant="secondary" size="lg" onClick={close}>Cancel</SatinButton>
            <SatinButton variant="primary" size="lg" disabled={Boolean(target && !selected)} onClick={() => {
              setSeconds(duration);
              setDecision({ label: selected ? playerLabel(selected) : 'Table Decision', end: Date.now() + duration * 1000 });
            }}>Start Clock</SatinButton>
          </div>
        </>}
      </SatinDialog>, document.body)}
  </>;
}

export function CashAlerts({ players, adjustTime }) {
  const alerts = [];
  for (const p of players) {
    const status = p.session_status || p.status;
    const paused = status === 'paused' || status === 'meal_break';
    const left = !paused && adjustTime ? adjustTime(p.time_remaining) : p.time_remaining;
    const expired = p.membership_expired === true || membershipPlanStatus(p) === 'expired';
    const low = Number.isFinite(left) && left <= 900;
    if (!expired && !low) continue;
    const time = Math.max(0, Math.ceil(left));
    const label = time ? (paused ? 'Paused ' : 'Low Time ') + Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0') : 'Time Expired';
    alerts.push({ key: playerKey(p), name: playerLabel(p), expired, low, time, label });
  }
  if (!alerts.length) return null;
  alerts.sort((a, b) => Number(b.expired) - Number(a.expired) || (a.time - b.time));
  return <div className="tt-alerts" role="region" aria-label="Player Alerts" tabIndex={0}>
    {alerts.map(a => <div key={a.key} data-urgent={a.expired || a.time <= 300}>
      <span>{a.name}</span>{a.expired && <b>Membership Expired</b>}{a.low && <b>{a.label}</b>}
    </div>)}
  </div>;
}

export function StackButton({ tournamentId, tableNumber, players, fetchFn, onSaved, stats }) {
  const [open, setOpen] = useState(false);
  const seated = players.filter(p => p.entry_id && p.seat_number && (!p.tournament_id || p.tournament_id === tournamentId));
  if (!tournamentId || !seated.length) return null;
  return <>
    <SatinButton variant="secondary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>Update Stacks</SatinButton>
    {open && createPortal(<ChipCount open onClose={() => setOpen(false)} tournamentId={tournamentId}
      tableNumber={tableNumber} players={seated} averageStack={stats?.average_stack}
      totalChipsInPlay={stats?.total_chips_in_play} fetchFn={fetchFn} onSaved={onSaved} />, document.body)}
  </>;
}

export function TournamentClockButton({ tournamentId }) {
  const [viewing, setViewing] = useState(null);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(tournamentId)) return null;
  return <>
    <SatinButton size="md" variant="secondary" style={{ minHeight: 44 }} onClick={() => setViewing(tournamentId)}>
      Tournament Clock
    </SatinButton>
    {viewing === tournamentId && createPortal(
      <SatinDialog id="tablet-clock" label="Tournament Clock" className="tt-clock-view" onDismiss={() => setViewing(null)}>
        <SatinButton size="lg" onClick={() => setViewing(null)}>Back To Table</SatinButton>
        <iframe title="Tournament Clock" src={'/commander/tournaments/' + viewing + '/clock-display?view=dealer'} allow="autoplay; fullscreen" />
      </SatinDialog>, document.body)}
  </>;
}

export function TabletDealerActions({ tournamentId, tableNumber, players, ...rest }) {
  return <>
    <CallClock players={players} tableNumber={tableNumber} />
    {tournamentId && <>
      <TournamentClockButton tournamentId={tournamentId} />
      <StackButton tournamentId={tournamentId} tableNumber={tableNumber} players={players} {...rest} />
    </>}
  </>;
}
