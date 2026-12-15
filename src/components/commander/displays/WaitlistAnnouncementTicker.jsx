import { useEffect, useRef } from 'react';
import { createClockTickerMotion } from '../../../lib/commander/clockTickerMotion';
import styles from '../../../../styles/WaitlistDisplay.module.css';

export default function WaitlistAnnouncementTicker({ messages, children, fallback }) {
  const viewport = useRef(null);
  const track = useRef(null);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion = createClockTickerMotion(track.current, 'x', 48);
    const measure = () => {
      const lane = track.current;
      // The track includes an empty viewport's width before its first item.
      // It loops after the last item exits left, with both ends off screen.
      const width = parseFloat(getComputedStyle(lane).width);
      motion.update(width, !reducedMotion.matches && lane.childElementCount > 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current);
    observer.observe(track.current);
    reducedMotion.addEventListener('change', measure);
    measure();
    return () => {
      observer.disconnect();
      reducedMotion.removeEventListener('change', measure);
      motion.destroy();
    };
  }, []);

  return <div ref={viewport} className={styles.tickerViewport} aria-label="Room Announcements" tabIndex={0}>
    <div ref={track} className={styles.tickerTrack}>
      {messages.map(message => <span key={message} aria-label="Room Announcement">{message}</span>)}
      {children}
    </div>
    <span className={styles.instruction}>{fallback}</span>
  </div>;
}
