import { useMemo, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import PokerToolArtwork from '../dashboard/PokerToolArtwork';
import {
  REPORT_DISCOVERY_TOOLS, REPORT_SHORTCUTS, REPORT_TOOL_GROUPS, filterReportTools,
} from './reportTools';
import styles from './CobaltReports.module.css';

/** Searchable Cobalt tiles for every Reports & System destination. */
export default function ReportToolCatalog({ onNavigate }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('all');
  const visible = useMemo(() => filterReportTools(query, group), [query, group]);

  function clearFilters() {
    setQuery('');
    setGroup('all');
  }

  return (
    <section className={styles.catalog} aria-labelledby="report-tools-heading" data-report-tool-catalog="">
      <div className={styles.catalogHeading}>
        <h2 id="report-tools-heading">Reports &amp; System Tools</h2>
        <span className={styles.resultCount} role="status" aria-live="polite">
          {visible.length} Of {REPORT_DISCOVERY_TOOLS.length} Tools
        </span>
      </div>
      <div className={styles.discoveryControls}>
        <div className={styles.searchField}>
          <Search size={18} aria-hidden="true" />
          <label className="sr-only" htmlFor="report-tool-search">Find A Report Or System Tool</label>
          <input
            id="report-tool-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find A Report Or Tool"
            autoComplete="off"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                clearFilters();
              }
              if (event.key === 'Enter' && visible.length === 1) {
                event.preventDefault();
                onNavigate(visible[0]);
              }
            }}
          />
          {query && (
            <SatinButton variant="ghost" size="sm" onClick={() => setQuery('')} aria-label="Clear Report Search">
              <X size={16} aria-hidden="true" />
            </SatinButton>
          )}
        </div>
        <div className={styles.groupFilters} role="group" aria-label="Report Tool Categories">
          {REPORT_TOOL_GROUPS.map((category) => (
            <SatinChip key={category.id} selected={group === category.id} onClick={() => setGroup(category.id)}>
              {category.label}
            </SatinChip>
          ))}
        </div>
      </div>
      {visible.length ? (
        <div className={styles.toolGrid}>
          {visible.map((tool) => (
            <SatinButton
              key={tool.href}
              variant="card"
              onClick={() => onNavigate(tool)}
              className={styles.toolCard}
              aria-label={tool.label}
              data-report-tool={tool.href}
            >
              <PokerToolArtwork feature={tool} className={styles.toolArtwork} />
              <span className={styles.toolCopy}>
                <span className={styles.toolName}>{tool.label}</span>
                <span className={styles.toolDescription}>{tool.description}</span>
              </span>
              <ArrowRight className={styles.toolArrow} size={19} aria-hidden="true" />
            </SatinButton>
          ))}
        </div>
      ) : (
        <SatinPanel depth="inset" className={styles.noMatches}>
          <p>No Tools Match These Filters</p>
          <SatinButton onClick={clearFilters}>Clear Tool Filters</SatinButton>
        </SatinPanel>
      )}
      <div className={styles.shortcuts} aria-label="Report Shortcuts">
        {REPORT_SHORTCUTS.map((tool) => (
          <SatinButton key={tool.href} variant="secondary" onClick={() => onNavigate(tool)}>
            {tool.label}<ArrowRight size={16} aria-hidden="true" />
          </SatinButton>
        ))}
      </div>
    </section>
  );
}
