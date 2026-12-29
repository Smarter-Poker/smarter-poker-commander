/**
 * Built-In Final-Table ICM Chop Button & Modal (P5-10)
 *
 * Owner Spec:
 *   - `IcmChopButton` renders ONLY when `isInTheMoneyForIcm(...)` is true AND
 *     `surface === 'table-tablet' || surface === 'tournament-director'`.
 *     Explicitly returns `null` on every other surface.
 *   - `IcmChopModal` lets the dealer or TD enter current chip counts for all
 *     remaining players, verifies total chips vs expected chips in play,
 *     supports optional "Save $X for 1st", displays side-by-side ICM vs
 *     Chip-Chop payouts + W-2G badges (>= $5,000 net), and commits the deal
 *     via POST /api/commander/tournaments/[id]/icm-chop.
 */
import { useState, useMemo, useEffect } from 'react';
import { Handshake, AlertTriangle, CheckCircle2, ShieldAlert, Loader2 } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import {
  isInTheMoneyForIcm,
  computeIcmPayouts,
  computeChipChopPayouts,
  validateChipsInPlay,
} from '../../../lib/commander/icmCalculator';

export const ALLOWED_ICM_SURFACES = Object.freeze(['table-tablet', 'tournament-director']);

function formatUsd(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '$0';
  return '$' + Math.round(num).toLocaleString();
}

