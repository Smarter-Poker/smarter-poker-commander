import { useCallback, useEffect, useState } from 'react';

const idle = () => ({ phase: 'idle', remaining: null, totalSeconds: 0, deadline: null, pausedMs: 0, cycle: 0 });

// The deadline, not the number of interval callbacks, owns elapsed time.
// Expiry stays visible until a dealer explicitly starts or ends the clock.
export default function useTabletCountdown(scope) {
  const [clock, setClock] = useState(idle);
  useEffect(() => { setClock(idle()); }, [scope]);
  useEffect(() => {
    if (clock.phase !== 'running') return undefined;
    const tick = () => setClock((current) => {
      if (current.phase !== 'running') return current;
      const remaining = Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000));
      if (remaining === 0) return { ...current, phase: 'expired', remaining: 0 };
      return current.remaining === remaining ? current : { ...current, remaining };
    });
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [clock.phase, clock.deadline]);

  const start = useCallback((seconds) => {
    const value = Number(seconds);
    if (!Number.isInteger(value) || value < 1 || value > 3600) return false;
    setClock((current) => ({ phase: 'running', remaining: value, totalSeconds: value,
      deadline: Date.now() + value * 1000, pausedMs: 0, cycle: current.cycle + 1 }));
    return true;
  }, []);
  const pause = useCallback(() => setClock((current) => {
    if (current.phase !== 'running') return current;
    const pausedMs = Math.max(0, current.deadline - Date.now());
    return { ...current, phase: pausedMs ? 'paused' : 'expired', remaining: Math.ceil(pausedMs / 1000), pausedMs };
  }), []);
  const resume = useCallback(() => setClock((current) => current.phase !== 'paused' ? current : {
    ...current, phase: 'running', deadline: Date.now() + current.pausedMs,
  }), []);
  const extend = useCallback((seconds) => {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) return;
    setClock((current) => {
      if (current.phase === 'idle') return current;
      const remainingMs = current.phase === 'paused' ? current.pausedMs : Math.max(0, current.deadline - Date.now());
      const nextMs = remainingMs + seconds * 1000;
      return { ...current, phase: current.phase === 'paused' ? 'paused' : 'running',
        remaining: Math.ceil(nextMs / 1000), deadline: Date.now() + nextMs,
        pausedMs: nextMs, totalSeconds: Math.max(current.totalSeconds, Math.ceil(nextMs / 1000)) };
    });
  }, []);
  const clear = useCallback(() => setClock((current) => ({ ...idle(), cycle: current.cycle })), []);
  return { ...clock, start, pause, resume, extend, clear };
}
