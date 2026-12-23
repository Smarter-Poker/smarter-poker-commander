import { floorOperationKey, finishFloorOperation } from '../../../lib/commander/floorOperationKey';
/**
 * Live Dealer Push-String Board (#SMARTERDESIGN)
 *
 * Displays:
 * - Configurable Push Interval selector (20 Min / 30 Min / 40 Min)
 * - Hydration-safe live MM:SS countdown timer until next push
 * - Crisp #1054AE "Push Due Now" banner + playSeatCall() chime at 00:00
 * - Visual horizontal flow strip: [On Deck] -> [Table 1] -> [Table 2] -> ... -> [To Break]
 * - Break Table mark on every table: the dealer pushed out of a break table
 *   goes on a timed break (src/lib/commander/dealerBreakTable.js)
 * - 1-Tap "Advance Entire String" action with confirmation, playSuccess(), broadcastChange('dealers'), and refresh callback
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Clock,
  Coffee,
  Play,
  UserCheck,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';
import { playSeatCall, playSuccess } from '../../../lib/commander/soundEngine';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import useLastGoodData from '../../../lib/commander/useLastGoodData';
import FloorDataStatus from '../shared/FloorDataStatus';
import { SatinChip } from '../shared/Satin';
import { isOnTimedBreak } from '../../../lib/commander/dealerString';

const INTERVAL_OPTIONS = [20, 30, 40];
const DEFAULT_BREAK_TABLE_MINUTES = 30;
export const PUSH_STRING_ENDPOINT = '/api/commander/dealers/push-string';

/**
 * Why the string cannot advance right now, and where the operator fixes it.
 * Every reason other than loading carries at least one action: a route to the
 * screen that resolves it, or 'refresh' to reload the server string.
 */
export function advanceBlock({ loading, errorMsg, slotCount, hasAnySeatedDealer, hasIncoming }) {
  if (loading) return { code: 'loading', text: 'Loading Dealer Assignments.', actions: [] };
  if (errorMsg) {
    return { code: 'error', text: 'Refresh The Push String Before Advancing.',
      actions: [{ label: 'Refresh Push String', action: 'refresh' }] };
  }
  if (!slotCount) {
    return { code: 'no_tables', text: 'Open A Game To Add Its Table To The Rotation.',
      actions: [{ label: 'Open A Game', href: '/commander/open-game' }, { label: 'View Tables', href: '/commander/tables' }] };
  }
  if (!hasAnySeatedDealer && !hasIncoming) {
    return { code: 'no_dealer', text: 'Make A Dealer Available Or Assign A Dealer To A Table First.',
      actions: [{ label: 'Open Dealer Roster', href: '/commander/dealers' }, { label: 'Assign Dealers', href: '/commander/table-assignments' }] };
  }
  return null;
}

/**
 * The exact advance request, minted once from the server's own slot order.
 * The operation key covers everything that is sent (endpoint, interval, slots,
 * incoming dealer), so a retry replays only this request and any change to it
 * gets a fresh key instead of the stored receipt of a different push.
 */
export function buildAdvanceRequest({ venueId, intervalMinutes, stringSlots, incomingDealerId }) {
  const body = {
    action: 'advance',
    venue_id: venueId,
    push_interval_minutes: intervalMinutes,
    slots: stringSlots.map(({ table_id, rotation_id, dealer_id }) => ({ table_id, rotation_id, dealer_id })),
    incoming_dealer_id: incomingDealerId || null,
  };
  body.request_id = floorOperationKey(venueId, 'push', { endpoint: PUSH_STRING_ENDPOINT, ...body });
  return body;
}

function formatCountdown(remainingMs) {
  if (remainingMs === null || remainingMs === undefined || !Number.isFinite(remainingMs)) {
    return '--:--';
  }
  const safeSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = String(Math.floor(safeSeconds / 60)).padStart(2, '0');
  const secs = String(safeSeconds % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function minutesElapsed(startedAt, nowMs) {
  if (!startedAt || !nowMs) return null;
  const startedTs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedTs)) return null;
  const diff = Math.floor((nowMs - startedTs) / 60000);
  return diff > 0 ? diff : 0;
}

