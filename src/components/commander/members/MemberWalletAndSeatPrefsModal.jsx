/**
 * Member Wallet Pass Live Push & Patron Seat Preferences Modal (Phase 5 - P5-04 & P5-07)
 *
 * Lazy-loaded via next/dynamic(..., { ssr: false }) from pages/commander/members.js.
 *  1. 1-Tap "Push Live Wallet Update" SatinButton -> POST /api/commander/wallet/notify-update
 *  2. Patron Seat Preferences editor -> GET / POST /api/commander/seat-preferences
 */
import { useState, useEffect, useCallback } from 'react';
import { Wallet, Armchair, CheckCircle2, AlertTriangle, Loader2, X, RefreshCw } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, readJson } from '../../../lib/commander/apiShape';

const SEAT_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const WALLET_PUSH_REASONS = [
  { id: 'manual_staff_push', label: 'Manual Staff Sync' },
  { id: 'comp_balance_updated', label: 'Comp Balance Updated' },
  { id: 'member_tier_or_balance_updated', label: 'Tier Or Time Updated' },
  { id: 'waitlist_seat_called', label: 'Waitlist Seat Called' },
];

function stripPositionTag(rawNotes) {
  return String(rawNotes || '').replace(/\s*\[POSITION:[^\]]*\]/gi, '').trim();
}

