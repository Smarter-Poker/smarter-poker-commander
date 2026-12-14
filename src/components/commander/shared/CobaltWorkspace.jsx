import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowLeft, ChevronDown, ChevronRight, LayoutGrid, Search, X } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import PokerToolArtwork from '../dashboard/PokerToolArtwork';
import { COBALT_WORKSPACES, getWorkspaceTools, matchWorkspaceTool } from '../../../lib/commander/cobaltWorkspaceTools';
import styles from './CobaltWorkspace.module.css';

/** Shared page structure, never a replacement for a page's data or authorization. */
export default function CobaltWorkspace({ section = 'staff', children, className = '', navigation = true, hideHrefs = [], ...props }) {
  const router = useRouter();
  const path = router.asPath || router.pathname || '';
  const workspace = COBALT_WORKSPACES[section];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const paletteId = useId();
  const searchRef = useRef(null);
  const toggleRef = useRef(null);
  const tools = getWorkspaceTools(section).filter((tool) => !hideHrefs.includes(tool.href));
  const current = tools.find((tool) => matchWorkspaceTool(tool, path));
  const visible = tools.filter((tool) => tool.label.toLowerCase().includes(query.trim().toLowerCase()));

  useEffect(() => { setOpen(false); setQuery(''); }, [path, section]);
  useEffect(() => { if (open) searchRef.current?.focus(); }, [open]);

  const closeTools = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <div className={`${styles.workspace} ${className}`} data-cobalt-workspace={section} {...props}>
      {navigation && workspace && (
        <div className={styles.navigation} data-cobalt-navigation="">
          <nav className={styles.trail} aria-label="Workspace Navigation">
            <Link href={`/commander/dashboard?card=${section}`} prefetch={false} className={styles.back}>
              <ArrowLeft size={15} aria-hidden="true" /><span>{workspace.title}</span>
            </Link>
            {current && <><ChevronRight size={13} aria-hidden="true" /><span className={styles.current} aria-current="page">{current.label}</span></>}
          </nav>
          <SatinButton ref={toggleRef} size="sm" className={styles.toolToggle} aria-expanded={open} aria-controls={paletteId} onClick={() => setOpen((value) => !value)}>
            <LayoutGrid size={16} aria-hidden="true" /><span>{open ? 'Hide Tools' : 'Tools'}</span><ChevronDown size={14} aria-hidden="true" className={open ? styles.chevronOpen : ''} />
          </SatinButton>
          {open && <SatinPanel id={paletteId} className={styles.palette} data-cobalt-tool-palette="" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); closeTools(); } }}>
            <div className={styles.paletteHeading}>
              <span className={styles.toolCount}>{tools.length} Tools</span>
              <label className={styles.toolSearch}>
                <Search size={16} aria-hidden="true" />
                <span className="sr-only">Find A Tool In {workspace.title}</span>
                <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} type="search" placeholder="Find A Tool" />
              </label>
              <SatinButton size="sm" onClick={closeTools} aria-label="Close Workspace Tools"><X size={16} aria-hidden="true" /></SatinButton>
            </div>
            <div className={styles.toolGrid}>
              {visible.map((tool) => <CobaltToolLink key={tool.href} {...tool} current={matchWorkspaceTool(tool, path)} onClick={() => setOpen(false)} />)}
            </div>
            {visible.length === 0 && <p className={styles.empty} role="status">No Tools Match Your Search.</p>}
          </SatinPanel>}
        </div>
      )}
      <div className={styles.body} data-cobalt-content="">{children}</div>
    </div>
  );
}

export function CobaltSection({ title, icon: Icon, actions, children, className = '', ...props }) {
  return (
    <SatinPanel as="section" className={`${styles.section} ${className}`} {...props}>
      {(title || actions) && <div className={styles.sectionHeading}>
        {title && <h2>{Icon && <Icon size={20} aria-hidden="true" />}{title}</h2>}
        {actions && <div className={styles.sectionActions}>{actions}</div>}
      </div>}
      <div className={styles.sectionBody}>{children}</div>
    </SatinPanel>
  );
}

export function CobaltMetrics({ items = [], className = '', ...props }) {
  return <dl className={`${styles.metrics} ${className}`} data-cobalt-metrics="" {...props}>
    {items.map(({ label, value, icon: Icon, tone, detail }) => <SatinPanel key={label} className={styles.metric} data-tone={tone || undefined}>
      <dt>{Icon && <Icon size={18} aria-hidden="true" />}<span>{label}</span></dt>
      <dd>{value ?? 'Unavailable'}</dd>
      {detail && <div className={styles.metricDetail}>{detail}</div>}
    </SatinPanel>)}
  </dl>;
}

export function CobaltToolLink({ href, label, description, icon: Icon, art, current = false, className = '', ...props }) {
  return <SatinPanel as={Link} href={href} prefetch={false} className={`${styles.toolLink} ${className}`} aria-current={current ? 'page' : undefined} data-cobalt-tool-link="" {...props}>
    {art ? <PokerToolArtwork feature={{ href, art }} className={styles.toolArtwork} /> : Icon ? <Icon size={26} aria-hidden="true" /> : <LayoutGrid size={26} aria-hidden="true" />}
    <span className={styles.toolCopy}><strong>{label}</strong>{description && <span>{description}</span>}</span>
    <ChevronRight size={17} aria-hidden="true" />
  </SatinPanel>;
}

/** Keep the subtree mounted so opening tools never resets an unfinished form. */
export function CobaltDisclosure({ title, children, defaultOpen = false, className = '' }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return <div className={`${styles.disclosure} ${className}`}>
    <SatinButton className={styles.disclosureButton} aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
      <span>{title}</span><ChevronDown size={18} aria-hidden="true" className={open ? styles.chevronOpen : ''} />
    </SatinButton>
    <div id={id} hidden={!open} className={styles.disclosureBody}>{children}</div>
  </div>;
}
