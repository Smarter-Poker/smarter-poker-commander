/**
 * Public Tamper-Evident Receipt Verification Page
 * /commander/verify-receipt?t=<signed_token>
 *
 * Allows players, cashiers, and gaming regulators to scan or paste a signed
 * payout slip or comp voucher verification token and verify live authenticity
 * against the authoritative room ledger and hash-chained audit trail without
 * exposing sensitive player PII.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/router';
import dynamic from 'next/dynamic';
import { seatSlipReferenceFromHash } from '../../src/lib/commander/seatSlipLink';
import SEOHead from '../../src/components/seo/SEOHead';
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Search,
  RefreshCw,
  Loader2,
  CheckCircle2,
  XCircle,
  Lock,
} from 'lucide-react';
import { SatinButton, SatinPanel } from '../../src/components/commander/shared/Satin';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import {
  attachWindowHardwareWedge,
  extractReceiptVerifyToken,
  HARDWARE_SCAN_EVENT,
  isReceiptVerifyScan,
} from '../../src/lib/commander/hardwareWedge';
import { formatClientDateTime } from '../../src/hooks/useClientNow';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';

const KIND_LABELS = {
  hh: 'High Hand Payout',
  award: 'Promotion Award',
  comp: 'Comp Voucher',
  drawing: 'Promotional Drawing',
};

const KIND_LEDGER_ROUTES = {
  hh: { href: '/commander/high-hands', label: 'Open High Hands Ledger' },
  award: { href: '/commander/promotions', label: 'Open Promotions Ledger' },
  drawing: { href: '/commander/promotions', label: 'Open Promotions Ledger' },
  comp: { href: '/commander/comps', label: 'Open Comps Ledger' },
};

const SUPERVISOR_ROLES = new Set(['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier']);

function formatUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatStatus(status) {
  const clean = String(status || 'unknown').trim().toLowerCase();
  const map = {
    paid: 'Paid',
    verified: 'Verified',
    approved: 'Approved',
    pending: 'Pending',
    active: 'Active',
    completed: 'Completed',
    redeem: 'Redeemed',
    award: 'Issued',
    void: 'Voided',
    voided: 'Voided',
    rejected: 'Rejected',
    cancelled: 'Cancelled',
    expired: 'Expired',
    denied: 'Denied',
    not_found: 'Record Not Found',
  };
  return map[clean] || clean.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const SeatSlipVerificationPanel = dynamic(() => import('../../src/components/commander/tournaments/SeatSlipVerificationPanel'));

export default function VerifyReceiptPage() {
  const router = useRouter();
  const [seatSlipReference, setSeatSlipReference] = useState('');
  useEffect(() => {
    const applyHash = () => setSeatSlipReference(seatSlipReferenceFromHash(window.location.hash));
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
  }, []);
  const [tokenInput, setTokenInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState(null);
  const [supervisorStaff, setSupervisorStaff] = useState(null);
  const [reprinting, setReprinting] = useState(false);

  // Detect optional signed staff session on client only (public view remains 100% masked/read-only)
  useEffect(() => {
    try {
      const sessionStr = getStaffSession();
      const staff = getStaffData();
      const role = String(staff?.role || '').toLowerCase();
      if (sessionStr && staff?.venue_id && SUPERVISOR_ROLES.has(role)) {
        setSupervisorStaff(staff);
      } else {
        setSupervisorStaff(null);
      }
    } catch {
      setSupervisorStaff(null);
    }
  }, []);

  const handleSupervisorReprint = async () => {
    if (!result || reprinting) return;
    setReprinting(true);
    try {
      const { buildActionReceiptsHtml, buildThermalReceiptsForJob, autoPrintReceipt } = await import(
        '../../src/lib/commander/receiptTemplates'
      );
      const token = String(tokenInput || '').trim();
      const receipt = {
        action_type: result.kind || 'receipt',
        venue_name: result.venue_name || 'Poker Room',
        venue_logo_url: result.venue_logo_url,
        player_name: result.recipient_masked || 'Verified Recipient',
        amount: Number(result.amount || 0),
        receipt_label: result.receipt_label || KIND_LABELS[result.kind] || 'Verified Receipt',
        verification_token: token,
        verification_url: typeof window !== 'undefined' && token
          ? `${window.location.origin}/commander/verify-receipt?t=${encodeURIComponent(token)}`
          : '',
        audit_hash_prefix: result.audit_hash_prefix || '',
        reprint: true,
        timestamp: result.issued_at || new Date().toISOString(),
      };
      const thermal = buildThermalReceiptsForJob({ job_type: 'custom', payload: { receipts: [receipt] } });
      await autoPrintReceipt({
        html: buildActionReceiptsHtml([receipt]),
        thermalReceipts: thermal,
        title: `Verified Receipt Reprint - ${receipt.receipt_label}`,
        isReprint: true,
        openDrawer: false,
      });
    } catch { /* ignore */ }
    finally {
      setReprinting(false);
    }
  };

  const verifyToken = useCallback(async (rawToken, signal) => {
    const clean = extractReceiptVerifyToken(rawToken) || String(rawToken || '').trim();
    if (!clean) {
      setResult(null);
      setErrorMsg('');
      return;
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch(
        `/api/commander/public/verify-receipt?t=${encodeURIComponent(clean)}`,
        signal ? { signal, cache: 'no-store' } : { cache: 'no-store' }
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || json?.success === false) {
        setResult(null);
        setErrorMsg(
          json?.error?.message
          || (typeof json?.error === 'string' ? json.error : '')
          || 'Invalid Or Tampered Verification Token'
        );
        return;
      }
      setResult(apiData(json));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setResult(null);
      setErrorMsg('Unable To Reach Verification Service. Please Try Again.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  const activeCtrlRef = useRef(null);

  useEffect(() => {
    if (!router.isReady) return undefined;
    const rawT = router.query.t ?? router.query.token;
    const rawParam = Array.isArray(rawT) ? rawT[0] : rawT;
    const clean = String(rawParam || '').trim();
    if (!clean) return undefined;
    setTokenInput(clean);
    if (activeCtrlRef.current) activeCtrlRef.current.abort();
    const controller = new AbortController();
    activeCtrlRef.current = controller;
    verifyToken(clean, controller.signal);
    return () => controller.abort();
  }, [router.isReady, router.query.t, router.query.token, verifyToken]);

  useEffect(() => {
    const triggerVerifiedScan = (parsed) => {
      if (!isReceiptVerifyScan(parsed)) return false;
      const clean = parsed.token;
      setTokenInput(clean);
      const currentT = String(
        (Array.isArray(router.query.t) ? router.query.t[0] : router.query.t) ||
        (Array.isArray(router.query.token) ? router.query.token[0] : router.query.token) ||
        ''
      ).trim();
      if (clean === currentT) {
        if (activeCtrlRef.current) activeCtrlRef.current.abort();
        const ctrl = new AbortController();
        activeCtrlRef.current = ctrl;
        verifyToken(clean, ctrl.signal);
      } else {
        router.replace(
          { pathname: '/commander/verify-receipt', query: { t: clean } },
          undefined,
          { shallow: true }
        );
      }
      return true;
    };

    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      if (triggerVerifiedScan(event?.detail)) {
        event.preventDefault();
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);

    // /commander/verify-receipt is a PUBLIC_SCREEN_ROUTE where CommanderPowerHost does NOT mount,
    // so attach standalone Socket S740 / USB wedge capture directly unless PowerHost is active.
    let detachWedge = window.__commanderPowerHostActive
      ? () => {}
      : attachWindowHardwareWedge({
          onScan: (parsed) => {
            triggerVerifiedScan(parsed);
          },
        });
    const onPowerHostReady = () => {
      detachWedge();
      detachWedge = () => {};
    };
    window.addEventListener('commander-power-host-ready', onPowerHostReady);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
      window.removeEventListener('commander-power-host-ready', onPowerHostReady);
      detachWedge();
    };
  }, [router, verifyToken]);

  const handleSubmit = (e) => {
    e.preventDefault();
    const clean = extractReceiptVerifyToken(tokenInput) || tokenInput.trim();
    if (!clean) {
      setErrorMsg('Enter A Receipt Verification Token');
      setResult(null);
      return;
    }
    const currentT = String(
      (Array.isArray(router.query.t) ? router.query.t[0] : router.query.t) ||
      (Array.isArray(router.query.token) ? router.query.token[0] : router.query.token) ||
      ''
    ).trim();
    if (clean === currentT) {
      if (activeCtrlRef.current) activeCtrlRef.current.abort();
      const ctrl = new AbortController();
      activeCtrlRef.current = ctrl;
      verifyToken(clean, ctrl.signal);
    } else {
      router.replace(
        { pathname: '/commander/verify-receipt', query: { t: clean } },
        undefined,
        { shallow: true }
      );
    }
  };

  if (seatSlipReference) {
    return (
      <>
        <SEOHead title="Verify Tournament Seat Slip | Club Commander" noindex={true} />
        <SeatSlipVerificationPanel key={seatSlipReference} reference={seatSlipReference} />
      </>
    );
  }

  const isAuthentic = Boolean(result?.authentic);
  const isVoided = Boolean(result?.voided);

  return (
    <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] overflow-x-hidden">
      <SEOHead
        title="Verify Receipt | Club Commander"
        description="Verify Tamper-Evident Signed Poker Room Payout Slips And Comp Vouchers Against The Live Audit Ledger."
        noindex={true}
      />

      <header
        className="bg-[#0A1829] border-b border-[#445E77] sticky z-30"
        style={{ top: 'var(--app-header-height, 0px)' }}
      >
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-[#F2F7FF] flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
              <span className="truncate">Receipt Verification</span>
            </h1>
            <p className="text-xs text-[#BDD0E2]">
              Tamper-Evident Payout Slip And Comp Voucher Authenticity Check
            </p>
          </div>
          {tokenInput.trim() && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => verifyToken(tokenInput)}
              disabled={loading}
              className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
            >
              <RefreshCw className={`w-4 h-4 text-[#F2F7FF] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Re-Verify</span>
            </SatinButton>
          )}
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        <SatinPanel depth="raised" className="rounded-2xl p-4 sm:p-5 space-y-3">
          <form onSubmit={handleSubmit} className="space-y-3" data-testid="verify-receipt-form">
            <label htmlFor="receipt-token-input" className="block text-xs font-semibold text-[#BDD0E2]">
              Signed Verification Token
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="receipt-token-input"
                type="text"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste Signed Token From Receipt QR"
                className="flex-1 min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[#132A42] border border-[#445E77] text-sm font-mono text-[#F2F7FF] placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
              />
              <SatinButton
                type="submit"
                variant="primary"
                disabled={loading}
                className="min-h-[44px] px-5 py-2.5 text-sm font-semibold flex items-center justify-center gap-2"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Search className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{loading ? 'Verifying...' : 'Verify Receipt'}</span>
              </SatinButton>
            </div>
          </form>
        </SatinPanel>

        {loading && (
          <SatinPanel depth="raised" className="rounded-2xl p-8 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            <p className="text-sm font-semibold text-[#BDD0E2]">Checking Signature And Live Room Ledger...</p>
          </SatinPanel>
        )}

        {!loading && errorMsg && (
          <SatinPanel
            depth="raised"
            role="alert"
            data-testid="verify-receipt-error"
            className="rounded-2xl p-5 border border-[#DC2626] bg-[#2A0A0A] space-y-2"
          >
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-6 h-6 text-[#FCA5A5] flex-shrink-0" aria-hidden="true" />
              <h2 className="text-base font-bold text-[#FCA5A5]">Verification Failed</h2>
            </div>
            <p className="text-sm text-[#F2F7FF]">{errorMsg}</p>
            <p className="text-xs text-[#BDD0E2]">
              This Receipt Signature Could Not Be Authenticated. Do Not Honor Altered Or Unverified Slips.
            </p>
          </SatinPanel>
        )}

        {!loading && result && (
          <SatinPanel
            depth="raised"
            data-testid="verify-receipt-result"
            className={`rounded-2xl p-5 sm:p-6 space-y-5 border ${
              isAuthentic ? 'border-[#1054AE]' : 'border-[#DC2626]'
            }`}
          >
            <div
              className={`rounded-xl p-4 border flex items-start gap-3 ${
                isAuthentic
                  ? 'bg-[#0D192E] border-[#1054AE]'
                  : 'bg-[#2A0A0A] border-[#DC2626]'
              }`}
            >
              {isAuthentic ? (
                <CheckCircle2 className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
              ) : isVoided ? (
                <AlertTriangle className="w-6 h-6 text-[#FCA5A5] flex-shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <XCircle className="w-6 h-6 text-[#FCA5A5] flex-shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[#FFFFFF]">
                  {isAuthentic
                    ? 'Verified Authentic Receipt'
                    : isVoided
                      ? 'Receipt Voided Or Reversed'
                      : result.amount_mismatch
                        ? 'Amount Mismatch Detected'
                        : 'Receipt Could Not Be Confirmed'}
                </h2>
                <p className="text-xs text-[#BDD0E2] mt-1">
                  {isAuthentic
                    ? 'Cryptographic Signature Matches The Live Authoritative Room Record.'
                    : isVoided
                      ? 'This Receipt Was Voided In The Room Ledger And Is No Longer Valid.'
                      : 'The Live Room Ledger Does Not Match This Receipt Payload.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Poker Room</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">{result.venue_name || 'Poker Room'}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Verified Amount</p>
                <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5">{formatUsd(result.amount)}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Receipt Type</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">
                  {result.receipt_label || KIND_LABELS[result.kind] || 'Room Receipt'}
                </p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Live Ledger Status</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">{formatStatus(result.status)}</p>
              </SatinPanel>
              {result.recipient_masked && (
                <SatinPanel depth="inset" className="rounded-xl p-3.5">
                  <p className="text-xs text-[#9FB3C8]">Recipient (Privacy Masked)</p>
                  <p className="text-sm font-bold text-[#F2F7FF] mt-1">{result.recipient_masked}</p>
                </SatinPanel>
              )}
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Audit Hash Chain Proof</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  <span>
                    {result.audit_chain_seq !== null && result.audit_chain_seq !== undefined
                      ? `Chain Sequence #${result.audit_chain_seq}`
                      : result.audit_chained
                        ? 'Hash Chain Recorded'
                        : 'Pending Chain Sync'}
                  </span>
                </p>
                {result.audit_hash_prefix && (
                  <p className="text-[11px] font-mono text-[#9FB3C8] mt-0.5">
                    SHA-256: {result.audit_hash_prefix}
                  </p>
                )}
              </SatinPanel>
            </div>

            <div className="pt-2 border-t border-[#445E77]/60 flex flex-wrap items-center justify-between gap-2 text-xs text-[#9FB3C8]">
              <span>
                {result.issued_at
                  ? `Recorded ${formatClientDateTime(result.issued_at)}`
                  : 'Authoritative Ledger Check Complete'}
              </span>
              <span>
                {result.verified_at
                  ? `Verified ${formatClientDateTime(result.verified_at)}`
                  : ''}
              </span>
            </div>

            {supervisorStaff && (
              <div
                data-testid="verify-receipt-supervisor-actions"
                className="pt-3 border-t border-[#445E77]/60 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="text-xs font-bold text-[#BDD0E2]">
                  Supervisor Actions ({supervisorStaff.display_name || supervisorStaff.role})
                </span>
                <div className="flex flex-wrap gap-2">
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={reprinting}
                    onClick={handleSupervisorReprint}
                  >
                    {reprinting ? 'Reprinting...' : 'Reprint Verified Slip'}
                  </SatinButton>
                  <SatinButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => router.push((KIND_LEDGER_ROUTES[result.kind] || { href: '/commander/cashier' }).href)}
                  >
                    {(KIND_LEDGER_ROUTES[result.kind] || { label: 'Open Cage Ledger' }).label}
                  </SatinButton>
                  <SatinButton
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => router.push('/commander/reports/staff-activity?tab=audit')}
                  >
                    Inspect Audit Chain
                  </SatinButton>
                </div>
              </div>
            )}
          </SatinPanel>
        )}

        {!loading && !errorMsg && !result && (
          <SatinPanel depth="inset" className="rounded-2xl p-6 text-center space-y-2">
            <ShieldCheck className="w-8 h-8 text-[#F2F7FF] mx-auto" aria-hidden="true" />
            <h2 className="text-base font-bold text-[#F2F7FF]">Scan Or Enter A Signed Receipt QR</h2>
            <p className="text-xs text-[#BDD0E2] max-w-md mx-auto">
              Every Supported Payout Slip And Comp Voucher Carries An HMAC-Signed Verification Link Confirmed Against Live Room Records.
            </p>
          </SatinPanel>
        )}
      </main>
    </div>
  );
}
