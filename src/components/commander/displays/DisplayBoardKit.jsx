/**
 * Shared pieces of the Promotions & Displays boards (2026-12-23):
 * - BoardTicker: the dealer ticker as ONE line moving sideways. The shared
 *   ticker wraps its text and scrolls it vertically in a fixed-height band,
 *   so on a narrow screen its lines were cut through the middle.
 * - BoardDots: slide position as dots, the live one a bar that fills over
 *   the slide's time. A click selects that slide.
 * - PlayerPhoto: the player's picture, or the illustrated avatar when there
 *   is none or it fails to load. Never a letter.
 */
import { useEffect, useRef, useState } from 'react';
import DealerTicker from '../shared/DealerTicker';
import { fallbackPlayerAvatar, resolvePlayerAvatar } from '../../../lib/commander/playerAvatar';
import styles from './DisplayBoardKit.module.css';

const HUB = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');
const TICKER_PX_PER_SECOND = 90;

export function BoardTicker({ className = '', ...tickerProps }) {
  const ref = useRef(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || typeof ResizeObserver === 'undefined') return undefined;
    // One lap is half the doubled strip; its time follows its length so a
    // long strip does not race and a short one does not crawl.
    const measure = () => {
      const strip = host.querySelector(':scope > div > div');
      if (!strip) return;
      const lap = strip.scrollWidth / 2;
      if (lap > 0) host.style.setProperty('--board-ticker-secs', `${Math.max(18, Math.round(lap / TICKER_PX_PER_SECOND))}s`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    const mutations = new MutationObserver(() => {
      const strip = host.querySelector(':scope > div > div');
      if (strip) observer.observe(strip);
      measure();
    });
    mutations.observe(host, { childList: true, subtree: true, characterData: true });
    measure();
    return () => { observer.disconnect(); mutations.disconnect(); };
  }, []);
  return (
    <div ref={ref} className={`${styles.ticker} ${className}`} data-board-ticker>
      <DealerTicker {...tickerProps} />
    </div>
  );
}

export function BoardDots({ items, activeIndex, onSelect, durationMs = 0, showPosition = false, className = '', label = 'Slides' }) {
  if (!Array.isArray(items) || items.length <= 1) return null;
  return (
    <div className={`${styles.dots} ${className}`} role="group" aria-label={label} onClick={(e) => e.stopPropagation()}>
      {showPosition && <span className={styles.position}>{activeIndex + 1} / {items.length}</span>}
      {items.map((item, i) => {
        const live = i === activeIndex;
        const name = item?.title || `Slide ${i + 1}`;
        return (
          <button
            key={item?.id || i}
            type="button"
            className={styles.dot}
            aria-label={name}
            aria-current={live ? 'true' : undefined}
            title={name}
            onClick={() => onSelect?.(i)}
          >
            <span className={styles.dotMark}>
              {live && (
                <span
                  key={`${item?.id || i}-${durationMs}`}
                  className={styles.dotFill}
                  data-timed={durationMs > 0 ? 'true' : 'false'}
                  style={durationMs > 0 ? { '--board-dot-ms': `${durationMs}ms` } : undefined}
                />
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function photoSource(src, name) {
  const raw = typeof src === 'string' ? src.trim() : '';
  // A Smarter.Poker avatar stored as a path belongs to the hub origin.
  if (/^\/avatars\//.test(raw)) return HUB + raw;
  return resolvePlayerAvatar(raw, name);
}

export function PlayerPhoto({ src, name, fallback, size, ring, className = '' }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  const drawn = fallback || fallbackPlayerAvatar(name);
  const url = failed || !src ? drawn : photoSource(src, name);
  const illustrated = failed || !src;
  const style = {};
  if (size) style['--photo-size'] = typeof size === 'number' ? `${size}px` : size;
  if (ring) style['--photo-ring'] = ring;
  return (
    <span className={`${styles.photo} ${className}`} style={style} data-player-photo={illustrated ? 'illustrated' : 'photo'}>
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        onError={() => { if (!failed) setFailed(true); }}
      />
    </span>
  );
}

export { styles as boardKitStyles };
