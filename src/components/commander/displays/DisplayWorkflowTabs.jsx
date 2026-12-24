import { SatinButton } from '../shared/Satin';
import styles from './CobaltDisplayControls.module.css';

/** The existing tool tabs as touch-friendly Cobalt choices. Selection stays with the page. */
export default function DisplayWorkflowTabs({ label, items, activeKey, onSelect, tour }) {
  return (
    <nav aria-label={label} data-tour={tour} data-cobalt-display-deck data-columns={items.length > 5 ? 4 : undefined} className={styles.workflowDeck}>
      {items.map(({ key, label: itemLabel, icon: Icon, description, count }) => (
        <SatinButton
          key={key}
          variant="card"
          pressed={activeKey === key}
          aria-label={itemLabel}
          onClick={() => onSelect(key)}
          className={styles.workflowCard}
        >
          {Icon && <span className={styles.workflowIcon}><Icon aria-hidden="true" /></span>}
          <span className={styles.workflowCopy}>
            <span className={styles.workflowLabel}>{itemLabel}</span>
            {description && <span className={styles.workflowDescription}>{description}</span>}
          </span>
          {Number.isFinite(count) && count > 0 && <span className={styles.count}>{count}</span>}
        </SatinButton>
      ))}
    </nav>
  );
}