export function IcmChopModal({
  open,
  onClose,
  tournamentId,
  tournamentName = 'Tournament',
  players = [],
  remainingPrizes = [],
  expectedTotalChips = 0,
  deadStackChips = 0,
  canCommit = true,
  onCommitted,
}) {
  const [stacksByKey, setStacksByKey] = useState({});
  const [saveForFirst, setSaveForFirst] = useState('0');
  const [dealMethod, setDealMethod] = useState('icm');
  const [tdOverrideReason, setTdOverrideReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    const init = {};
    (Array.isArray(players) ? players : []).forEach((p, idx) => {
      const key = String(p?.entryId ?? p?.entry_id ?? p?.id ?? `slot-${idx + 1}`);
      const chips = Number(p?.chips ?? p?.current_chips ?? 0);
      init[key] = chips > 0 ? String(Math.round(chips)) : '';
    });
    setStacksByKey(init);
    setErrorMsg('');
    setSuccessMsg('');
    setTdOverrideReason('');
  }, [open, players]);

  const normalizedPlayers = useMemo(() => {
    return (Array.isArray(players) ? players : []).map((p, idx) => {
      const entryId = String(p?.entryId ?? p?.entry_id ?? p?.id ?? `slot-${idx + 1}`);
      const raw = stacksByKey[entryId];
      const parsed = raw === '' || raw === undefined ? 0 : Number(raw);
      return {
        entryId,
        playerId: p?.playerId ?? p?.player_id ?? null,
        playerName: String(p?.playerName ?? p?.player_name ?? p?.name ?? `Player ${idx + 1}`).trim(),
        seatNumber: p?.seatNumber ?? p?.seat_number ?? null,
        buyIn: Number(p?.buyIn ?? p?.buy_in ?? p?.total_invested ?? 0) || 0,
        chips: Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
      };
    });
  }, [players, stacksByKey]);

  const safeDeadStackChips = Math.max(0, Math.round(Number(deadStackChips) || 0));
  const adjustedExpectedTotalChips = expectedTotalChips > 0
    ? Math.max(0, expectedTotalChips - safeDeadStackChips)
    : 0;

  const chipCheck = useMemo(() => validateChipsInPlay({
    enteredStacks: normalizedPlayers.map((p) => p.chips),
    expectedTotalChips: adjustedExpectedTotalChips,
  }), [normalizedPlayers, adjustedExpectedTotalChips]);

  const calculation = useMemo(() => {
    if (normalizedPlayers.length < 2) return { icm: null, chipChop: null, calcError: 'At Least 2 Remaining Players Are Required.' };
    if (normalizedPlayers.some((p) => p.chips <= 0)) {
      return { icm: null, chipChop: null, calcError: 'Enter Current Chip Counts For Every Remaining Player.' };
    }
    if (!Array.isArray(remainingPrizes) || remainingPrizes.length < normalizedPlayers.length) {
      return { icm: null, chipChop: null, calcError: 'Remaining Prize Payouts Are Not Loaded Yet.' };
    }
    try {
      const saveNum = Math.max(0, Number(saveForFirst) || 0);
      const icm = computeIcmPayouts({
        players: normalizedPlayers,
        remainingPrizes,
        saveForFirst: saveNum,
      });
      const chipChop = computeChipChopPayouts({
        players: normalizedPlayers,
        remainingPrizes,
        saveForFirst: saveNum,
      });
      return { icm, chipChop, calcError: '' };
    } catch (err) {
      return { icm: null, chipChop: null, calcError: err?.message || 'Could Not Compute ICM Payouts.' };
    }
  }, [normalizedPlayers, remainingPrizes, saveForFirst]);

  async function handleCommit() {
    if (!tournamentId || !calculation.icm) return;
    if (chipCheck.requiresTdOverride && tdOverrideReason.trim().length < 5) {
      setErrorMsg('Chip Count Variance Exceeds Tolerance. Enter A TD Override Reason (At Least 5 Characters).');
      return;
    }
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/icm-chop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'commit',
          deal_method: dealMethod,
          save_for_first: Math.max(0, Number(saveForFirst) || 0),
          remaining_prizes: remainingPrizes,
          expected_total_chips: adjustedExpectedTotalChips,
          dead_stack_chips: safeDeadStackChips,
          td_override_reason: tdOverrideReason.trim() || undefined,
          players: normalizedPlayers.map((p) => ({
            entry_id: p.entryId,
            player_id: p.playerId,
            player_name: p.playerName,
            chips: p.chips,
            buy_in: p.buyIn,
          })),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = json?.error?.message || (typeof json?.error === 'string' ? json.error : 'Could Not Commit ICM Chop Deal');
        setErrorMsg(msg);
        return;
      }
      const payload = apiData(json);
      setSuccessMsg('ICM Chop Agreement Locked And Applied To Entries.');
      if (typeof onCommitted === 'function') onCommitted(payload);
    } catch {
      setErrorMsg('Network Error While Committing ICM Chop Deal.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SatinDialog
      id="tournaments-icm-chop-modal"
      open={Boolean(open)}
      onClose={onClose}
      title={`ICM Chop Calculator - ${tournamentName}`}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-4 text-sm text-[#F2F7FF]">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-lg border border-white/10 bg-white/5 p-3">
            <div className="text-xs text-[#9FB3C8]">Entered Chips</div>
            <div className="text-lg font-bold text-white">{chipCheck.enteredTotal.toLocaleString()}</div>
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 p-3">
            <div className="text-xs text-[#9FB3C8]">Expected Chips In Play</div>
            <div className="text-lg font-bold text-white" data-testid="icm-expected-chips">
              {adjustedExpectedTotalChips > 0 ? Math.round(adjustedExpectedTotalChips).toLocaleString() : '-'}
            </div>
            {safeDeadStackChips > 0 && (
              <div className="text-[11px] text-[#BDD0E2] mt-0.5" data-testid="icm-dead-stack-note">
                -{safeDeadStackChips.toLocaleString()} Dead Stack Chips Deducted
              </div>
            )}
          </div>
          <div className="rounded-lg border border-white/10 bg-white/5 p-3">
            <label htmlFor="icm-save-for-first" className="block text-xs text-[#9FB3C8] mb-1">
              Save For 1st ($)
            </label>
            <input
              id="icm-save-for-first"
              aria-label="Save For 1st Place Dollars"
              type="number"
              min="0"
              step="1"
              value={saveForFirst}
              onChange={(e) => setSaveForFirst(e.target.value)}
              className="w-full rounded bg-[#0A1829] border border-[#445E77] px-2.5 py-1.5 text-white font-semibold"
            />
          </div>
        </div>

        {chipCheck.requiresTdOverride ? (
          <div className="rounded-lg border border-[#EF4444]/50 bg-[#EF4444]/15 p-3 space-y-2">
            <div className="flex items-start gap-2 text-[#F2F7FF]">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[#EF4444]" />
              <span>{chipCheck.message}</span>
            </div>
            {canCommit && (
              <input
                type="text"
                aria-label="TD Override Reason"
                placeholder="TD Override Reason (e.g. Color-Up Chip Race Variance)"
                value={tdOverrideReason}
                onChange={(e) => setTdOverrideReason(e.target.value)}
                className="w-full rounded bg-[#0A1829] border border-[#EF4444]/50 px-3 py-1.5 text-white text-xs"
              />
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-[#445E77] bg-[#132A42] px-3 py-2 flex items-center gap-2 text-[#F2F7FF] text-xs">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{chipCheck.message}</span>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-white/10">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 bg-white/5 text-xs uppercase text-[#9FB3C8]">
                <th className="py-2 px-3">Player</th>
                <th className="py-2 px-3">Current Chips</th>
                <th className="py-2 px-3 text-right">ICM Payout</th>
                <th className="py-2 px-3 text-right">Chip Chop</th>
                <th className="py-2 px-3 text-center">Tax</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {normalizedPlayers.map((p, idx) => {
                const icmRow = calculation.icm?.players?.[idx];
                const ccRow = calculation.chipChop?.players?.[idx];
                const activeRow = dealMethod === 'chip_chop' ? ccRow : icmRow;
                return (
                  <tr key={p.entryId}>
                    <td className="py-2 px-3 font-medium text-white">
                      {p.playerName}
                      {p.seatNumber ? <span className="ml-1.5 text-xs text-[#9FB3C8]">S{p.seatNumber}</span> : null}
                    </td>
                    <td className="py-2 px-3">
                      <input
                        type="number"
                        min="0"
                        step="100"
                        aria-label={`Chips For ${p.playerName}`}
                        value={stacksByKey[p.entryId] ?? ''}
                        onChange={(e) => setStacksByKey((prev) => ({ ...prev, [p.entryId]: e.target.value }))}
                        className="w-32 rounded bg-[#0A1829] border border-[#445E77] px-2.5 py-1.5 text-white font-mono"
                      />
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-[#F2F7FF]">
                      {icmRow ? formatUsd(icmRow.payout) : '-'}
                    </td>
                    <td className="py-2 px-3 text-right font-semibold text-[#BDD0E2]">
                      {ccRow ? formatUsd(ccRow.payout) : '-'}
                    </td>
                    <td className="py-2 px-3 text-center">
                      {activeRow?.w2gRequired ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/50 px-2 py-0.5 text-[11px] font-bold text-[#F2F7FF]">
                          <ShieldAlert className="w-3 h-3" /> W-2G
                        </span>
                      ) : (
                        <span className="text-xs text-[#9FB3C8]">-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {calculation.calcError && (
          <div className="text-xs text-[#EF4444]">{calculation.calcError}</div>
        )}
        {errorMsg && (
          <div className="rounded border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs text-red-200">{errorMsg}</div>
        )}
        {successMsg && (
          <div className="rounded border border-[#445E77] bg-[#132A42] px-3 py-2 text-xs text-[#F2F7FF]">{successMsg}</div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDealMethod('icm')}
              className={`px-3 py-1.5 rounded text-xs font-semibold border ${dealMethod === 'icm' ? 'bg-[#1054AE] border-[#1054AE] text-[#F2F7FF]' : 'bg-white/5 border-white/10 text-[#9FB3C8]'}`}
            >
              Use ICM Split
            </button>
            <button
              type="button"
              onClick={() => setDealMethod('chip_chop')}
              className={`px-3 py-1.5 rounded text-xs font-semibold border ${dealMethod === 'chip_chop' ? 'bg-[#1054AE] border-[#1054AE] text-[#F2F7FF]' : 'bg-white/5 border-white/10 text-[#9FB3C8]'}`}
            >
              Use Chip Chop
            </button>
          </div>
          <div className="flex items-center gap-2">
            <SatinButton variant="secondary" onClick={onClose}>
              Close
            </SatinButton>
            {canCommit && (
              <SatinButton
                variant="primary"
                disabled={submitting || !calculation.icm}
                onClick={handleCommit}
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Handshake className="w-4 h-4" />}
                Commit Chop Deal
              </SatinButton>
            )}
          </div>
        </div>
      </div>
    </SatinDialog>
  );
}

/**
 * Renders the "ICM Chop" trigger button ONLY when:
 *   1. `surface === 'table-tablet' || surface === 'tournament-director'`
 *   2. `isInTheMoneyForIcm({ remainingPlayers, paidPlaces, status })` is `true`
 * Returns `null` everywhere else.
 */
export function IcmChopButton({
  surface,
  remainingPlayers,
  paidPlaces,
  status,
  tournamentId,
  tournamentName,
  players = [],
  remainingPrizes = [],
  expectedTotalChips = 0,
  deadStackChips = 0,
  canCommit = true,
  onCommitted,
  className = '',
}) {
  const [open, setOpen] = useState(false);

  if (!ALLOWED_ICM_SURFACES.includes(surface)) return null;
  if (!isInTheMoneyForIcm({ remainingPlayers, paidPlaces, status })) return null;

  return (
    <>
      <SatinButton
        variant="secondary"
        data-testid="icm-chop-button"
        onClick={() => setOpen(true)}
        className={className}
      >
        <Handshake className="w-4 h-4" /> ICM Chop
      </SatinButton>
      <IcmChopModal
        open={open}
        onClose={() => setOpen(false)}
        tournamentId={tournamentId}
        tournamentName={tournamentName}
        players={players}
        remainingPrizes={remainingPrizes}
        expectedTotalChips={expectedTotalChips}
        deadStackChips={deadStackChips}
        canCommit={canCommit}
        onCommitted={(payload) => {
          if (typeof onCommitted === 'function') onCommitted(payload);
        }}
      />
    </>
  );
}

export default IcmChopModal;
