/**
 * Owner-Only PIN-Gated GDPR / CCPA Lawful Data Erasure Modal (P6-06)
 *
 * Calls POST /api/commander/compliance/lawful-erasure
 * Strictly gated to `owner` role with live 4-6 digit `owner_pin`, explicit
 * confirmation checkbox, legal basis, legal request reference, and reason.
 * Clearly distinguishes scrubbed PII vs 7-year retained CTR / W-2G / cage ledger
 * and signed `lawful_erasure_tombstone` hash-chain audit records.
 */
import { useState, useEffect } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Lock,
  CheckCircle2,
  Copy,
  Loader2,
  X,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton } from '../shared/Satin';
import { SatinInput, SatinSelect, SatinTextarea } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { copyText } from '../../../lib/commander/copyText';

const LEGAL_BASIS_OPTIONS = [
  { value: 'ccpa', label: 'CCPA Consumer Deletion Request' },
  { value: 'gdpr', label: 'GDPR Article 17 Right To Erasure' },
  { value: 'court_order', label: 'Verified Court Order' },
  { value: 'statutory_request', label: 'Statutory Privacy Request' },
  { value: 'regulatory_directive', label: 'Gaming Regulatory Directive' },
];

const SCRUBBED_ITEMS = [
  'Full Name (Replaced With REDACTED ERASURE), Email, Phone, And Physical Address',
  'Date Of Birth, Government ID Number, Issuing State, And Expiration Date',
  'Stored Front/Back ID Scan Images And Signed Waiver Signature Files',
  'Active & Historical Member QR Codes, Mobile Wallet Push Tokens, And Pre-Fills',
  'Patron Notes, Host Alerts, Guest Pass Names, And Message Delivery Logs',
];

const RETAINED_7_YEAR_ITEMS = [
  '7-Year Title 31 CTR, MTL, And SAR Regulatory Filings (31 CFR 1021)',
  '7-Year IRS Form W-2G And Form 5754 Tax Withholding Records',
  'Immutable Cashier Cage Ledger Balances & Transaction Amounts (Member UUID Preserved)',
  'Signed HMAC-SHA256 Lawful Erasure Tombstone In Tamper-Evident Audit Hash Chain',
];

const PIN_RE = /^\d{4,6}$/;

