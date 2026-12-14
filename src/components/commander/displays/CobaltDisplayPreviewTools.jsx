import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, Monitor, Settings2, SlidersHorizontal } from 'lucide-react';
import styles from './CobaltDisplayControls.module.css';

/** Only mounted by explicit staff preview/manage routes; never chrome for a paired TV. */
export default function CobaltDisplayPreviewTools({ title, manageHref, manageLabel = 'Manage Content', children }) {
  const [embedded, setEmbedded] = useState(true);

  useEffect(() => {
    try { setEmbedded(window.self !== window.top); } catch { setEmbedded(true); }
  }, []);

  if (embedded) return null;

  return (
    <div data-cobalt-display-preview={title} className={styles.previewControls} onClick={(event) => event.stopPropagation()}>
      {children}
      <details className={styles.previewMenu}>
        <summary data-variant="secondary" className={`cmd-satin-btn ${styles.previewSummary}`} aria-label={`${title} Tools`}>
          <SlidersHorizontal aria-hidden="true" />
          <span>Display Tools</span>
          <ChevronDown className={styles.previewChevron} aria-hidden="true" />
        </summary>
        <nav className={styles.previewLinks} aria-label={`${title} Tools`}>
          <span className={styles.previewTitle}>{title}</span>
          {manageHref && <Link href={manageHref} data-variant="secondary" className={`cmd-satin-btn ${styles.previewLink}`}><Settings2 aria-hidden="true" />{manageLabel}</Link>}
          <Link href="/commander/displays" data-variant="secondary" className={`cmd-satin-btn ${styles.previewLink}`}><Monitor aria-hidden="true" />TV Devices &amp; Layouts</Link>
        </nav>
      </details>
    </div>
  );
}
