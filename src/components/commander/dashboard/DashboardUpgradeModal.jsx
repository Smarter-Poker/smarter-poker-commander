/**
 * Dashboard Upgrade Tier / Locked Feature Modal
 *
 * Lazily loaded from pages/commander/dashboard.js via next/dynamic({ ssr: false })
 * to keep /commander/dashboard First-Load JS lean while preserving 100% identical
 * upgrade dialog UX and keyboard accessibility.
 */
import { useEffect } from 'react';
import InlineStyle from '../shared/InlineStyle';
import { SatinDialog } from '../shared/Satin';
import {
  COMMANDER_FREE_MODE, COMMANDER_FREE_TAGLINE, NAV_ROUTE_FEATURES,
  displayTierPeriod, displayTierPrice, getMinimumTier, getTierConfig,
} from '../../../lib/commander/tierConfig';

export default function DashboardUpgradeModal({
  feature,
  onClose,
  onViewPlans,
}) {
  useEffect(() => {
    if (!feature) return undefined;
    const onKey = (e) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [feature, onClose]);

  if (!feature) return null;

  const tier = getMinimumTier(NAV_ROUTE_FEATURES[feature.href]) || 'club';
  const tierName = getTierConfig(tier)?.name || 'Higher Tier';
  const price = displayTierPrice(tier);
  const freeMode = COMMANDER_FREE_MODE || price === 'Free';

  return (
    <>
      <SatinDialog
        id="dashboard-upgrade-modal"
        open={Boolean(feature)}
        onDismiss={onClose}
        labelledBy="cmd-upgrade-title"
        className="!items-center !p-4"
        sheetClassName="sd-panel cmd-upgrade__card"
      >
        <h2 id="cmd-upgrade-title" className="sd-section-title">Upgrade Required</h2>
        <p className="cmd-upgrade__body">
          {feature.label} Requires The <strong>{tierName}</strong> Plan
          {freeMode ? (
            <> ({COMMANDER_FREE_TAGLINE})</>
          ) : price ? (
            <> At {price}{displayTierPeriod(tier)}</>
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
      </SatinDialog>
      <InlineStyle css={`
        .cmd-upgrade__card { position: relative; width: min(100%, 460px); max-width: 460px; display: grid; gap: 12px; }
        .cmd-upgrade__body { margin: 0; color: #BDD0E2; line-height: 1.55; }
        .cmd-upgrade__body strong { color: #F2F7FF; }
        .cmd-upgrade__actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      `} />
    </>
  );
}
