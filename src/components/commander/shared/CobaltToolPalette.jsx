import { useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { SatinButton } from './Satin';
import CobaltToolLink from './CobaltToolLink';
import { COBALT_WORKSPACES, getWorkspaceTools, matchWorkspaceTool } from '../../../lib/commander/cobaltWorkspaceTools';
import styles from './CobaltWorkspace.module.css';

/** Loaded only after Tools opens. The working page stays mounted beside it. */
export default function CobaltToolPalette({ section, path, hideHrefs, query, onQueryChange, onClose, onNavigate }) {
  const searchRef = useRef(null);
  const workspace = COBALT_WORKSPACES[section];
  const tools = getWorkspaceTools(section).filter((tool) => !hideHrefs.includes(tool.href));
  const visible = tools.filter((tool) => tool.label.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => { searchRef.current?.focus(); }, []);

  return <>
    <div className={styles.paletteHeading}>
      <span className={styles.toolCount}>{tools.length} Tools</span>
      <label className={styles.toolSearch}>
        <Search size={16} aria-hidden="true" />
        <span className="sr-only">Find A Tool In {workspace.title}</span>
        <input ref={searchRef} value={query} onChange={(event) => onQueryChange(event.target.value)} type="search" placeholder="Find A Tool" />
      </label>
      <SatinButton size="sm" onClick={onClose} aria-label="Close Workspace Tools"><X size={16} aria-hidden="true" /></SatinButton>
    </div>
    <div className={styles.toolGrid}>
      {visible.map((tool) => <CobaltToolLink key={tool.href} {...tool} current={matchWorkspaceTool(tool, path)} onClick={onNavigate} />)}
    </div>
    {visible.length === 0 && <p className={styles.empty} role="status">No Tools Match Your Search.</p>}
  </>;
}
