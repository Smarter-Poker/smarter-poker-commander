import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import Router from 'next/router';
import { Loader2, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange, useCommanderSync } from '../../../lib/commander/useCommanderSync';
import useDealerRotationSignal from '../../../lib/commander/useDealerRotationSignal';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { createFloorRefresh } from '../../../lib/commander/floorRefresh';
import { finishFloorOperation, floorOperationKey } from '../../../lib/commander/floorOperationKey';
import { allowedFloorFeeds, createEntityThrottle, floorAttentionItems } from '../../../lib/commander/floorAttention';
import { canPerformFloorAction } from '../../../lib/commander/floorPermissions';
import {
  FloorWriteRecoveryBanner,
  isNetworkInterruptionError,
  useFloorWriteRecovery,
} from '../../../lib/commander/floorReconnectRecovery';
import { SatinButton } from '../shared/Satin';

// One combined read per refresh. The device registry can announce several
// changes at once, so those refetch at most once per 15 seconds. The fallback
// poll stays at one minute even while live events arrive: tablet heartbeats
// are never announced, and a tablet is flagged after five quiet minutes.
const DISPLAYS_THROTTLE_MS = 15000;
const POLL = { fastMs: 30000, slowMs: 60000 };

function actionKeyFor(row, action) {
  if (!action) return '';
  if (action.type === 'claim_call') return `claim:${action.callId || row.href}`;
  if (action.type === 'advance_push') return `push:${action.tableId || action.tableNumber || row.href}`;
  if (action.type === 'extend_seat_hold') return `extend-hold:${action.tableNumber}:${action.seatNumber}`;
  if (action.type === 'pickup_seat_hold') return `pickup-hold:${action.tableNumber}:${action.seatNumber}`;
  return `${action.type}:${action.href || row.href}`;
}

function rowActionsFor(row) {
  if (Array.isArray(row?.inlineActions) && row.inlineActions.length > 0) return row.inlineActions;
  return row?.inlineAction ? [row.inlineAction] : [];
}

function alertKeyFor(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.id !== undefined && row.id !== null && String(row.id).trim()) {
    return String(row.id).trim().slice(0, 240);
  }
  return [row.href || '', row.label || '', row.detail || '']
    .map((part) => String(part).trim())
    .join('|')
    .slice(0, 240);
}

