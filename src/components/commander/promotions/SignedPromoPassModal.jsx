/**
 * SignedPromoPassModal
 * Tamper-Evident Signed High-Hand / BBJ Verification Pass Modal.
 * Renders the signed `v1.` verification QR URL for instant Cage scan payout verification.
 */
import { copyText } from '../../../lib/commander/copyText';
import { useState } from 'react';
import { Check, Copy, Printer, ShieldCheck } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { useQrImage } from '../../../lib/commander/useQrImage';

export default function SignedPromoPassModal({
  open,
  onClose,
  title = 'Signed High-Hand / BBJ Verification Pass',
  playerName = '',
  handLabel = '',
  tableNumber = null,
  seatNumber = null,
  prizeAmount = 0,
  supervisorBadge = '',
  verifyUrl = '',
  verifyQrDataUrl = '',
  recordId = '',
}) {
  const [copy, setCopy] = useState(null);
  const copied = copy?.url === verifyUrl && copy.ok;
  const generatedQr = useQrImage(verifyQrDataUrl ? '' : verifyUrl);
  const qrSrc = verifyQrDataUrl || generatedQr;

  if (!open) return null;

  const handleCopy = async () => {
    if (!verifyUrl) return;
    setCopy({ url: verifyUrl, ok: await copyText(verifyUrl) });
  };

  const handlePrint = () => {
    if (typeof window === 'undefined') return;
    window.print();
  };

  return (
    <SatinDialog id="signed-promo-pass-dialog" open={open} onClose={onClose} title={title} maxWidth="max-w-md">
      <div data-testid="signed-promo-pass-modal" className="text-[#F2F7FF]">
        <div className="flex items-center gap-2 text-xs text-[#BDD0E2]">
          <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" />
          <span>Tamper-Evident Signed Payout Pass</span>
        </div>

        <div className="mt-3 rounded-xl border border-[#2A4560] bg-[#0D1E31] p-4 space-y-2 text-xs">
          <div className="flex justify-between">
            <span className="text-[#9FB3C8]">Winner</span>
            <span className="font-bold text-[#F2F7FF]">{playerName || 'Verified Player'}</span>
          </div>
          {handLabel && (
            <div className="flex justify-between">
              <span className="text-[#9FB3C8]">Qualifying Hand</span>
              <span className="font-bold text-[#F2F7FF]">{handLabel}</span>
            </div>
          )}
          {(tableNumber || seatNumber) && (
            <div className="flex justify-between">
              <span className="text-[#9FB3C8]">Table / Seat</span>
              <span className="font-mono font-bold">
                {tableNumber ? `Table ${tableNumber}` : ''}{seatNumber ? ` · Seat ${seatNumber}` : ''}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-[#9FB3C8]">Verified Payout</span>
            <span className="text-base font-extrabold text-[#F2F7FF]">
              ${Number(prizeAmount || 0).toLocaleString()}
            </span>
          </div>
          {supervisorBadge && (
            <div className="flex justify-between">
              <span className="text-[#9FB3C8]">Supervisor Sign-Off</span>
              <span className="font-mono">{supervisorBadge}</span>
            </div>
          )}
          {recordId && (
            <div className="flex justify-between">
              <span className="text-[#9FB3C8]">Reference ID</span>
              <span className="font-mono text-[11px]">{String(recordId).slice(0, 16)}</span>
            </div>
          )}
        </div>

        {qrSrc ? (
          <div className="mt-4 flex flex-col items-center">
            <div className="rounded-xl bg-white p-3">
              <img src={qrSrc} alt="Signed Payout Verification QR" className="w-44 h-44" />
            </div>
            <p className="text-[11px] text-[#9FB3C8] mt-2 text-center">
              Scan At Cashier Cage With S740 Or Phone To Verify Tamper-Evident HMAC Payout Signature.
            </p>
          </div>
        ) : (
          <p className="mt-4 text-xs text-[#BDD0E2] text-center">
            Signed Verification Token Pending For This Record.
          </p>
        )}

        {copy?.url === verifyUrl && !copy.ok && (
          <p role="alert" className="mt-3 break-all text-sm">Copy Blocked. Select This Link: {verifyUrl}</p>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {verifyUrl && (
            <SatinButton type="button" variant="secondary" size="sm" onClick={handleCopy}>
              {copied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
              {copied ? 'Copied' : 'Copy Link'}
            </SatinButton>
          )}
          <SatinButton type="button" variant="primary" size="sm" onClick={handlePrint}>
            <Printer className="w-3.5 h-3.5 mr-1" />
            Print Pass
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
