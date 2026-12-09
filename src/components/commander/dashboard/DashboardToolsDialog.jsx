import { useEffect, useRef } from 'react';
import { ChevronRight, Lock, X } from 'lucide-react';
import styles from './DashboardToolsDialog.module.css';

export default function DashboardToolsDialog({ card, onClose, onSelect, isLocked, badges }) {
  const dialogRef = useRef(null);
  const containTab = (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled])')].filter(control => control.getClientRects().length);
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
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="dashboard-tools-title" onKeyDown={containTab} onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === dialogRef.current) onClose(); }}>
      <div className={styles.content}>
        <div className={styles.heading}>
          <div><p>Room Tools</p><h2 id="dashboard-tools-title">{card.title}</h2></div>
          <button type="button" onClick={onClose} className={styles.close} aria-label="Close Tools" autoFocus><X size={22} aria-hidden="true" /></button>
        </div>
        <div className={styles.tools}>
          {card.features.map(feature => {
            const { Icon } = feature;
            const locked = isLocked(feature);
            const count = badges[feature.href.split('?')[0]] || 0;
            return (
              <button key={feature.href} type="button" className={styles.tool} onClick={() => onSelect(feature)} aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}>
                <Icon size={20} aria-hidden="true" /><span>{feature.label}</span>
                {locked ? <span className={styles.lock}><Lock size={13} aria-hidden="true" />Upgrade</span> : count > 0 ? <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}</span> : <ChevronRight size={16} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>
    </dialog>
  );
}