export default function FloorAttention({ staff, tier, handoff = false, venueOverrides = null }) {
  const venue = staff?.venue_id;
  const role = staff?.role;
  const allowed = useMemo(() => allowedFloorFeeds(role, tier), [role, tier]);
  const enabled = Boolean(venue && role && allowed.length);
  const scope = JSON.stringify([venue, staff?.id, role, tier, handoff]);
  const [result, setResult] = useState(null);
  const [serverVenueOverrides, setServerVenueOverrides] = useState(null);
  const [busyActionKey, setBusyActionKey] = useState('');
  const [confirmPickupKey, setConfirmPickupKey] = useState('');
  const [actionFeedback, setActionFeedback] = useState(null);
  const [dismissedKeys, setDismissedKeys] = useState(() => new Set());
  const [clearingAlerts, setClearingAlerts] = useState(false);
  const request = useRef(null);

  useEffect(() => {
    setDismissedKeys(new Set());
  }, [venue]);

  const effectiveVenueOverrides = venueOverrides ?? serverVenueOverrides;

  useEffect(() => {
    if (!actionFeedback || actionFeedback.tone !== 'ok') return;
    const timer = setTimeout(() => setActionFeedback(null), 4500);
    return () => clearTimeout(timer);
  }, [actionFeedback]);

  const read = useCallback(async (signal) => {
    const params = new URLSearchParams({ venue_id: venue });
    if (handoff) params.set('handoff', '1');
    let json = null;
    try {
      const response = await commanderFetch('/api/commander/floor/attention?' + params, { signal });
      json = await readJson(response);
      if (apiFailed(response, json)) json = null;
    } catch {
      json = null;
    }
    // An unreachable endpoint reports every feed this screen shows as unavailable.
    const items = floorAttentionItems(allowed, json?.feeds);
    const extraItems = [];
    if (json?.maintenance_alerts) {
      extraItems.push(
        !json.maintenance_alerts.unavailable && Array.isArray(json.maintenance_alerts.rows)
          ? { rows: json.maintenance_alerts.rows }
          : { unavailable: 'Table Maintenance' }
      );
    }
    if (json?.overdue_hold_alerts) {
      extraItems.push(
        !json.overdue_hold_alerts.unavailable && Array.isArray(json.overdue_hold_alerts.rows)
          ? { rows: json.overdue_hold_alerts.rows }
          : { unavailable: 'Overdue Seat Holds' }
      );
    }
    if (json?.overdue_fill_alerts) {
      extraItems.push(
        !json.overdue_fill_alerts.unavailable && Array.isArray(json.overdue_fill_alerts.rows)
          ? { rows: json.overdue_fill_alerts.rows }
          : { unavailable: 'Overdue Chip Fills' }
      );
    }
    if (json?.anomaly_alerts) {
      extraItems.push(
        !json.anomaly_alerts.unavailable && Array.isArray(json.anomaly_alerts.rows)
          ? { rows: json.anomaly_alerts.rows }
          : { unavailable: 'Anomaly Alerts' }
      );
    }
    if (json?.system_alerts) {
      extraItems.push(
        !json.system_alerts.unavailable && Array.isArray(json.system_alerts.rows)
          ? { rows: json.system_alerts.rows }
          : { unavailable: 'System Heartbeats' }
      );
    }
    if (!signal.aborted) {
      if (json?.floor_role_permissions && typeof json.floor_role_permissions === 'object') {
        setServerVenueOverrides(json.floor_role_permissions);
      }
      setResult({ scope, items: [...items, ...extraItems] });
    }
  }, [scope, allowed, venue, handoff]);

  const refresh = useCallback(() => request.current?.refresh(), []);
  const throttle = useRef(null);
  useEffect(() => {
    const entity = createEntityThrottle(refresh, 'displays', DISPLAYS_THROTTLE_MS);
    throttle.current = entity;
    return () => {
      throttle.current = null;
      entity.stop();
    };
  }, [refresh]);
  const onChange = useCallback(changed => throttle.current ? throttle.current.onChange(changed) : refresh(), [refresh]);
  useEffect(() => {
    if (!enabled) return;
    const reader = createFloorRefresh(read);
    request.current = reader;
    reader.refresh();
    return () => {
      request.current = null;
      reader.stop();
    };
  }, [enabled, read]);
  useCommanderSync(enabled ? venue : null, onChange, { entities: ['floor_calls', 'dealers', 'games', 'tables', 'displays', 'settings'], poll: POLL });
  useDealerRotationSignal(enabled ? venue : null, () => refresh());

  const handleReconcile = useCallback(async (pending) => {
    const action = pending?.meta?.action;
    if (!action || !venue) return { confirmed: false };

    if (action.type === 'claim_call' && action.callId) {
      const qs = new URLSearchParams({
        id: String(action.callId),
        venue_id: String(venue),
        status: 'pending,acknowledged,en_route,resolved,cancelled',
      });
      const res = await commanderFetch('/api/commander/floor-calls?' + qs);
      const json = await readJson(res);
      if (apiFailed(res, json)) return { confirmed: false };
      const list = Array.isArray(json?.data) ? json.data : asArray(apiData(json).calls);
      const match = list.find(c => String(c?.id) === String(action.callId));
      if (match && match.status !== 'pending') {
        finishFloorOperation(venue, 'attention-claim-' + action.callId);
        broadcastChange('floor_calls');
        await refresh();
        return { confirmed: true, message: 'Action Confirmed After Reconnect' };
      }
      return { confirmed: false, message: 'Call Is Still Pending - Tap Retry Action To Claim' };
    }

    if (action.type === 'advance_push') {
      const qs = new URLSearchParams({ venue_id: String(venue) });
      const res = await commanderFetch('/api/commander/dealers/push-string?' + qs);
      const json = await readJson(res);
      if (apiFailed(res, json)) return { confirmed: false };
      const payload = apiData(json);
      const lastPushMs = Date.parse(payload.last_push_at || '');
      if (Number.isFinite(lastPushMs) && pending.interruptedAt && lastPushMs >= pending.interruptedAt - 10000) {
        finishFloorOperation(venue, 'attention-push-' + (action.tableNumber ?? 'all'));
        broadcastChange('dealers');
        broadcastChange('tables');
        await refresh();
        return { confirmed: true, message: 'Action Confirmed After Reconnect' };
      }
      return { confirmed: false, message: 'Push Not Confirmed Yet - Tap Retry Action To Resend Safely' };
    }

    if (action.type === 'extend_seat_hold' || action.type === 'pickup_seat_hold') {
      const qs = new URLSearchParams({ venue_id: String(venue) });
      if (handoff) qs.set('handoff', '1');
      const res = await commanderFetch('/api/commander/floor/attention?' + qs);
      const json = await readJson(res);
      if (apiFailed(res, json)) return { confirmed: false };
      const holds = asArray(json?.overdue_hold_alerts?.rows);
      const stillOverdue = holds.some(
        (h) => Number(h?.tableNumber) === Number(action.tableNumber)
          && Number(h?.seatNumber) === Number(action.seatNumber)
      );
      if (!stillOverdue) {
        const slotPrefix = action.type === 'extend_seat_hold' ? 'attention-extend-hold-' : 'attention-pickup-hold-';
        finishFloorOperation(venue, `${slotPrefix}${action.tableNumber}-${action.seatNumber}`);
        broadcastChange('tables');
        broadcastChange('games');
        await refresh();
        return { confirmed: true, message: 'Seat Hold Update Confirmed After Reconnect' };
      }
      return { confirmed: false, message: 'Seat Hold Is Still Overdue - Tap Retry Action To Resend Safely' };
    }

    return { confirmed: false };
  }, [venue, handoff, refresh]);

  const recovery = useFloorWriteRecovery({ onReconcile: handleReconcile });

  const canRunInlineAction = useCallback((action) => {
    if (!action || !staff) return false;
    if (action.type === 'claim_call') {
      const key = action.priority === 'urgent' ? 'claim_urgent_calls' : 'claim_service_calls';
      return canPerformFloorAction(staff, key, effectiveVenueOverrides);
    }
    if (action.type === 'advance_push') {
      return canPerformFloorAction(staff, 'advance_rotation', effectiveVenueOverrides);
    }
    if (action.type === 'open_transfer') {
      return canPerformFloorAction(staff, 'manage_must_move', effectiveVenueOverrides);
    }
    if (action.type === 'extend_seat_hold' || action.type === 'pickup_seat_hold') {
      return canPerformFloorAction(staff, 'seat_waitlist', effectiveVenueOverrides);
    }
    return false;
  }, [staff, effectiveVenueOverrides]);

  const executeInlineAction = useCallback(async (row, action, preservedOperationKey = null) => {
    if (!action || !venue || busyActionKey) return;
    if (!canRunInlineAction(action)) return;

    if (action.type === 'open_transfer') {
      const targetHref = action.href || row?.href;
      if (!targetHref) return;
      if (Router && Router.router && typeof Router.push === 'function') {
        Router.push(targetHref);
      } else if (typeof window !== 'undefined' && window.location) {
        window.location.assign(targetHref);
      }
      return;
    }

    const rowKey = actionKeyFor(row, action);
    setBusyActionKey(rowKey);
    setActionFeedback(null);

    if (action.type === 'claim_call') {
      const opSlot = 'attention-claim-' + action.callId;
      const opKey = preservedOperationKey || floorOperationKey(venue, opSlot, {
        callId: action.callId,
        status: 'acknowledged',
      });
      try {
        const res = await commanderFetch('/api/commander/floor-calls', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': opKey,
          },
          body: JSON.stringify({
            id: action.callId,
            status: 'acknowledged',
            request_id: opKey,
          }),
        });
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          recovery.recordInterrupted({
            actionLabel: action.tableNumber ? `Claim Call · Table ${action.tableNumber}` : 'Claim Call',
            operationKey: opKey,
            meta: { row, action },
          });
          return;
        }
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          finishFloorOperation(venue, opSlot);
          if (res.status === 409) await refresh();
          setActionFeedback({ tone: 'error', text: apiError(json, 'Could Not Claim Call') });
          return;
        }
        finishFloorOperation(venue, opSlot);
        recovery.clear();
        broadcastChange('floor_calls');
        setActionFeedback({
          tone: 'ok',
          text: action.tableNumber ? `Table ${action.tableNumber} Call Claimed` : 'Floor Call Claimed',
        });
        await refresh();
      } catch (err) {
        if (isNetworkInterruptionError(err)) {
          recovery.recordInterrupted({
            actionLabel: action.tableNumber ? `Claim Call · Table ${action.tableNumber}` : 'Claim Call',
            operationKey: opKey,
            meta: { row, action },
          });
        } else {
          setActionFeedback({ tone: 'error', text: 'Could Not Claim Call' });
        }
      } finally {
        setBusyActionKey('');
      }
      return;
    }

    if (action.type === 'advance_push') {
      const opSlot = 'attention-push-' + (action.tableNumber ?? 'all');
      const opKey = preservedOperationKey || floorOperationKey(venue, opSlot, {
        action: 'advance',
        venue_id: venue,
        table_number: action.tableNumber ?? null,
      });
      try {
        const res = await commanderFetch('/api/commander/dealers/push-string', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': opKey,
          },
          body: JSON.stringify({
            action: 'advance',
            venue_id: venue,
            request_id: opKey,
            operation_key: opKey,
          }),
        });
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          recovery.recordInterrupted({
            actionLabel: action.tableNumber ? `Advance Push · Table ${action.tableNumber}` : 'Advance Push',
            operationKey: opKey,
            meta: { row, action },
          });
          return;
        }
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          finishFloorOperation(venue, opSlot);
          if (res.status === 409) await refresh();
          setActionFeedback({ tone: 'error', text: apiError(json, 'Could Not Advance Push') });
          return;
        }
        finishFloorOperation(venue, opSlot);
        recovery.clear();
        broadcastChange('dealers');
        broadcastChange('tables');
        setActionFeedback({
          tone: 'ok',
          text: action.tableNumber ? `Dealer Push Advanced For Table ${action.tableNumber}` : 'Dealer Push Advanced',
        });
        await refresh();
      } catch (err) {
        if (isNetworkInterruptionError(err)) {
          recovery.recordInterrupted({
            actionLabel: action.tableNumber ? `Advance Push · Table ${action.tableNumber}` : 'Advance Push',
            operationKey: opKey,
            meta: { row, action },
          });
        } else {
          setActionFeedback({ tone: 'error', text: 'Could Not Advance Push' });
        }
      } finally {
        setBusyActionKey('');
      }
      return;
    }

    if (action.type === 'extend_seat_hold' || action.type === 'pickup_seat_hold') {
      const isPickup = action.type === 'pickup_seat_hold';
      const seatLabel = `Table ${action.tableNumber} Seat ${action.seatNumber}`;
      const opSlot = `${isPickup ? 'attention-pickup-hold-' : 'attention-extend-hold-'}${action.tableNumber}-${action.seatNumber}`;
      const opKey = preservedOperationKey || floorOperationKey(venue, opSlot, {
        action: isPickup ? 'pickup' : 'extend',
        venue_id: venue,
        table_number: action.tableNumber,
        seat_number: action.seatNumber,
      });
      setConfirmPickupKey('');
      try {
        const res = await commanderFetch('/api/commander/floor/seat-hold-action', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Idempotency-Key': opKey,
          },
          body: JSON.stringify({
            action: isPickup ? 'pickup' : 'extend',
            venue_id: venue,
            table_number: action.tableNumber,
            seat_number: action.seatNumber,
            ...(action.seatId ? { seat_id: action.seatId } : {}),
            ...(action.gameId ? { game_id: action.gameId } : {}),
            ...(action.sessionId ? { session_id: action.sessionId } : {}),
            ...(!isPickup ? { extend_minutes: action.extendMinutes || 15 } : {}),
            request_id: opKey,
          }),
        });
        if (res.status === 502 || res.status === 503 || res.status === 504) {
          recovery.recordInterrupted({
            actionLabel: `${isPickup ? 'Pick Up Seat' : 'Extend Seat Hold'} · ${seatLabel}`,
            operationKey: opKey,
            meta: { row, action },
          });
          return;
        }
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          finishFloorOperation(venue, opSlot);
          if (res.status === 409) await refresh();
          setActionFeedback({
            tone: 'error',
            text: apiError(json, isPickup ? 'Could Not Pick Up Seat' : 'Could Not Extend Seat Hold'),
          });
          return;
        }
        finishFloorOperation(venue, opSlot);
        recovery.clear();
        broadcastChange('tables');
        broadcastChange('games');
        if (isPickup) broadcastChange('waitlist');
        const nextPlayer = json?.next_waitlist_player?.player_name || null;
        setActionFeedback({
          tone: 'ok',
          text: isPickup
            ? (nextPlayer ? `${seatLabel} Released - Next Waitlist: ${nextPlayer}` : `${seatLabel} Released`)
            : `${seatLabel} Extended ${action.extendMinutes || 15} Min`,
        });
        await refresh();
      } catch (err) {
        if (isNetworkInterruptionError(err)) {
          recovery.recordInterrupted({
            actionLabel: `${isPickup ? 'Pick Up Seat' : 'Extend Seat Hold'} · ${seatLabel}`,
            operationKey: opKey,
            meta: { row, action },
          });
        } else {
          setActionFeedback({
            tone: 'error',
            text: isPickup ? 'Could Not Pick Up Seat' : 'Could Not Extend Seat Hold',
          });
        }
      } finally {
        setBusyActionKey('');
      }
    }
  }, [venue, busyActionKey, canRunInlineAction, recovery, refresh]);

  const handleRetryRecovery = useCallback((pending) => {
    if (!pending?.meta?.action) return;
    executeInlineAction(pending.meta.row, pending.meta.action, pending.operationKey);
  }, [executeInlineAction]);

  const handleDismissAlerts = useCallback(async (targetRows, mode = 'dismiss') => {
    if (!venue || clearingAlerts) return;
    const keys = [...new Set(targetRows.map(alertKeyFor).filter(Boolean))];
    if (keys.length === 0) return;

    setClearingAlerts(true);
    setActionFeedback(null);
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });

    try {
      const res = await commanderFetch('/api/commander/floor/attention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venue,
          action: mode === 'clear_all' ? 'clear_all' : 'dismiss',
          alert_ids: keys,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setDismissedKeys((prev) => {
          const next = new Set(prev);
          for (const k of keys) next.delete(k);
          return next;
        });
        setActionFeedback({ tone: 'error', text: apiError(json, 'Could Not Clear Alerts') });
        return;
      }
      broadcastChange('settings');
      setActionFeedback({
        tone: 'ok',
        text: mode === 'clear_all' ? 'All Alerts Cleared' : 'Alert Cleared',
      });
      await refresh();
    } catch {
      setDismissedKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
      setActionFeedback({ tone: 'error', text: 'Could Not Clear Alerts' });
    } finally {
      setClearingAlerts(false);
    }
  }, [venue, clearingAlerts, refresh]);

  if (!enabled) return null;
  const current = result?.scope === scope && result.items;
  const allRows = current ? current.flatMap(item => item.rows || []).sort((a, b) => a.rank - b.rank || (a.since || 0) - (b.since || 0)) : [];
  const rows = handoff ? allRows : allRows.filter((row) => !dismissedKeys.has(alertKeyFor(row)));
  const missing = current ? current.flatMap(item => item.unavailable || []) : [];

  const renderRow = row => {
    const actions = rowActionsFor(row).filter(canRunInlineAction);
    const rowAlertKey = alertKeyFor(row);

    return (
      <li key={rowAlertKey || row.id || row.href} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <Link className="cmd-attention-row flex flex-1 flex-wrap items-center justify-between gap-2 py-1 text-sm min-w-0" href={row.href}>
          <span className="flex items-center gap-2 min-w-0">
            {row.severity === 'critical' && (
              <span className="px-2 py-0.5 rounded-full text-xs font-bold uppercase bg-[#2A0A0A] border border-[#EF4444]/60 text-[#FCA5A5] shrink-0">
                Critical
              </span>
            )}
            {row.severity === 'high' && (
              <span className="px-2 py-0.5 rounded-full text-xs font-bold uppercase bg-[#1054AE]/15 border border-[#1054AE]/50 text-[#F2F7FF] shrink-0">
                High
              </span>
            )}
            <strong>{row.label}</strong>
          </span>
          <span>{row.detail}</span>
        </Link>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions.length > 0 && actions.map((action) => {
              const rowActionKey = actionKeyFor(row, action);
              const isBusy = Boolean(rowActionKey && busyActionKey === rowActionKey);
              const isConfirmingPickup = action.type === 'pickup_seat_hold' && confirmPickupKey === rowActionKey;
              const busyText = action.type === 'claim_call'
                ? 'Claiming...'
                : action.type === 'advance_push'
                  ? 'Advancing...'
                  : action.type === 'extend_seat_hold'
                    ? 'Extending...'
                    : action.type === 'pickup_seat_hold'
                      ? 'Releasing...'
                      : 'Working...';

              if (isConfirmingPickup) {
                return (
                  <span key={rowActionKey} className="inline-flex items-center gap-1.5">
                    <SatinButton
                      variant="danger"
                      size="sm"
                      disabled={Boolean(busyActionKey)}
                      aria-busy={isBusy ? 'true' : undefined}
                      className="min-h-[44px] shrink-0 px-3 text-xs font-bold inline-flex items-center gap-1.5"
                      onClick={(e) => {
                        e.stopPropagation();
                        executeInlineAction(row, action);
                      }}
                    >
                      {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />}
                      <span>{isBusy ? busyText : 'Confirm Pick Up'}</span>
                    </SatinButton>
                    <SatinButton
                      variant="ghost"
                      size="sm"
                      disabled={Boolean(busyActionKey)}
                      className="min-h-[44px] shrink-0 px-3 text-xs font-semibold"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmPickupKey('');
                      }}
                    >
                      Cancel
                    </SatinButton>
                  </span>
                );
              }

              const variant = action.type === 'open_transfer' || action.type === 'extend_seat_hold'
                ? 'secondary'
                : action.type === 'pickup_seat_hold'
                  ? 'danger'
                  : 'primary';

              return (
                <SatinButton
                  key={rowActionKey}
                  variant={variant}
                  size="sm"
                  disabled={Boolean(busyActionKey)}
                  aria-busy={isBusy ? 'true' : undefined}
                  className="min-h-[44px] shrink-0 px-3 text-xs font-bold inline-flex items-center gap-1.5"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (action.type === 'pickup_seat_hold') {
                      setConfirmPickupKey(rowActionKey);
                      return;
                    }
                    executeInlineAction(row, action);
                  }}
                >
                  {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />}
                  <span>{isBusy ? busyText : action.label}</span>
                </SatinButton>
              );
            })}
          {!handoff && (
            <SatinButton
              variant="ghost"
              size="sm"
              disabled={clearingAlerts}
              aria-label={`Dismiss Alert ${row.label}`}
              className="min-h-[44px] min-w-[44px] shrink-0 px-2.5 inline-flex items-center justify-center"
              onClick={(e) => {
                e.stopPropagation();
                handleDismissAlerts([row], 'dismiss');
              }}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </li>
    );
  };

  return (
    <section className="sd-panel mb-4 p-4" aria-label={handoff ? 'Open Floor Work' : 'Needs Attention'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">{handoff ? 'Open Floor Work' : 'Needs Attention'}</h3>
        {!handoff && rows.length > 0 && (
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={clearingAlerts}
            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
            onClick={() => handleDismissAlerts(rows, 'clear_all')}
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{clearingAlerts ? 'Clearing...' : 'Clear Alerts'}</span>
          </SatinButton>
        )}
      </div>
      <FloorWriteRecoveryBanner
        state={recovery.state}
        onRetry={handleRetryRecovery}
        onDismiss={recovery.dismiss}
        className="mt-2"
      />
      {actionFeedback && (
        <div
          role={actionFeedback.tone === 'error' ? 'alert' : 'status'}
          className={`mt-2 rounded-xl border px-3 py-2 text-xs font-semibold ${
            actionFeedback.tone === 'error'
              ? 'border-[#EF4444]/50 bg-[#2A0A0A] text-[#FCA5A5]'
              : 'border-[#1054AE]/50 bg-[#0C55C0]/15 text-[#F2F7FF]'
          }`}
        >
          {actionFeedback.text}
        </div>
      )}
      {!current && <p role="status">Checking The Floor…</p>}
      {missing.length > 0 && (
        <p role="status" className="mt-2 flex flex-wrap items-center gap-2">
          <span>{missing.join(', ')} Unavailable.</span>
          <SatinButton
            variant="ghost"
            size="sm"
            className="inline-flex min-h-[44px] items-center px-3 text-xs font-semibold"
            onClick={refresh}
          >
            Retry
          </SatinButton>
        </p>
      )}
      {current && !missing.length && !rows.length && <p className="text-sm">No Outstanding {handoff ? 'Floor Work' : 'Alerts'}.</p>}
      {rows.length > 0 && <ul>{rows.slice(0, 3).map(renderRow)}</ul>}
      {rows.length > 3 && <details><summary className="cursor-pointer py-3">Show {rows.length - 3} More</summary><ul>{rows.slice(3).map(renderRow)}</ul></details>}
    </section>
  );
}
