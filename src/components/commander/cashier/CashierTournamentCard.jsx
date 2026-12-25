/** One live tournament and the one thing this player can do in it: register, or rebuy. */
import { Loader2, Trophy, RefreshCw } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { buyBack, dollars, liveTournamentStatus, totalBuyIn } from '../../../lib/commander/liveTournaments';
import dlg from './CashierDialogs.module.css';

const ENDED = new Set(['eliminated', 'cancelled']);
const OUT = 'eliminated';

/** The player was never in, and the event still sells entries. */
export function canEnter(t, entry) {
  return Boolean(t?.registration_open) && (!entry || String(entry.status || '').toLowerCase() === 'cancelled');
}

export default function CashierTournamentCard({
  t, onlyOne, entry, selectedPlayer, walkUp, submitting, handleQuickRegisterTournament, handleEntryRebuy,
}) {
  const status = String(entry?.status || '').toLowerCase();
  const isOut = status === OUT;
  const isIn = Boolean(entry && !ENDED.has(status));
  const back = buyBack(t, entry);
  const seat = isIn && entry.table_number && entry.seat_number ? ` (Table ${entry.table_number} Seat ${entry.seat_number})` : '';

  return (
    <SatinPanel depth="inset" data-testid="cashier-seat-tourn-card" className={`${dlg.event} ${onlyOne ? dlg.eventLead : ''}`}>
      <div>
        <p className={dlg.eventName}>{t.name || 'Tournament'}</p>
        <p className={dlg.eventMeta}>{`${liveTournamentStatus(t)} · ${dollars(totalBuyIn(t))} Buy-In`}</p>
        {isIn && <p className={dlg.eventNote}>{`Already Entered${seat}`}</p>}
        {isOut && <p className={dlg.eventNote}>{back ? 'Out Of This Tournament. Can Rebuy' : 'Out Of This Tournament. Rebuys Are Closed'}</p>}
        {back && <p className={dlg.eventMeta}>{isIn && seat ? 'A Rebuy Gives Up That Seat. A New Seat Is Assigned And Printed' : 'A New Seat Is Assigned And Printed'}</p>}
        {!isIn && !isOut && !t.registration_open && <p className={dlg.eventNote}>{t.registration_message}</p>}
      </div>
      {(back || canEnter(t, entry)) && (
        <div className={dlg.eventActions}>
          {back && (
            <SatinButton variant="primary" disabled={submitting} className={dlg.eventPrimary} data-testid="cashier-seat-tourn-rebuy"
              onClick={() => (back.kind === 'rebuy' ? handleEntryRebuy(t, entry) : handleQuickRegisterTournament(t, { reentryOf: entry.entry_id || entry.id }))}>
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />} {`Rebuy · ${dollars(back.price)}`}
            </SatinButton>
          )}
          {canEnter(t, entry) && (
            <SatinButton
              variant="primary"
              disabled={submitting || (!selectedPlayer && !walkUp)}
              onClick={() => handleQuickRegisterTournament(t)}
              data-testid="cashier-seat-tourn-register"
              className={dlg.eventPrimary}
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Trophy className="w-4 h-4" aria-hidden="true" />}
              {`${!selectedPlayer && walkUp ? 'Register Walk-Up' : 'Register Player'} · ${dollars(totalBuyIn(t))}`}
            </SatinButton>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
