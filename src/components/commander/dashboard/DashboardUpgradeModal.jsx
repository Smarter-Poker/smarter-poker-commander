/**
 * Dashboard Upgrade Tier / Locked Feature Modal
 *
 * Lazily loaded from pages/commander/dashboard.js via next/dynamic({ ssr: false })
 * to keep /commander/dashboard First-Load JS lean while preserving 100% identical
 * upgrade dialog UX and keyboard accessibility.
 */
import { useEffect } from 'react';
import InlineStyle from '../shared/InlineStyle';
import { COMMANDER_FREE_TAGLINE } from '../../../lib/commander/tierConfig';

export default function DashboardUpgradeModal({
  modalInfo,
  onClose,
  onViewPlans,
}) {
  useEffect(() => {
    if (!modalInfo) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalInfo, onClose]);

  if (!modalInfo) return null;

  const freeTagline = modalInfo.freeTagline || COMMANDER_FREE_TAGLINE;

  return (
    <>
      <div className="cmd-upgrade" role="presentation">
        <div className="cmd-upgrade__scrim" onClick={onClose} />
        <div
          className="sd-panel cmd-upgrade__card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cmd-upgrade-title"
        >
          <h2 id="cmd-upgrade-title" className="sd-section-title">Upgrade Required</h2>
          <p className="cmd-upgrade__body">
            {modalInfo.label} Requires The <strong>{modalInfo.upgradeTierName}</strong> Plan
            {modalInfo.freeMode ? (
              <> ({freeTagline})</>
            ) : modalInfo.priceLabel ? (
              <> At {modalInfo.priceLabel}{modalInfo.periodLabel}</>
            ) : null}.
          </p>
          <div className="cmd-upgrade__actions">
            <button type="button" className="sd-button" onClick={onClose}>
              Maybe Later
            </button>
            <button
              type="button"
              className="sd-button sd-primary"
              autoFocus
              onClick={onViewPlans}
            >
              View Plans
            </button>
          </div>
        </div>
      </div>
      <InlineStyle css={`
        .cmd-upgrade { position: fixed; inset: 0; z-index: 9999; display: grid; place-items: center; padding: 16px; }
        .cmd-upgrade__scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, .7); }
        .cmd-upgrade__card { position: relative; width: min(100%, 460px); display: grid; gap: 12px; }
        .cmd-upgrade__body { margin: 0; color: #BDD0E2; line-height: 1.55; }
        .cmd-upgrade__body strong { color: #86DAFF; }
        .cmd-upgrade__actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      `} />
    </>
  );
}
