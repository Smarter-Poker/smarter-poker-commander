import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { Clock } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import useTabletCountdown from '../../../hooks/useTabletCountdown';
import TabletClockDial, { useTabletClockFeedback } from './TabletClockDial';
import TabletFeedbackControls from './TabletFeedbackControls';
import { tabletControlFeedback } from '../../../lib/commander/tabletFeedback';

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
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [duration, setDuration] = useState(60);
  const [decision, setDecision] = useState(null);
  const clock = useTabletCountdown(`call:${tableNumber}`);
  const seconds = clock.remaining ?? 0;
  useTabletClockFeedback(clock.remaining, clock.phase === 'running' || clock.phase === 'expired', clock.cycle);
  const choices = players.filter(p => p.seat_number && !p.pending_verification && p.verified !== false)
    .sort((a, b) => a.seat_number - b.seat_number);
  const selected = choices.find(p => playerKey(p) === target);

  useEffect(() => { setOpen(false); setDecision(null); }, [tableNumber]);

  function close() {
    setOpen(false);
    setDecision(null);
    setTarget('');
    setDuration(60);
    clock.clear();
  }

  return <>
    <SatinButton data-tablet-action="call-clock" variant="primary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}><Clock size={20} aria-hidden="true" /><span>Call Clock</span></SatinButton>
    {open && createPortal(
      <SatinDialog id="tablet-decision" label="Call Clock" onDismiss={decision ? undefined : close}
        className={decision ? 'tt-counting tt-premium-clock' : 'tt-premium-clock'} sheetClassName="tt-decision" onClickCapture={tabletControlFeedback}>
        <p className="tt-eyebrow">Table {tableNumber} · Call Clock</p>
        <TabletFeedbackControls />
        {decision ? <>
          <h2>{decision.label}</h2>
          <TabletClockDial seconds={seconds} duration={clock.totalSeconds} paused={clock.phase === 'paused'} label="Call Clock" />
          <div className="tt-decision-buttons">
            {seconds > 0 && <SatinButton variant="secondary" size="lg" onClick={clock.phase === 'paused' ? clock.resume : clock.pause}>{clock.phase === 'paused' ? 'Resume' : 'Pause'}</SatinButton>}
            <SatinButton variant="primary" size="lg" onClick={close}>{seconds ? 'End Clock' : 'Back To Table'}</SatinButton>
          </div>
        </> : <>
          <div className="grid min-w-0 gap-1.5">
            <label htmlFor={`${fieldId}-player`}>Player</label>
            <select id={`${fieldId}-player`} value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">Entire Table</option>
              {choices.map(p => <option key={playerKey(p)} value={playerKey(p)}>{playerLabel(p)}</option>)}
              {target && !selected && <option value={target} disabled>Seat Changed</option>}
            </select>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <label htmlFor={`${fieldId}-duration`}>Duration</label>
            <select id={`${fieldId}-duration`} value={duration} onChange={e => setDuration(Number(e.target.value))}>
              {[30, 60, 90, 120].map(s => <option key={s} value={s}>{s} Seconds</option>)}
            </select>
          </div>
          <div className="tt-decision-buttons">
            <SatinButton variant="secondary" size="lg" onClick={close}>Cancel</SatinButton>
            <SatinButton variant="primary" size="lg" disabled={Boolean(target && !selected)} onClick={() => {
              clock.start(duration);
              setDecision({ label: selected ? playerLabel(selected) : 'Table Decision' });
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
    // Membership and billable cash time are explicit venue policies. A stale
    // member/session record must not create either requirement at other venues.
    const membershipRequired = p.membership_required === true;
    const membershipChecked = p.membership_check_status === 'checked' && typeof p.membership_valid === 'boolean';
    const membershipUnavailable = membershipRequired && !membershipChecked;
    const membershipInvalid = membershipRequired && membershipChecked && p.membership_valid === false;
    let membershipLabel = null;
    if (membershipUnavailable) membershipLabel = 'Membership Check Unavailable';
    else if (membershipInvalid) {
      if (p.membership_status === 'expired' || p.membership_expired === true) membershipLabel = 'Membership Expired';
      else if (p.membership_status === 'missing') membershipLabel = 'Membership Required';
      else membershipLabel = 'Membership Not Active';
    }
    const clockValueKnown = p.has_time_clock === true && Number.isFinite(p.time_remaining);
    const left = clockValueKnown
      ? (!paused && typeof adjustTime === 'function' ? adjustTime(p.time_remaining) : p.time_remaining)
      : null;
    const low = p.has_time_clock === true && Number.isFinite(left) && left <= 900;
    if (!membershipLabel && !low) continue;
    const time = low ? Math.max(0, Math.ceil(left)) : Infinity;
    const label = time ? (paused ? 'Paused ' : 'Low Time ') + Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0') : 'Time Expired';
    alerts.push({ key: playerKey(p), name: playerLabel(p), membershipLabel, membershipInvalid, membershipUnavailable, low, time, label });
  }
  if (!alerts.length) return null;
  alerts.sort((a, b) => Number(b.membershipInvalid) - Number(a.membershipInvalid)
    || Number(b.membershipUnavailable) - Number(a.membershipUnavailable) || (a.time - b.time));
  return <div className="tt-alerts" role="region" aria-label="Player Alerts" tabIndex={0}>
    {alerts.map(a => <div key={a.key} data-urgent={a.membershipInvalid || (a.low && a.time <= 300)}>
      <span>{a.name}</span>{a.membershipLabel && <b data-membership-check={a.membershipUnavailable ? 'unavailable' : 'checked'}>{a.membershipLabel}</b>}{a.low && <b>{a.label}</b>}
    </div>)}
  </div>;
}

export function StackButton({ tournamentId, tableNumber, players, fetchFn, onSaved, stats }) {
  const [open, setOpen] = useState(false);
  const seated = players.filter(p => p.entry_id && p.seat_number && (!p.tournament_id || p.tournament_id === tournamentId));
  if (!tournamentId || !seated.length) return null;
  return <>
    <SatinButton data-tablet-action="update-stacks" variant="secondary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>Update Stacks</SatinButton>
    {open && createPortal(<ChipCount open onClose={() => setOpen(false)} tournamentId={tournamentId}
      tableNumber={tableNumber} players={seated} averageStack={stats?.average_stack}
      totalChipsInPlay={stats?.total_chips_in_play} fetchFn={fetchFn} onSaved={onSaved} />, document.body)}
  </>;
}

export function TournamentClockButton({ tournamentId }) {
  const [viewing, setViewing] = useState(null);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(tournamentId)) return null;
  return <>
    <SatinButton data-tablet-action="tournament-clock" size="md" variant="secondary" style={{ minHeight: 44 }} onClick={() => setViewing(tournamentId)}>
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
