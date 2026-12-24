/** Today's live tournaments at the top of the station: register, rebuy or cash out in one press. */
import { useEffect } from 'react';
import { Banknote, RefreshCw, Trophy } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { dollars, liveTournamentStatus, totalBuyIn } from '../../../lib/commander/liveTournaments';
import { useLiveTournaments } from './useLiveTournaments';
import styles from './CashierLiveTournaments.module.css';

const ART = `${process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || ''}/images/commander/cashier-station/tool-tournament-registration`;

function fieldLine(t) {
  const entered = Number(t.current_entries) || 0;
  if (t.status === 'running' || t.status === 'paused') return `${Number(t.players_remaining) || 0} Of ${entered} Left`;
  return `${entered} Entered`;
}

/** Reads the list and lends it to the page, which puts the same events on the scanned player's card. */
export default function CashierLiveTournaments({ venueId, refreshKey, onTournaments, ...keys }) {
  const { tournaments, failed, reload } = useLiveTournaments({ venueId, refreshKey });
  useEffect(() => { onTournaments(tournaments); }, [tournaments, onTournaments]);
  return <LiveTournamentBoard tournaments={tournaments} failed={failed} onRetry={reload} {...keys} />;
}

export function LiveTournamentBoard({ tournaments, failed, onRetry, onRegister, onRebuy, onCashOut }) {
  if (!tournaments.length && !failed) return null;
  return (
    <SatinPanel as="section" depth="raised" className={styles.live} aria-label="Live Tournaments" data-cashier-part="live-tournaments">
      <h2>Live Tournaments</h2>
      {failed && (
        <div className={styles.failed} role="alert">
          <span>{tournaments.length ? 'Live Tournaments Could Not Be Refreshed' : 'Could Not Load Live Tournaments'}</span>
          <SatinButton size="sm" className={styles.key} onClick={onRetry}><RefreshCw size={15} aria-hidden="true" /> Retry</SatinButton>
        </div>
      )}
      <ul>
        {tournaments.map((t) => {
          const name = t.name || 'Tournament';
          const started = t.status !== 'scheduled' && t.status !== 'registration';
          const charge = [t.rebuy_open && 'Rebuy', t.addon_open && 'Add-On'].filter(Boolean).join(' / ');
          return (
            <li key={t.id} data-testid="cashier-live-tournament" data-tournament-id={t.id}>
              <span className={styles.art} aria-hidden="true">
                <img src={`${ART}.webp`} srcSet={`${ART}.webp 160w, ${ART}-256.webp 256w`} sizes="52px" alt="" width="52" height="52" decoding="async" />
              </span>
              <div className={styles.copy}>
                <strong>{name}</strong>
                <span>{[liveTournamentStatus(t), `${dollars(totalBuyIn(t))} Buy-In`, fieldLine(t)].join(' · ')}</span>
                {t.status !== 'completed' && !t.registration_open && <span>{t.registration_message}</span>}
              </div>
              <div className={styles.keys}>
                {t.registration_open && (
                  <SatinButton variant="primary" className={styles.key} aria-label={`Register For ${name}`} onClick={() => onRegister(t)}>
                    <Trophy size={16} aria-hidden="true" /> Register
                  </SatinButton>
                )}
                {charge && (
                  <SatinButton className={styles.key} aria-label={`${charge} For ${name}`} onClick={() => onRebuy(t)}>
                    <RefreshCw size={16} aria-hidden="true" /> {charge}
                  </SatinButton>
                )}
                {started && (
                  <SatinButton className={styles.key} aria-label={`Cash Out ${name}`} onClick={() => onCashOut(t)}>
                    <Banknote size={16} aria-hidden="true" /> Cash Out{t.unpaid_prizes > 0 ? ` (${t.unpaid_prizes})` : ''}
                  </SatinButton>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </SatinPanel>
  );
}
