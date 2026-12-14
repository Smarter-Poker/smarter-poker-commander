import { useRouter } from 'next/router';
import { SlidersHorizontal, Users, LayoutGrid, Settings, Trophy, FileText, Monitor } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from '../../../../styles/Director.module.css';

export function Scene({ art }) {
  const root = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/smarterdesign/headers/';
  return <img className={styles.scene} alt="" draggable={false} src={root + art + (['tournament-calendar','receipts'].includes(art) ? '-scene.webp' : '-scene-640.webp')} />;
}

export function PhotoKey({ art, title, value, detail, ...props }) {
  return (
    <SatinButton className={styles.photo} {...props}>
      <Scene art={art} />
      <b>{title}</b>
      {value != null && <strong>{value}</strong>}
      {detail && <small>{detail}</small>}
    </SatinButton>
  );
}

const sections = [
  ['control', 'Control Center', SlidersHorizontal],
  ['players', 'Players', Users], ['tables', 'Tables', LayoutGrid],
  ['payouts', 'Payouts', Trophy], ['reports', 'Reports', FileText],
  ['clock', 'Clock', Monitor], ['settings', 'Settings', Settings],
];

export function DirectorNav({ id, active, footer = false }) {
  const router = useRouter();
  return (
    <SatinPanel as="nav" aria-label={footer ? 'Tournament Shortcuts' : 'Tournament Director'} className={footer ? styles.dock : styles.nav}>
      {sections.map(([key, label, Icon]) => {
        const href = key === 'settings' ? '/commander/tournaments/' + id + '/settings'
          : '/commander/td/' + id + (key === 'control' ? '' : '/' + key);
        return <SatinButton key={key} aria-current={key === active ? 'page' : undefined}
          variant={key === active ? 'primary' : 'secondary'}
          onClick={() => { if (active !== key) router.push(href); }}>
          <Icon size={footer ? 22 : 18} aria-hidden="true" />{footer && key === 'control' ? 'Control' : label}
        </SatinButton>;
      })}
    </SatinPanel>
  );
}

export function money(value) {
  return Number(value || 0).toLocaleString('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
}
