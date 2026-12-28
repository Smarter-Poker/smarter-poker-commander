/**
 * Stripe Terminal Physical Tap-to-Pay Cage Reader Flow Modal (P5-06)
 *
 * Lazy-mounted via `next/dynamic(..., { ssr: false })` inside `CashierToolsPanel.jsx`
 * ONLY when opened so `/commander/cashier` First-Load JS stays minimal.
 *
 * Endpoint:
 *  - POST /api/commander/cashier/terminal-intent
 *    - `{ action: 'connection_token', venue_id, location_id? }`
 *    - `{ action: 'create_payment_intent', venue_id, amount_cents, amount, purpose, member_id?, description? }`
 *  - Cleanly handles `503 STRIPE_TERMINAL_NOT_CONFIGURED` with actionable hardware setup guidance.
 */
import { useState } from 'react';
import {
  CreditCard,
  Wifi,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  X,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, apiError, apiFailed, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import dlg from './CashierDialogs.module.css';

const TERMINAL_PURPOSES = [
  { id: 'cage_sale', label: 'Cage Sale' },
  { id: 'membership', label: 'Membership Access' },
  { id: 'time_purchase', label: 'Card Time Purchase' },
  { id: 'tournament_fee', label: 'Tournament Entry Fee' },
  { id: 'fb_tab', label: 'Food & Beverage Tab' },
  { id: 'merchandise', label: 'Club Merchandise' },
];

const QUICK_TAP_AMOUNTS = [25, 50, 100, 250];

function fmtCentsUsd(cents) {
  const n = asNumber(cents, 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function StripeTerminalTapModal({
  open = true,
  venueId,
  selectedPlayer = null,
  onClose,
}) {
  const [purpose, setPurpose] = useState('cage_sale');
  const [amountInput, setAmountInput] = useState('');
  const [memberIdInput, setMemberIdInput] = useState(
    selectedPlayer?.id ? String(selectedPlayer.id) : ''
  );
  const [descriptionInput, setDescriptionInput] = useState('');
  const [locationIdInput, setLocationIdInput] = useState('');

  const [checkingReader, setCheckingReader] = useState(false);
  const [readerReady, setReaderReady] = useState(false);
  const [creatingIntent, setCreatingIntent] = useState(false);
  const [createdIntent, setCreatedIntent] = useState(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isTerminalUnconfigured = (res, json) =>
    res?.status === 503
    && (
      json?.code === 'STRIPE_TERMINAL_NOT_CONFIGURED'
      || json?.error?.code === 'STRIPE_TERMINAL_NOT_CONFIGURED'
    );

  const handleCheckReaderReadiness = async () => {
    if (checkingReader || !venueId) return;
    setCheckingReader(true);
    setErrorMsg('');
    setNotConfigured(false);
    try {
      const cleanLoc = locationIdInput.trim();
      const res = await commanderFetch('/api/commander/cashier/terminal-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'connection_token',
          ...(cleanLoc ? { location_id: cleanLoc } : {}),
        }),
      });
      const json = await readJson(res);
      if (isTerminalUnconfigured(res, json)) {
        setNotConfigured(true);
        setReaderReady(false);
        return;
      }
      if (apiFailed(res, json)) {
        setReaderReady(false);
        setErrorMsg(apiError(res, json, 'Stripe Terminal Reader Check'));
        return;
      }
      const data = asObject(apiData(json));
      setReaderReady(Boolean(data.secret));
    } catch {
      setReaderReady(false);
      setErrorMsg('Network Error Contacting Stripe Terminal Service');
    } finally {
      setCheckingReader(false);
    }
  };

  const handleCreatePaymentIntent = async (e) => {
    e.preventDefault();
    if (creatingIntent || !venueId) return;

    const parsedDollars = Number(amountInput);
    const amountCents = Math.round((parsedDollars || 0) * 100);
    if (!Number.isFinite(parsedDollars) || amountCents < 50 || amountCents > 5_000_000) {
      setErrorMsg('Enter A Tap-To-Pay Amount Between $0.50 And $50,000.00');
      return;
    }

    setCreatingIntent(true);
    setErrorMsg('');
    setNotConfigured(false);
    setCreatedIntent(null);
    try {
      const res = await commanderFetch('/api/commander/cashier/terminal-intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'create_payment_intent',
          amount: parsedDollars,
          amount_cents: amountCents,
          purpose,
          ...(memberIdInput.trim() ? { member_id: memberIdInput.trim() } : {}),
          ...(descriptionInput.trim() ? { description: descriptionInput.trim() } : {}),
        }),
      });
      const json = await readJson(res);
      if (isTerminalUnconfigured(res, json)) {
        setNotConfigured(true);
        return;
      }
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Create Card-Present Payment Intent'));
        return;
      }
      setCreatedIntent(asObject(apiData(json)));
    } catch {
      setErrorMsg('Network Error Creating Stripe Terminal Tap-To-Pay Intent');
    } finally {
      setCreatingIntent(false);
    }
  };

  return (
    <SatinDialog
      id="cashier-stripe-terminal-tap"
      open={open}
      onDismiss={onClose}
      labelledBy="cashier-stripe-terminal-tap-title"
      className={`fixed inset-0 z-50 ${dlg.scrim}`}
      sheetClassName={dlg.sheet}
    >
      <header className={dlg.head}>
        <div className={dlg.headText}>
          <span className={dlg.headIcon} aria-hidden="true">
            <CreditCard size={20} />
          </span>
          <div>
            <h2 id="cashier-stripe-terminal-tap-title" className={dlg.title}>
              Card Reader Tap-To-Pay
            </h2>
            <p className={dlg.subtitle}>
              Stripe Terminal Card-Present EMV &amp; Contactless Cage Checkout
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          onClick={onClose}
          aria-label="Close Card Reader Tap-To-Pay"
          className={`min-h-[44px] min-w-[44px] ${dlg.close}`}
        >
          <X size={20} aria-hidden="true" />
        </SatinButton>
      </header>

      <div className={dlg.body}>
        {/* Reader Connection Readiness Bar */}
        <SatinPanel depth="inset" className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
              <Wifi className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              {readerReady ? 'Physical Card Reader Token Ready' : 'Verify Physical Card Reader Readiness'}
            </div>
            <div className="text-[#BDD0E2]">
              Supports BBPOS WisePOS E &amp; Stripe Reader M2 Countertop Terminals
            </div>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={checkingReader}
            onClick={handleCheckReaderReadiness}
            data-testid="stripe-terminal-check-reader-btn"
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            {checkingReader ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Wifi className="w-4 h-4" aria-hidden="true" />}
            {checkingReader ? 'Checking Reader...' : readerReady ? 'Recheck Reader' : 'Check Reader Readiness'}
          </SatinButton>
        </SatinPanel>

        {/* Actionable 503 STRIPE_TERMINAL_NOT_CONFIGURED Hardware Setup Banner */}
        {notConfigured && (
          <SatinPanel
            depth="inset"
            role="alert"
            data-testid="stripe-terminal-not-configured-banner"
            className="p-3.5 border border-[#EF4444] space-y-1.5 text-xs"
          >
            <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              Stripe Terminal Hardware Is Not Configured On This Server
            </div>
            <p className="text-[#BDD0E2]">
              Configure STRIPE_SECRET_KEY In Your Venue Server Environment And Register Your Stripe Terminal Location (tml_...) With A Paired WisePOS E Or Stripe Reader M2 Before Running Physical Card-Present Tap-To-Pay Sales.
            </p>
          </SatinPanel>
        )}

        {errorMsg && (
          <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </SatinPanel>
        )}

        <form onSubmit={handleCreatePaymentIntent} className="space-y-3 text-xs">
          <div className="space-y-1">
            <label htmlFor="stripe-terminal-purpose" className="block font-bold text-[#BDD0E2]">
              Sale Purpose
            </label>
            <SatinSelect
              id="stripe-terminal-purpose"
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 text-sm"
            >
              {TERMINAL_PURPOSES.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </SatinSelect>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="stripe-terminal-amount" className="block font-bold text-[#BDD0E2]">
              Charge Amount ($)
            </label>
            <SatinInput
              id="stripe-terminal-amount"
              type="number"
              min="0.50"
              max="50000"
              step="0.01"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="0.00"
              className="w-full min-h-[44px] px-3 py-2 text-base font-bold"
            />
            <div className="flex flex-wrap gap-2 pt-1">
              {QUICK_TAP_AMOUNTS.map((amt) => (
                <SatinChip
                  key={amt}
                  selected={Number(amountInput) === amt}
                  onClick={() => setAmountInput(String(amt))}
                  className="min-h-[44px] px-3.5 text-xs font-semibold"
                >
                  ${amt}
                </SatinChip>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="stripe-terminal-member-id" className="block font-bold text-[#BDD0E2]">
                Member ID (Optional)
              </label>
              <SatinInput
                id="stripe-terminal-member-id"
                type="text"
                value={memberIdInput}
                onChange={(e) => setMemberIdInput(e.target.value)}
                placeholder="Member UUID Or Card Ref"
                maxLength={64}
                className="w-full min-h-[44px] px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="stripe-terminal-location-id" className="block font-bold text-[#BDD0E2]">
                Reader Location ID (Optional)
              </label>
              <SatinInput
                id="stripe-terminal-location-id"
                type="text"
                value={locationIdInput}
                onChange={(e) => setLocationIdInput(e.target.value)}
                placeholder="tml_..."
                maxLength={48}
                className="w-full min-h-[44px] px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="stripe-terminal-description" className="block font-bold text-[#BDD0E2]">
              Receipt Description (Optional)
            </label>
            <SatinInput
              id="stripe-terminal-description"
              type="text"
              value={descriptionInput}
              onChange={(e) => setDescriptionInput(e.target.value)}
              placeholder="Cage Card-Present Sale Note"
              maxLength={200}
              className="w-full min-h-[44px] px-3 py-2 text-xs"
            />
          </div>

          <SatinButton
            type="submit"
            variant="primary"
            size="lg"
            disabled={creatingIntent}
            data-testid="stripe-terminal-create-intent-btn"
            className="w-full min-h-[48px] px-4 text-sm font-bold flex items-center justify-center gap-2"
          >
            {creatingIntent ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <CreditCard className="w-4 h-4" aria-hidden="true" />}
            {creatingIntent ? 'Arming Physical Reader...' : 'Create Card-Present Tap Intent'}
          </SatinButton>
        </form>

        {createdIntent && (
          <SatinPanel
            depth="inset"
            role="status"
            data-testid="stripe-terminal-intent-created"
            className="p-3.5 border border-[#0C55C0] space-y-1.5 text-xs"
          >
            <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
              Ready To Tap Or Insert Card ({fmtCentsUsd(createdIntent.amount_cents)})
            </div>
            <div className="text-[#BDD0E2]">
              Intent ID: <strong className="font-mono text-[#F2F7FF]">{createdIntent.payment_intent_id}</strong>
            </div>
            <div className="text-[#BDD0E2]">
              Status: <strong className="uppercase text-[#F2F7FF]">{createdIntent.status || 'requires_payment_method'}</strong>
              {' · '}Purpose: <strong className="text-[#F2F7FF]">{String(createdIntent.purpose || purpose).replace(/_/g, ' ')}</strong>
            </div>
          </SatinPanel>
        )}
      </div>
    </SatinDialog>
  );
}
