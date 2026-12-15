import Link from 'next/link';
import { ChevronRight, LayoutGrid } from 'lucide-react';
import { SatinPanel } from './Satin';
import PokerToolArtwork from '../dashboard/PokerToolArtwork';
import styles from './CobaltWorkspace.module.css';

export default function CobaltToolLink({ href, label, description, icon: Icon, art, current = false, className = '', ...props }) {
  return <SatinPanel as={Link} href={href} prefetch={false} className={`${styles.toolLink} ${className}`} aria-current={current ? 'page' : undefined} data-cobalt-tool-link="" {...props}>
    {art ? <PokerToolArtwork feature={{ href, art }} className={styles.toolArtwork} /> : Icon ? <Icon size={26} aria-hidden="true" /> : <LayoutGrid size={26} aria-hidden="true" />}
    <span className={styles.toolCopy}><strong>{label}</strong>{description && <span>{description}</span>}</span>
    <ChevronRight size={17} aria-hidden="true" />
  </SatinPanel>;
}
