import { floorOperationKey, finishFloorOperation } from '../../../lib/commander/floorOperationKey';
/**
 * Live Dealer Push-String Board (#SMARTERDESIGN)
 *
 * Displays:
 * - One push clock: a hydration-safe MM:SS countdown to the next push that
 *   turns to "Push Due Now", then counts up as "Late Push" in red
 * - Down Length keys (20 / 30 / 40 Min). The choice is SAVED FOR THE ROOM on
 *   the server (2026-12-22), so the wall TVs and table tablets count the same
 *   down. It used to live in this browser's localStorage only.
 * - 1-Tap "Push String" (Advance Entire String) with confirmation,
 *   playSuccess(), broadcastChange('dealers') and the refresh callback
 * - variant="strip" (Dealers page): the horizontal flow strip
 *   [Next In] -> [Table 1] -> [Table 2] -> ... -> [To Break]
 * - variant="board" (Dealer Rotation): no strip, the page's table list is the
 *   string; the room state goes up through onRoomState
 * - Break Tables keys: the dealer pushed out of a marked table goes on a timed
 *   break (src/lib/commander/dealerBreakTable.js)
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Clock,
  Coffee,
  MonitorSmartphone,
  Play,
  UserCheck,
  Zap,
} from 'lucide-react';
import InlineStyle from '../shared/InlineStyle';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber, apiFailed, apiError, readJson } from '../../../lib/commander/apiShape';
import { playSeatCall, playSuccess } from '../../../lib/commander/soundEngine';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import {
  DEALER_DOWN_OPTIONS,
  LATE_PUSH_GRACE_MINUTES,
  normalizeDownMinutes,
} from '../../../lib/commander/dealerDownAlerts';
import useLastGoodData from '../../../lib/commander/useLastGoodData';
import FloorDataStatus from '../shared/FloorDataStatus';
import { isOnTimedBreak } from '../../../lib/commander/dealerString';

const INTERVAL_OPTIONS = DEALER_DOWN_OPTIONS;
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
  variant = 'strip',
  onRoomState = null,
}) {
  const isBoard = variant === 'board';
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
  const [bombPotTriggerAlert, setBombPotTriggerAlert] = useState(null);
  const [breakTableMinutes, setBreakTableMinutes] = useState(DEFAULT_BREAK_TABLE_MINUTES);
  const [markingTableId, setMarkingTableId] = useState(null);

  const dueAlertCycleRef = useRef(null);
  const [savingInterval, setSavingInterval] = useState(false);
  // A down length the operator just picked wins over a read that was already
  // in flight when they picked it.
  const intervalPickRef = useRef(0);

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
      const pickAtStart = intervalPickRef.current;
      const res = await commanderFetch(
        `/api/commander/dealers/push-string?venue_id=${encodeURIComponent(venueId)}`,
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
      // The room's saved down length is the truth for every screen.
      if (payload.down_minutes != null && pickAtStart === intervalPickRef.current) {
        setIntervalMinutes(normalizeDownMinutes(payload.down_minutes));
      }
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
  }, [venueId, markGood, markStale]);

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

  // Saves the down length for the whole room. The server tells every tablet
  // and TV; this screen shows the choice at once and puts the old one back if
  // the save is refused.
  const handleSelectInterval = async (mins) => {
    if (!venueId || savingInterval || mins === intervalMinutes || !INTERVAL_OPTIONS.includes(mins)) return;
    const previous = intervalMinutes;
    intervalPickRef.current += 1;
    setIntervalMinutes(mins);
    dueAlertCycleRef.current = null;
    setSavingInterval(true);
    setActionError(null);
    try {
      const res = await commanderFetch(PUSH_STRING_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_down_minutes', venue_id: venueId, down_minutes: mins }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        intervalPickRef.current += 1;
        setIntervalMinutes(previous);
        setActionError(apiError(res, json, 'Could Not Save The Down Length'));
        return;
      }
      broadcastChange('dealers');
      setStatusNote(`Down Length Saved: ${mins} Minutes For The Whole Room`);
      await fetchString();
    } catch (err) {
      console.warn('[PushStringPanel] down length save error:', err);
      intervalPickRef.current += 1;
      setIntervalMinutes(previous);
      setActionError('Could Not Save The Down Length. Check Your Connection And Try Again.');
    } finally {
      setSavingInterval(false);
    }
  };

  // The push clock follows the dealer who has been down longest, as the wall TV
  // does. Timing it from the newest assignment restarted the clock every time
  // one open table was filled.
  const pushClockStart = useMemo(() => {
    const starts = stringSlots.filter((s) => s.dealer_id && s.started_at)
      .map((s) => new Date(s.started_at).getTime()).filter(Number.isFinite);
    return starts.length ? new Date(Math.min(...starts)).toISOString() : lastPushAt;
  }, [stringSlots, lastPushAt]);

  // Compute next push countdown
  const remainingMs = useMemo(() => {
    if (!pushClockStart || nowMs === null) return null;
    const startTs = new Date(pushClockStart).getTime();
    if (!Number.isFinite(startTs)) return null;
    const targetTs = startTs + intervalMinutes * 60 * 1000;
    return Math.max(0, targetTs - nowMs);
  }, [pushClockStart, nowMs, intervalMinutes]);

  const isPushDue = Boolean(
    pushClockStart
    && nowMs !== null
    && remainingMs !== null
    && remainingMs <= 0
    && stringSlots.length > 0
  );

  // Chime once per push cycle when countdown hits 00:00
  useEffect(() => {
    if (!isPushDue || !pushClockStart) return;
    const cycleKey = `${pushClockStart}:${intervalMinutes}`;
    if (dueAlertCycleRef.current === cycleKey) return;
    dueAlertCycleRef.current = cycleKey;
    playSeatCall();
  }, [isPushDue, pushClockStart, intervalMinutes]);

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
      if (payload.bomb_pot_trigger?.triggered) {
        setBombPotTriggerAlert(payload.bomb_pot_trigger);
      } else {
        setBombPotTriggerAlert(null);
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

  const isSoon = remainingMs !== null && remainingMs > 0 && remainingMs <= 5 * 60 * 1000;
  // Past the push point the clock counts UP, so the floor reads how late it is.
  const overdueMs = isPushDue && pushClockStart && nowMs !== null
    ? Math.max(0, nowMs - (new Date(pushClockStart).getTime() + intervalMinutes * 60 * 1000))
    : 0;
  const isLate = overdueMs >= LATE_PUSH_GRACE_MINUTES * 60 * 1000;
  const countdownLabel = isPushDue ? `+${formatCountdown(overdueMs)}` : formatCountdown(remainingMs);
  const clockState = isLate ? 'late' : isPushDue ? 'due' : isSoon ? 'soon' : 'ok';
  const clockTitle = stringSlots.length === 0
    ? 'Next Push'
    : isLate ? 'Late Push' : isPushDue ? 'Push Due Now' : 'Next Push';
  const pushProgress = remainingMs === null
    ? 0
    : Math.min(1, Math.max(0, 1 - remainingMs / (intervalMinutes * 60 * 1000)));

  // The page (board variant) draws the tables itself and needs the room's
  // saved down length to time every row.
  const breakTableKey = stringSlots.filter((s) => s.is_break_table).map((s) => s.table_id).join(',');
  useEffect(() => {
    if (typeof onRoomState === 'function') onRoomState({ downMinutes: intervalMinutes, lastPushAt, breakTableIds: breakTableKey ? breakTableKey.split(',') : [], breakTableMinutes });
  }, [intervalMinutes, lastPushAt, breakTableKey, breakTableMinutes, onRoomState]);

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-label="Live Dealer Push String"
      className="cmd-push-panel"
      data-clock={clockState}
    >
      <InlineStyle css={PUSH_PANEL_CSS} />

      {/* One Clock, One Key */}
      <div className="cmd-push-hero">
        <div
          aria-label="Next Push Countdown"
          className="cmd-push-clock"
          data-state={clockState}
          data-dark-surface=""
        >
          <div className="cmd-push-clock__label">
            {isPushDue ? <Bell className="w-4 h-4 shrink-0" /> : <Clock className="w-4 h-4 shrink-0" />}
            <span>{clockTitle}</span>
          </div>
          <div className="cmd-push-clock__time">{countdownLabel}</div>
          <div className="cmd-push-clock__track" aria-hidden="true">
            <span style={{ width: `${Math.round((isPushDue ? 1 : pushProgress) * 100)}%` }} />
          </div>
        </div>

        <div className="cmd-push-hero__side">
          <SatinButton
            variant="primary"
            size="lg"
            data-focus="push"
            onClick={handleAdvanceClick}
            disabled={!canAdvance}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 cmd-push-go"
          >
            <Play className="w-5 h-5 shrink-0" />
            <span>{advancing ? 'Pushing...' : 'Push String'}</span>
          </SatinButton>
          <div className="cmd-push-hero__count">
            <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" />
            <span>
              {loading ? 'Loading...' : errorMsg ? 'Unavailable' : `${stringSlots.length} ${stringSlots.length === 1 ? 'Table' : 'Tables'} In The String`}
            </span>
          </div>
        </div>
      </div>

      {/* Down Length: Saved For The Room, Synced To TVs And Tablets */}
      <div className="cmd-push-settings">
        <div className="cmd-push-settings__down">
          <span className="cmd-push-settings__label" id="cmd-push-down-label">Down Length</span>
          <div role="group" aria-label="Push Interval Selector" className="cmd-push-settings__keys">
            {INTERVAL_OPTIONS.map((mins) => (
              <SatinChip
                key={mins}
                selected={intervalMinutes === mins}
                disabled={savingInterval}
                onClick={() => handleSelectInterval(mins)}
                aria-label={`${mins} Minute Down`}
                className="min-h-[44px] min-w-[52px] justify-center text-sm font-bold"
              >
                {mins}m
              </SatinChip>
            ))}
          </div>
        </div>
        {isBoard && stringSlots.length > 0 && (
          <div className="cmd-push-settings__down" data-testid="break-tables">
            <span className="cmd-push-settings__label">Break Tables</span>
            <div role="group" aria-label="Break Tables" className="cmd-push-settings__keys">
              {stringSlots.map((slot) => (
                <SatinChip
                  key={slot.table_id}
                  selected={Boolean(slot.is_break_table)}
                  data-testid={`break-table-toggle-${slot.table_number}`}
                  disabled={markingTableId !== null}
                  onClick={() => toggleBreakTable(slot)}
                  aria-label={`Table ${slot.table_number} Dealer Break Table`}
                  title={`The Dealer Pushed Out Goes On Break For ${breakTableMinutes} Minutes`}
                  className="min-h-[44px] min-w-[52px] justify-center text-sm font-bold"
                >
                  T{slot.table_number}
                  {slot.is_break_table && <b aria-label="Break" className="ml-2 mr-4">B</b>}
                </SatinChip>
              ))}
            </div>
          </div>
        )}
        {isBoard && toBreakNames.length > 0 && (
          <div className="cmd-push-settings__sync" data-testid="push-string-to-break">
            <Coffee className="w-4 h-4 shrink-0" />
            <span>Next Push Sends To Break: {toBreakNames.join(', ')}</span>
          </div>
        )}
        <div className="cmd-push-settings__sync" role="note">
          <MonitorSmartphone className="w-4 h-4 shrink-0" />
          <span>Auto Sync On · TVs And Table Tablets Update With Every Change</span>
        </div>
      </div>

      {/* Push Due Now Banner (Dealers Page Strip) */}
      {isPushDue && !isBoard && (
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
          <SatinButton
            type="button"
            variant="primary"
            size="sm"
            onClick={handleAdvanceClick}
            disabled={!canAdvance}
            className="min-h-[44px] rounded-lg bg-[#1054AE] px-3 py-1 text-xs font-extrabold text-white"
          >
            Advance Now
          </SatinButton>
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
            <SatinButton
              key={item.label}
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => fetchString()}
              className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-xs font-bold text-[#F2F7FF]"
            >
              {item.label}
            </SatinButton>
          )))}
        </div>
      )}
      {statusNote && !errorMsg && !actionError && (
        <div className="mt-3 rounded-xl border border-[#1054AE] bg-[#040D18] px-3.5 py-2 text-xs font-semibold text-[#F2F7FF]">
          {statusNote}
        </div>
      )}
      {bombPotTriggerAlert?.triggered && (
        <SatinPanel
          depth="raised"
          role="status"
          data-testid="push-string-bomb-pot-banner"
          className="mt-3 rounded-xl border border-[#1054AE] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 text-xs font-extrabold text-[#F2F7FF]">
            <Zap className="w-4 h-4 shrink-0 text-[#F2F7FF]" />
            <span>
              {bombPotTriggerAlert.announcement ||
                `Bomb Pot Triggered: $${asNumber(bombPotTriggerAlert.ante_dollars, 5)} Ante · ${
                  bombPotTriggerAlert.is_double_board ? 'Double Board' : 'Single Board'
                } ${String(bombPotTriggerAlert.game_variant || 'PLO').replace(/_/g, ' ').toUpperCase()}`}
            </span>
          </div>
          <SatinButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setBombPotTriggerAlert(null)}
            className="min-h-[44px] px-3 text-xs font-bold"
          >
            Dismiss
          </SatinButton>
        </SatinPanel>
      )}

      <FloorDataStatus lastGood={lastGood} onRetry={() => fetchString()} />

      {/* Visual Horizontal Flow Strip (Dealers Page). On Dealer Rotation the
          page's table list is the string, so the board variant has no strip. */}
      {!isBoard && (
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
          <div className="flex items-stretch gap-2 overflow-x-auto pb-1" tabIndex={0} role="group" aria-label="Push String">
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
      )}
    </SatinPanel>
  );
}

