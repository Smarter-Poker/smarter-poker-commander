import { useEffect, useRef } from 'react';
import { tabletFeedback } from '../../../lib/commander/tabletFeedback';

export function useTabletClockFeedback(seconds, active, cycle) {
  const last = useRef({ cycle: null, seconds: null });
  useEffect(() => {
    const previous = last.current;
    const changedCycle = previous.cycle !== cycle;
    last.current = { cycle, seconds };
    if (!active || seconds == null || (!changedCycle && previous.seconds === seconds)) return;
    if (seconds === 0) tabletFeedback('expired');
    else if (seconds <= 10 && (changedCycle || previous.seconds == null || previous.seconds > 10)) tabletFeedback('warning');
    else if (seconds <= 5) tabletFeedback('tick');
  }, [seconds, active, cycle]);
}

export default function TabletClockDial({ seconds, duration, paused = false, label = 'Decision Clock', renderHeader }) {
  const urgent = !paused && seconds > 0 && seconds <= 10;
  const expired = seconds === 0;
  const progress = Math.max(0, Math.min(1, seconds / Math.max(1, duration)));
  const status = paused ? 'Paused' : expired ? "Time's Up" : urgent ? 'Final 10 Seconds' : 'Seconds Remaining';
  const announcement = expired ? "Time's Up. Awaiting Dealer." : urgent ? '10 Seconds Or Less Remaining' : '';
  const digits = String(seconds).padStart(2, '0');
  return <>
    {renderHeader?.(expired ? announcement : status)}
    <div className="tt-clock-instrument" data-urgent={urgent} data-expired={expired} data-paused={paused}>
      <div role="timer" aria-label={`${label}: ${seconds} Seconds${paused ? ', Paused' : ''}`} className="tt-clock-dial" style={{ '--clock-progress': `${progress * 360}deg` }}>
        <div className="tt-clock-dial__face">
          {!renderHeader && <span className="tt-clock-dial__label">{label}</span>}
          <b className="tt-clock-dial__digits" data-digits={digits.length}>{digits}</b>
          {!renderHeader && <span className="tt-clock-dial__status">{status}</span>}
        </div>
      </div>
      {!renderHeader && <div className="tt-clock-announcement" role="status" aria-live="polite">{announcement}</div>}
    </div>
  </>;
}
