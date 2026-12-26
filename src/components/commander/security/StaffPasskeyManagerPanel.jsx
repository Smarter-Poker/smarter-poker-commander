/**
 * Staff FIDO2 / WebAuthn Hardware Passkeys Manager Panel (#18)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - GET  /api/commander/staff/webauthn
 *  - POST /api/commander/staff/webauthn (challenge, register, verify, revoke)
 */
import { useState, useEffect, useCallback } from 'react';
import { KeyRound, ChevronDown, ChevronUp, ShieldCheck, Trash2, Plus, Loader2 } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

function bufferToBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (let i = 0; i < bytes.length; i += 1) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8Array(b64url) {
  const b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return arr;
}

export default function StaffPasskeyManagerPanel({ venueId, currentStaff, onNotify }) {
  const [expanded, setExpanded] = useState(false);
  const [credentials, setCredentials] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('Supervisor TouchID / YubiKey');
  const [statusMsg, setStatusMsg] = useState(null);

  const report = useCallback((type, text) => {
    setStatusMsg({ type, text });
    if (typeof onNotify === 'function') onNotify({ type, text });
  }, [onNotify]);

  const loadCredentials = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    try {
      const res = await commanderFetch(`/api/commander/staff/webauthn?venue_id=${encodeURIComponent(venueId)}`);
      const json = await readJson(res);
      if (res.ok && json?.success) {
        setCredentials(asArray(apiData(json).credentials));
      }
    } catch {
      report('error', 'Could Not Load Registered Hardware Passkeys');
    } finally {
      setLoading(false);
    }
  }, [venueId, report]);

  useEffect(() => {
    if (expanded && venueId) loadCredentials();
  }, [expanded, venueId, loadCredentials]);

  const handleRegisterPasskey = async () => {
    if (!venueId || busy) return;
    if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials?.create) {
      report('error', 'WebAuthn Hardware Passkeys Require HTTPS And A Compatible Browser (TouchID / FaceID / YubiKey)');
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const staffId = currentStaff?.id;
      const chRes = await commanderFetch('/api/commander/staff/webauthn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          staff_id: staffId,
          action: 'challenge',
          purpose: 'register',
        }),
      });
      const chJson = await readJson(chRes);
      if (!chRes.ok || !chJson?.success) {
        report('error', chJson?.error?.message || 'Could Not Mint Passkey Registration Challenge');
        return;
      }
      const ch = apiData(chJson);
      const userBytes = new TextEncoder().encode(String(staffId || 'staff'));

      const created = await navigator.credentials.create({
        publicKey: {
          challenge: base64UrlToUint8Array(ch.challenge),
          rp: { name: 'Smarter.Poker Club Commander', id: ch.rp_id || window.location.hostname },
          user: {
            id: userBytes,
            name: currentStaff?.email || currentStaff?.display_name || 'Supervisor',
            displayName: currentStaff?.display_name || 'Supervisor',
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 }, // ES256
            { type: 'public-key', alg: -257 }, // RS256
          ],
          authenticatorSelection: { userVerification: 'preferred' },
          timeout: 60000,
        },
      });

      if (!created || typeof created.response?.getPublicKey !== 'function') {
        report('error', 'Passkey Enrollment Cancelled Or Browser Does Not Expose SPKI Public Key');
        return;
      }

      const spkiBuffer = created.response.getPublicKey();
      const algCode = typeof created.response.getPublicKeyAlgorithm === 'function'
        ? created.response.getPublicKeyAlgorithm()
        : -7;
      const transports = typeof created.response.getTransports === 'function'
        ? created.response.getTransports()
        : [];

      const regRes = await commanderFetch('/api/commander/staff/webauthn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          staff_id: staffId,
          action: 'register',
          credential_id: created.id,
          public_key_spki: bufferToBase64Url(spkiBuffer),
          algorithm: algCode === -257 ? 'RS256' : 'ES256',
          device_label: deviceLabel.trim() || 'Supervisor Passkey',
          transports,
          challenge: ch.challenge,
          clientDataJSON: bufferToBase64Url(created.response.clientDataJSON),
        }),
      });
      const regJson = await readJson(regRes);
      if (!regRes.ok || !regJson?.success) {
        report('error', regJson?.error?.message || 'Could Not Save Hardware Passkey');
        return;
      }
      report('success', 'Hardware Passkey Registered For Manager & Cage Overrides');
      await loadCredentials();
    } catch (err) {
      report('error', err?.message || 'Passkey Registration Cancelled');
    } finally {
      setBusy(false);
    }
  };

  const handleTestVerify = async () => {
    if (!venueId || busy) return;
    if (typeof window === 'undefined' || !navigator.credentials?.get) {
      report('error', 'WebAuthn Verification Not Available In This Browser');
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
          purpose: 'override',
          action_scope: 'passkey_self_test',
        }),
      });
      const chJson = await readJson(chRes);
      if (!chRes.ok || !chJson?.success) {
        report('error', chJson?.error?.message || 'Could Not Start Passkey Verification');
        return;
      }
      const ch = apiData(chJson);
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToUint8Array(ch.challenge),
          rpId: ch.rp_id || window.location.hostname,
          userVerification: 'preferred',
          timeout: 60000,
        },
      });
      if (!assertion) return;

      const verRes = await commanderFetch('/api/commander/staff/webauthn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'verify',
          purpose: 'override',
          assertion: {
            credential_id: assertion.id,
            authenticatorData: bufferToBase64Url(assertion.response.authenticatorData),
            clientDataJSON: bufferToBase64Url(assertion.response.clientDataJSON),
            signature: bufferToBase64Url(assertion.response.signature),
          },
        }),
      });
      const verJson = await readJson(verRes);
      if (!verRes.ok || !verJson?.success) {
        report('error', verJson?.error?.message || 'Passkey Assertion Verification Failed');
        return;
      }
      const d = apiData(verJson);
      report('success', `Verified Passkey For ${d.staff?.display_name || 'Supervisor'} (SignCount: ${d.sign_count})`);
      await loadCredentials();
    } catch (err) {
      report('error', err?.message || 'Passkey Verification Cancelled');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (cred) => {
    if (!venueId || busy) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/staff/webauthn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'revoke',
          id: cred.id,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        report('error', json?.error?.message || 'Could Not Revoke Passkey');
        return;
      }
      report('success', `Revoked Passkey: ${cred.device_label}`);
      await loadCredentials();
    } catch {
      report('error', 'Network Error Revoking Passkey');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="staff-passkey-manager-panel" className="rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#F2F7FF]">FIDO2 / WebAuthn Hardware Passkeys (TouchID / FaceID / YubiKey)</h2>
            <p className="text-xs text-[#9FB3C8]">
              Cryptographic Hardware Passkeys For Manager Overrides, Cage Dual-Custody, And Two-Person Shift Handoffs.
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
        >
          {expanded ? 'Hide Passkeys' : 'Manage Passkeys'}
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </SatinButton>
      </div>

      {expanded && (
        <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
          {statusMsg && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                statusMsg.type === 'error'
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={deviceLabel}
              onChange={(e) => setDeviceLabel(e.target.value)}
              placeholder="Passkey Label (E.g. Pit iPad TouchID / YubiKey 5C)"
              className="flex-1 min-w-[200px] h-10 px-3 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-xs text-[#F2F7FF]"
            />
            <SatinButton
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={handleRegisterPasskey}
              className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Enroll Hardware Passkey
            </SatinButton>
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={busy || credentials.length === 0}
              onClick={handleTestVerify}
              className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Test Assertion
            </SatinButton>
          </div>

          {loading ? (
            <div className="py-4 text-center text-xs text-[#9FB3C8]">Loading Registered Passkeys...</div>
          ) : credentials.length === 0 ? (
            <div className="text-xs text-[#9FB3C8]">No Active FIDO2 / WebAuthn Passkeys Registered Yet.</div>
          ) : (
            <div className="space-y-1.5">
              {credentials.map((cred) => (
                <SatinPanel key={cred.id} depth="row" className="rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <strong className="text-[#F2F7FF]">{cred.device_label}</strong>
                    <span className="text-[#9FB3C8]">
                      {' · '}
                      {cred.algorithm} · SignCount {cred.sign_count ?? 0}
                      {cred.last_used_at ? ` · Last Used ${new Date(cred.last_used_at).toLocaleString()}` : ''}
                    </span>
                  </div>
                  <SatinButton
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleRevoke(cred)}
                    className="min-h-[44px] px-2.5 text-xs font-semibold flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Revoke
                  </SatinButton>
                </SatinPanel>
              ))}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
