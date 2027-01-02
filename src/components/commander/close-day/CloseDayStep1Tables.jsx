/**
 * Close Day Step 1: Room Readiness & Tables Checklist (lazy-loaded).
 */
import {
  AlertTriangle,
  Loader2,
  Lock,
  Trophy,
  Users,
  Bell,
  ArrowRightLeft,
  ChevronRight,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { TOURNAMENT_STATE } from './closeDayShared';
import { AdvisoryItem, CheckItem } from './CloseDayWidgets';

export default function CloseDayStep1Tables({ ctx }) {
  const {
    isDemoSession,
    roomOpen,
    openTables,
    activeSessions,
    waitlistCount,
    openDrawers = [],
    allClear,
    forceCloseAll,
    closing,
    activeTournaments,
    clockedInStaff,
    clockingOutStaff,
    handleClockOutRemainingStaff,
    openFloorCalls,
    pendingHandoffs,
    router,
    venueId,
    currencyRefresh,
    CurrencyReportsPanel,
    setStep,
  } = ctx;

  return (
    <div className="space-y-4" data-tour="cd-checklist">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-white">Room Readiness Check</h2>
        <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${roomOpen ? 'bg-[#1054AE]/15 text-[#F2F7FF] border-[#1054AE]/40' : 'bg-[#132A42] text-[#BDD0E2] border-[#445E77]'}`}>
          {roomOpen ? 'Room Open' : 'Room Closed'}
        </span>
      </div>

      {/* Hard Blockers */}
      <div className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Required Before Close</p>
        <CheckItem
          label="All Tables Closed"
          detail={openTables.length === 0 ? 'All Tables Are Available Or Inactive' : `${openTables.length} Table(s) Still Open (${openTables.slice(0, 5).map((t) => `T${t.table_number}`).join(', ')})`}
          ok={openTables.length === 0}
        />
        <CheckItem
          label="All Players Checked Out"
          detail={activeSessions.length === 0 ? 'No Active Or Paused Sessions' : `${activeSessions.length} Active Time Session(s) Remaining`}
          ok={activeSessions.length === 0}
        />
        <CheckItem
          label="Waitlist Cleared"
          detail={waitlistCount === 0 ? 'No Waiting Or Called Players' : `${waitlistCount} Player(s) Waiting Or Called`}
          ok={waitlistCount === 0}
        />
        <CheckItem
          label="Cashier Drawers Closed"
          detail={openDrawers.length === 0 ? 'No Cashier Drawer Is Open' : `${openDrawers.length} Drawer(s) To Count And Close (${openDrawers.slice(0, 5).map((d) => d.staff_name).join(', ')})`}
          ok={openDrawers.length === 0}
        />
        {openDrawers.length > 0 && (
          <SatinButton variant="secondary" onClick={() => router.push('/commander/cashier')} className="w-full min-h-[44px] px-4 py-2 text-sm font-semibold">Open Cashier</SatinButton>
        )}
      </div>

      {(openTables.length > 0 || activeSessions.length > 0 || waitlistCount > 0) && (
        <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-4">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
            <p className="text-sm font-semibold text-[#F2F7FF]">Items Need Attention</p>
          </div>
          <p className="text-xs text-[#BDD0E2] mb-3">
            Force Close All Atomically Ends Active Games, Releases Tables To Available, Stops Time Sessions, Clears Waiting &amp; Called Waitlist Entries, And Marks The Room Closed.
          </p>
          <SatinButton
            variant="primary"
            onClick={forceCloseAll}
            disabled={closing}
            className="w-full min-h-[48px] py-3 text-sm font-semibold flex items-center justify-center gap-2"
          >
            {closing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
            Force Close All
          </SatinButton>
        </div>
      )}

      {/* Operational Readiness Checks */}
      <div className="space-y-2 pt-2">
        <p className="text-xs font-bold uppercase tracking-wider text-[#9FB3C8]">Operational Readiness</p>

        <AdvisoryItem
          icon={Trophy}
          label="Active Tournaments"
          detail={activeTournaments.length === 0
            ? 'No Open Or Running Tournaments'
            : `${activeTournaments.length} Not Finished: ${activeTournaments.slice(0, 3).map((t) => `${t.name} (${TOURNAMENT_STATE[t.status] || 'Open'})`).join(', ')}`}
          ok={activeTournaments.length === 0}
          actionLabel={activeTournaments.length > 0 ? 'Manage' : null}
          onAction={() => router.push('/commander/tournament-controls')}
        />

        <AdvisoryItem
          icon={Users}
          label="Staff Clocked In"
          detail={clockedInStaff.length === 0
            ? 'All Staff Clocked Out'
            : `${clockedInStaff.length} On Shift: ${clockedInStaff.slice(0, 3).map((s) => s.staff_name).join(', ')}`}
          ok={clockedInStaff.length === 0}
          actionLabel={clockedInStaff.length > 0 ? (clockingOutStaff ? 'Clocking Out...' : 'Clock Out All') : null}
          actionDisabled={clockingOutStaff}
          onAction={handleClockOutRemainingStaff}
        />

        <AdvisoryItem
          icon={Bell}
          label="Open Floor Calls"
          detail={openFloorCalls.length === 0
            ? 'No Pending Floor Calls'
            : `${openFloorCalls.length} Active Floor Call(s)`}
          ok={openFloorCalls.length === 0}
          actionLabel={openFloorCalls.length > 0 ? 'View Calls' : null}
          onAction={() => router.push('/commander/floor-calls')}
        />

        <AdvisoryItem
          icon={ArrowRightLeft}
          label="Pending Shift Handoffs"
          detail={pendingHandoffs.length === 0
            ? 'All Shift Handoffs Acknowledged'
            : `${pendingHandoffs.length} Unacknowledged Handoff(s)`}
          ok={pendingHandoffs.length === 0}
          actionLabel={pendingHandoffs.length > 0 ? 'Review' : null}
          onAction={() => router.push('/commander/shift-handoff')}
        />

        {/* Title 31: a CTR due blocks nothing, but it is listed here. */}
        {venueId && currencyRefresh > 0 && CurrencyReportsPanel && (
          <CurrencyReportsPanel venueId={venueId} variant="checklist" refreshKey={currencyRefresh} />
        )}
      </div>

      {isDemoSession && !allClear && (
        <div className="bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl p-3.5 text-xs text-[#F2F7FF] font-medium">
          Sample Dry-Run Mode: Preview Full Z-Report, Cage Reconciliation, And Accounting Exports Without Closing The 24/7 Live Sample Floor.
        </div>
      )}

      <SatinButton
        variant="primary"
        size="lg"
        onClick={() => setStep(2)}
        disabled={!allClear && !isDemoSession}
        className="w-full min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
      >
        {isDemoSession && !allClear ? 'Preview Sample Z-Report & Reconciliation' : 'Next: Z-Report & Reconciliation'} <ChevronRight className="w-5 h-5" />
      </SatinButton>
    </div>
  );
}
