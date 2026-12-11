import { useEffect, useRef } from 'react';
import { Crown } from 'lucide-react';
import styles from './UpgradePlanDialog.module.css';

/** The menu's plan gate uses the same satin surfaces as the staff workspace. */
export default function UpgradePlanDialog({ upgrade, onClose, onUpgrade }) {
  const dialogRef = useRef(null);
  const dismissButtonRef = useRef(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = upgrade.opener?.isConnected ? upgrade.opener : document.activeElement;
    const previousOverflow = document.body.style.overflow;
    if (!dialog.open) dialog.showModal();
    dismissButtonRef.current?.focus({ preventScroll: true });
    document.body.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const containTab = (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled])')];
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

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="commander-upgrade-title"
      aria-describedby="commander-upgrade-description"
      className={`sd-panel cmd-upgrade-modal ${styles.dialog}`}
      onKeyDown={containTab}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose(); }}
    >
      <div className={styles.content}>
        <div className={styles.icon} aria-hidden="true"><Crown size={28} /></div>
        <h2 id="commander-upgrade-title" className={styles.title}>Upgrade Required</h2>
        <p id="commander-upgrade-description" className={styles.description}>
          <strong>{upgrade.label}</strong> Requires The{' '}
          <strong>{upgrade.upgradeTierName}</strong> Plan
          {upgrade.upgradePrice && <> (${upgrade.upgradePrice}/Mo)</>}.
        </p>
        <div className={styles.actions}>
          <button type="button" className={`sd-button sd-primary ${styles.action}`} onClick={onUpgrade}>
            Upgrade Plan
          </button>
          <button ref={dismissButtonRef} type="button" className={`sd-button ${styles.action}`} onClick={onClose}>
            Maybe Later
          </button>
        </div>
      </div>
    </dialog>
  );
}
