import { Children, isValidElement, useEffect, useId, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ArrowLeft, ChevronDown, ChevronRight, LayoutGrid } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import { COBALT_WORKSPACE_NAVIGATION, workspaceCurrentLabel } from '../../../lib/commander/cobaltWorkspaceNavigation';
import styles from './CobaltWorkspace.module.css';

function containsMainLandmark(nodes) {
  let found = false;
  Children.forEach(nodes, (child) => {
    if (found || !isValidElement(child)) return;
    if (child.type === 'main' || child.props?.as === 'main') {
      found = true;
      return;
    }
    if (child.props?.children && containsMainLandmark(child.props.children)) {
      found = true;
    }
  });
  return found;
}

const CobaltToolPalette = dynamic(() => import('./CobaltToolPalette'), {
  ssr: false,
  loading: ({ error, retry }) => <div className={styles.empty} role={error ? 'alert' : 'status'}>
    {error ? <p>Unable To Load Tools.</p> : <p>Loading...</p>}
    {error && <SatinButton size="sm" onClick={retry}>Try Again</SatinButton>}
  </div>,
});

/** Shared page structure, never a replacement for a page's data or authorization. */
export default function CobaltWorkspace({ section = 'staff', children, className = '', navigation = true, hideHrefs = [], ...props }) {
  const router = useRouter();
  const path = router.asPath || router.pathname || '';
  const workspace = COBALT_WORKSPACE_NAVIGATION[section];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const paletteId = useId();
  const toggleRef = useRef(null);
  const currentLabel = workspaceCurrentLabel(section, path, hideHrefs);
  const hasChildMain = containsMainLandmark(children);

  useEffect(() => { setOpen(false); setQuery(''); }, [path, section]);

  const closeTools = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <div className={`${styles.workspace} ${styles.operations} ${className}`} data-cobalt-workspace={section} {...props}>
      {navigation && workspace && (
        <div className={styles.navigation} data-cobalt-navigation="" onKeyDown={(event) => { if (open && event.key === 'Escape') { event.preventDefault(); closeTools(); } }}>
          <nav className={styles.trail} aria-label="Workspace Navigation">
            <Link href={`/commander/dashboard?card=${section}`} prefetch={false} className={styles.back}>
              <ArrowLeft size={15} aria-hidden="true" /><span>{workspace.title}</span>
            </Link>
            {currentLabel && <><ChevronRight size={13} aria-hidden="true" /><span className={styles.current} aria-current="page">{currentLabel}</span></>}
          </nav>
          <SatinButton ref={toggleRef} size="sm" className={styles.toolToggle} aria-expanded={open} aria-controls={paletteId} onClick={() => setOpen((value) => !value)}>
            <LayoutGrid size={16} aria-hidden="true" /><span>{open ? 'Hide Tools' : 'Tools'}</span><ChevronDown size={14} aria-hidden="true" className={open ? styles.chevronOpen : ''} />
          </SatinButton>
          {open && <SatinPanel id={paletteId} className={styles.palette} data-cobalt-tool-palette="">
            <CobaltToolPalette section={section} path={path} hideHrefs={hideHrefs} query={query} onQueryChange={setQuery} onClose={closeTools} onNavigate={() => setOpen(false)} />
          </SatinPanel>}
        </div>
      )}
      {hasChildMain ? (
        <div className={styles.body} data-cobalt-content="">{children}</div>
      ) : (
        <main className={styles.body} data-cobalt-content="">{children}</main>
      )}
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

export const CobaltToolLink = dynamic(() => import('./CobaltToolLink'), { ssr: false });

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