export default function PushStringPanel({
  venueId,
  requestConfirm,
  onRotated,
  refreshKey = 0,
  focusTableId = null,
  advanceRef = null,
  onAdvanceStateChange = null,
}) {
  const [stringSlots, setStringSlots] = useState([]);
  const [onDeck, setOnDeck] = useState([]);
  const [onBreak, setOnBreak] = useState([]);
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [lastPushAt, setLastPushAt] = useState(null);
  const [nowMs, setNowMs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [advancing, setAdvancing] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const lastGood = useLastGoodData();
  const [actionError, setActionError] = useState(null);
  const [statusNote, setStatusNote] = useState(null);
  const [breakTableMinutes, setBreakTableMinutes] = useState(DEFAULT_BREAK_TABLE_MINUTES);
  const [markingTableId, setMarkingTableId] = useState(null);

  const dueAlertCycleRef = useRef(null);

  // Restore saved venue push interval preference after mount (hydration-safe)
  useEffect(() => {
    if (!venueId || typeof window === 'undefined') return;
    try {
      const saved = window.localStorage.getItem(`cmd_push_interval_${venueId}`);
      const parsed = parseInt(saved, 10);
      if (INTERVAL_OPTIONS.includes(parsed)) {
        setIntervalMinutes(parsed);
      }
    } catch {
      // ignore storage errors
    }
  }, [venueId]);

  // Hydration-safe 1-second clock tick for MM:SS countdown
  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Auto-clear transient inline status note
  useEffect(() => {
    if (!statusNote) return;
    const t = setTimeout(() => setStatusNote(null), 4500);
    return () => clearTimeout(t);
  }, [statusNote]);

  const { succeed: markGood, fail: markStale } = lastGood;

  const fetchString = useCallback(async (signal) => {
    if (!venueId) return;
    const sigOpt = signal instanceof AbortSignal ? { signal } : {};
    try {
      const res = await commanderFetch(
        `/api/commander/dealers/push-string?venue_id=${encodeURIComponent(venueId)}&push_interval_minutes=${intervalMinutes}`,
        sigOpt
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        if (markStale()) return;
        setErrorMsg(apiError(res, json, 'Push String'));
        return;
      }
      setErrorMsg(null);
      const payload = apiData(json);
      setStringSlots(asArray(payload.string_slots));
      setOnDeck(asArray(payload.on_deck));
      setOnBreak(asArray(payload.on_break));
      setLastPushAt(payload.last_push_at || null);
      setBreakTableMinutes(asNumber(payload.break_table_minutes, DEFAULT_BREAK_TABLE_MINUTES) || DEFAULT_BREAK_TABLE_MINUTES);
      markGood();
    } catch (err) {
      if (err?.name === 'AbortError') return;
      console.warn('[PushStringPanel] fetch error:', err);
      if (markStale()) return;
      setErrorMsg('Could Not Load Push String');
    } finally {
      setLoading(false);
    }
  }, [venueId, intervalMinutes, markGood, markStale]);

  useEffect(() => {
    if (!venueId) return;
    const controller = new AbortController();
    fetchString(controller.signal);
    const poll = setInterval(() => fetchString(controller.signal), 30000);
    return () => {
      controller.abort();
      clearInterval(poll);
    };
  }, [venueId, fetchString, refreshKey]);

  useCommanderSync(venueId, () => fetchString(), { entities: ['dealers', 'tables'] });

  const handleSelectInterval = (mins) => {
    setIntervalMinutes(mins);
    dueAlertCycleRef.current = null;
    if (venueId && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`cmd_push_interval_${venueId}`, String(mins));
      } catch {
        // ignore storage errors
      }
    }
  };

  // Compute next push countdown
  const remainingMs = useMemo(() => {
    if (!lastPushAt || nowMs === null) return null;
    const startTs = new Date(lastPushAt).getTime();
    if (!Number.isFinite(startTs)) return null;
    const targetTs = startTs + intervalMinutes * 60 * 1000;
    return Math.max(0, targetTs - nowMs);
  }, [lastPushAt, nowMs, intervalMinutes]);

  const isPushDue = Boolean(
    lastPushAt
    && nowMs !== null
    && remainingMs !== null
    && remainingMs <= 0
    && stringSlots.length > 0
  );

  // Chime once per push cycle when countdown hits 00:00
  useEffect(() => {
    if (!isPushDue || !lastPushAt) return;
    const cycleKey = `${lastPushAt}:${intervalMinutes}`;
    if (dueAlertCycleRef.current === cycleKey) return;
    dueAlertCycleRef.current = cycleKey;
    playSeatCall();
  }, [isPushDue, lastPushAt, intervalMinutes]);

  // Mark or unmark a table as a break table, then read the string again.
  const toggleBreakTable = useCallback(async (slot) => {
    if (!slot?.table_id || markingTableId) return;
    setMarkingTableId(String(slot.table_id));
    setActionError(null);
    try {
      const res = await commanderFetch('/api/commander/tables/dealer-break-table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, table_id: slot.table_id, break_table: !slot.is_break_table }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setActionError(apiError(res, json, 'Dealer Break Table'));
        return;
      }
      setStatusNote(apiData(json)?.message || 'Dealer Break Table Updated');
      broadcastChange('tables');
      await fetchString();
    } catch (err) {
      console.warn('[PushStringPanel] break table error:', err);
      setActionError('Could Not Update Dealer Break Table. Check Your Connection And Try Again.');
    } finally {
      setMarkingTableId(null);
    }
  }, [venueId, markingTableId, fetchString]);

  const lastSlot = stringSlots.length > 0 ? stringSlots[stringSlots.length - 1] : null;
  const outgoingToBreakName = lastSlot?.dealer_name || null;
  // Everyone the next push sends to break: the dealer on each break table, then the end of the string.
  const toBreakNames = useMemo(() => {
    const names = stringSlots.slice(0, -1).filter((slot) => slot.is_break_table && slot.dealer_name).map((slot) => slot.dealer_name);
    if (outgoingToBreakName) names.push(outgoingToBreakName);
    return [...new Set(names)];
  }, [stringSlots, outgoingToBreakName]);

  const incomingOnDeck = useMemo(() => {
    if (onDeck.length > 0) return onDeck[0];
    const fallbackBreak = onBreak.find((d) => !isOnTimedBreak(d) && (!lastSlot?.dealer_id || String(d.id) !== String(lastSlot.dealer_id)));
    return fallbackBreak || null;
  }, [onDeck, onBreak, lastSlot]);

  const hasAnySeatedDealer = stringSlots.some((s) => Boolean(s.dealer_id));
  const blocked = advanceBlock({
    loading, errorMsg, slotCount: stringSlots.length, hasAnySeatedDealer, hasIncoming: Boolean(incomingOnDeck),
  });
  const advanceReason = blocked?.text || null;
  const canAdvance = Boolean(venueId && !advancing && !advanceReason);

  const submitting = useRef(false);
  const executeAdvance = async (request) => {
    if (!venueId || submitting.current) return;
    submitting.current = true;
    setAdvancing(true);
    setActionError(null);
    setStatusNote(null);
    try {
      const res = await commanderFetch(PUSH_STRING_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        await fetchString();
        setActionError(apiError(res, json, 'Failed To Advance Push String'));
        return;
      }

      const payload = apiData(json);
      const pushedAt = payload.pushed_at || null;
      const rotatedCount = asNumber(payload.rotated_count, 0);
      if (pushedAt) {
        setLastPushAt(pushedAt);
        dueAlertCycleRef.current = null;
      }

      finishFloorOperation(venueId, 'push');
      playSuccess();
      broadcastChange('dealers');
      broadcastChange('tables');
      await fetchString();

      const summaryBits = [`${rotatedCount} Seated`];
      if (payload.entered_table_1?.name) {
        summaryBits.push(`${payload.entered_table_1.name} Entered Table ${payload.entered_table_1.table_number}`);
      }
      if (payload.moved_to_break?.name) {
        summaryBits.push(`${payload.moved_to_break.name} To Break`);
      }
      setStatusNote(`Push String Advanced: ${summaryBits.join(' · ')}`);

      if (typeof onRotated === 'function') {
        onRotated(payload);
      }
    } catch (err) {
      console.warn('[PushStringPanel] advance error:', err);
      setActionError('Could Not Confirm The Push. Refresh The String Before Retrying.');
    } finally {
      submitting.current = false;
      setAdvancing(false);
    }
  };

  const handleAdvanceClick = () => {
    if (!canAdvance) return;
    const summaryParts = [];
    if (incomingOnDeck?.name && stringSlots[0]) {
      summaryParts.push(`${incomingOnDeck.name} Enters Table ${stringSlots[0].table_number}`);
    }
    stringSlots.slice(0, -1).forEach((slot, i) => {
      // A break table cuts the string: its dealer rests and a rested dealer opens the next table.
      if (slot.is_break_table) {
        if (slot.dealer_name) summaryParts.push(`${slot.dealer_name} Goes To Break For ${breakTableMinutes} Minutes`);
        summaryParts.push(`A Rested Dealer Opens Table ${stringSlots[i + 1].table_number}`);
        return;
      }
      if (slot.dealer_name) summaryParts.push(`${slot.dealer_name} Goes To Table ${stringSlots[i + 1].table_number}`);
    });
    const request = buildAdvanceRequest({
      venueId, intervalMinutes, stringSlots, incomingDealerId: incomingOnDeck?.id || null,
    });
    if (outgoingToBreakName) {
      summaryParts.push(lastSlot?.is_break_table
        ? `${outgoingToBreakName} Goes To Break For ${breakTableMinutes} Minutes`
        : `${outgoingToBreakName} Goes To Break`);
    }
    const detailText = summaryParts.length > 0 ? ` (${summaryParts.join(', ')})` : '';
    const promptText = `Advance Entire Push String Across ${stringSlots.length} Active ${stringSlots.length === 1 ? 'Table' : 'Tables'}${detailText}?`;

    if (typeof requestConfirm === 'function') {
      requestConfirm(promptText, () => executeAdvance(request), {
        confirmLabel: 'Advance Entire String',
        cancelLabel: 'Cancel',
        variant: 'info',
      });
    } else {
      executeAdvance(request);
    }
  };

  // The page-level Push String control calls this same handler, so there is
  // one advance path, one request shape and one operation key.
  if (advanceRef && typeof advanceRef === 'object') advanceRef.current = handleAdvanceClick;
  const blockedCode = blocked?.code || null;
  useEffect(() => {
    if (typeof onAdvanceStateChange === 'function') {
      onAdvanceStateChange({ block: blocked, canAdvance, advancing });
    }
    // blocked is rebuilt every render; its code identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockedCode, canAdvance, advancing, onAdvanceStateChange]);

  // Arriving from Needs Attention with ?tableId=: bring that slot into view once.
  const focusedScrollRef = useRef(null);
  const focusKey = focusTableId == null ? null : String(focusTableId);
  const hasFocusedSlot = Boolean(focusKey && stringSlots.some((s) => String(s.table_id) === focusKey));
  useEffect(() => {
    if (!hasFocusedSlot || focusedScrollRef.current === focusKey || typeof document === 'undefined') return;
    const el = document.getElementById(`push-slot-${focusKey}`);
    if (!el) return;
    focusedScrollRef.current = focusKey;
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  }, [hasFocusedSlot, focusKey]);

  const countdownLabel = formatCountdown(remainingMs);
  const isSoon = remainingMs !== null && remainingMs > 0 && remainingMs <= 5 * 60 * 1000;

  return (
    <section
      aria-label="Live Dealer Push String"
      className={`rounded-2xl border bg-[#0A1829] p-4 shadow-sm transition-colors ${
        isPushDue ? 'border-[#1054AE]' : 'border-[#2A4560]'
      }`}
    >
      {/* Top Header Row: Title, Interval Selector, Countdown, Advance CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            <h2 className="text-sm font-bold tracking-wide text-[#F2F7FF] uppercase">
              Push String
            </h2>
            <span className="inline-flex items-center rounded-md border border-[#2A4560] bg-[#132A42] px-2 py-0.5 text-xs font-semibold text-[#F2F7FF]">
              {loading ? 'Loading...' : errorMsg ? 'Unavailable' : `${stringSlots.length} ${stringSlots.length === 1 ? 'Table' : 'Tables'}`}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Configurable Push Interval Selector */}
          <div
            role="group"
            aria-label="Push Interval Selector"
            className="inline-flex items-center rounded-lg border border-[#2A4560] bg-[#040D18] p-1"
          >
            {INTERVAL_OPTIONS.map((mins) => {
              const active = intervalMinutes === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handleSelectInterval(mins)}
                  className={`min-h-[44px] min-w-[44px] rounded-md px-2.5 text-xs font-bold transition-colors ${
                    active
                      ? 'bg-[#1054AE] text-[#F2F7FF]'
                      : 'text-[#9FB3C8] hover:bg-[#132A42] hover:text-[#F2F7FF]'
                  }`}
                >
                  {mins}m
                </button>
              );
            })}
          </div>

          {/* Live MM:SS Countdown Display */}
          <div
            aria-label="Next Push Countdown"
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-1.5 ${
              isPushDue
                ? 'border-[#1054AE] bg-[#132A42] text-[#F2F7FF]'
                : isSoon
                  ? 'border-[#1054AE] bg-[#040D18] text-[#F2F7FF]'
                  : 'border-[#2A4560] bg-[#040D18] text-[#F2F7FF]'
            }`}
          >
            <Clock className="w-4 h-4 shrink-0" />
            <span className="font-mono text-sm font-extrabold tracking-wider">
              {countdownLabel}
            </span>
          </div>

          {/* 1-Tap Push String Button */}
          <button
            type="button"
            data-focus="push"
            onClick={handleAdvanceClick}
            disabled={!canAdvance}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#1054AE] px-4 py-2 text-xs font-bold text-[#F2F7FF] hover:bg-[#0C55C0] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Play className="w-4 h-4 shrink-0" />
            <span>{advancing ? 'Pushing...' : 'Push String'}</span>
          </button>
        </div>
      </div>

      {/* Push Due Now Banner */}
      {isPushDue && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1054AE] bg-[#132A42] px-3.5 py-2.5"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold tracking-wide text-[#F2F7FF] uppercase">
            <Bell className="w-4 h-4 shrink-0" />
            <span>Push Due Now</span>
            <span className="font-semibold normal-case text-[#F2F7FF]">
              · {intervalMinutes} Min Down Complete - Ready To Advance String
            </span>
          </div>
          <button
            type="button"
            onClick={handleAdvanceClick}
            disabled={!canAdvance}
            className="min-h-[44px] rounded-lg bg-[#1054AE] px-3 py-1 text-xs font-extrabold text-white hover:bg-[#1054AE] disabled:opacity-50"
          >
            Advance Now
          </button>
        </div>
      )}

      {/* Error Or Success Feedback */}
      {(errorMsg || actionError) && (
        <div role="alert" className="mt-3 rounded-xl border border-[#EF4444] bg-[#040D18] px-3.5 py-2 text-xs font-semibold text-[#EF4444]">
          {errorMsg || actionError}
        </div>
      )}
      {blocked && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-[#BDD0E2]">
          <p>{blocked.text}</p>
          {blocked.actions.map((item) => (item.href ? (
            <Link
              key={item.label}
              href={item.href}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1054AE] bg-[#040D18] px-3 text-xs font-bold text-[#F2F7FF] hover:bg-[#132A42]"
            >
              {item.label}
            </Link>
          ) : (
            <button
              key={item.label}
              type="button"
              onClick={() => fetchString()}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#1054AE] bg-[#040D18] px-3 text-xs font-bold text-[#F2F7FF] hover:bg-[#132A42]"
            >
              {item.label}
            </button>
          )))}
        </div>
      )}
      {statusNote && !errorMsg && !actionError && (
        <div className="mt-3 rounded-xl border border-[#1054AE] bg-[#040D18] px-3.5 py-2 text-xs font-semibold text-[#F2F7FF]">
          {statusNote}
        </div>
      )}

      <FloorDataStatus lastGood={lastGood} onRetry={() => fetchString()} />

      {/* Visual Horizontal Flow Strip */}
      <div className="mt-4">
        {errorMsg && !lastGood.stale ? null : loading && stringSlots.length === 0 ? (
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-4 text-xs text-[#9FB3C8]">
            Loading Live Dealer Push String...
          </div>
        ) : stringSlots.length === 0 ? (
          <div className="rounded-xl border border-[#2A4560] bg-[#040D18] px-4 py-4 text-xs text-[#9FB3C8]">
            No Active Tables In Push String
          </div>
        ) : (
          <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
            {/* On Deck Card */}
            <div className="min-w-[136px] shrink-0 rounded-xl border border-[#1054AE] bg-[#040D18] px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#9FB3C8] uppercase">
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Next In</span>
              </div>
              <div className="mt-1 truncate text-sm font-bold text-[#F2F7FF]">
                {incomingOnDeck ? incomingOnDeck.name : 'Open'}
              </div>
            </div>

            {/* Seated Tables Along The String */}
            {stringSlots.map((slot) => {
              const downMins = minutesElapsed(slot.started_at, nowMs);
              const isOverdueSlot = downMins !== null && downMins >= intervalMinutes;
              const isFocusedSlot = focusKey !== null && String(slot.table_id) === focusKey;
              return (
                <div key={slot.table_id} className="flex items-center gap-2 shrink-0">
                  <ArrowRight className="w-4 h-4 text-[#445E77] shrink-0" />
                  <div
                    id={`push-slot-${slot.table_id}`}
                    aria-current={isFocusedSlot ? 'location' : undefined}
                    className={`min-w-[144px] rounded-xl border bg-[#040D18] px-3 py-2 ${
                      isFocusedSlot ? 'outline outline-2 -outline-offset-2 outline-[#1054AE] ' : ''
                    }${
                      isOverdueSlot
                        ? 'border-[#EF4444]'
                        : slot.dealer_id
                          ? 'border-[#2A4560]'
                          : 'border-[#445E77]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold text-[#9FB3C8] uppercase">
                        T{slot.table_number}
                      </span>
                      {downMins !== null && (
                        <span
                          className={`text-[11px] font-bold ${
                            isOverdueSlot ? 'text-[#EF4444]' : 'text-[#9FB3C8]'
                          }`}
                        >
                          {downMins}m
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate text-sm font-bold text-[#F2F7FF]">
                      {slot.dealer_name || 'Open'}
                    </div>
                    <SatinChip
                      selected={Boolean(slot.is_break_table)}
                      data-testid={`break-table-toggle-${slot.table_number}`}
                      disabled={markingTableId !== null}
                      onClick={() => toggleBreakTable(slot)}
                      title={slot.is_break_table
                        ? `The Dealer Pushed Out Of This Table Goes On Break For ${breakTableMinutes} Minutes. Tap To Turn Off.`
                        : `Make This A Dealer Break Table: The Dealer Pushed Out Goes On Break For ${breakTableMinutes} Minutes.`}
                      className="mt-2 min-h-11 w-full px-2 text-[11px] font-bold inline-flex items-center justify-center gap-1.5"
                    >
                      <Coffee className="w-3.5 h-3.5 shrink-0" />
                      {slot.is_break_table ? `Dealer Break · ${breakTableMinutes}m` : 'Dealer Break Table'}
                    </SatinChip>
                  </div>
                </div>
              );
            })}

            {/* To Break Card */}
            <div className="flex items-center gap-2 shrink-0">
              <ArrowRight className="w-4 h-4 text-[#445E77] shrink-0" />
              <div className="min-w-[136px] shrink-0 rounded-xl border border-[#2A4560] bg-[#040D18] px-3 py-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#9FB3C8] uppercase">
                  <Coffee className="w-3.5 h-3.5 shrink-0" />
                  <span>{lastSlot?.is_break_table ? `To Break · ${breakTableMinutes}m` : 'To Break'}</span>
                </div>
                <div className="mt-1 text-sm font-bold text-[#F2F7FF]" data-testid="push-string-to-break">
                  {toBreakNames.length > 0
                    ? toBreakNames.map((name) => <div key={name} className="truncate">{name}</div>)
                    : 'None'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