export default function MemberWalletAndSeatPrefsModal({
  open = true,
  member,
  venueId,
  onClose,
  onNotify,
}) {
  const memberId = member?.id || '';
  const playerId = member?.user_id || member?.player_id || '';
  const resolvedVenueId = Number(venueId || member?.venue_id || 0);
  const memberName = `${member?.first_name || ''} ${member?.last_name || ''}`.trim() || 'Club Member';

  const [pushReason, setPushReason] = useState('manual_staff_push');
  const [pushingWallet, setPushingWallet] = useState(false);
  const [walletStatus, setWalletStatus] = useState(null);

  const [prefsLoading, setPrefsLoading] = useState(false);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [preferredSeats, setPreferredSeats] = useState([]);
  const [leftHanded, setLeftHanded] = useState(false);
  const [nearTv, setNearTv] = useState(false);
  const [awayFromTv, setAwayFromTv] = useState(false);
  const [seatingNotes, setSeatingNotes] = useState('');
  const [prefsStatus, setPrefsStatus] = useState(null);

  const loadSeatPreferences = useCallback(async (signal) => {
    if (!playerId || !resolvedVenueId) return;
    setPrefsLoading(true);
    setPrefsStatus(null);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/seat-preferences?player_id=${encodeURIComponent(playerId)}&venue_id=${encodeURIComponent(resolvedVenueId)}`,
        opts,
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (!res.ok || json?.success === false) {
        setPrefsStatus({
          type: 'error',
          text: apiError(res, json, 'Could Not Load Patron Seat Preferences'),
        });
        return;
      }
      const prefs = apiData(json)?.preferences || {};
      setPreferredSeats(Array.isArray(prefs.preferred_seats) ? prefs.preferred_seats.map(Number).filter((n) => n >= 1 && n <= 12) : []);
      setLeftHanded(Boolean(prefs.left_handed));
      setNearTv(prefs.near_tv === true);
      setAwayFromTv(prefs.away_from_tv === true);
      setSeatingNotes(stripPositionTag(prefs.notes));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setPrefsStatus({ type: 'error', text: 'Network Error Loading Patron Seat Preferences' });
    } finally {
      if (!signal?.aborted) setPrefsLoading(false);
    }
  }, [playerId, resolvedVenueId]);

  useEffect(() => {
    if (!open || !playerId || !resolvedVenueId) return undefined;
    const ctrl = new AbortController();
    loadSeatPreferences(ctrl.signal);
    return () => ctrl.abort();
  }, [open, playerId, resolvedVenueId, loadSeatPreferences]);

  const handlePushLiveWalletUpdate = async () => {
    if (!memberId || !resolvedVenueId || pushingWallet) return;
    setPushingWallet(true);
    setWalletStatus(null);
    try {
      const res = await commanderFetch('/api/commander/wallet/notify-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: memberId,
          venue_id: resolvedVenueId,
          reason: pushReason,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = apiError(res, json, 'Could Not Push Live Wallet Update');
        setWalletStatus({ type: 'error', text: msg });
        onNotify?.({ type: 'error', text: msg });
        return;
      }
      const summary = apiData(json) || {};
      const total = Number(summary.total_registrations || 0);
      const dispatched = Number(summary.apple_dispatched || 0) + Number(summary.google_dispatched || 0);
      const text = total > 0
        ? `Live Wallet Update Sent (${dispatched} Dispatched Across ${total} Registered Passes)`
        : 'Wallet Pass Timestamp Refreshed For Next Device Sync';
      setWalletStatus({ type: 'success', text, summary });
      onNotify?.({ type: 'success', text });
    } catch {
      const msg = 'Network Error Pushing Live Wallet Update';
      setWalletStatus({ type: 'error', text: msg });
      onNotify?.({ type: 'error', text: msg });
    } finally {
      setPushingWallet(false);
    }
  };

  const toggleSeatNumber = (seatNum) => {
    setPreferredSeats((prev) =>
      prev.includes(seatNum)
        ? prev.filter((n) => n !== seatNum)
        : [...prev, seatNum].sort((a, b) => a - b),
    );
  };

  const handleSaveSeatPreferences = async () => {
    if (!playerId || !resolvedVenueId || prefsSaving) return;
    setPrefsSaving(true);
    setPrefsStatus(null);
    try {
      const res = await commanderFetch('/api/commander/seat-preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          player_id: playerId,
          venue_id: resolvedVenueId,
          preferred_seats: preferredSeats,
          left_handed: leftHanded,
          near_tv: nearTv ? true : null,
          away_from_tv: awayFromTv ? true : null,
          notes: seatingNotes.trim() || null,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = apiError(res, json, 'Could Not Save Patron Seat Preferences');
        setPrefsStatus({ type: 'error', text: msg });
        onNotify?.({ type: 'error', text: msg });
        return;
      }
      const msg = `Saved Seat Preferences For ${memberName}`;
      setPrefsStatus({ type: 'success', text: msg });
      onNotify?.({ type: 'success', text: msg });
    } catch {
      const msg = 'Network Error Saving Patron Seat Preferences';
      setPrefsStatus({ type: 'error', text: msg });
      onNotify?.({ type: 'error', text: msg });
    } finally {
      setPrefsSaving(false);
    }
  };

  if (!open || !member) return null;

  return (
    <SatinDialog
      id="member-wallet-seat-prefs"
      open={open}
      onDismiss={onClose}
      labelledBy="member-wallet-seat-prefs-title"
      sheetClassName="w-full max-w-xl max-h-[90vh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3" data-testid="member-wallet-seat-prefs-modal">
        <div>
          <h2 id="member-wallet-seat-prefs-title" className="text-base font-bold text-[#F2F7FF]">
            Wallet Pass &amp; Seat Preferences
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            {memberName}
            {member?.member_number ? ` · #${member.member_number}` : ''}
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label="Close Wallet Pass And Seat Preferences"
          className="min-h-[44px] min-w-[44px] p-2 justify-center"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      {/* Section 1: 1-Tap Live Apple & Google Wallet Push */}
      <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#F2F7FF]">Apple &amp; Google Wallet Live Sync</h3>
          </div>
          <span className="text-xs font-semibold text-[#BDD0E2]">
            Comps: ${Number(member?.comp_balance || 0).toFixed(2)} · Time: {Math.max(0, Math.round(Number(member?.time_balance_minutes || 0)))}m
          </span>
        </div>

        <label className="block text-xs font-semibold text-[#BDD0E2]">
          Update Trigger Reason
          <select
            aria-label="Update Trigger Reason"
            value={pushReason}
            onChange={(e) => setPushReason(e.target.value)}
            className="mt-1 w-full min-h-[44px] rounded-lg bg-[#040D18] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
          >
            {WALLET_PUSH_REASONS.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
        </label>

        {walletStatus && (
          <div
            role="status"
            className={`rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2 border ${
              walletStatus.type === 'success'
                ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
            }`}
          >
            {walletStatus.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{walletStatus.text}</span>
          </div>
        )}

        <SatinButton
          variant="primary"
          disabled={pushingWallet || !memberId || !resolvedVenueId}
          onClick={handlePushLiveWalletUpdate}
          data-testid="push-live-wallet-update-btn"
          className="w-full min-h-[44px] justify-center gap-2 text-sm font-bold"
        >
          {pushingWallet ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Wallet className="w-4 h-4" aria-hidden="true" />
          )}
          {pushingWallet ? 'Pushing Live Wallet Update...' : 'Push Live Wallet Update'}
        </SatinButton>
      </SatinPanel>

      {/* Section 2: Patron Seat Preferences */}
      <SatinPanel depth="inset" className="rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Armchair className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#F2F7FF]">Patron Seat Preferences</h3>
          </div>
          {playerId && (
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={prefsLoading}
              onClick={() => loadSeatPreferences()}
              aria-label="Refresh Seat Preferences"
              className="min-h-[44px] min-w-[44px] p-2 justify-center"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${prefsLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          )}
        </div>

        {!playerId ? (
          <p className="text-xs text-[#BDD0E2]" data-testid="seat-prefs-unlinked-notice">
            Link A Smarter.Poker Player Account On The Member Profile To Save Cross-Visit Seat Preferences For The Brush Desk.
          </p>
        ) : prefsLoading ? (
          <div className="py-4 flex items-center justify-center gap-2 text-xs text-[#BDD0E2]">
            <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
            <span>Loading Seat Preferences...</span>
          </div>
        ) : (
          <>
            <div>
              <p className="text-xs font-semibold text-[#BDD0E2] mb-2">Preferred Seat Numbers</p>
              <div className="grid grid-cols-5 gap-2" role="group" aria-label="Preferred Seat Numbers">
                {SEAT_NUMBERS.map((num) => {
                  const selected = preferredSeats.includes(num);
                  return (
                    <SatinChip
                      key={num}
                      selected={selected}
                      onClick={() => toggleSeatNumber(num)}
                      data-testid={`seat-pref-chip-${num}`}
                      className="min-h-[44px] justify-center text-xs font-bold"
                    >
                      Seat {num}
                    </SatinChip>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold text-[#BDD0E2] mb-2">Table Comfort &amp; Position</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Table Comfort Preferences">
                <SatinChip
                  selected={leftHanded}
                  onClick={() => setLeftHanded((v) => !v)}
                  data-testid="seat-pref-left-handed"
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Left-Handed
                </SatinChip>
                <SatinChip
                  selected={nearTv}
                  onClick={() => {
                    setNearTv((v) => {
                      const next = !v;
                      if (next) setAwayFromTv(false);
                      return next;
                    });
                  }}
                  data-testid="seat-pref-near-tv"
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Near TV
                </SatinChip>
                <SatinChip
                  selected={awayFromTv}
                  onClick={() => {
                    setAwayFromTv((v) => {
                      const next = !v;
                      if (next) setNearTv(false);
                      return next;
                    });
                  }}
                  data-testid="seat-pref-quiet-seat"
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  Quiet Seat
                </SatinChip>
              </div>
            </div>

            <label className="block text-xs font-semibold text-[#BDD0E2]">
              Brush Seating Notes
              <input
                type="text"
                maxLength={450}
                value={seatingNotes}
                onChange={(e) => setSeatingNotes(e.target.value)}
                placeholder="End Cap Preferred, Needs Extra Elbow Room..."
                className="mt-1 w-full min-h-[44px] rounded-lg bg-[#040D18] border border-[#445E77] px-3 text-sm text-[#F2F7FF] placeholder-[#7F97B0]"
              />
            </label>

            {prefsStatus && (
              <div
                role="status"
                className={`rounded-lg px-3 py-2 text-xs font-semibold flex items-center gap-2 border ${
                  prefsStatus.type === 'success'
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                    : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
                }`}
              >
                {prefsStatus.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span>{prefsStatus.text}</span>
              </div>
            )}

            <SatinButton
              variant="primary"
              disabled={prefsSaving}
              onClick={handleSaveSeatPreferences}
              data-testid="save-seat-preferences-btn"
              className="w-full min-h-[44px] justify-center gap-2 text-sm font-bold"
            >
              {prefsSaving ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              )}
              {prefsSaving ? 'Saving Seat Preferences...' : 'Save Seat Preferences'}
            </SatinButton>
          </>
        )}
      </SatinPanel>
    </SatinDialog>
  );
}
