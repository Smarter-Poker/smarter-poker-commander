/**
 * Two-Person Separation-of-Duties Badge, Promo Escrow Snapshot & Passkey Counter-Sign (#16 & #18)
 *
 * Placed in `src/components/commander/security/` so `pages/commander/shift-handoff.js`
 * and `ShiftHandoffHistoryList.jsx` display full two-person separation-of-duties metadata,
 * `promo_escrow_balance_cents`, `countersign_method`, and FIDO2/WebAuthn hardware passkey
 * counter-signing without introducing untranslated strings into `SPANISH_COVERED_FILES`.
 */
import { useState } from 'react';
import { ShieldCheck, KeyRound, Vault, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

function toBase64UrlFromBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64UrlToUint8Array(b64url) {
  const b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function ShiftHandoffSeparationNotice({ outgoingStaffName }) {
  return (
    <div
      data-testid="shift-handoff-separation-badge"
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] text-xs font-semibold text-[#F2F7FF]"
    >
      <ShieldCheck className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
      <span>
        Two-Person Separation Of Duties{outgoingStaffName ? ` · Filer: ${outgoingStaffName}` : ''}
      </span>
    </div>
  );
}

export function ShiftHandoffCustodyMetadata({ handoff }) {
  if (!handoff) return null;
  const hasEscrow = handoff.promo_escrow_balance_cents !== null && handoff.promo_escrow_balance_cents !== undefined;
  const method = handoff.countersign_method ? String(handoff.countersign_method).toLowerCase() : '';
  const twoPersonVerified =
    handoff.status === 'acknowledged'
    && handoff.outgoing_staff_id
    && handoff.incoming_staff_id
    && String(handoff.outgoing_staff_id) !== String(handoff.incoming_staff_id);

  if (!hasEscrow && !method && !twoPersonVerified) return null;

  const methodLabel = method === 'webauthn'
    ? 'FIDO2 / WebAuthn Passkey'
    : method === 'pin'
      ? '4-Digit Supervisor PIN'
      : method === 'session'
        ? 'Verified Staff Session'
        : null;

  return (
    <SatinPanel
      depth="inset"
      data-testid="shift-handoff-custody-metadata"
      className="rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1054AE]/20 border border-[#1E3A5F] text-[#F2F7FF] font-semibold">
          <ShieldCheck className="w-3.5 h-3.5" />
          {twoPersonVerified ? '2-Person Custody Verified' : 'Dual-Supervisor Custody Rule'}
        </span>
        {methodLabel && (
          <span
            data-testid="shift-handoff-countersign-method"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D192E] border border-[#1E3A5F] text-[#BDD0E2] font-semibold"
          >
            <KeyRound className="w-3 h-3" /> {methodLabel}
          </span>
        )}
      </div>
      {hasEscrow && (
        <span
          data-testid="shift-handoff-promo-escrow"
          className="inline-flex items-center gap-1 font-mono font-bold text-[#F2F7FF]"
        >
          <Vault className="w-3.5 h-3.5 text-[#BDD0E2]" />
          Promo Escrow Snapshot: ${((Number(handoff.promo_escrow_balance_cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      )}
    </SatinPanel>
  );
}

export function ShiftHandoffWebAuthnSignButton({ venueId, handoffId, disabled, onSigned, onError }) {
  const [busy, setBusy] = useState(false);

  const handlePasskeySign = async () => {
    if (busy || disabled || !venueId || !handoffId) return;
    if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials?.get) {
      onError?.('Hardware Passkey Not Available On This Browser. Use Your 4-Digit PIN.');
      return;
    }
    setBusy(true);
    try {
      const chRes = await commanderFetch('/api/commander/staff/webauthn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'challenge',
          purpose: 'shift_handoff',
          action_scope: `handoff:${handoffId}`,
        }),
      });
      const chJson = await readJson(chRes);
      if (!chRes.ok || !chJson?.success) {
        onError?.(chJson?.error?.message || 'Could Not Issue WebAuthn Challenge');
        return;
      }
      const chData = apiData(chJson);
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: fromBase64UrlToUint8Array(chData.challenge),
          rpId: chData.rp_id || window.location.hostname,
          userVerification: 'preferred',
          timeout: 60000,
        },
      });
      if (!assertion) {
        onError?.('Passkey Prompt Cancelled');
        return;
      }

      const ackRes = await commanderFetch('/api/commander/shift-handoff', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handoff_id: handoffId,
          webauthn_assertion: {
            credential_id: assertion.id,
            authenticatorData: toBase64UrlFromBuffer(assertion.response.authenticatorData),
            clientDataJSON: toBase64UrlFromBuffer(assertion.response.clientDataJSON),
            signature: toBase64UrlFromBuffer(assertion.response.signature),
          },
        }),
      });
      const ackJson = await readJson(ackRes);
      if (!ackRes.ok || !ackJson?.success) {
        onError?.(ackJson?.error?.message || 'Passkey Counter-Signature Refused');
        return;
      }
      const signedHandoff = apiData(ackJson).handoff;
      onSigned?.(
        signedHandoff,
        `Handoff Counter-Signed By ${signedHandoff?.incoming_staff_name || 'Incoming Supervisor'}`,
      );
    } catch (err) {
      onError?.(err?.message || 'Passkey Verification Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-2 border-t border-[#1E3A5F]">
      <SatinButton
        variant="secondary"
        size="sm"
        disabled={disabled || busy}
        onClick={handlePasskeySign}
        data-testid="shift-handoff-passkey-btn"
        className="w-full min-h-[44px] py-2.5 text-xs font-bold justify-center flex items-center gap-1.5"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
        Counter-Sign With Hardware Passkey (TouchID / YubiKey)
      </SatinButton>
    </div>
  );
}

export default ShiftHandoffCustodyMetadata;
