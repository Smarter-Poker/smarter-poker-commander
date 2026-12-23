import { useLayoutEffect, useRef, useState } from 'react';
import { createClockTickerMotion } from '../../../lib/commander/clockTickerMotion';
import { tickerPageStarts, tvMotionIsPaged, watchTvMotion } from '../../../lib/commander/tvFrameRate';
import styles from '../../../../styles/TournamentClockBoard.module.css';

const PAGE_MS = 6000;

export default function ContinuousClockTicker({ axis, count, manual = false, viewportClass, label, children }) {
  const viewport = useRef(null), track = useRef(null), unit = useRef(null), measureRef = useRef(null);
  const current = useRef({ count, manual });
  current.current = { count, manual };
  const [repeat, setRepeat] = useState(1), [scrolling, setScrolling] = useState(false);
  // On a TV too slow to glide, the payout list changes page instead (tvFrameRate.js). A strip along the
  // bottom always scrolls: names standing still read as fixed positions (owner ruling 2026-12-22).
  const [paged, setPaged] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion = createClockTickerMotion(track.current, axis, axis === 'x' ? 80 : 12);
    const measure = () => {
      // Computed layout pixels retain subpixels without the TV stage's scale.
      // Rounded offsetWidth can leave a visible seam after repeated short lists.
      const dimension = axis === 'x' ? 'width' : 'height';
      const size = parseFloat(getComputedStyle(unit.current)[dimension]);
      const visible = parseFloat(getComputedStyle(viewport.current)[dimension]);
      const distance = axis === 'x' ? size : size - visible;
      const enabled = Boolean(size && visible && distance > .5 && current.current.count
        && !current.current.manual && !media.matches);
      const byPage = axis === 'y' && tvMotionIsPaged();
      setPaged(enabled && byPage);
      const copies = enabled && !byPage && axis === 'x' ? Math.max(1, Math.ceil(visible / size)) : 1;
      setRepeat(previous => previous === copies ? previous : copies);
      setScrolling(previous => previous === enabled ? previous : enabled);
      motion.update(distance * copies, enabled && !byPage);
    };
    measureRef.current = measure;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current);
    observer.observe(unit.current);
    media.addEventListener('change', measure);
    const unwatch = watchTvMotion(measure);
    measure();
    return () => { measureRef.current = null; observer.disconnect(); unwatch(); media.removeEventListener('change', measure); motion.destroy(); };
  }, [axis]);
  // The observers above see every size change. Measuring on each render (the countdown renders every
  // second) forced a full layout of the board twice a second on the TV.
  useLayoutEffect(() => { measureRef.current?.(); }, [count, manual]);
  useLayoutEffect(() => {
    if (!paged || !track.current || !unit.current) return undefined;
    const lane = track.current;
    let page = 0;
    const show = () => {
      const horizontal = axis === 'x';
      const visible = parseFloat(getComputedStyle(viewport.current)[horizontal ? 'width' : 'height']);
      const base = horizontal ? unit.current.offsetLeft : unit.current.offsetTop;
      const items = [...unit.current.children].map((el) => {
        const start = (horizontal ? el.offsetLeft : el.offsetTop) - base;
        return { start, end: start + (horizontal ? el.offsetWidth : el.offsetHeight) };
      });
      // Offsets share one positioned ancestor or start at the unit itself.
      const first = items[0]?.start || 0;
      const starts = tickerPageStarts(items.map((i) => ({ start: i.start - first, end: i.end - first })), visible);
      if (!starts.length) return;
      page %= starts.length;
      lane.style.transform = horizontal ? `translateX(-${starts[page]}px)` : `translateY(-${starts[page]}px)`;
      page += 1;
    };
    show();
    const timer = setInterval(show, PAGE_MS);
    return () => { clearInterval(timer); lane.style.transform = ''; };
  }, [axis, paged]);
  useLayoutEffect(() => {
    if (axis === 'y' && viewport.current) {
      viewport.current.scrollTop = Number(manual || 0) * 6 * (unit.current?.firstElementChild?.offsetHeight || 0);
    }
  }, [axis, manual]);
  return <div className={viewportClass} ref={viewport} tabIndex={0} aria-label={label}
    data-clock-ticker={axis} data-scrolling={scrolling} data-paged={paged || undefined} data-manual={manual || undefined}>
    <div className={axis === 'x' ? styles.leaderScroll : styles.payoutScroll} ref={track}>
      {(axis === 'x' ? [false, true] : [false]).map(duplicate => <div key={String(duplicate)} className={axis === 'x' ? styles.leaderGroup : styles.payoutList}
        aria-hidden={duplicate || undefined} hidden={duplicate && (!scrolling || paged)}>
        {Array.from({ length: repeat }, (_, index) => <div key={index} ref={!duplicate && index === 0 ? unit : undefined}
          className={axis === 'x' ? styles.leaderGroup : styles.payoutList} aria-hidden={index > 0 || undefined}>{children}</div>)}
      </div>)}
    </div>
  </div>;
}
