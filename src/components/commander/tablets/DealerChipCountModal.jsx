/**
 * DealerChipCountModal (Wave 4)
 * Lazy-loaded via next/dynamic({ ssr: false }) on /commander/dealer/[tableNumber].
 *
 * Break-time rapid chip-count stepper:
 *  - Steps automatically through occupied seats Seat 1 -> Seat 9
 *  - Large touch keypad (`0-9`, `.`, `K` multiplies by 1,000, `000`, `Clear`, `Save & Next`)
 *  - Displays live Table Total Chips vs Expected Table Average / Total In Play
 *  - Saves each seat via PUT /api/commander/tournaments/${tournamentId}/entries/${entryId}/chips
 */
import { useState, useEffect, useMemo, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Coins, Delete, Loader2, SkipForward, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { apiError } from '../../../lib/commander/apiShape';
import { overIssuedText } from '../../../lib/commander/chipsIssued';

/**
 * Pure helper: apply a keypad token to the current draft input string.
 */
export function applyChipKeypadAction(currentRaw, action) {
  const cur = String(currentRaw || '').trim();
  if (action === 'clear') return '';
  if (action === 'back') return cur.slice(0, -1);
  if (action === 'K') {
    const num = Number(cur);
    if (!Number.isFinite(num) || num <= 0) return cur;
    return String(Math.round(num * 1000));
  }
  if (action === '000') {
    if (!cur) return '';
    if (cur.includes('.')) {
      const num = Number(cur);
      return Number.isFinite(num) && num >= 0 ? String(Math.round(num * 1000)) : cur;
    }
    return `${cur}000`.slice(0, 10);
  }
  if (action === '.') {
    if (cur.includes('.')) return cur;
    return cur ? `${cur}.` : '0.';
  }
  if (/^[0-9]$/.test(action)) {
    if (cur === '0') return action;
    return `${cur}${action}`.slice(0, 10);
  }
  return cur;
}

/**
 * Pure helper: parse a draft keypad string into a safe non-negative integer chip count.
 */
export function parseChipKeypadInput(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

export default function DealerChipCountModal({
  open = false,
  onClose,
  tournamentId,
  tableNumber,
  players = [],
  averageStack = 0,
  totalChipsInPlay = 0,
  fetchFn = null,
  preview = false,
  onSaved = null,
}) {
  const seats = useMemo(() => {
    const list = Array.isArray(players) ? players : [];
    return [...list]
      .filter((p) => p && Number(p.seat_number) > 0)
      .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));
  }, [players]);

  // Never carry a partially typed amount to another player after a live
  // seat move. Keep the original chip value for the API's compare-and-set.
  const roster = JSON.stringify([tournamentId, tableNumber, seats.map(p => [p.seat_number, p.entry_id || p.id])]);
  const [initialRoster, setInitialRoster] = useState(roster);
  const originalCounts = useRef({});
  const inFlight = useRef(false);
  const rosterChanged = roster !== initialRoster;
  const [seatIdx, setSeatIdx] = useState(0);
  const [draft, setDraft] = useState('');
  const [savedCounts, setSavedCounts] = useState({});
  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [chipCheck, setChipCheck] = useState(null);
  const overIssued = overIssuedText(chipCheck);

  useEffect(() => {
    if (!open) {
      originalCounts.current = {};
      setErrorText('');
      return;
    }
    setInitialRoster(roster);
    originalCounts.current = Object.fromEntries(seats.map(p => [p.entry_id || p.id, p.current_chips ?? null]));
    setSeatIdx(0);
    setSavedCounts({});
    setErrorText('');
    setChipCheck(null);
    const first = seats[0];
    setDraft(first && Number(first.current_chips) > 0 ? String(first.current_chips) : '');
  }, [open, roster]);

  const safeSeatIdx = seats.length > 0 ? Math.min(seatIdx, seats.length - 1) : 0;
  const activeSeat = seats[safeSeatIdx] || null;
  const activeEntryId = activeSeat ? String(activeSeat.entry_id || activeSeat.id || '') : '';

  const selectSeatIndex = (idx) => {
    if (idx < 0 || idx >= seats.length) return;
    setSeatIdx(idx);
    setErrorText('');
    const nextSeat = seats[idx];
    const eid = String(nextSeat?.entry_id || nextSeat?.id || '');
    if (eid && savedCounts[eid] !== undefined) {
      setDraft(String(savedCounts[eid]));
    } else if (nextSeat && Number(nextSeat.current_chips) > 0) {
      setDraft(String(nextSeat.current_chips));
    } else {
      setDraft('');
    }
  };

  const liveTableTotal = useMemo(() => {
    let total = 0;
    for (const p of seats) {
      const eid = String(p.entry_id || p.id || '');
      if (eid && eid === activeEntryId) {
        const parsedDraft = parseChipKeypadInput(draft);
        total += parsedDraft !== null ? parsedDraft : (savedCounts[eid] ?? (Number(p.current_chips) || 0));
      } else if (eid && savedCounts[eid] !== undefined) {
        total += savedCounts[eid];
      } else {
        total += Number(p.current_chips) || 0;
      }
    }
    return total;
  }, [seats, activeEntryId, draft, savedCounts]);

  const expectedTableAverageTotal = Math.round((Number(averageStack) || 0) * seats.length);
  const parsedValue = parseChipKeypadInput(draft);

  const handleSaveAndNext = async () => {
    if (preview || saving || inFlight.current || rosterChanged || !activeSeat || !tournamentId || !activeEntryId) return;
    if (parsedValue === null) {
      setErrorText('Enter A Valid Chip Count.');
      return;
    }

    const submittedRoster = originalCounts.current;
    inFlight.current = true;
    setSaving(true);
    setErrorText('');
    try {
      const send = typeof fetchFn === 'function' ? fetchFn : (...a) => fetch(...a);
      const res = await send(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/entries/${encodeURIComponent(activeEntryId)}/chips`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chips: parsedValue,
            expected_chips: savedCounts[activeEntryId] ?? originalCounts.current[activeEntryId],
          }),
        }
      );
      const json = await res.json().catch(() => null);
      // A delayed response from a former lineup cannot advance the new one.
      if (submittedRoster !== originalCounts.current) return;
      if (!res.ok || json?.success !== true) {
        setErrorText(apiError(json, 'Failed To Save Chip Count.'));
        return;
      }
      const check = json.data?.chip_check || null;
      setChipCheck(check);
      const nextSaved = { ...savedCounts, [activeEntryId]: parsedValue };
      setSavedCounts(nextSaved);
      onSaved?.({ entry_id: activeEntryId, seat_number: activeSeat.seat_number, chips: parsedValue });

      if (safeSeatIdx + 1 < seats.length) {
        const nextIdx = safeSeatIdx + 1;
        setSeatIdx(nextIdx);
        const nextSeat = seats[nextIdx];
        const nextEid = String(nextSeat?.entry_id || nextSeat?.id || '');
        if (nextEid && nextSaved[nextEid] !== undefined) {
          setDraft(String(nextSaved[nextEid]));
        } else if (nextSeat && Number(nextSeat.current_chips) > 0) {
          setDraft(String(nextSeat.current_chips));
        } else {
          setDraft('');
        }
      } else if (!overIssuedText(check)) {
        onClose?.();
      }
    } catch {
      if (submittedRoster === originalCounts.current) setErrorText('Network Error - Failed To Save Chip Count.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  if (!open) return null;

  const isLastSeat = safeSeatIdx >= seats.length - 1;

  return (
    <SatinDialog
      id="dealer-chip-count"
      open={open}
      onDismiss={() => { if (!saving) onClose?.(); }}
      label={`Break Chip Count - Table ${tableNumber}`}
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <Coins className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="text-lg font-extrabold text-[#F2F7FF] truncate">
              Break Chip Count · Table {tableNumber}
            </h3>
            <p className="text-xs text-[#BDD0E2]">
              {seats.length > 0 ? `Seat ${safeSeatIdx + 1} Of ${seats.length}` : 'No Occupied Seats'}
            </p>
          </div>
        </div>
        <SatinButton
          variant="secondary"
          size="sm"
          disabled={saving}
          onClick={() => onClose?.()}
          aria-label="Close Break Chip Count"
          style={{ minWidth: 44, minHeight: 44, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <X className="w-4 h-4" />
        </SatinButton>
      </div>

      {/* Live Table Total Chips vs Expected Table Average / Total In Play */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77] text-center">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#BDD0E2]">Table Total Chips</p>
          <p className="text-base font-mono font-black text-[#F2F7FF]" data-testid="chip-count-table-total">
            {liveTableTotal.toLocaleString()}
          </p>
        </div>
        <div className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77] text-center">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#BDD0E2]">
            {expectedTableAverageTotal > 0 ? 'Expected Table Avg' : 'Total In Play'}
          </p>
          <p className="text-base font-mono font-black text-[#BDD0E2]">
            {expectedTableAverageTotal > 0
              ? expectedTableAverageTotal.toLocaleString()
              : Number(totalChipsInPlay || 0).toLocaleString()}
          </p>
        </div>
      </div>

      {/* Seat Stepper Pills */}
      {seats.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-3">
          {seats.map((s, idx) => {
            const eid = String(s.entry_id || s.id || '');
            const done = eid && savedCounts[eid] !== undefined;
            return (
              <SatinChip
                key={eid || s.seat_number}
                disabled={saving || rosterChanged}
                selected={idx === safeSeatIdx}
                onClick={() => selectSeatIndex(idx)}
                style={{ minWidth: 44, minHeight: 44 }}
                className="px-2.5 py-1 text-xs font-extrabold inline-flex items-center justify-center gap-1"
              >
                S{s.seat_number}
                {done && <CheckCircle2 className="w-3 h-3" aria-hidden="true" />}
              </SatinChip>
            );
          })}
        </div>
      )}

      {errorText && (
        <div role="alert" className="mb-3 p-2.5 rounded-xl bg-[#EF4444]/15 border border-[#EF4444] text-xs font-bold text-[#FCA5A5] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      )}

      {overIssued && !errorText && (
        <div role="alert" data-testid="chip-count-over-issued" className="mb-3 p-2.5 rounded-xl bg-[#EF4444]/15 border border-[#EF4444] text-xs font-bold text-[#FCA5A5] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" aria-hidden="true" />
          <span>{overIssued}</span>
        </div>
      )}

      {!activeSeat ? (
        <div className="py-8 text-center">
          <p className="text-sm font-bold text-[#F2F7FF]">No Seated Players To Count</p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-[#040D18] border-2 border-[#1054AE] text-center">
            <p className="text-xs font-bold text-[#BDD0E2]">
              Seat {activeSeat.seat_number} · {activeSeat.player_name || 'Player'}
            </p>
            <p className="text-3xl font-mono font-black text-[#F2F7FF] mt-1 tabular-nums" data-testid="chip-count-draft-value">
              {parsedValue !== null ? parsedValue.toLocaleString() : (draft || '0')}
            </p>
          </div>

          {/* Large Touch Keypad */}
          <div className="grid grid-cols-3 gap-2">
            {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((digit) => (
              <SatinButton
                key={digit}
                variant="secondary"
                disabled={saving}
                onClick={() => setDraft((cur) => applyChipKeypadAction(cur, digit))}
                style={{ minHeight: 50 }}
                className="text-xl font-black"
              >
                {digit}
              </SatinButton>
            ))}
            <SatinButton
              variant="secondary"
              disabled={saving}
              onClick={() => setDraft((cur) => applyChipKeypadAction(cur, '.'))}
              style={{ minHeight: 50 }}
              className="text-xl font-black"
            >
              .
            </SatinButton>
            <SatinButton
              variant="secondary"
              disabled={saving}
              onClick={() => setDraft((cur) => applyChipKeypadAction(cur, '0'))}
              style={{ minHeight: 50 }}
              className="text-xl font-black"
            >
              0
            </SatinButton>
            <SatinButton
              variant="secondary"
              disabled={saving}
              onClick={() => setDraft((cur) => applyChipKeypadAction(cur, 'back'))}
              aria-label="Backspace"
              style={{ minHeight: 50 }}
              className="inline-flex items-center justify-center"
            >
              <Delete className="w-5 h-5" />
            </SatinButton>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <SatinButton
              variant="primary"
              disabled={saving || !draft}
              onClick={() => setDraft((cur) => applyChipKeypadAction(cur, 'K'))}
              style={{ minHeight: 48 }}
              className="text-sm font-black"
            >
              K (x1,000)
            </SatinButton>
            <SatinButton
              variant="primary"
              disabled={saving || !draft}
              onClick={() => setDraft((cur) => applyChipKeypadAction(cur, '000'))}
              style={{ minHeight: 48 }}
              className="text-sm font-black"
            >
              000
            </SatinButton>
            <SatinButton
              variant="danger"
              disabled={saving}
              onClick={() => setDraft('')}
              style={{ minHeight: 48 }}
              className="text-sm font-black"
            >
              Clear
            </SatinButton>
          </div>

          <div className="flex gap-2 pt-1">
            {!isLastSeat && (
              <SatinButton
                variant="secondary"
                disabled={saving}
                onClick={() => selectSeatIndex(safeSeatIdx + 1)}
                style={{ minHeight: 50 }}
                className="px-4 text-sm font-bold inline-flex items-center gap-1"
              >
                <SkipForward className="w-4 h-4" aria-hidden="true" /> Skip
              </SatinButton>
            )}
            <SatinButton
              variant="primary"
              disabled={preview || saving || rosterChanged || parsedValue === null}
              onClick={handleSaveAndNext}
              style={{ minHeight: 50, flex: 1 }}
              className="text-base font-extrabold inline-flex items-center justify-center gap-2"
            >
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
              {saving ? 'Saving...' : isLastSeat ? 'Save & Finish' : 'Save & Next'}
            </SatinButton>
          </div>
        </div>
      )}
    </SatinDialog>
  );
}
