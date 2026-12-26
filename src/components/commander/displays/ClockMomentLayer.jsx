import { useEffect, useState } from 'react';
import s from '../../../../styles/ClockMoments.module.css';
import { CLOCK_MOMENT_TIMING, clockMomentContent } from '../../../lib/commander/clockMoments';

/** True when the screen asks for less motion (the device setting). */
export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const read = () => setReduced(query.matches);
    read();
    query.addEventListener?.('change', read);
    return () => query.removeEventListener?.('change', read);
  }, []);
  return reduced;
}

/**
 * One clock moment (clockMoments.js) drawn over the board. Full plays a cobalt
 * band across the middle that leaves the timer within 1.25 seconds, then a band
 * along the top edge; Subtle and reduced motion play only the top band, and
 * reduced motion only fades it. `onDone` runs when the moment is over.
 */
export default function ClockMomentLayer({ moment, intensity = 'full', reducedMotion = false, tr = text => text, onDone }) {
  const systemReduced = usePrefersReducedMotion();
  const mode = reducedMotion || systemReduced ? 'reduced' : moment?.kind === 'knockout' || intensity === 'subtle' ? 'subtle' : 'full';
  const key = moment?.key;
  useEffect(() => {
    if (!key) return undefined;
    const timer = setTimeout(() => onDone?.(key), CLOCK_MOMENT_TIMING[mode].totalMs + 50);
    return () => clearTimeout(timer);
  }, [key, mode]); // onDone is read once per moment; a new parent function must not restart it.
  if (!moment) return null;
  const text = clockMomentContent(moment, tr);
  return (
    <div key={key} className={`${s.layer} ${s[mode]} ${s[moment.kind] || ''}`} role="status" aria-live="polite"
      data-clock-moment={moment.kind} data-clock-moment-mode={mode} data-clock-moment-key={key}>
      {mode === 'full' && (
        <div className={s.hero} data-clock-moment-hero="">
          <div className={s.heroBand}>
            <span className={s.sheen} aria-hidden="true" />
            <small className={s.heroEyebrow}>{text.eyebrow}</small>
            <strong className={s.heroTitle}>{text.title}</strong>
            {text.detail && <span className={s.heroDetail}>{text.detail}</span>}
          </div>
        </div>
      )}
      <div className={s.dock} data-clock-moment-dock="" aria-hidden={mode === 'full' ? 'true' : undefined}>
        <small className={s.dockEyebrow}>{text.eyebrow}</small>
        <span className={s.rule} aria-hidden="true" />
        <strong className={s.dockTitle}>{text.title}</strong>
        {text.detail && <><span className={s.rule} aria-hidden="true" /><span className={s.dockDetail}>{text.detail}</span></>}
      </div>
    </div>
  );
}