export default function LawfulErasureModal({
  open = false,
  onClose,
  venueId,
  member,
  staffRole = '',
  onErased,
}) {
  const [legalBasis, setLegalBasis] = useState('ccpa');
  const [legalReference, setLegalReference] = useState('');
  const [reason, setReason] = useState('');
  const [ownerPin, setOwnerPin] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [tombstoneResult, setTombstoneResult] = useState(null);
  const [copiedDigest, setCopiedDigest] = useState(false);

  const resolvedRole = String(staffRole || getStaffData()?.role || '').trim().toLowerCase();
  const isOwner = resolvedRole === 'owner';

  useEffect(() => {
    if (!open) return undefined;
    setLegalBasis('ccpa');
    setLegalReference('');
    setReason('');
    setOwnerPin('');
    setConfirmed(false);
    setErrorMsg('');
    setTombstoneResult(null);
    setCopiedDigest(false);
    return undefined;
  }, [open, member?.id]);

  if (!open) return null;

  const memberName = [member?.first_name, member?.last_name].filter(Boolean).join(' ').trim()
    || member?.player_name
    || member?.name
    || 'Selected Member';
  const memberId = member?.id ? String(member.id) : '';

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!isOwner) {
      setErrorMsg('Only A Venue Owner May Authorize Lawful Data Erasure');
      return;
    }
    if (!venueId || !memberId) {
      setErrorMsg('Valid Venue And Member ID Are Required');
      return;
    }
    const cleanRef = legalReference.trim();
    if (cleanRef.length < 3) {
      setErrorMsg('Enter A Legal Request Reference Or Case Number');
      return;
    }
    const cleanReason = reason.trim();
    if (cleanReason.length < 10) {
      setErrorMsg('Erasure Reason Must Be At Least 10 Characters');
      return;
    }
    if (!confirmed) {
      setErrorMsg('Confirm Permanent PII Redaction Before Proceeding');
      return;
    }
    const cleanPin = ownerPin.replace(/\D/g, '');
    if (!PIN_RE.test(cleanPin)) {
      setErrorMsg('Enter Your Live 4-6 Digit Owner PIN');
      return;
    }

    const composedReason = `[Ref: ${cleanRef}] ${cleanReason}`.slice(0, 1000);

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/compliance/lawful-erasure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          member_id: memberId,
          legal_basis: legalBasis,
          reason: composedReason,
          owner_pin: cleanPin,
        }),
      });
      const json = await readJson(res);
      setOwnerPin('');
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Lawful Data Erasure'));
        return;
      }
      const payload = apiData(json);
      setTombstoneResult(payload);
      if (typeof onErased === 'function') {
        onErased(payload);
      }
    } catch {
      setOwnerPin('');
      setErrorMsg('Network Error Processing Lawful Data Erasure');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinDialog
      id="compliance-lawful-erasure-modal"
      open={open}
      tone="danger"
      disableEscape={submitting}
      onDismiss={submitting ? undefined : onClose}
      labelledBy="lawful-erasure-modal-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="lawful-erasure-modal-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-[#EF4444]" aria-hidden="true" />
            GDPR / CCPA Lawful Data Erasure (Owner PIN Required)
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Target Patron: <span className="font-semibold text-[#F2F7FF]">{memberName}</span>
            {member?.member_number ? ` (#${member.member_number})` : ''}
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Lawful Erasure Modal"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      {!isOwner ? (
        <SatinPanel depth="inset" role="alert" className="p-4 border border-[#EF4444] text-xs text-[#F2F7FF] space-y-1">
          <div className="font-bold text-[#EF4444]">Owner Authorization Strictly Required</div>
          <p className="text-[#BDD0E2]">
            Lawful Data Erasure Is Restricted Exclusively To Verified Venue Owners With Live Owner PIN Custody.
          </p>
        </SatinPanel>
      ) : tombstoneResult ? (
        <div className="space-y-3 text-xs" data-testid="lawful-erasure-receipt">
          <SatinPanel depth="inset" className="p-4 border border-[#1054AE] space-y-2">
            <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              Member PII Lawfully Redacted &amp; Audit Tombstone Signed
            </div>
            <div className="text-[#BDD0E2]">
              Redacted Fields ({asArray(tombstoneResult?.tombstone?.redacted_fields).length}):{' '}
              <span className="text-[#F2F7FF] font-mono">
                {asArray(tombstoneResult?.tombstone?.redacted_fields).join(', ')}
              </span>
            </div>
            <div className="text-[#BDD0E2]">
              Tombstone SHA-256:{' '}
              <code className="font-mono break-all text-[#F2F7FF]">
                {tombstoneResult?.tombstone?.tombstone_sha256}
              </code>
            </div>
            <div className="text-[#BDD0E2]">
              HMAC-SHA256 Signature:{' '}
              <code className="font-mono break-all text-[#F2F7FF]">
                {tombstoneResult?.tombstone?.tombstone_signature}
              </code>
            </div>
          </SatinPanel>

          <div className="flex flex-wrap justify-end gap-2">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={async () => {
                const ok = await copyText(JSON.stringify(tombstoneResult.tombstone, null, 2));
                setCopiedDigest(ok);
              }}
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              <Copy className="w-4 h-4" aria-hidden="true" />
              {copiedDigest ? 'Tombstone Receipt Copied' : 'Copy Signed Tombstone'}
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <SatinPanel depth="inset" className="p-3.5 space-y-2 border border-[#EF4444]">
              <div className="font-bold text-[#F2F7FF]">Permanently Scrubbed PII &amp; Files</div>
              <ul className="space-y-1.5 text-[#BDD0E2] list-disc pl-4">
                {SCRUBBED_ITEMS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </SatinPanel>

            <SatinPanel depth="inset" className="p-3.5 space-y-2 border border-[#1054AE]">
              <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                7-Year Statutory Financial &amp; Tax Retention
              </div>
              <ul className="space-y-1.5 text-[#BDD0E2] list-disc pl-4">
                {RETAINED_7_YEAR_ITEMS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </SatinPanel>
          </div>

          {errorMsg && (
            <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </SatinPanel>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="lawful-erasure-basis" className="block font-semibold text-[#BDD0E2]">
                Statutory Legal Basis
              </label>
              <SatinSelect
                id="lawful-erasure-basis"
                value={legalBasis}
                onChange={(e) => setLegalBasis(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              >
                {LEGAL_BASIS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </SatinSelect>
            </div>

            <div className="space-y-1">
              <label htmlFor="lawful-erasure-ref" className="block font-semibold text-[#BDD0E2]">
                Legal Request Reference / Case ID
              </label>
              <SatinInput
                id="lawful-erasure-ref"
                type="text"
                value={legalReference}
                onChange={(e) => setLegalReference(e.target.value)}
                placeholder="DSAR-2026-0041 Or Court Docket #"
                maxLength={120}
                className="w-full min-h-[44px] px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="lawful-erasure-reason" className="block font-semibold text-[#BDD0E2]">
              Verification Notes &amp; Erasure Reason (10 To 1,000 Characters)
            </label>
            <SatinTextarea
              id="lawful-erasure-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Document Identity Verification Steps Completed For This Statutory Erasure Request..."
              maxLength={900}
              className="w-full px-3 py-2 text-xs"
            />
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              data-testid="lawful-erasure-confirm-checkbox"
              className="mt-0.5 w-5 h-5 accent-[#1054AE]"
            />
            <span className="text-[#F2F7FF] leading-relaxed">
              I Confirm Identity Verification Is Complete. Scrubbing Personal Data &amp; ID Images Is Irreversible While 7-Year CTR, W-2G, Cage Ledger, And Signed Tombstone Records Remain Retained By Law.
            </span>
          </label>

          <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
            <label htmlFor="lawful-erasure-pin" className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              Live Owner PIN Verification (4 To 6 Digits)
            </label>
            <SatinInput
              id="lawful-erasure-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={ownerPin}
              onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="Enter 4-6 Digit Owner PIN"
              data-testid="lawful-erasure-pin-input"
              className="w-full min-h-[44px] px-3 py-2 text-xs font-mono"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="danger"
              size="sm"
              disabled={submitting || !confirmed}
              data-testid="lawful-erasure-submit-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldAlert className="w-4 h-4" aria-hidden="true" />}
              Execute Lawful Erasure
            </SatinButton>
          </div>
        </form>
      )}
    </SatinDialog>
  );
}
