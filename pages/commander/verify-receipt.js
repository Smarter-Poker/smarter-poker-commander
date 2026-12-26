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
  Clock,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../../src/components/commander/shared/Satin';
import { SatinInput } from '../../src/components/commander/shared/SatinForms';
import { formatHoursMinutes, formatDeltaMinutes } from '../../src/lib/commander/cardTimeSlip';
import { apiData, readJson } from '../../src/lib/commander/apiShape';
import {
  attachWindowHardwareWedge,
  extractReceiptVerifyToken,
  HARDWARE_SCAN_EVENT,
  isReceiptVerifyScan,
} from '../../src/lib/commander/hardwareWedge';
import { formatClientDateTime } from '../../src/hooks/useClientNow';
import { getStaffData, getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;

const KIND_LABELS = {
  hh: 'High Hand Payout',
  award: 'Promotion Award',
  comp: 'Comp Voucher',
  drawing: 'Promotional Drawing',
  perk: 'Rewards Store Voucher',
};

const KIND_LEDGER_ROUTES = {
  hh: { href: '/commander/high-hands', label: 'Open High Hands Ledger' },
  award: { href: '/commander/promotions', label: 'Open Promotions Ledger' },
  drawing: { href: '/commander/promotions', label: 'Open Promotions Ledger' },
  comp: { href: '/commander/comps', label: 'Open Comps Ledger' },
  perk: { href: '/commander/members', label: 'Open Members' },
};

const SUPERVISOR_ROLES = new Set(['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    issued: 'Issued, Not Yet Used',
    used: 'Used',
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
  const [lookupMode, setLookupMode] = useState('token'); // 'token' | 'card_time'
  const [tokenInput, setTokenInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [result, setResult] = useState(null);
  const [supervisorStaff, setSupervisorStaff] = useState(null);
  const [reprinting, setReprinting] = useState(false);
  const [honoring, setHonoring] = useState(false);
  const [honorMsg, setHonorMsg] = useState('');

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
      if (result.type === 'card_time' && result.receipt) {
        const { printCardTimeSlip } = await import('../../src/lib/commander/cardTimeSlip');
        await printCardTimeSlip(
          result.receipt,
          {
            member_name: result.receipt.member_name,
            member_number: result.receipt.member_number,
          },
          result.venue_name || 'Club Commander',
          result.venue_logo_url || '',
        );
        return;
      }
      const { buildActionReceiptsHtml, buildThermalReceiptsForJob, autoPrintReceipt } = await import(
        '../../src/lib/commander/receiptTemplates'
      );
      const token = String(tokenInput || '').trim();
      const receipt = {
        action_type: result.kind || 'receipt',
        venue_name: result.venue_name || 'Poker Room',
        venue_logo_url: result.venue_logo_url,
        player_name: result.recipient_masked || 'Verified Recipient',
        amount: result.amount_unit === 'points' ? 0 : Number(result.amount || 0),
        receipt_label: (result.receipt_label || KIND_LABELS[result.kind] || 'Verified Receipt')
          + (result.amount_unit === 'points' ? ` (${Number(result.points || 0).toLocaleString()} Points)` : ''),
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

  const verifyToken = useCallback(async (rawInput, signal, modeOverride = null) => {
    const trimmedRaw = String(rawInput || '').trim();
    if (!trimmedRaw) {
      setResult(null);
      setErrorMsg('');
      return;
    }

    const isCardTimeUuid = UUID_RE.test(trimmedRaw);
    const effectiveMode = modeOverride || (isCardTimeUuid ? 'card_time' : lookupMode);
    if (isCardTimeUuid && lookupMode !== 'card_time') {
      setLookupMode('card_time');
    }

    setLoading(true);
    setErrorMsg('');
    try {
      let url;
      const fetchOpts = signal ? { signal, cache: 'no-store' } : { cache: 'no-store' };
      if (effectiveMode === 'card_time') {
        url = `/api/commander/public/verify-receipt?card_time_receipt_id=${encodeURIComponent(trimmedRaw)}`;
        const sessionStr = getStaffSession();
        if (sessionStr) {
          fetchOpts.headers = { 'x-staff-session': sessionStr };
        }
      } else {
        const clean = extractReceiptVerifyToken(trimmedRaw) || trimmedRaw;
        url = `/api/commander/public/verify-receipt?t=${encodeURIComponent(clean)}`;
      }
      const res = await fetch(url, fetchOpts);
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || json?.success === false) {
        setResult(null);
        setErrorMsg(
          json?.error?.message
          || (typeof json?.error === 'string' ? json.error : '')
          || (effectiveMode === 'card_time'
            ? 'Card Time Receipt Could Not Be Verified'
            : 'Invalid Or Tampered Verification Token')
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
  }, [lookupMode]);

  // Single-use rewards store voucher: the desk marks it honoured once, then
  // the live check reads it back as used.
  const handleHonorVoucher = async () => {
    if (!result || result.kind !== 'perk' || !result.redemption_id || honoring) return;
    setHonoring(true);
    setHonorMsg('');
    try {
      const res = await commanderFetch('/api/commander/memberships/loyalty', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-staff-session': getStaffSession() || '' },
        body: JSON.stringify({ action: 'honor_voucher', redemption_id: result.redemption_id, venue_id: supervisorStaff?.venue_id }),
      });
      const json = await readJson(res);
      setHonorMsg(res.ok && json?.success
        ? 'Voucher Marked Used'
        : (typeof json?.error === 'string' ? json.error : 'Voucher Could Not Be Marked Used'));
      await verifyToken(tokenInput, null, 'token');
    } catch {
      setHonorMsg('Network Error. Try Again.');
    } finally {
      setHonoring(false);
    }
  };

  const activeCtrlRef = useRef(null);

  useEffect(() => {
    if (!router.isReady) return undefined;
    const rawCardTime = router.query.card_time_receipt_id;
    const cardTimeParam = String(Array.isArray(rawCardTime) ? rawCardTime[0] : (rawCardTime || '')).trim();
    if (cardTimeParam) {
      setLookupMode('card_time');
      setTokenInput(cardTimeParam);
      if (activeCtrlRef.current) activeCtrlRef.current.abort();
      const controller = new AbortController();
      activeCtrlRef.current = controller;
      verifyToken(cardTimeParam, controller.signal, 'card_time');
      return () => controller.abort();
    }
    const rawT = router.query.t ?? router.query.token;
    const rawParam = Array.isArray(rawT) ? rawT[0] : rawT;
    const clean = String(rawParam || '').trim();
    if (!clean) return undefined;
    const autoMode = UUID_RE.test(clean) ? 'card_time' : 'token';
    setLookupMode(autoMode);
    setTokenInput(clean);
    if (activeCtrlRef.current) activeCtrlRef.current.abort();
    const controller = new AbortController();
    activeCtrlRef.current = controller;
    verifyToken(clean, controller.signal, autoMode);
    return () => controller.abort();
  }, [router.isReady, router.query.t, router.query.token, router.query.card_time_receipt_id, verifyToken]);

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
    const rawTrimmed = tokenInput.trim();
    const isUuid = UUID_RE.test(rawTrimmed);
    const effectiveMode = isUuid ? 'card_time' : lookupMode;
    const clean = effectiveMode === 'card_time'
      ? rawTrimmed
      : (extractReceiptVerifyToken(rawTrimmed) || rawTrimmed);
    if (!clean) {
      setErrorMsg(
        effectiveMode === 'card_time'
          ? 'Enter A Card Time Receipt ID'
          : 'Enter A Receipt Verification Token'
      );
      setResult(null);
      return;
    }
    if (effectiveMode === 'card_time') {
      setLookupMode('card_time');
      const currentCt = String(
        (Array.isArray(router.query.card_time_receipt_id) ? router.query.card_time_receipt_id[0] : router.query.card_time_receipt_id) || ''
      ).trim();
      if (clean === currentCt) {
        if (activeCtrlRef.current) activeCtrlRef.current.abort();
        const ctrl = new AbortController();
        activeCtrlRef.current = ctrl;
        verifyToken(clean, ctrl.signal, 'card_time');
      } else {
        router.replace(
          { pathname: '/commander/verify-receipt', query: { card_time_receipt_id: clean } },
          undefined,
          { shallow: true }
        );
      }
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
      verifyToken(clean, ctrl.signal, 'token');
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
  const isUsedVoucher = result?.kind === 'perk' && Boolean(result?.used);
  const isPoints = result?.amount_unit === 'points';

  return (
    <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] overflow-x-clip">
      <SEOHead
        title="Verify Receipt | Club Commander"
        description="Verify Tamper-Evident Signed Poker Room Payout Slips And Comp Vouchers Against The Live Audit Ledger."
        noindex={true}
      />

      <header
        className="border-b border-[#2F4A64] sticky z-30"
        style={{
          top: 'calc(var(--app-header-height, 0px) + var(--approved-header-safe-top, 0px))',
          backgroundImage: 'var(--sd-navy)',
          boxShadow: 'var(--sd-panel-depth)',
        }}
      >
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl border border-[#46627D] flex items-center justify-center shrink-0"
              style={{ backgroundImage: 'var(--sd-cobalt)', boxShadow: 'var(--sd-key-depth)' }}
            >
              <ShieldCheck className="w-5 h-5 text-[#FFFFFF]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-extrabold text-[#F2F7FF] leading-tight">
                Receipt Verification
              </h1>
              <p className="text-xs text-[#BDD0E2] leading-snug">
                Tamper-Evident Payout Slip And Comp Voucher Authenticity Check
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src={`${STATION_ART_ROOT}/daily-cage-drawer.webp`}
              alt=""
              aria-hidden="true"
              width="44"
              height="44"
              decoding="async"
              className="hidden sm:block w-11 h-11 object-contain"
              style={{ mixBlendMode: 'screen' }}
            />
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
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        <SatinPanel depth="raised" className="rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Receipt Lookup Mode">
            <SatinChip
              selected={lookupMode === 'token'}
              onClick={() => { setLookupMode('token'); setErrorMsg(''); }}
              className="text-xs font-semibold"
            >
              Signed Receipt Token
            </SatinChip>
            <SatinChip
              selected={lookupMode === 'card_time'}
              onClick={() => { setLookupMode('card_time'); setErrorMsg(''); }}
              className="text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              Card Time Receipt ID
            </SatinChip>
          </div>
          <form onSubmit={handleSubmit} className="space-y-3" data-testid="verify-receipt-form">
            <label htmlFor="receipt-token-input" className="block text-xs font-semibold text-[#BDD0E2]">
              {lookupMode === 'card_time'
                ? 'Card Time Receipt ID (Staff Sign-In Required)'
                : 'Signed Verification Token'}
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <SatinInput
                id="receipt-token-input"
                type="text"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={
                  lookupMode === 'card_time'
                    ? 'Receipt ID From Slip'
                    : 'Paste Token Or ID'
                }
                className="flex-1 min-h-[44px] px-3.5 py-2.5 text-sm font-mono"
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
            className="rounded-2xl p-5"
          >
            <div className="rounded-xl p-4 bg-[#2A0A0A] border border-[#DC2626] space-y-2">
              <div className="flex items-center gap-2.5">
                <ShieldAlert className="w-6 h-6 text-[#FCA5A5] flex-shrink-0" aria-hidden="true" />
                <h2 className="text-base font-bold text-[#FCA5A5]">Verification Failed</h2>
              </div>
              <p className="text-sm text-[#F2F7FF]">{errorMsg}</p>
              <p className="text-xs text-[#BDD0E2]">
                This Receipt Signature Could Not Be Authenticated. Do Not Honor Altered Or Unverified Slips.
              </p>
            </div>
          </SatinPanel>
        )}

        {!loading && result && result.type === 'card_time' && result.receipt && (
          <SatinPanel
            depth="raised"
            data-testid="verify-card-time-result"
            className="rounded-2xl p-5 sm:p-6 space-y-5"
          >
            <div
              className={`rounded-xl p-4 border flex items-start justify-between gap-3 ${
                result.reversed
                  ? 'bg-[#2A0A0A] border-[#DC2626]'
                  : 'bg-[#0D192E] border-[#1054AE]'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0">
                {result.reversed ? (
                  <AlertTriangle className="w-6 h-6 text-[#FCA5A5] flex-shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-6 h-6 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[#FFFFFF]">
                    {result.reversed ? 'Card Time Receipt Reversed' : 'Verified Card Time Receipt'}
                  </h2>
                  <p className="text-xs text-[#BDD0E2] mt-1">
                    {result.reversed
                      ? 'This Card Time Adjustment Has Been Reversed In The Room Ledger.'
                      : 'Confirmed Against Authoritative Room Card Time Ledger.'}
                  </p>
                </div>
              </div>
              <span
                data-testid="card-time-status-badge"
                className={`px-2.5 py-1 rounded-lg text-xs font-bold flex-shrink-0 border ${
                  result.reversed
                    ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
                    : 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                }`}
              >
                {result.reversed ? 'Reversed' : 'Active'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Member</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">{result.receipt.member_name}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Card #</p>
                <p className="text-sm font-mono font-bold text-[#F2F7FF] mt-1">{result.receipt.member_number}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Change</p>
                <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5">
                  {formatDeltaMinutes(result.receipt.before_minutes, result.receipt.after_minutes)}
                </p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Old Balance -&gt; New Balance</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">
                  {formatHoursMinutes(result.receipt.before_minutes)} -&gt; {formatHoursMinutes(result.receipt.after_minutes)}
                </p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Reason</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">{result.receipt.reason}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Authorized By</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">{result.receipt.actor_name}</p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Timestamp</p>
                <p className="text-sm font-bold text-[#F2F7FF] mt-1">
                  {result.receipt.created_at ? formatClientDateTime(result.receipt.created_at) : '--'}
                </p>
              </SatinPanel>
              <SatinPanel depth="inset" className="rounded-xl p-3.5">
                <p className="text-xs text-[#9FB3C8]">Receipt ID</p>
                <p className="text-xs font-mono font-bold text-[#F2F7FF] mt-1 break-all">{result.receipt.id}</p>
              </SatinPanel>
            </div>

            {result.reversed && (result.receipt.reversed_by_actor || result.receipt.reversed_at) && (
              <div className="rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 px-3.5 py-2.5 text-xs text-[#FCA5A5]">
                Reversed{result.receipt.reversed_by_actor ? ` By ${result.receipt.reversed_by_actor}` : ''}
                {result.receipt.reversed_at ? ` On ${formatClientDateTime(result.receipt.reversed_at)}` : ''}
              </div>
            )}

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
                    {reprinting ? 'Reprinting...' : 'Reprint Card Time Slip'}
                  </SatinButton>
                  {result.receipt.member_id && (
                    <SatinButton
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        router.push(
                          `/commander/members/${encodeURIComponent(result.receipt.member_id)}?expand=card-time&receipt=${encodeURIComponent(result.receipt.id)}`
                        )
                      }
                    >
                      Open Member Profile
                    </SatinButton>
                  )}
                </div>
              </div>
            )}
          </SatinPanel>
        )}

        {!loading && result && result.type !== 'card_time' && (
          <SatinPanel
            depth="raised"
            data-testid="verify-receipt-result"
            className="rounded-2xl p-5 sm:p-6 space-y-5"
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
                    : isUsedVoucher
                      ? 'Voucher Already Used'
                      : isVoided
                      ? 'Receipt Voided Or Reversed'
                      : result.amount_mismatch
                        ? 'Amount Mismatch Detected'
                        : 'Receipt Could Not Be Confirmed'}
                </h2>
                <p className="text-xs text-[#BDD0E2] mt-1">
                  {isAuthentic
                    ? 'Cryptographic Signature Matches The Live Authoritative Room Record.'
                    : isUsedVoucher
                      ? 'This Single-Use Voucher Was Already Honored.'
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
                <p className="text-xs text-[#9FB3C8]">{isPoints ? 'Points Spent' : 'Verified Amount'}</p>
                <p className="text-lg font-extrabold text-[#F2F7FF] mt-0.5">
                  {isPoints ? `${Number(result.points || 0).toLocaleString()} Points` : formatUsd(result.amount)}
                </p>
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
                {honorMsg && <span role="status" className="text-xs font-semibold text-[#F2F7FF]">{honorMsg}</span>}
                <div className="flex flex-wrap gap-2">
                  {result.kind === 'perk' && isAuthentic && (
                    <SatinButton
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={honoring}
                      onClick={handleHonorVoucher}
                      data-testid="verify-receipt-honor-voucher"
                    >
                      {honoring ? 'Marking...' : 'Mark Voucher Used'}
                    </SatinButton>
                  )}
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
          <SatinPanel depth="raised" className="rounded-2xl overflow-hidden text-center">
            <div className="relative h-24 sm:h-32 overflow-hidden border-b border-[#2F4A64] bg-[#040D18]">
              <img
                src={`${STATION_ART_ROOT}/hero-cage-desk-640.webp`}
                alt=""
                aria-hidden="true"
                width="640"
                height="278"
                decoding="async"
                className="w-full h-full object-cover object-center opacity-50"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0"
                style={{
                  background: 'linear-gradient(180deg, rgba(4, 13, 24, 0.25) 0%, rgba(10, 24, 41, 0.9) 100%)',
                }}
              />
              <div className="absolute inset-0 flex items-center justify-center">
                <img
                  src={`${STATION_ART_ROOT}/daily-cage-drawer.webp`}
                  alt=""
                  aria-hidden="true"
                  width="68"
                  height="68"
                  decoding="async"
                  className="w-16 h-16 object-contain"
                  style={{ mixBlendMode: 'screen' }}
                />
              </div>
            </div>
            <div className="p-6 space-y-2">
              <h2 className="text-base font-bold text-[#F2F7FF]">Scan Or Enter A Signed Receipt QR</h2>
              <p className="text-xs text-[#BDD0E2] max-w-md mx-auto">
                Every Supported Payout Slip And Comp Voucher Carries An HMAC-Signed Verification Link Confirmed Against Live Room Records.
              </p>
            </div>
          </SatinPanel>
        )}
      </main>
    </div>
  );
}
