/**
 * Add Member waiver step: shows a waiver the player pre-signed on their phone
 * at /commander/prefill (loaded with their pre-fill code), or asks for a fresh
 * signature when the club changed its waiver since they signed.
 */
import { CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { SatinButton } from '../shared/Satin';

function formatSignedAt(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleString('en-US', {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function PrefillWaiverStatus({ prefillWaiver, presigned, onResign }) {
  if (!prefillWaiver) return null;

  if (presigned && prefillWaiver.status === 'signed') {
    const when = formatSignedAt(prefillWaiver.signedAt);
    return (
      <div
        data-testid="prefill-waiver-presigned"
        className="rounded-lg border border-[#2D53D3] bg-[#2D53D3]/15 p-3 space-y-2"
      >
        <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          Already Signed By The Player In The Lobby
        </p>
        <p className="text-[11px] text-[#BDD0E2]" data-testid="prefill-waiver-presigned-meta">
          <span>Version</span> {prefillWaiver.version}
          {when && (<> · <span>Signed</span> {when}</>)}
        </p>
        {prefillWaiver.preview && (
          <div className="rounded-md overflow-hidden border border-[#5A7590] bg-[#F2F7FF]">
            <img
              src={prefillWaiver.preview}
              alt="Player Signature"
              data-testid="prefill-waiver-signature-preview"
              className="block w-full h-24 object-contain"
            />
          </div>
        )}
        <SatinButton
          variant="ghost"
          size="sm"
          type="button"
          data-testid="prefill-waiver-resign-button"
          onClick={onResign}
          className="px-2 py-1 text-[11px]"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Have The Player Sign Again
        </SatinButton>
      </div>
    );
  }

  if (prefillWaiver.status === 'stale') {
    return (
      <div
        role="alert"
        data-testid="prefill-waiver-stale"
        className="rounded-lg border border-[#EF4444]/60 bg-[#EF4444]/10 p-3 text-[11px] text-[#F2F7FF] flex items-start gap-2"
      >
        <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
        <span className="space-y-0.5">
          <span className="block">The Club Waiver Changed Since The Player Pre-Signed It. A Fresh Signature Is Required.</span>
          {prefillWaiver.version && (
            <span className="block text-[#BDD0E2]">
              <span>Signed Version</span> {prefillWaiver.version}
              {prefillWaiver.currentVersion && (<> · <span>Current Version</span> {prefillWaiver.currentVersion}</>)}
            </span>
          )}
        </span>
      </div>
    );
  }

  return null;
}
