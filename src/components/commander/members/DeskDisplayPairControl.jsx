/**
 * Counter Screen bar inside Add Member (2026-12-13).
 *
 * Pairs this desk with a counter-facing iPad (/commander/desk-display),
 * shows what the player did on it, and lets staff ask for a selfie retake.
 * Renders nothing the player could not see on their own screen.
 */
import { useState } from 'react';
import { Tablet, Link2, Unplug, Loader2, Check, AlertTriangle, Camera, PenTool, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';

const FIELD_LABELS = {
  first_name: 'First Name',
  last_name: 'Last Name',
  email: 'Email',
  phone: 'Phone',
};

export default function DeskDisplayPairControl({
  link,
  feedback,
  canRequestSelfie,
  selfieRequested,
  onRequestSelfie,
  onCancelSelfie,
}) {
  const [open, setOpen] = useState(false);
  if (!link || !link.deskId) return null;
  const { paired, pending, busy, error } = link;

  return (
    <div className="px-4 pt-3" data-testid="desk-display-pair-control">
      <SatinPanel depth="inset" className="p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F2F7FF]">
            <Tablet className="w-3.5 h-3.5 text-[#F2F7FF]" />
            Counter Screen
            <span
              data-testid="desk-display-status"
              className={`ml-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${paired ? 'bg-[#2D53D3]/20 text-[#F2F7FF]' : 'bg-[#132A42] text-[#BDD0E2]'}`}
            >
              {paired ? 'Paired' : 'Not Paired'}
            </span>
          </span>
          <SatinButton
            variant="ghost"
            size="sm"
            type="button"
            data-testid="desk-display-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="px-2 py-1 text-[11px]"
          >
            {open ? 'Hide' : (paired ? 'Manage' : 'Pair')}
          </SatinButton>
        </div>

        {open && (
          <div className="space-y-2">
            {!paired && !pending && (
              <SatinButton
                variant="primary"
                size="sm"
                type="button"
                disabled={busy}
                data-testid="desk-display-create-code"
                onClick={link.createCode}
                className="w-full justify-center"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                Pair Counter Screen
              </SatinButton>
            )}
            {!paired && pending && (
              <div className="text-center space-y-1" data-testid="desk-display-pending">
                <p className="text-[11px] text-[#BDD0E2]">On The Counter iPad Open commander.smarter.poker/commander/desk-display And Enter This Code</p>
                <p className="text-2xl font-mono font-bold tracking-[0.3em] text-[#F2F7FF]" data-testid="desk-display-code">
                  {pending.code}
                </p>
                <p className="text-[10px] text-[#9FB3C8]">Code Works Once And Expires In 10 Minutes</p>
                <SatinButton variant="ghost" size="sm" type="button" disabled={busy} onClick={link.createCode} className="px-2 py-1 text-[11px]">
                  New Code
                </SatinButton>
              </div>
            )}
            {paired && (
              <SatinButton
                variant="danger"
                size="sm"
                type="button"
                disabled={busy}
                data-testid="desk-display-unpair"
                onClick={link.unpair}
                className="w-full justify-center"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unplug className="w-3.5 h-3.5" />}
                Unpair Counter Screen
              </SatinButton>
            )}
            {error && <p role="alert" className="text-[11px] text-[#FCA5A5]">{error}</p>}
          </div>
        )}

        {paired && canRequestSelfie && (
          selfieRequested ? (
            <SatinButton variant="ghost" size="sm" type="button" data-testid="desk-display-cancel-selfie" onClick={onCancelSelfie} className="w-full justify-center text-[11px]">
              <X className="w-3.5 h-3.5" />
              Stop Selfie On Counter Screen
            </SatinButton>
          ) : (
            <SatinButton variant="secondary" size="sm" type="button" data-testid="desk-display-request-selfie" onClick={onRequestSelfie} className="w-full justify-center text-[11px]">
              <Camera className="w-3.5 h-3.5" />
              Ask For Selfie On Counter Screen
            </SatinButton>
          )
        )}

        {paired && feedback && (
          <div className="space-y-1" data-testid="desk-display-feedback">
            {feedback.detailsConfirmed && (
              <p className="flex items-center gap-1.5 text-[11px] text-[#F2F7FF]">
                <Check className="w-3.5 h-3.5" /> Player Confirmed Name And Contact
              </p>
            )}
            {feedback.flagged && (
              <p role="status" className="flex items-start gap-1.5 text-[11px] text-[#FCA5A5]" data-testid="desk-display-flagged">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                <span>
                  Player Flagged A Correction
                  {feedback.flagged.fields.length > 0 && `: ${feedback.flagged.fields.map((f) => FIELD_LABELS[f] || f).join(', ')}`}
                  {feedback.flagged.note && ` - "${feedback.flagged.note}"`}
                </span>
              </p>
            )}
            {feedback.waiverSigned && (
              <p className="flex items-center gap-1.5 text-[11px] text-[#F2F7FF]" data-testid="desk-display-signed">
                <PenTool className="w-3.5 h-3.5" /> Waiver Signed On Counter Screen
              </p>
            )}
            {feedback.selfieReceived && (
              <p className="flex items-center gap-1.5 text-[11px] text-[#F2F7FF]">
                <Camera className="w-3.5 h-3.5" /> Selfie Received From Counter Screen
              </p>
            )}
          </div>
        )}
      </SatinPanel>
    </div>
  );
}
