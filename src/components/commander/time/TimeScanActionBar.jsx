/**
 * TimeScanActionBar - 2-Second Exit Checkout & Quick Time Top-Up Bar for /commander/time-billing
 *
 * Displayed immediately when a player's QR card is scanned on Time Billing:
 *  - Active or paused session found -> 1-Tap Stop & Clock Out, Pause/Resume, or +60m Add Time
 *  - No active session & 0m balance -> Zero Time Balance callout + quick jump to Cashier
 */
import { useRouter } from 'next/router';
import { Clock, Pause, Play, PlusCircle, Square, X } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

export default function TimeScanActionBar({
  scannedMember,
  activeSession,
  onStopSession,
  onPauseOrResume,
  onAddSixtyMinutes,
  onDismiss,
  busy = false,
}) {
  const router = useRouter();
  if (!scannedMember) return null;

  const fullName = `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member';
  const photoUrl = scannedMember.photo_url || scannedMember.avatar_url || null;
  const timeBalance = Number(scannedMember.time_balance_minutes) || 0;
  const isPaused = Boolean(activeSession && (activeSession.status === 'paused' || activeSession.paused_at));

  return (
    <div
      data-testid="time-scan-action-bar"
      className="mb-4 rounded-2xl border border-[#1054AE] bg-[#0A1829] p-4 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-11 h-11 rounded-xl border border-[#2A4560] bg-[#132A42] overflow-hidden shrink-0 flex items-center justify-center">
          {photoUrl ? (
            <img src={photoUrl} alt={fullName} className="w-full h-full object-cover" />
          ) : (
            <Clock className="w-5 h-5 text-[#F2F7FF]" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#F2F7FF] truncate">
            {activeSession ? `Active Clock: ${fullName}` : `Scanned Player: ${fullName}`}
          </p>
          <p className="text-xs text-[#BDD0E2]">
            {activeSession
              ? `Table ${activeSession.table_number || '-'} Seat ${activeSession.seat_number || '-'} · ${isPaused ? 'Clock Paused' : 'Clock Running'}`
              : timeBalance <= 0
                ? 'Zero Time Balance Remaining - Add Time At Cashier Or Start Pay-As-You-Go'
                : `Prepaid Balance: ${Math.floor(timeBalance / 60)}h ${timeBalance % 60}m Ready To Start`}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {activeSession ? (
          <>
            <SatinButton
              type="button"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => onStopSession?.(activeSession)}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              <Square className="w-3.5 h-3.5" /> Stop &amp; Clock Out
            </SatinButton>
            <SatinButton
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => onPauseOrResume?.(activeSession, isPaused ? 'resume' : 'pause')}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {isPaused ? 'Resume Clock' : 'Pause Clock'}
            </SatinButton>
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => onAddSixtyMinutes?.(activeSession)}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              <PlusCircle className="w-3.5 h-3.5" /> Add 60m
            </SatinButton>
          </>
        ) : (
          timeBalance <= 0 && (
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => router.push(scannedMember?.id ? `/commander/cashier?member_id=${encodeURIComponent(scannedMember.id)}&action=addtime` : '/commander/cashier')}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              <PlusCircle className="w-3.5 h-3.5" /> Buy Time At Cashier
            </SatinButton>
          )
        )}
        <SatinButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={onDismiss}
          aria-label="Dismiss Time Scan Bar"
          className="w-11 h-11 sm:w-8 sm:h-8 p-0 flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>
    </div>
  );
}
