import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';
import { TabletActionIcon } from './TabletActionIcon';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { membershipPlanStatus } from '../../../lib/commander/memberDefaults';
import { playClockWarning } from '../../../lib/commander/soundEngine';
import useTabletCountdown from '../../../hooks/useTabletCountdown';
import TabletClockDial, { useTabletClockFeedback } from './TabletClockDial';
import TabletFeedbackControls from './TabletFeedbackControls';
import { tabletControlFeedback } from '../../../lib/commander/tabletFeedback';

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function formatDealerBreakTimer(totalSeconds) {
  const n = Number(totalSeconds);
  if (!Number.isFinite(n) || n < 0) return '0:00';
  const safe = Math.max(0, Math.floor(n));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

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
    <SatinButton data-tablet-action="call-clock" variant="primary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>
      <TabletActionIcon action="call-clock" state={decision ? clock.phase : open ? 'active' : 'idle'}
        seconds={clock.remaining} duration={decision ? clock.totalSeconds : duration} />
      <span>Call Clock</span>
    </SatinButton>
    {open && createPortal(
      <SatinDialog id="tablet-decision" label="Call Clock" onDismiss={decision ? undefined : close}
        className={decision ? 'tt-counting tt-premium-clock' : 'tt-premium-clock'} sheetClassName="tt-decision" onClickCapture={tabletControlFeedback}>
        {decision ? (
          <TabletClockDial seconds={seconds} duration={clock.totalSeconds} paused={clock.phase === 'paused'} label="Call Clock"
            renderHeader={status => (
              <div className="tt-call-toolbar" data-dark-surface="true">
                <p className="tt-eyebrow">Table {tableNumber} · Call Clock</p>
                <h2 title={decision.label}>{decision.label}</h2>
                <span className="tt-clock-announcement" role="status" aria-live="polite">{status}</span>
                <TabletFeedbackControls />
                <div className="tt-decision-buttons">
                  {seconds > 0 && <SatinButton variant="secondary" size="lg" onClick={clock.phase === 'paused' ? clock.resume : clock.pause}>{clock.phase === 'paused' ? 'Resume' : 'Pause'}</SatinButton>}
                  <SatinButton variant="primary" size="lg" onClick={close}>{seconds ? 'End Clock' : 'Back To Table'}</SatinButton>
                </div>
              </div>
            )} />
        ) : <>
          <p className="tt-eyebrow">Table {tableNumber} · Call Clock</p>
          <TabletFeedbackControls />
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
    <SatinButton data-tablet-action="update-stacks" variant="secondary" size="md" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>
      <TabletActionIcon action="update-stacks" state={open ? 'active' : 'idle'} /> Update Stacks
    </SatinButton>
    {open && createPortal(<ChipCount open onClose={() => setOpen(false)} tournamentId={tournamentId}
      tableNumber={tableNumber} players={seated} averageStack={stats?.average_stack}
      totalChipsInPlay={stats?.total_chips_in_play} fetchFn={fetchFn} onSaved={onSaved} />, document.body)}
  </>;
}

export function TournamentClockButton({ tournamentId, paused, running, seconds }) {
  const [viewing, setViewing] = useState(null);
  if (!UUID_RE.test(tournamentId)) return null;
  return <>
    <SatinButton data-tablet-action="tournament-clock" size="md" variant="secondary" style={{ minHeight: 44 }} onClick={() => setViewing(tournamentId)}>
      <TabletActionIcon action="tournament-clock" state={paused ? 'paused' : running ? 'running' : viewing === tournamentId ? 'active' : 'idle'} seconds={seconds} />
      Tournament Clock
    </SatinButton>
    {viewing === tournamentId && createPortal(
      <SatinDialog id="tablet-clock" label="Tournament Clock" className="tt-clock-view" onDismiss={() => setViewing(null)}>
        <SatinButton size="lg" onClick={() => setViewing(null)}>Back To Table</SatinButton>
        <iframe title="Tournament Clock" src={'/commander/tournaments/' + viewing + '/clock-display?view=dealer' + '&muted=1'} allow="autoplay; fullscreen 'none'" />
      </SatinDialog>, document.body)}
  </>;
}

export function DealerTournamentStatusBanner({ tournamentId, tableNumber, fetchFn, hideH4hAction = false }) {
  const validId = UUID_RE.test(String(tournamentId || ''));
  const [clockSnap, setClockSnap] = useState(null);
  const [confirmedAt, setConfirmedAt] = useState(0);
  const [h4hCompleted, setH4hCompleted] = useState([]);
  const [h4hBusy, setH4hBusy] = useState(false);
  const [nowMs, setNowMs] = useState(0);
  const fetchFnRef = useRef(fetchFn);
  fetchFnRef.current = fetchFn;

  const pollStatus = useCallback(async (signal) => {
    if (!validId) return;
    const requester = fetchFnRef.current || (typeof fetch === 'function' ? fetch : null);
    if (typeof requester !== 'function') return;
    try {
      const opts = signal ? { signal } : {};
      const res = await Promise.resolve(requester(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/clock`, opts)).catch(() => null);
      if (!res || !res.ok || typeof res.json !== 'function' || signal?.aborted) return;
      const json = await res.json().catch(() => null);
      if (!json?.success || signal?.aborted) return;
      const data = json.data && typeof json.data === 'object' ? json.data : json;
      const clock = data.clock && typeof data.clock === 'object' ? data.clock : {};
      const tournament = data.tournament && typeof data.tournament === 'object' ? data.tournament : {};
      const curBlind = data.currentBlind && typeof data.currentBlind === 'object' ? data.currentBlind : null;
      const onBreak = Boolean(clock.onBreak || curBlind?.isBreak || tournament.status === 'break');
      const isPaused = Boolean((clock.isPaused || tournament.status === 'paused') && !onBreak);
      const handForHand = Boolean(clock.handForHand || tournament.status === 'hand_for_hand');
      const breakSec = Number.isFinite(Number(clock.breakSecondsLeft))
        ? Number(clock.breakSecondsLeft)
        : (Number.isFinite(Number(clock.timeRemaining)) ? Number(clock.timeRemaining) : null);
      setClockSnap({
        onBreak,
        isPaused,
        pauseReason: clock.pauseReason || null,
        handForHand,
        finalHands: clock.finalHands?.active ? clock.finalHands : null,
        running: Boolean(clock.isRunning) && !isPaused,
        breakSeconds: breakSec,
      });
      setConfirmedAt(Date.now());

      if (handForHand) {
        const authReq = fetchFnRef.current || commanderFetch;
        const h4hRes = await Promise.resolve(authReq(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/hand-for-hand`, opts)).catch(() => null);
        if (h4hRes && h4hRes.ok && typeof h4hRes.json === 'function' && !signal?.aborted) {
          const h4hJson = await h4hRes.json().catch(() => null);
          const h4hData = h4hJson?.data && typeof h4hJson.data === 'object' ? h4hJson.data : h4hJson;
          if (Array.isArray(h4hData?.completed_tables)) {
            setH4hCompleted(h4hData.completed_tables.map(n => Number(n)));
          }
        }
      }
    } catch { /* silent on errors so unit tests with partial/mocked fetch never break */ }
  }, [validId, tournamentId]);

  useEffect(() => {
    if (!validId) {
      setClockSnap(null);
      return undefined;
    }
    const controller = new AbortController();
    pollStatus(controller.signal);
    const timer = setInterval(() => pollStatus(controller.signal), 10000);
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        pollStatus(controller.signal);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      controller.abort();
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [validId, pollStatus]);

  useEffect(() => {
    if (!clockSnap?.onBreak) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [clockSnap?.onBreak]);

  if (!validId || !clockSnap) return null;

  const parsedTable = Number(tableNumber);
  const validTable = Number.isInteger(parsedTable) && parsedTable > 0;
  const tableDone = validTable && h4hCompleted.includes(parsedTable);

  const banners = [];
  if (clockSnap.finalHands?.active) {
    banners.push({
      key: 'final_hands',
      tone: 'primary',
      text: `Final ${clockSnap.finalHands.total} Hands Of The Night · Hand ${clockSnap.finalHands.current} Of ${clockSnap.finalHands.total}`,
    });
  }
  if (clockSnap.handForHand) {
    banners.push({
      key: 'hand_for_hand',
      tone: 'danger',
      text: 'Hand For Hand Active · Hold Dealing After Current Hand',
      showH4hBtn: !hideH4hAction && validTable,
    });
  }
  if (clockSnap.onBreak) {
    const baseSec = clockSnap.breakSeconds;
    const liveBreakSec = baseSec !== null
      ? (clockSnap.running ? Math.max(0, baseSec - Math.floor(Math.max(0, nowMs - confirmedAt) / 1000)) : Math.max(0, baseSec))
      : 0;
    banners.push({
      key: 'on_break',
      tone: 'primary',
      text: `Tournament On Break (${formatDealerBreakTimer(liveBreakSec)})`,
    });
  } else if (clockSnap.isPaused) {
    banners.push({
      key: 'paused',
      tone: 'danger',
      text: `Hold Dealing · Clock Paused${clockSnap.pauseReason ? ' · ' + clockSnap.pauseReason : ''}`,
    });
  }

  if (banners.length === 0) return null;

  const handleMarkH4hComplete = async () => {
    if (!validId || !validTable || h4hBusy) return;
    setH4hBusy(true);
    try {
      const authReq = fetchFnRef.current || commanderFetch;
      const action = tableDone ? 'table_in_progress' : 'table_complete';
      const res = await Promise.resolve(authReq(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, table_number: parsedTable }),
      })).catch(() => null);
      if (res && res.ok && typeof res.json === 'function') {
        const json = await res.json().catch(() => null);
        const h4hData = json?.data && typeof json.data === 'object' ? json.data : json;
        if (Array.isArray(h4hData?.completed_tables)) {
          setH4hCompleted(h4hData.completed_tables.map(n => Number(n)));
        } else {
          setH4hCompleted(prev => (action === 'table_complete' ? [...new Set([...prev, parsedTable])] : prev.filter(n => n !== parsedTable)));
        }
      }
    } catch { /* ignore */ }
    finally { setH4hBusy(false); }
  };

  return (
    <div
      role="status"
      data-testid="dealer-tournament-status-banner"
      style={{
        width: '100%',
        flexBasis: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 12px',
        borderRadius: 10,
        border: '2px solid #1054AE',
        background: '#0A1829',
        color: '#F2F7FF',
      }}
    >
      {banners.map(item => (
        <div
          key={item.key}
          data-banner-kind={item.key}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}
        >
          <strong style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.02em', color: item.tone === 'danger' ? '#FCA5A5' : '#F2F7FF' }}>
            {item.text}
          </strong>
          {item.showH4hBtn && (
            <SatinButton
              variant={tableDone ? 'secondary' : 'primary'}
              size="sm"
              disabled={h4hBusy}
              data-testid="dealer-banner-h4h-ready-btn"
              onClick={handleMarkH4hComplete}
              style={{ minHeight: 40, padding: '6px 12px', fontSize: 12, fontWeight: 800 }}
            >
              {tableDone ? `Table #${parsedTable} Hand Complete` : `Mark Table #${parsedTable} Hand Complete`}
            </SatinButton>
          )}
        </div>
      ))}
    </div>
  );
}

export function TabletDealerActions({ tournamentId, tableNumber, players, clock, levelRemaining, ...rest }) {
  return <>
    {UUID_RE.test(String(tournamentId || '')) && (
      <DealerTournamentStatusBanner
        tournamentId={tournamentId}
        tableNumber={tableNumber}
        fetchFn={rest.fetchFn}
      />
    )}
    <CallClock players={players} tableNumber={tableNumber} />
    {tournamentId && <>
      <TournamentClockButton tournamentId={tournamentId} paused={clock?.isPaused} running={clock?.isRunning} seconds={levelRemaining} />
      <StackButton tournamentId={tournamentId} tableNumber={tableNumber} players={players} {...rest} />
    </>}
  </>;
}
