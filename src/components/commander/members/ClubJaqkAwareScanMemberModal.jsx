/**
 * App-only Club JAQK (`demo@clubjaqk.com`, `venue_id = 1996`) wrapper around the
 * pure `ScanMemberModal` shim. Renders a 1-click `"Simulate JAQK-00001 Card Scan"`
 * pill strictly during demo sandbox browser sessions while keeping both
 * `src/components/commander/members/ScanMemberModal.jsx` (pure re-export shim) and
 * `vendor/commander-shared` 100% unmodified.
 */
import SharedScanMemberModal, {
  normalizeScanCode,
  isStructuredMemberScanInput,
  executeMemberScanLookup,
} from './ScanMemberModal';
import { ScanLine } from 'lucide-react';
import {
  canShowClubJaqkScanSimulator,
  dispatchSimulatedMemberCardHardwareScan,
} from '../../../lib/commander/clubJaqkDemoScanSimulator';

export {
  normalizeScanCode,
  isStructuredMemberScanInput,
  executeMemberScanLookup,
};

export default function ClubJaqkAwareScanMemberModal(props) {
  const showDemoSimulator =
    Boolean(props?.isOpen)
    && typeof window !== 'undefined'
    && canShowClubJaqkScanSimulator();

  if (!showDemoSimulator) {
    return <SharedScanMemberModal {...props} />;
  }

  return (
    <>
      <SharedScanMemberModal {...props} />
      <div
        data-testid="jaqk-scan-member-simulator-bar"
        className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] pointer-events-auto"
      >
        <button
          type="button"
          data-testid="jaqk-simulate-member-qr-btn"
          onClick={() => dispatchSimulatedMemberCardHardwareScan()}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[#1054AE] bg-[#0A1829] px-4 py-2 text-xs font-bold text-[#F2F7FF] shadow-2xl hover:bg-[#1054AE] transition-colors"
        >
          <ScanLine className="h-4 w-4 shrink-0 text-[#F2F7FF]" aria-hidden="true" />
          <span>Simulate JAQK-00001 Card Scan</span>
        </button>
      </div>
    </>
  );
}
