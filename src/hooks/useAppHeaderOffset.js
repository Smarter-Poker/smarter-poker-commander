import { useEffect, useState } from 'react';

/**
 * Height of the app-level global header that pages/_app.js mounts above
 * layout-less screens, so a full-screen (position: fixed) page can start
 * below it instead of under it (QA wave 2, 2026-12-07: the table tablet's
 * Straddle / Bomb Pots / QR Concierge / Service bar sat under the header
 * artwork, and a real tap hit the header instead of the button).
 */
export default function useAppHeaderOffset() {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const measure = () => {
      let bottom = 0;
      document.querySelectorAll('.standalone-approved-header, [data-page-image-header]').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && getComputedStyle(el).display !== 'none') bottom = Math.max(bottom, r.bottom);
      });
      setOffset(Math.max(0, Math.round(bottom)));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    document.querySelectorAll('.standalone-approved-header, [data-page-image-header]').forEach((el) => ro?.observe(el));
    window.addEventListener('resize', measure);
    // The header is loaded dynamically; measure again once it has mounted.
    const t1 = setTimeout(measure, 500);
    const t2 = setTimeout(() => {
      measure();
      document.querySelectorAll('.standalone-approved-header, [data-page-image-header]').forEach((el) => ro?.observe(el));
    }, 2000);
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);
  return offset;
}
