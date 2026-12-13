import { useEffect, useLayoutEffect, useState } from 'react';
import { estimateApprovedHeaderHeight } from '../components/commander/shared/approvedHeaderSkin';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Height of the app-level global header that pages/_app.js mounts above
 * layout-less screens, so a full-screen (position: fixed) page can start
 * below it instead of under it (QA wave 2, 2026-12-07: the table tablet's
 * Straddle / Bomb Pots / QR Concierge / Service bar sat under the header
 * artwork, and a real tap hit the header instead of the button).
 *
 * Uses useLayoutEffect on the client to measure synchronously before first
 * paint (zero layout shift / CLS), falling back to the deterministic CSS
 * clamp(58px, 10.2vw, 168px) estimate while a dynamic header mounts.
 */
export default function useAppHeaderOffset() {
  const [offset, setOffset] = useState(0);
  useIsoLayoutEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const selector = '[data-artwork="approved-global-header"], [data-cobalt-global-header], [data-page-image-header]';
    const measure = () => {
      let bottom = 0;
      document.querySelectorAll(selector).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && getComputedStyle(el).display !== 'none') bottom = Math.max(bottom, r.bottom);
      });
      if (bottom === 0 && document.querySelector('.commander-public-screen--with-header')) {
        bottom = estimateApprovedHeaderHeight(window.innerWidth);
      }
      setOffset(Math.max(0, Math.round(bottom)));
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    const observeHeaders = () => {
      const nodes = document.querySelectorAll(selector);
      nodes.forEach((el) => ro?.observe(el));
      measure();
      return nodes.length > 0;
    };
    // A dynamically loaded header may mount after a direct tablet page opens.
    const mo = new MutationObserver(() => { if (observeHeaders()) mo.disconnect(); });
    const app = document.querySelector('[data-commander-sd]');
    if (!observeHeaders() && app) mo.observe(app, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
      mo.disconnect();
    };
  }, []);
  return offset;
}
