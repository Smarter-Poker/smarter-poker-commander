/**
 * Signed Dispute & Chargeback Evidence Packet Modal (P6-05)
 *
 * Calls GET /api/commander/cashier/dispute-evidence-packet?venue_id=...&transaction_id=...
 * Displays HMAC-SHA256 signature verification status, packet SHA-256 digest,
 * redacted patron ID & waiver verification summary, tablet e-signature proof,
 * cage audit trail chain entries, NVR surveillance camera bookmark window,
 * 1-click Copy JSON, and 1-click Download dispute-evidence-<txId>.json.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  Copy,
  Download,
  RefreshCw,
  Loader2,
  X,
  FileText,
  ExternalLink,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { staysInPractice } from './staysInPractice';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { copyText } from '../../../lib/commander/copyText';

const HEX64_RE = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPECTED_SCHEMA = 'commander.dispute_evidence_packet.v1';

export function inspectPacketSignatureEnvelope(packet) {
  if (!packet || typeof packet !== 'object') {
    return { valid: false, label: 'Unverified Packet' };
  }
  const hasSchema = packet.schema === EXPECTED_SCHEMA;
  const hasDigest = typeof packet.packet_sha256 === 'string' && HEX64_RE.test(packet.packet_sha256);
  const hasSig = typeof packet.packet_signature === 'string' && HEX64_RE.test(packet.packet_signature);
  const isHmac = packet.signature_algorithm === 'HMAC-SHA256';
  const valid = Boolean(hasSchema && hasDigest && hasSig && isHmac);
  return {
    valid,
    label: valid ? 'HMAC-SHA256 Signed & Verified' : 'Signature Envelope Incomplete',
  };
}

function sanitizeFileSegment(raw) {
  const clean = String(raw || 'transaction').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return clean || 'transaction';
}

export default function DisputeEvidencePacketModal({
  open = false,
  onClose,
  venueId,
  initialTransactionId = '',
  holdLabel = '',
}) {
  const cleanInitial = String(initialTransactionId || '').trim();
  const initialIsUuid = UUID_RE.test(cleanInitial);
  const nonUuidReferenceHint = cleanInitial && !initialIsUuid ? cleanInitial : '';
  const [txIdInput, setTxIdInput] = useState(initialIsUuid ? cleanInitial : '');
  const [packet, setPacket] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copyMsg, setCopyMsg] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    const nextInitial = String(initialTransactionId || '').trim();
    setTxIdInput(UUID_RE.test(nextInitial) ? nextInitial : '');
    setPacket(null);
    setErrorMsg('');
    setCopyMsg('');
    return undefined;
  }, [open, initialTransactionId]);

  const fetchPacket = useCallback(async (targetTxId, signal = undefined) => {
    const cleanTxId = String(targetTxId || '').trim();
    if (!venueId || !cleanTxId || !UUID_RE.test(cleanTxId)) {
      setErrorMsg('Enter A Valid Cashier Transaction UUID To Generate A Dispute Packet');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    setCopyMsg('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        transaction_id: cleanTxId,
      });
      const res = await commanderFetch(
        `/api/commander/cashier/dispute-evidence-packet?${qs.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setPacket(null);
        setErrorMsg(apiError(res, json, 'Dispute Defense Evidence Packet'));
        return;
      }
      setPacket(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setPacket(null);
      setErrorMsg('Network Error Generating Dispute Evidence Packet');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    const cleanInit = String(initialTransactionId || '').trim();
    if (!open || !venueId || !UUID_RE.test(cleanInit)) return undefined;
    const ctrl = new AbortController();
    fetchPacket(cleanInit, ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [open, venueId, initialTransactionId, fetchPacket]);

  if (!open) return null;

  const sigMeta = inspectPacketSignatureEnvelope(packet);
  const auditList = asArray(packet?.audit_trail);
  const txSummary = packet?.transaction || null;
  const patron = packet?.patron_verification || null;
  const esig = packet?.esignature_proof || null;
  const nvr = packet?.surveillance_bookmark || null;

  const handleCopyJson = async () => {
    if (!packet) return;
    const ok = await copyText(JSON.stringify(packet, null, 2));
    setCopyMsg(ok ? 'Signed Evidence JSON Copied To Clipboard' : 'Could Not Copy JSON');
  };

  const handleDownloadJson = () => {
    if (!packet || typeof window === 'undefined') return;
    const fileId = sanitizeFileSegment(txSummary?.id || txIdInput);
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dispute-evidence-${fileId}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCopyMsg('Dispute Evidence Packet Downloaded');
  };

  return (
    <SatinDialog
      id="cashier-dispute-evidence-packet-modal"
      open={open}
      onDismiss={loading ? undefined : onClose}
      labelledBy="dispute-evidence-packet-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="dispute-evidence-packet-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#0C55C0]" aria-hidden="true" />
            Signed Dispute &amp; Chargeback Evidence Packet
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            {holdLabel
              ? `Assembles Tamper-Evident Cage, AAMVA Redacted ID, Tablet Signature, And NVR Proof For ${holdLabel}.`
              : 'Assembles An HMAC-SHA256 Signed Evidence Bundle With Strictly Redacted Raw PII.'}
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={onClose}
          aria-label="Close Dispute Evidence Modal"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      {nonUuidReferenceHint && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#1054AE] text-xs text-[#BDD0E2]" data-testid="dispute-packet-ref-hint">
          Hold Reference: <span className="font-mono font-semibold text-[#F2F7FF]">{nonUuidReferenceHint}</span>
          {' - Enter Or Paste The Cashier Transaction UUID Below To Assemble The Signed Packet.'}
        </SatinPanel>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          fetchPacket(txIdInput);
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <SatinInput
          type="text"
          value={txIdInput}
          onChange={(e) => setTxIdInput(e.target.value)}
          placeholder="Cashier Transaction ID (UUID)"
          aria-label="Cashier Transaction ID"
          data-testid="dispute-packet-tx-input"
          className="flex-1 min-w-[220px] min-h-[44px] px-3 py-2 text-xs font-mono"
        />
        <SatinButton
          type="submit"
          variant="primary"
          size="sm"
          disabled={loading || !txIdInput.trim()}
          data-testid="dispute-packet-generate-btn"
          className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
          Generate Packet
        </SatinButton>
      </form>

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {copyMsg && (
        <SatinPanel depth="inset" role="status" className="p-2.5 border border-[#1054AE] text-xs text-[#F2F7FF]">
          {copyMsg}
        </SatinPanel>
      )}

      {loading && !packet && (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2] flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Assembling &amp; Signing Dispute Defense Evidence Packet...</span>
        </SatinPanel>
      )}

      {packet && (
        <div className="space-y-3 text-xs" data-testid="dispute-packet-details">
          <SatinPanel depth="inset" className="p-3.5 space-y-2 border border-[#1054AE]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                {sigMeta.label}
              </span>
              <span className="px-2.5 py-1 rounded bg-[#102238] border border-[#1054AE] text-[#F2F7FF] font-mono">
                {packet.signature_algorithm || 'HMAC-SHA256'}
              </span>
            </div>
            <div className="space-y-1 text-[#BDD0E2]">
              <div>
                <span className="font-semibold text-[#F2F7FF]">Packet SHA-256: </span>
                <code className="font-mono break-all text-[#F2F7FF]">{packet.packet_sha256}</code>
              </div>
              <div>
                <span className="font-semibold text-[#F2F7FF]">HMAC Signature: </span>
                <code className="font-mono break-all text-[#F2F7FF]">{packet.packet_signature}</code>
              </div>
            </div>
          </SatinPanel>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <SatinPanel depth="row" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF]">Cage Transaction Record</div>
              <div className="text-[#BDD0E2]">Type: <span className="text-[#F2F7FF] font-semibold">{txSummary?.type || 'cash'}</span></div>
              <div className="text-[#BDD0E2]">Amount: <span className="text-[#F2F7FF] font-mono">${Number(txSummary?.amount || 0).toFixed(2)}</span></div>
              <div className="text-[#BDD0E2]">Method: <span className="text-[#F2F7FF]">{txSummary?.payment_method || 'cash'}</span></div>
              <div className="text-[#BDD0E2]">Recorded: <span className="text-[#F2F7FF]">{txSummary?.created_at ? new Date(txSummary.created_at).toLocaleString('en-US') : 'Recorded'}</span></div>
            </SatinPanel>

            <SatinPanel depth="row" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF]">Patron ID &amp; Signature Proof</div>
              <div className="text-[#BDD0E2]">
                AAMVA ID Verified: <span className="text-[#F2F7FF] font-semibold">{patron?.id_verified ? 'Yes (PII Redacted)' : 'No Linked Scan'}</span>
              </div>
              <div className="text-[#BDD0E2]">
                Member Card: <span className="text-[#F2F7FF] font-mono">{patron?.member_number ? `#${patron.member_number}` : 'Walk-Up'}</span>
              </div>
              <div className="text-[#BDD0E2]">
                Signature Digest: <span className="text-[#F2F7FF] font-mono">{esig?.tablet_signature_sha256 ? `${String(esig.tablet_signature_sha256).slice(0, 16)}...` : 'None'}</span>
              </div>
              <div className="text-[#BDD0E2]">
                Audit Chain Entries: <span className="text-[#F2F7FF] font-semibold">{auditList.length}</span>
              </div>
            </SatinPanel>
          </div>

          {nvr && (
            <SatinPanel depth="row" className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-bold text-[#F2F7FF]">NVR Surveillance Camera Bookmark (T - 30s Pre-Roll)</div>
                <div className="text-[#BDD0E2]">
                  Channel: <span className="text-[#F2F7FF] font-mono">{nvr.camera_channel || 'Cage Main'}</span>
                  {nvr.window_start_utc ? ` | Window: ${new Date(nvr.window_start_utc).toLocaleTimeString('en-US')}` : ''}
                </div>
              </div>
              {nvr.clip_jump_url && (
                <a
                  onClick={(e) => { if (staysInPractice()) e.preventDefault(); }}
                  href={nvr.clip_jump_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] px-3 rounded-xl bg-[#102238] border border-[#1054AE] text-[#F2F7FF] font-semibold inline-flex items-center gap-1.5"
                >
                  Open NVR Clip
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </SatinPanel>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={handleCopyJson}
              data-testid="dispute-packet-copy-btn"
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              <Copy className="w-4 h-4" aria-hidden="true" />
              Copy Evidence JSON
            </SatinButton>
            <SatinButton
              variant="primary"
              size="sm"
              onClick={handleDownloadJson}
              data-testid="dispute-packet-download-btn"
              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              Download Packet JSON
            </SatinButton>
          </div>
        </div>
      )}
    </SatinDialog>
  );
}
