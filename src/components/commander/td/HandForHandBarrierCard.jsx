/**
 * Reusable Multi-Table Hand-for-Hand Barrier Card (P3-16)
 *
 * Displays live TDA Hand-for-Hand round lock status, active vs completed tables,
 * waiting-on-table pills, 2-minute TDA clock burn status, and 1-tap controls for
 * Tournament Directors and Table Tablets.
 */
import { useState, useEffect, useCallback } from 'react';
import { Lock, Unlock, CheckCircle2, Clock, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

export default function HandForHandBarrierCard({
  tournamentId,
  venueId = null,
  tableNumber = null,
  canManageDirector = false,
  onNotify = null,
}) {
  const [state, setState] = useState({
    hand_for_hand_active: false,
    hand_for_hand_round: 0,
    completed_tables: [],
    active_tables: [],
    waiting_on_tables: [],
    barrier_locked: false,
  });
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [errorText, setErrorText] = useState('');

  const loadState = useCallback(
    async (signal) => {
      if (!tournamentId) {
        setLoading(false);
        return;
      }
      try {
        const res = await commanderFetch(
          `/api/commander/tournaments/${encodeURIComponent(String(tournamentId))}/hand-for-hand`,
          signal ? { signal } : {}
        );
        const json = await readJson(res);
        if (signal?.aborted) return;
        if (apiFailed(res, json)) {
          setErrorText(apiError(res, json, 'Could Not Load Hand-For-Hand Status'));
          return;
        }
        const data = apiData(json);
        setState({
          hand_for_hand_active: Boolean(data.hand_for_hand_active),
          hand_for_hand_round: Number(data.hand_for_hand_round) || 0,
          completed_tables: asArray(data.completed_tables),
          active_tables: asArray(data.active_tables),
          waiting_on_tables: asArray(data.waiting_on_tables),
          barrier_locked: Boolean(data.barrier_locked),
        });
        setErrorText('');
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setErrorText('Could Not Load Hand-For-Hand Status');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [tournamentId]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    loadState(ctrl.signal);
    return () => ctrl.abort();
  }, [loadState]);

  useCommanderSync(
    venueId ? String(venueId) : '',
    () => loadState(null),
    { entities: ['tournaments', 'tables'] }
  );

  const sendAction = async (action, targetTable = null) => {
    if (!tournamentId || busyAction) return;
    setBusyAction(`${action}:${targetTable ?? ''}`);
    setErrorText('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(String(tournamentId))}/hand-for-hand`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            ...(targetTable != null ? { table_number: Number(targetTable) } : {}),
          }),
        }
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Hand-For-Hand Action Failed');
        setErrorText(msg);
        if (typeof onNotify === 'function') onNotify({ type: 'error', text: msg });
        return;
      }
      const data = apiData(json);
      setState({
        hand_for_hand_active: Boolean(data.hand_for_hand_active),
        hand_for_hand_round: Number(data.hand_for_hand_round) || 0,
        completed_tables: asArray(data.completed_tables),
        active_tables: asArray(data.active_tables),
        waiting_on_tables: asArray(data.waiting_on_tables),
        barrier_locked: Boolean(data.barrier_locked),
      });
      broadcastChange('tournaments');
      if (typeof onNotify === 'function') {
        if (data.round_advanced) {
          onNotify({
            type: 'success',
            text: `All Tables Complete - Advanced To Round #${data.hand_for_hand_round} (2m TDA Clock Burn Applied)`,
          });
        } else if (action === 'activate') {
          onNotify({ type: 'success', text: 'Hand-For-Hand Barrier Activated' });
        } else if (action === 'deactivate') {
          onNotify({ type: 'success', text: 'Hand-For-Hand Barrier Deactivated' });
        }
      }
    } catch {
      setErrorText('Connection Error Updating Hand-For-Hand Barrier');
    } finally {
      setBusyAction('');
    }
  };

  const thisTableDone =
    tableNumber != null && state.completed_tables.map(Number).includes(Number(tableNumber));

  return (
    <section
      aria-label="Hand-For-Hand Barrier"
      data-testid="hand-for-hand-barrier-card"
      style={{
        background: state.hand_for_hand_active ? '#0D192E' : '#0A1829',
        border: `1.5px solid ${state.hand_for_hand_active ? '#EF4444' : '#445E77'}`,
        borderRadius: 12,
        padding: '12px 16px',
        color: '#F2F7FF',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {state.hand_for_hand_active ? (
            <Lock size={18} color="#EF4444" aria-hidden="true" />
          ) : (
            <Unlock size={18} color="#9FB3C8" aria-hidden="true" />
          )}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#FFFFFF' }}>
                Hand-For-Hand Barrier
              </h3>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: state.hand_for_hand_active ? 'rgba(239, 68, 68, 0.18)' : '#132A42',
                  border: `1px solid ${state.hand_for_hand_active ? '#EF4444' : '#445E77'}`,
                  color: '#F2F7FF',
                }}
              >
                {state.hand_for_hand_active ? `Active · Round #${state.hand_for_hand_round}` : 'Inactive'}
              </span>
            </div>
            <p style={{ margin: '2px 0 0', fontSize: 11, color: '#BDD0E2', display: 'flex', alignItems: 'center', gap: 5 }}>
              <Clock size={12} aria-hidden="true" />
              TDA Rule: Hold Next Deal Until All Active Tables Complete Hand (2-Minute Burn Per Round)
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {state.hand_for_hand_active && tableNumber != null && (
            <SatinButton
              type="button"
              variant={thisTableDone ? 'secondary' : 'primary'}
              disabled={Boolean(busyAction) || thisTableDone}
              onClick={() => sendAction('table_hand_complete', tableNumber)}
              style={{ minHeight: 40, padding: '0 12px', fontSize: 12, fontWeight: 700, gap: 6 }}
            >
              <CheckCircle2 size={14} />
              {thisTableDone
                ? `Table ${tableNumber} Waiting On ${state.waiting_on_tables.length} Table${state.waiting_on_tables.length === 1 ? '' : 's'}`
                : `Mark Table ${tableNumber} Hand Complete`}
            </SatinButton>
          )}

          {canManageDirector && (
            <SatinButton
              type="button"
              variant={state.hand_for_hand_active ? 'danger' : 'primary'}
              disabled={loading || Boolean(busyAction)}
              onClick={() => sendAction(state.hand_for_hand_active ? 'deactivate' : 'activate')}
              style={{ minHeight: 40, padding: '0 12px', fontSize: 12, fontWeight: 700 }}
            >
              {state.hand_for_hand_active ? 'Deactivate Barrier' : 'Activate Hand-For-Hand'}
            </SatinButton>
          )}

          <SatinButton
            type="button"
            onClick={() => loadState(null)}
            aria-label="Refresh Hand-For-Hand Barrier"
            style={{ minHeight: 40, width: 40, padding: 0 }}
          >
            <RefreshCw size={14} />
          </SatinButton>
        </div>
      </div>

      {errorText ? (
        <p role="alert" style={{ margin: '8px 0 0', fontSize: 12, color: '#EF4444', fontWeight: 700 }}>
          {errorText}
        </p>
      ) : null}

      {state.hand_for_hand_active && state.active_tables.length > 0 && (
        <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {state.active_tables.map((tNum) => {
            const done = state.completed_tables.map(Number).includes(Number(tNum));
            return (
              <button
                key={tNum}
                type="button"
                disabled={!canManageDirector || done || Boolean(busyAction)}
                onClick={() => canManageDirector && !done && sendAction('table_hand_complete', tNum)}
                style={{
                  height: 32,
                  padding: '0 10px',
                  borderRadius: 8,
                  background: done ? 'rgba(16, 84, 174, 0.25)' : '#040D18',
                  border: `1px solid ${done ? '#1054AE' : '#EF4444'}`,
                  color: '#F2F7FF',
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: canManageDirector && !done ? 'pointer' : 'default',
                }}
              >
                Table {tNum}: {done ? 'Hold Deal' : 'In Hand'}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