const PUSH_PANEL_CSS = `
  .cmd-push-panel { padding: 16px; }
  .cmd-push-hero { display: flex; align-items: stretch; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
  .cmd-push-clock { flex: 1 1 220px; min-height: 44px; min-width: 0; padding: 12px 16px 14px; border-radius: 14px;
    background: linear-gradient(180deg, #06111f 0%, #0a1b30 100%);
    border: 1px solid rgba(16, 84, 174, 0.55);
    box-shadow: inset 0 3px 8px rgba(0, 0, 0, 0.62), inset 0 -1px 0 rgba(170, 215, 255, 0.10), 0 1px 0 rgba(170, 215, 255, 0.10); }
  .cmd-push-clock__label { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 800; letter-spacing: 0.14em;
    text-transform: uppercase; color: #BDD0E2; }
  .cmd-push-clock__time { margin-top: 2px; font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-variant-numeric: tabular-nums;
    font-size: clamp(2.4rem, 9vw, 3.4rem); line-height: 1.05; font-weight: 800; letter-spacing: 0.03em;
    background: linear-gradient(180deg, #ffffff 0%, #dcecff 46%, #8fb4dc 100%); -webkit-background-clip: text; background-clip: text; color: transparent;
    filter: drop-shadow(0 2px 2px rgba(0, 0, 0, 0.55)); }
  .cmd-push-clock__track { margin-top: 10px; height: 8px; border-radius: 999px; overflow: hidden;
    background: #030a13; box-shadow: inset 0 2px 3px rgba(0, 0, 0, 0.7), 0 1px 0 rgba(170, 215, 255, 0.10); }
  .cmd-push-clock__track > span { display: block; height: 100%; border-radius: 999px; transition: width 0.9s linear;
    background: linear-gradient(180deg, #2f73d9 0%, #1054AE 58%, #0c3f8a 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 0 10px rgba(16, 84, 174, 0.55); }
  .cmd-push-clock[data-state="soon"], .cmd-push-clock[data-state="due"] { border-color: rgba(16, 84, 174, 0.95);
    box-shadow: inset 0 3px 8px rgba(0, 0, 0, 0.62), inset 0 -1px 0 rgba(170, 215, 255, 0.10), 0 0 0 1px rgba(16, 84, 174, 0.68), 0 0 18px rgba(16, 84, 174, 0.28); }
  .cmd-push-clock[data-state="due"] .cmd-push-clock__label { color: #F2F7FF; }
  .cmd-push-clock[data-state="late"] { border-color: rgba(239, 68, 68, 0.7);
    box-shadow: inset 0 3px 8px rgba(0, 0, 0, 0.62), 0 0 0 1px rgba(239, 68, 68, 0.3), 0 0 20px rgba(239, 68, 68, 0.3); }
  .cmd-push-clock[data-state="late"] .cmd-push-clock__label { color: #ff9a9a; }
  .cmd-push-clock[data-state="late"] .cmd-push-clock__time { background: linear-gradient(180deg, #ffe1e1 0%, #ff8f8f 50%, #e23b3b 100%);
    -webkit-background-clip: text; background-clip: text; color: transparent; }
  .cmd-push-clock[data-state="late"] .cmd-push-clock__track > span { background: linear-gradient(180deg, #ff9a9a 0%, #e23b3b 60%, #a81f1f 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 0 10px rgba(239, 68, 68, 0.6); }
  .cmd-push-hero__side { flex: 1 1 200px; display: flex; flex-direction: column; justify-content: center; gap: 8px; min-width: 0; }
  .cmd-push-go { width: 100%; min-height: 64px; font-size: 1.125rem; font-weight: 800; letter-spacing: 0.02em; }
  .cmd-push-hero__count { display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; font-weight: 700; color: var(--sd-silver, #BDD0E2); }
  .cmd-push-settings { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--sd-border, #2A4560);
    display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; }
  .cmd-push-settings__down { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .cmd-push-settings__label { font-size: 12px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: var(--sd-silver, #BDD0E2); }
  .cmd-push-settings__keys { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .cmd-push-settings__sync { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: var(--sd-silver, #BDD0E2); min-width: 0; }
  @media (prefers-reduced-motion: reduce) { .cmd-push-clock__track > span { transition: none; } }
`;
