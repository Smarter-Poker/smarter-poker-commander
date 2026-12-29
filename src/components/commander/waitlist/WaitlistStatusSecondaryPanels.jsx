/**
 * Lazy-loaded secondary panels for /commander/waitlist/status/[id]:
 * - Confirm-leave inline drawer
 * - Expanded Digital Membership Pass QR card
 *
 * Loaded via next/dynamic({ ssr: false }) so cold mobile first load of the
 * player waitlist companion page stays well under its First-Load JS budget.
 */
import dynamic from 'next/dynamic';
import { SatinButton } from '../shared/Satin';

const WaitlistQr = dynamic(() => import('../displays/WaitlistQr'), { ssr: false });

function ShieldCheckIcon({ className }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function SpinnerIcon({ className }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

export default function WaitlistStatusSecondaryPanels({
  mode,
  gameHeader,
  actionBusy,
  onCancelLeave,
  onConfirmLeave,
  keepMySpotLabel = 'Keep My Spot',
  confirmLeaveLabel = 'Confirm Leave',
  passCode,
  playerName,
  tierLabel,
}) {
  if (mode === 'confirm_leave') {
    return (
      <div className="bg-[#0A1829] border border-red-500/50 rounded-xl p-4 space-y-3">
        <p className="text-sm text-white font-semibold text-center">Remove Yourself From {gameHeader}?</p>
        <div className="flex gap-2.5">
          <SatinButton
            variant="primary"
            type="button"
            onClick={onCancelLeave}
            disabled={actionBusy !== ''}
            className="flex-1 min-h-[44px] py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold active:bg-[#07377E]"
          >
            {keepMySpotLabel}
          </SatinButton>
          <SatinButton
            variant="danger"
            type="button"
            onClick={onConfirmLeave}
            disabled={actionBusy === 'leave'}
            className="flex-1 min-h-[44px] py-2.5 rounded-lg border border-red-500/60 text-red-400 text-sm font-semibold active:bg-red-950 disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            {actionBusy === 'leave' ? <SpinnerIcon className="w-4 h-4 animate-spin" /> : null}
            {confirmLeaveLabel}
          </SatinButton>
        </div>
      </div>
    );
  }

  if (mode === 'digital_pass' && passCode) {
    return (
      <div className="px-4 pb-4 pt-2 border-t border-[#445E77]/60 space-y-3">
        <div className="rounded-xl bg-[#F2F7FF] p-3 flex flex-col items-center justify-center">
          <WaitlistQr target={passCode} />
          <p className="font-mono text-sm font-bold tracking-widest text-[#040D18] mt-1.5">
            {passCode}
          </p>
        </div>

        <div className="flex items-center justify-between text-xs px-1">
          <span className="text-[#BDD0E2] flex items-center gap-1.5">
            <ShieldCheckIcon className="w-3.5 h-3.5 text-[#F2F7FF]" />
            {playerName || 'Guest Player'}
          </span>
          <span className="text-[#F2F7FF] font-semibold">{tierLabel}</span>
        </div>
        <p className="text-center text-xs text-[#7F97B0]">
          Show This Pass Code At The Front Desk Or Check-In Kiosk.
        </p>
      </div>
    );
  }

  return null;
}
