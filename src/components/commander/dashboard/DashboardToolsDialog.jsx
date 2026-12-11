import { useEffect, useRef } from 'react';
import { ChevronRight, Lock, X } from 'lucide-react';
import FloorAttention from '../floor/FloorAttention';
import CobaltToolIllustration from './CobaltToolIllustration';
import { pageHeaderFor } from '../shared/pageHeaders';
import styles from './DashboardToolsDialog.module.css';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export default function DashboardToolsDialog({ card, staff, tier, onClose, onSelect, isLocked, badges }) {
  const dialogRef = useRef(null);
  const containTab = (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled]), a[href], summary')].filter(control => control.getClientRects().length);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    if (!dialog.open) dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="dashboard-tools-title" aria-describedby="dashboard-tools-description" data-tools-category={card.id} onKeyDown={containTab} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialogRef.current) onClose(); }}>
      <div className={styles.content}>
        <header className={styles.heading} data-cobalt-tools-hero="">
          <picture className={styles.artwork}>
            <source srcSet={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-480.webp 480w, ${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-960.webp 960w`} sizes="(min-width: 1008px) 980px, calc(100vw - 28px)" />
            <img src={`${ASSET_PREFIX}/images/commander/cobalt-edge/${card.image}-960.webp`} alt="" width="960" height="400" decoding="async" draggable={false} />
          </picture>
          <span className={styles.categoryPill}>Room Tools</span>
          <button type="button" onClick={onClose} className={styles.close} aria-label="Close Tools" autoFocus><X size={22} aria-hidden="true" /></button>
          <div className={styles.heroCopy}>
            <h2 id="dashboard-tools-title">{card.title}</h2>
            <p id="dashboard-tools-description">{card.subtitle}</p>
          </div>
        </header>
        <div className={styles.body} data-cobalt-tools-scroll="">
          {card.id === 'floor' && <FloorAttention staff={staff} tier={tier} />}
          <div className={styles.sectionHeading}>
            <h3>Choose A Tool</h3>
            <span>{card.features.length} {card.features.length === 1 ? 'Tool' : 'Tools'}</span>
          </div>
          <div className={styles.tools}>
            {card.features.map(feature => {
              const floorArt = card.id === 'floor' && pageHeaderFor(feature.href)?.art;
              const locked = isLocked(feature);
              const count = badges[feature.href.split('?')[0]] || 0;
              return (
                <button key={feature.href} type="button" className={styles.tool} data-cobalt-tool-card="" data-feature-href={feature.href} onClick={() => onSelect(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
                  <span className={styles.illustration}>{floorArt ? <img className={styles.toolArtwork} src={`${ASSET_PREFIX}/images/smarterdesign/headers/${floorArt}-seal.webp`} alt="" width="80" height="80" /> : <CobaltToolIllustration href={feature.href} category={card.id} size={64} className={styles.toolArtwork} />}</span>
                  <span className={styles.toolLabel} data-cobalt-tool-title="">{feature.label}</span>
                  <span className={styles.toolMeta}>
                    {locked ? <span className={styles.lock}><Lock size={12} aria-hidden="true" />Upgrade Required</span> : count > 0 ? <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}<span aria-hidden="true"> Active</span></span> : <span className={styles.openLabel}>Open Tool</span>}
                    <span className={styles.arrow} aria-hidden="true"><ChevronRight size={15} /></span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </dialog>
  );
}
