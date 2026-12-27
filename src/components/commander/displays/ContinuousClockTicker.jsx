import { useLayoutEffect, useRef, useState } from 'react';
import { createClockTickerMotion } from '../../../lib/commander/clockTickerMotion';
import { watchTvMotion } from '../../../lib/commander/tvFrameRate';
import styles from '../../../../styles/TournamentClockBoard.module.css';

export default function ContinuousClockTicker({ axis, count, repeatShort = false, manual = false, viewportClass, label, notice, children }) {
  const viewport = useRef(null), track = useRef(null), unit = useRef(null), measureRef = useRef(null);
  const motionRef = useRef(null);
  const current = useRef({ count, manual });
  current.current = { count, manual };
  const [repeat, setRepeat] = useState(1), [scrolling, setScrolling] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion = createClockTickerMotion(track.current, axis, axis === 'x' ? 60 : 18);
    motionRef.current = motion;
    const measure = () => {
      // Computed layout pixels retain subpixels without the TV stage's scale.
      // Rounded offsetWidth can leave a visible seam after repeated short lists.
      const dimension = axis === 'x' ? 'width' : 'height';
      const size = parseFloat(getComputedStyle(unit.current)[dimension]);
      const visible = parseFloat(getComputedStyle(viewport.current)[dimension]);
      const distance = size;
      const enabled = Boolean(size && visible && (axis === 'x' || (repeatShort && current.current.count > 1) || size - visible > .5) && current.current.count
        && !current.current.manual && !media.matches);
      const copies = enabled ? Math.max(1, Math.ceil(visible / size)) : 1;
      setRepeat(previous => previous === copies ? previous : copies);
      setScrolling(previous => previous === enabled ? previous : enabled);
      motion.update(distance * copies, enabled);
    };
    measureRef.current = measure;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current);
    observer.observe(unit.current);
    media.addEventListener('change', measure);
    const unwatch = watchTvMotion();
    measure();
    return () => { measureRef.current = null; observer.disconnect(); unwatch(); media.removeEventListener('change', measure); motion.destroy(); };
  }, [axis, repeatShort]);
  useLayoutEffect(() => { motionRef.current?.setPaused(Boolean(notice)); }, [axis, notice]);
  // The observers above see every size change. Measuring on each render (the countdown renders every
  // second) forced a full layout of the board twice a second on the TV.
  useLayoutEffect(() => { measureRef.current?.(); }, [count, manual]);
  useLayoutEffect(() => {
    if (axis === 'y' && viewport.current) {
      viewport.current.scrollTop = Number(manual || 0) * 6 * (unit.current?.firstElementChild?.offsetHeight || 0);
    }
  }, [axis, manual]);
  return <div className={viewportClass} ref={viewport} tabIndex={0} aria-label={label}
    data-clock-ticker={axis} data-scrolling={scrolling} data-manual={manual || undefined}>
    {notice && <strong role="status" className={styles.bustNotice}>{notice}</strong>}
    <div style={notice ? { visibility: 'hidden' } : undefined} className={axis === 'x' ? styles.leaderScroll : styles.payoutScroll} ref={track}>
      {(scrolling ? [false, true] : [false]).map(duplicate => <div key={String(duplicate)} className={axis === 'x' ? styles.leaderGroup : styles.payoutList}
        aria-hidden={duplicate || undefined}>
        {Array.from({ length: repeat }, (_, index) => <div key={index} ref={!duplicate && index === 0 ? unit : undefined}
          className={axis === 'x' ? styles.leaderGroup : styles.payoutList} aria-hidden={index > 0 || undefined}>{children}</div>)}
      </div>)}
    </div>
  </div>;
}
