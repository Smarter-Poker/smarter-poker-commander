/**
 * WinBackOfferDialog
 * Manager-approved one-click Churn Win-Back Offer modal built on #SmarterDesign SatinDialog.
 * Includes comp bonus selection ($0..$500), opted-in channel toggles, personalized message,
 * explicit confirmation step, and ref-based double-tap guard calling POST /api/commander/ai/churn-winback.
 */
import { useState, useEffect, useRef } from 'react';
import { Gift, Send, X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { SatinDialog, SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';

const PRESET_AMOUNTS = [0, 15, 25, 50];
const CHANNELS = [
  { id: 'in_app', label: 'In-App' },
  { id: 'push', label: 'Push' },
  { id: 'sms', label: 'SMS' },
  { id: 'email', label: 'Email' },
];

function extractError(json, fallback) {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (typeof json?.error?.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json?.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function defaultMessageFor(player, amt) {
  const name = player?.player_name || 'Player';
  if (amt > 0) {
    return `Hi ${name}, We Added $${amt} In Come-Back Comps To Your Account. Come Back To The Tables Soon!`;
  }
  return `Hi ${name}, We Miss You At The Tables! Stop By This Week For Your Next Cash Session.`;
}

export default function WinBackOfferDialog({ open, player, venueId, onClose, onSuccess }) {
  const [compAmount, setCompAmount] = useState(25);
  const [selectedChannels, setSelectedChannels] = useState(['in_app']);
  const [message, setMessage] = useState('');
  const [confirmReady, setConfirmReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [partialWarning, setPartialWarning] = useState('');
  const busyRef = useRef(false);
  const idempotencyKeyRef = useRef(null);

  useEffect(() => {
    if (!open || !player) return;
    const initialAmt = 25;
    const initialChannels = ['in_app'];
    if (player.profile_id) initialChannels.push('push');
    if (player.phone) initialChannels.push('sms');
    setCompAmount(initialAmt);
    setSelectedChannels(initialChannels);
    setMessage(defaultMessageFor(player, initialAmt));
    setConfirmReady(false);
    setError('');
    setPartialWarning('');
    idempotencyKeyRef.current = null;
  }, [open, player]);

  const toggleChannel = (channelId) => {
    setConfirmReady(false);
    setError('');
    setPartialWarning('');
    idempotencyKeyRef.current = null;
    setSelectedChannels((prev) => {
      if (prev.includes(channelId)) {
        return prev.length > 1 ? prev.filter((c) => c !== channelId) : prev;
      }
      return [...prev, channelId];
    });
  };

  const applyPreset = (amt) => {
    setCompAmount(amt);
    setMessage(defaultMessageFor(player, amt));
    setConfirmReady(false);
    setError('');
    setPartialWarning('');
    idempotencyKeyRef.current = null;
  };

  const handleClose = () => {
    if (busyRef.current) return;
    onClose?.();
  };

  const handleSubmit = async () => {
    if (!player || !venueId || busyRef.current) return;

    if (!player.member_id) {
      setError('This Player Needs A Club Member Record Before Receiving A Win-Back Offer.');
      return;
    }

    const parsedAmt = Number(compAmount);
    if (!Number.isFinite(parsedAmt) || parsedAmt < 0 || parsedAmt > 500) {
      setError('Comp Amount Must Be Between $0 And $500.');
      return;
    }

    const trimmedMsg = message.trim();
    if (!trimmedMsg) {
      setError('Win-Back Message Is Required.');
      return;
    }

    if (!confirmReady) {
      setError('');
      setConfirmReady(true);
      return;
    }

    busyRef.current = true;
    setSubmitting(true);
    setError('');
    setPartialWarning('');
    try {
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = typeof window !== 'undefined' && window.crypto?.randomUUID
          ? window.crypto.randomUUID()
          : `winback-${venueId}-${player.member_id}-${Date.now()}`;
      }
      const res = await commanderFetch('/api/commander/ai/churn-winback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: player.member_id,
          comp_amount: Math.round(parsedAmt * 100) / 100,
          message: trimmedMsg,
          channels: selectedChannels,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setError(extractError(json, `Win-Back Offer Failed (${res.status})`));
        setConfirmReady(false);
        return;
      }
      const data = apiData(json);
      const sentCount = Number(data.sent_count) || 0;
      const failedCount = Number(data.failed_count) || 0;
      const creditedComp = Number(data.comp_amount ?? parsedAmt) || 0;
      const deliveries = Array.isArray(data.deliveries) ? data.deliveries : [];
      const firstFailure = deliveries.find((d) => !d.ok && d.error)?.error || '';

      if (sentCount === 0 && creditedComp <= 0) {
        setError(
          firstFailure
            ? `No Delivery Channel Succeeded (${firstFailure}). Verify Contact Details Or Linked Account.`
            : 'No Delivery Channel Succeeded. Verify Contact Details Or Linked Account.'
        );
        setConfirmReady(false);
        idempotencyKeyRef.current = null;
        return;
      }

      if (sentCount === 0 && creditedComp > 0) {
        const warnText = firstFailure
          ? `$${creditedComp.toFixed(2)} Comp Was Credited, But All Message Channels Failed (${firstFailure}). Notify The Player Directly.`
          : `$${creditedComp.toFixed(2)} Comp Was Credited, But All Message Channels Failed. Notify The Player Directly.`;
        setPartialWarning(warnText);
        setConfirmReady(false);
        onSuccess?.({
          player,
          compAmount: creditedComp,
          sentCount,
          failedCount,
          partialWarning: warnText,
          message: warnText,
        });
        return;
      }

      const partialMsg = failedCount > 0
        ? `${json.message || `Sent Win-Back Offer To ${player.player_name}`} (${sentCount} Delivered, ${failedCount} Failed${firstFailure ? `: ${firstFailure}` : ''})`
        : null;

      onSuccess?.({
        player,
        compAmount: creditedComp,
        sentCount,
        failedCount,
        partialWarning: partialMsg,
        message: partialMsg || json.message || `Sent Win-Back Offer To ${player.player_name}`,
      });
      onClose?.();
    } catch {
      setError('Network Error Sending Win-Back Offer. Please Check Activity Before Retrying.');
      setConfirmReady(false);
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  if (!open || !player) return null;

  return (
    <SatinDialog
      id="churn-winback-offer"
      open={open}
      onDismiss={handleClose}
      labelledBy="churn-winback-dialog-title"
      sheetClassName="w-full max-w-lg rounded-2xl overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 id="churn-winback-dialog-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Gift className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" aria-hidden="true" />
            <span>Send Win-Back Offer</span>
          </h2>
          <p className="text-xs text-[#BDD0E2] truncate">
            {player.player_name} · Risk Score {player.risk_score}
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={handleClose}
          aria-label="Close Win-Back Offer Dialog"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="p-5 space-y-4">
        {!player.member_id && (
          <SatinPanel depth="inset" className="rounded-xl p-3 text-xs text-[#FCA5A5] border border-[#EF4444]/40 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
            <span>This Player Is Not Linked To A Club Member Record Yet.</span>
          </SatinPanel>
        )}

        {/* Bonus Comp Selection */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-[#BDD0E2]">
            Bonus Comp Credit ($0 To $500)
          </label>
          <div className="grid grid-cols-4 gap-2">
            {PRESET_AMOUNTS.map((amt) => (
              <SatinChip
                key={amt}
                selected={Number(compAmount) === amt}
                onClick={() => applyPreset(amt)}
                className="px-1.5 min-h-[44px] py-2 text-xs font-bold justify-center"
              >
                {amt === 0 ? 'No Comp' : `$${amt}`}
              </SatinChip>
            ))}
          </div>
          <input
            type="number"
            min="0"
            max="500"
            step="1"
            aria-label="Win-Back Comp Amount"
            value={compAmount}
            onChange={(e) => {
              setCompAmount(e.target.value);
              setConfirmReady(false);
              setError('');
              setPartialWarning('');
              idempotencyKeyRef.current = null;
            }}
            className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          />
        </div>

        {/* Channels */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-[#BDD0E2]">
            Delivery Channels
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Win-Back Channels">
            {CHANNELS.map((ch) => (
              <SatinChip
                key={ch.id}
                selected={selectedChannels.includes(ch.id)}
                onClick={() => toggleChannel(ch.id)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold"
              >
                {ch.label}
              </SatinChip>
            ))}
          </div>
          {!player.profile_id && selectedChannels.includes('push') && (
            <p className="text-[11px] text-[#9FB3C8]">
              Push Requires A Linked Smarter.Poker Player Account.
            </p>
          )}
        </div>

        {/* Message */}
        <div className="space-y-1.5">
          <label htmlFor="winback-offer-message" className="block text-xs font-semibold text-[#BDD0E2]">
            Personalized Offer Message
          </label>
          <textarea
            id="winback-offer-message"
            rows={3}
            maxLength={500}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setConfirmReady(false);
              setError('');
              setPartialWarning('');
              idempotencyKeyRef.current = null;
            }}
            className="w-full px-3 py-2 bg-[#132A42] border border-[#445E77] rounded-xl text-sm text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
          />
        </div>

        {confirmReady && (
          <SatinPanel depth="inset" className="rounded-xl p-3 border border-[#1054AE]/40 text-xs text-[#F2F7FF] flex items-start gap-2" data-testid="winback-confirm-banner">
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Manager Approval Confirmation: Issue ${Number(compAmount || 0).toFixed(2)} Comp And Dispatch Over {selectedChannels.map((c) => c.toUpperCase()).join(', ')} To {player.player_name}? Same-Day Idempotency Prevents Duplicate Sends.
            </span>
          </SatinPanel>
        )}

        {partialWarning && (
          <div role="alert" data-testid="winback-warning-banner" className="rounded-xl px-3 py-2.5 bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>{partialWarning}</span>
          </div>
        )}

        {error && (
          <div role="alert" data-testid="winback-error-banner" className="rounded-xl px-3 py-2.5 bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#FCA5A5] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <SatinButton
            variant="secondary"
            disabled={submitting}
            onClick={handleClose}
            className="min-h-[44px] px-4 py-2.5 text-sm font-semibold"
          >
            {partialWarning ? 'Done' : 'Cancel'}
          </SatinButton>
          {!partialWarning && (
            <SatinButton
              variant="primary"
              disabled={submitting || !player.member_id}
              onClick={handleSubmit}
              className="flex-1 min-h-[44px] py-2.5 text-sm font-bold flex items-center justify-center gap-2"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {submitting
                  ? 'Sending Offer...'
                  : confirmReady
                    ? 'Confirm & Send Win-Back Offer'
                    : 'Review & Approve Offer'}
              </span>
            </SatinButton>
          )}
        </div>
      </div>
    </SatinDialog>
  );
}
