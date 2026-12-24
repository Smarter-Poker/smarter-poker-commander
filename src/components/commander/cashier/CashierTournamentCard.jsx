/** One live tournament and the one thing this player can do in it: enter, re-enter, rebuy or add on. */
import { Loader2, Trophy, RefreshCw, PlusCircle } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { dollars, liveTournamentStatus, totalBuyIn } from '../../../lib/commander/liveTournaments';
import dlg from './CashierDialogs.module.css';

const ENDED = new Set(['eliminated', 'cancelled']);

/** The player is out, or was never in, and the event still sells entries. */
export function canEnter(t, entry) {
  return Boolean(t?.registration_open) && (!entry || ENDED.has(String(entry.status || '').toLowerCase()));
}

/** The player is in, and the event is selling a rebuy or the add-on. */
export function canCharge(t, entry) {
  const isIn = Boolean(entry) && !ENDED.has(String(entry.status || '').toLowerCase());
  return isIn && Boolean(t?.rebuy_open || (t?.addon_open && !entry.addon_taken));
}

export default function CashierTournamentCard({
  t, onlyOne, entry, selectedPlayer, walkUp, submitting, handleQuickRegisterTournament, handleEntryRebuyOrAddon,
}) {
  const entryStatus = String(entry?.status || '').toLowerCase();
  const isEliminated = entryStatus === 'eliminated';
  const isIn = Boolean(entry && !ENDED.has(entryStatus));
  const rebuy = isIn && t.rebuy_open;
  const addon = isIn && t.addon_open && !entry.addon_taken;

  return (
    <SatinPanel depth="inset" data-testid="cashier-seat-tourn-card" className={`${dlg.event} ${onlyOne ? dlg.eventLead : ''}`}>
      <div>
        <p className={dlg.eventName}>{t.name || 'Tournament'}</p>
        <p className={dlg.eventMeta}>{`${liveTournamentStatus(t)} · ${dollars(totalBuyIn(t))} Buy-In`}</p>
        {isIn && (
          <p className={dlg.eventNote}>
            {`Already Entered${entry.table_number && entry.seat_number ? ` (Table ${entry.table_number} Seat ${entry.seat_number})` : ''}`}
          </p>
        )}
        {isEliminated && <p className={dlg.eventNote}>{t.registration_open ? 'Out Of This Tournament. Can Re-Enter' : 'Out Of This Tournament'}</p>}
        {!isIn && !t.registration_open && <p className={dlg.eventNote}>{t.registration_message}</p>}
      </div>
      {(rebuy || addon || canEnter(t, entry)) && (
        <div className={dlg.eventActions}>
          {rebuy && (
            <SatinButton variant="primary" disabled={submitting} onClick={() => handleEntryRebuyOrAddon(t, entry, 'rebuy')} className={dlg.eventPrimary}>
              <RefreshCw className="w-4 h-4" aria-hidden="true" /> {`Record Rebuy · ${dollars(t.rebuy_amount)}`}
            </SatinButton>
          )}
          {addon && (
            <SatinButton variant="primary" disabled={submitting} onClick={() => handleEntryRebuyOrAddon(t, entry, 'addon')} className={dlg.eventPrimary}>
              <PlusCircle className="w-4 h-4" aria-hidden="true" /> {`Record Add-On · ${dollars(t.addon_amount)}`}
            </SatinButton>
          )}
          {canEnter(t, entry) && (
            <SatinButton
              variant="primary"
              disabled={submitting || (!selectedPlayer && !walkUp)}
              onClick={() => handleQuickRegisterTournament(t, { reentryOf: isEliminated ? (entry?.entry_id || entry?.id) : null })}
              data-testid="cashier-seat-tourn-register"
              className={dlg.eventPrimary}
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Trophy className="w-4 h-4" aria-hidden="true" />}
              {`${isEliminated ? 'Confirm Re-Entry' : !selectedPlayer && walkUp ? 'Register Walk-Up' : 'Register Player'} · ${dollars(totalBuyIn(t))}`}
            </SatinButton>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
