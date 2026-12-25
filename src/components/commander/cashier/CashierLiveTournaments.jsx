/** Today's live tournaments at the top of the station: register, rebuy or cash out in one press. */
import { useEffect } from 'react';
import { Banknote, RefreshCw, Trophy } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { buyBackClosesText, isLastCall } from '../../../lib/commander/cashierFloorText';
import useClientNow from '../../../hooks/useClientNow';
import CashierTableCash from './CashierTableCash';
import { buyBack, dollars, liveTournamentStatus, sellsBuyBack, totalBuyIn } from '../../../lib/commander/liveTournaments';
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
  const { tournaments, floor, failed, reload } = useLiveTournaments({ venueId, refreshKey });
  useEffect(() => { onTournaments(tournaments); }, [tournaments, onTournaments]);
  return <LiveTournamentBoard venueId={venueId} tournaments={tournaments} floor={floor} failed={failed} onRetry={reload} {...keys} />;
}

export function LiveTournamentBoard({ venueId, tournaments, floor = null, failed, onRetry, onRegister, onRebuy, onCashOut }) {
  // The countdown moves between polls.
  const [now] = useClientNow({ asNumber: true, intervalMs: 20000 });
  const waiting = Number(floor?.roomPrinter?.waiting) || 0;
  const cashOut = Number(floor?.tableCash?.total) > 0;
  if (!tournaments.length && !failed && !waiting && !cashOut) return null;
  return (
    <SatinPanel as="section" depth="raised" className={styles.live} aria-label="Live Tournaments" data-cashier-part="live-tournaments">
      <h2>Live Tournaments</h2>
      {failed && (
        <div className={styles.failed} role="alert">
          <span>{tournaments.length ? 'Live Tournaments Could Not Be Refreshed' : 'Could Not Load Live Tournaments'}</span>
          <SatinButton size="sm" className={styles.key} onClick={onRetry}><RefreshCw size={15} aria-hidden="true" /> Retry</SatinButton>
        </div>
      )}
      {waiting > 0 && (
        <p role="alert" className={styles.notice} data-testid="cashier-room-printer">
          {`Receipts Waiting For The Room Printer: ${waiting}`}. {floor.roomPrinter.online === false ? 'It Is Not On: Open The Print Station' : 'Check Its Paper And The Print Station'}
        </p>
      )}
      {cashOut && <CashierTableCash venueId={venueId} cash={floor.tableCash} onReceived={onRetry} />}
      <ul>
        {tournaments.map((t) => {
          const name = t.name || 'Tournament';
          const started = t.status !== 'scheduled' && t.status !== 'registration';
          return (
            <li key={t.id} data-testid="cashier-live-tournament" data-tournament-id={t.id}>
              <span className={styles.art} aria-hidden="true">
                <img src={`${ART}.webp`} srcSet={`${ART}.webp 160w, ${ART}-256.webp 256w`} sizes="52px" alt="" width="52" height="52" decoding="async" />
              </span>
              <div className={styles.copy}>
                <strong>{name}</strong>
                <span>{[liveTournamentStatus(t), `${dollars(totalBuyIn(t))} Buy-In`, fieldLine(t)].join(' · ')}</span>
                {t.status !== 'completed' && !t.registration_open && <span>{t.registration_message}</span>}
                {sellsBuyBack(t) && t.buy_back_closes && <span className={isLastCall(t.buy_back_closes, now || Date.now()) ? styles.lastCall : undefined}>{buyBackClosesText(t.buy_back_closes, now || Date.now())}</span>}
              </div>
              <div className={styles.keys}>
                {t.registration_open && (
                  <SatinButton variant="primary" className={styles.key} aria-label={`Register For ${name}`} onClick={() => onRegister(t)}>
                    <Trophy size={16} aria-hidden="true" /> Register
                  </SatinButton>
                )}
                {sellsBuyBack(t) && (
                  <SatinButton className={styles.key} aria-label={`Rebuy For ${name}`} onClick={() => onRebuy(t)}>
                    <RefreshCw size={16} aria-hidden="true" /> Rebuy
                  </SatinButton>
                )}
                {started && (
                  <SatinButton className={styles.key} aria-label={`Cash Out ${name}`} onClick={() => onCashOut(t)}>
                    <Banknote size={16} aria-hidden="true" /> Cash Out{t.unpaid_prizes > 0 ? ` (${t.unpaid_prizes})` : ''}
                  </SatinButton>
                )}
              </div>
              {t.just_busted?.length > 0 && (
                <div className={styles.busted} role="group" aria-label={`Just Busted In ${name}`}>
                  <span>Just Busted</span>
                  {t.just_busted.map((e) => (
                    <SatinButton key={e.id} size="sm" className={styles.bustedKey} data-testid="cashier-just-busted" onClick={() => onRebuy(t, e)}>
                      <RefreshCw size={14} aria-hidden="true" /> {`${e.player_name || 'Player'} · Rebuy ${dollars(buyBack(t, e)?.price)}`}
                    </SatinButton>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </SatinPanel>
  );
}
