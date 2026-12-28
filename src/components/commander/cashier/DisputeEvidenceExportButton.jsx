/**
 * Lightweight Trigger Button For Signed Dispute & Chargeback Evidence Packet (P6-05)
 *
 * Lazy-loads DisputeEvidencePacketModal on click so Cashier & Financial Holds
 * First-Load JS budgets stay lean.
 */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { ShieldCheck } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

const DisputeEvidencePacketModal = dynamic(
  () => import('./DisputeEvidencePacketModal'),
  { ssr: false }
);

export default function DisputeEvidenceExportButton({
  venueId,
  transactionId = '',
  holdLabel = '',
  label = 'Export Dispute Packet',
  compact = false,
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <SatinButton
        variant="secondary"
        size="sm"
        onClick={() => setOpen(true)}
        aria-label={label}
        data-testid="export-dispute-packet-btn"
        className={
          compact
            ? 'min-h-[44px] px-2.5 text-[11px] font-semibold flex items-center gap-1 shrink-0'
            : 'min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5 shrink-0'
        }
      >
        <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
        <span>{label}</span>
      </SatinButton>
      {open && (
        <DisputeEvidencePacketModal
          open={open}
          onClose={() => setOpen(false)}
          venueId={venueId}
          initialTransactionId={transactionId}
          holdLabel={holdLabel}
        />
      )}
    </>
  );
}
