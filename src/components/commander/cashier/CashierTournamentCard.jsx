/** One open tournament: enter, re-enter, rebuy, add on, or open full registration. */
import { Loader2, Trophy, ExternalLink, RefreshCw, PlusCircle } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { staysInPractice } from './cashierPageBasics';
import dlg from './CashierDialogs.module.css';

export default function CashierTournamentCard({
  t, stale, onlyOne, entry, selectedPlayer, walkUp, qrPayload, submitting, handleQuickRegisterTournament, handleEntryRebuyOrAddon, onClose, router,
}) {
  const totalBuyIn = (Number(t.buyin_amount) || 0) + (Number(t.buyin_fee) || 0);
  const regHref = selectedPlayer?.id
    ? `/commander/td/${encodeURIComponent(t.id)}/register?member_id=${encodeURIComponent(selectedPlayer.id)}`
    : `/commander/td/${encodeURIComponent(t.id)}/register`;
  const existingEntry = entry;
  const entryStatus = String(existingEntry?.status || '').toLowerCase();
  const isEliminated = entryStatus === 'eliminated';
  const isAlreadyActive = Boolean(existingEntry && !isEliminated && entryStatus !== 'cancelled');
  const isSingleQuick = !stale && onlyOne && !isAlreadyActive;

  return (
    <SatinPanel
      depth="inset"
      data-testid={stale ? 'cashier-seat-tourn-stale-card' : 'cashier-seat-tourn-card'}
      className={`${dlg.event} ${isSingleQuick ? dlg.eventLead : ''}`}
    >
      <div>
        <div>
          <p className={dlg.eventName}>{t.name || 'Tournament'}</p>
          <p className={dlg.eventMeta}>
            Buy-In ${totalBuyIn.toLocaleString()} · {String(t.status || 'open').replace(/_/g, ' ').toUpperCase()}
            {isSingleQuick ? ' · 1-Tap Ready' : ''}
            {stale ? ' · Past Start' : ''}
          </p>
          {isAlreadyActive && (
            <p className={dlg.eventNote}>
              Already Entered{existingEntry.table_number && existingEntry.seat_number
                ? ` (Table ${existingEntry.table_number} Seat ${existingEntry.seat_number})`
                : ''}
            </p>
          )}
          {isEliminated && (
            <p className={dlg.eventNote}>
              Prior Entry Eliminated - Eligible For Re-Entry
            </p>
          )}
        </div>
      </div>
      <div className={dlg.eventActions}>
        {isAlreadyActive ? (
          <>
            {t.allows_rebuys && (
              <SatinButton
                variant="primary"
                disabled={submitting}
                onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'rebuy')}
                className={dlg.eventPrimary}
              >
                <RefreshCw className="w-3.5 h-3.5" /> Record Rebuy
              </SatinButton>
            )}
            {t.allows_addon && !existingEntry.addon_taken && (
              <SatinButton
                variant="primary"
                disabled={submitting}
                onClick={() => handleEntryRebuyOrAddon(t, existingEntry, 'addon')}
                className={dlg.eventPrimary}
              >
                <PlusCircle className="w-3.5 h-3.5" /> Record Add-On
              </SatinButton>
            )}
          </>
        ) : (
          <SatinButton
            variant="primary"
            disabled={submitting || (!selectedPlayer && !walkUp)}
            onClick={() => handleQuickRegisterTournament(t, { reentryOf: isEliminated ? (existingEntry?.entry_id || existingEntry?.id) : null })}
            data-testid="cashier-seat-tourn-register"
            className={dlg.eventPrimary}
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trophy className="w-3.5 h-3.5" />}
            {isEliminated
              ? 'Confirm Re-Entry'
              : !selectedPlayer && walkUp
                ? 'Register Walk-Up'
                : isSingleQuick
                ? 'Confirm & Register (1-Tap)'
                : (qrPayload ? 'Register By QR' : 'Register Player')}
          </SatinButton>
        )}
        <SatinButton
          variant="secondary"
          onClick={() => {
            if (staysInPractice()) return;
            onClose?.();
            router.push(regHref);
          }}
          className={dlg.eventSecondary}
        >
          <ExternalLink className="w-3.5 h-3.5" /> Full Registration
        </SatinButton>
      </div>
    </SatinPanel>
  );
}
