// Both dashboard enhancements render together. Share their deferred entry so
// adding desk artwork does not grow the chunk registry fetched by every page.
import { ChevronRight, Lock, Home, Layers, Users, Monitor, ChartNoAxesColumn, Settings, BadgeHelp } from 'lucide-react';
import PokerToolArtwork from './PokerToolArtwork';
import { canRoleAccessRoute } from '../../../lib/commander/roleAccess';
import styles from './CobaltDashboard.module.css';

export { default as DashboardPulseBar } from './DashboardPulseBar';
export { default as VenueDeskArtwork } from './VenueDeskArtwork';
export { PokerToolArtwork };
export { computeHardStopCountdown } from '../../../lib/commander/hardStopCountdown';

export async function applyDashboardThemeCommand(themeCommand, onDone) {
  const m = await import('@smarter-poker/commander-shared/lib/commander/themeMode');
  m.triggerThemeTransition();
  if (themeCommand === 'reset') {
    m.clearStoredThemeOverride();
  } else if (themeCommand === 'high_contrast') {
    m.writeHighContrast(!m.readHighContrast());
  } else if (themeCommand === 'night_dim') {
    m.writeNightDim(!m.readNightDim());
  } else {
    m.writeStoredThemeMode(themeCommand);
  }
  m.syncCurrentDocumentTheme();
  onDone?.();
}

export function DashboardSidebar({
  activeCard,
  availableCardIds,
  filteredCards,
  staffRole,
  assetPrefix,
  onCloseTools,
  onClearSearch,
  onOpenTools,
  onNavigateSettings,
}) {
  return (
    <aside className={styles.sidebar} aria-label="Room Navigation">
      <button type="button" className={styles.sidebarActive} onClick={() => { if (activeCard) onCloseTools(); onClearSearch(); }}>
        <Home size={20} />Dashboard
      </button>
      {availableCardIds.some((id) => ['waitlist', 'tournaments', 'floor'].includes(id)) && (
        <details className={styles.roomNav}>
          <summary><Layers size={20} />Room Tools<ChevronRight size={16} /></summary>
          {filteredCards
            .filter((card) => ['waitlist', 'tournaments', 'floor'].includes(card.id))
            .map((card) => (
              <button key={card.id} type="button" onClick={() => onOpenTools(card.id)}>{card.title}</button>
            ))}
        </details>
      )}
      {[['staff', Users, 'Staff & Operations'], ['displays', Monitor, 'Promotions & Displays'], ['reports', ChartNoAxesColumn, 'Reports & System']].map(
        ([id, Icon, title]) => availableCardIds.includes(id) && (
          <button key={id} type="button" onClick={() => onOpenTools(id)}><Icon size={20} />{title}<ChevronRight size={16} /></button>
        ),
      )}
      {canRoleAccessRoute(staffRole, '/commander/settings') && (
        <button type="button" onClick={onNavigateSettings}><Settings size={20} />Settings<ChevronRight size={16} /></button>
      )}
      <button type="button" onClick={() => document.querySelector('[data-dashboard-help] button')?.click()}>
        <BadgeHelp size={20} />Help &amp; Support<ChevronRight size={16} />
      </button>
      <div className={styles.sidebarBrand} aria-hidden="true">
        <img src={`${assetPrefix}/images/commander/cobalt-edge/sidebar-brand-approved.webp`} alt="" width="86" height="95" />
        <strong>Club Commander</strong>
        <small>Powered By Smarter.Poker</small>
      </div>
    </aside>
  );
}

export function DashboardSearchResults({
  flatMatches,
  tileBadges,
  featureIsLocked,
  onSelectFeature,
}) {
  if (!flatMatches.length) {
    return <div className={styles.searchResults}><p className={styles.empty}>No Tools Match Your Search.</p></div>;
  }
  return (
    <div className={styles.searchResults}>
      {flatMatches.map((feature) => {
        const baseHref = String(feature.href || '').split('?')[0];
        const locked = !feature.themeCommand && featureIsLocked(feature);
        const count = feature.themeCommand ? 0 : (tileBadges[baseHref] || 0);
        return (
          <button
            key={feature.themeCommand ? `theme-${feature.themeCommand}` : feature.href}
            type="button"
            className={`${styles.feature} ${styles.searchFeature}`}
            onClick={() => onSelectFeature(feature)}
            aria-label={locked ? `${feature.label} (Upgrade Required)` : feature.label}
          >
            <PokerToolArtwork feature={feature} className={styles.featureArtwork} />
            <span className={styles.featureLabel}>{feature.label}</span>
            {locked ? (
              <Lock size={14} aria-hidden="true" />
            ) : count > 0 ? (
              <span className={styles.badge} aria-label={`${count} Active`}>{count > 99 ? '99+' : count}</span>
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );
}
