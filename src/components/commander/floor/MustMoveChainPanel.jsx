/**
 * Automated Multi-Table Must-Move Chain & Main-Game Balancing Panel (P3-15)
 *
 * Mounted on `/commander/floor` strictly collapsed by default behind an
 * "Open Must-Move Chain" button so zero duplicate `player_name` nodes mount
 * on initial floor map load.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  ArrowRightLeft,
  Bell,
  Check,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
  Loader2,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { useCommanderSync, broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { SatinButton } from '../shared/Satin';

export default function MustMoveChainPanel({
  venueId = null,
  tables = [],
  onClose = null,
  onNotify = null,
}) {
  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [errorText, setErrorText] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  const [playerName, setPlayerName] = useState('');
  const [feederTableId, setFeederTableId] = useState('');
  const [mainTableId, setMainTableId] = useState('');
  const [feederSeat, setFeederSeat] = useState('');
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('1/3');
  const [targetSeats, setTargetSeats] = useState({});

  const activeTables = (Array.isArray(tables) ? tables : []).filter(
    (t) => t && t.id && (t.mode || t.table_purpose || 'cash') !== 'tournament'
  );

  const tableLabelById = useCallback(
    (id) => {
      const hit = (Array.isArray(tables) ? tables : []).find((t) => String(t?.id) === String(id));
      if (!hit) return String(id || '').slice(0, 8);
      return `Table ${hit.table_number ?? hit.number}`;
    },
    [tables]
  );

  const loadQueue = useCallback(
    async (signal) => {
      if (!venueId) {
        setLoading(false);
        return;
      }
      try {
        const res = await commanderFetch(
          `/api/commander/floor/must-move-queue?venue_id=${encodeURIComponent(String(venueId))}`,
          signal ? { signal } : {}
        );
        const json = await readJson(res);
        if (signal?.aborted) return;
        if (apiFailed(res, json)) {
          setErrorText(apiError(res, json, 'Could Not Load Must-Move Chain'));
          return;
        }
        const data = apiData(json);
        setQueue(asArray(data.queue));
        setErrorText('');
      } catch (err) {
        if (err?.name !== 'AbortError') {
          setErrorText('Could Not Load Must-Move Chain');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [venueId]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    loadQueue(ctrl.signal);
    return () => ctrl.abort();
  }, [loadQueue]);

  useCommanderSync(
    venueId ? String(venueId) : '',
    () => loadQueue(null),
    { entities: ['tables', 'games'] }
  );

  const notify = (type, text) => {
    if (typeof onNotify === 'function') {
      onNotify({ type, text });
    }
  };

  const handleEnqueue = async (e) => {
    e.preventDefault();
    if (!venueId || !playerName.trim() || !feederTableId || !mainTableId || !stakes.trim()) {
      setErrorText('Select Feeder Table, Main Table, Game Stakes, And Player Name.');
      return;
    }
    setBusyId('enqueue');
    setErrorText('');
    try {
      const feederObj = activeTables.find((t) => String(t.id) === String(feederTableId));
      const mainObj = activeTables.find((t) => String(t.id) === String(mainTableId));
      const res = await commanderFetch('/api/commander/floor/must-move-queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          player_name: playerName.trim(),
          feeder_table_id: feederTableId,
          main_table_id: mainTableId,
          feeder_game_id: feederObj?.active_game_id || feederObj?.current_game_id || null,
          main_game_id: mainObj?.active_game_id || mainObj?.current_game_id || null,
          feeder_seat_number: feederSeat ? Number(feederSeat) : null,
          game_type: gameType.trim().toUpperCase(),
          stakes: stakes.trim(),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Failed To Enqueue Must-Move Player');
        setErrorText(msg);
        notify('error', msg);
        return;
      }
      setPlayerName('');
      setFeederSeat('');
      setShowAddForm(false);
      broadcastChange('tables');
      notify('success', 'Added Player To Must-Move Chain');
      await loadQueue(null);
    } catch {
      setErrorText('Network Error Saving Must-Move Entry');
    } finally {
      setBusyId('');
    }
  };

  const handleAction = async (entry, action) => {
    if (!venueId || !entry?.id || busyId) return;
    setBusyId(`${entry.id}:${action}`);
    setErrorText('');
    try {
      const seatInput = targetSeats[entry.id];
      const targetSeatNum = seatInput ? Number(seatInput) : null;
      const res = await commanderFetch('/api/commander/floor/must-move-queue', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: Number(venueId),
          id: entry.id,
          action,
          ...(action === 'complete_move' && Number.isInteger(targetSeatNum) && targetSeatNum > 0
            ? { target_seat_number: targetSeatNum }
            : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Must-Move Action Refused');
        setErrorText(msg);
        notify('error', msg);
        return;
      }
      broadcastChange('tables');
      const labels = {
        call_next: `Called ${entry.player_name} For Main Table Move`,
        complete_move: `Moved ${entry.player_name} Into Main Table`,
        exempt: `Exempted ${entry.player_name} From Must-Move`,
        cancel: `Removed ${entry.player_name} From Must-Move Chain`,
      };
      notify('success', labels[action] || 'Must-Move Chain Updated');
      await loadQueue(null);
    } catch {
      setErrorText('Network Error Updating Must-Move Chain');
    } finally {
      setBusyId('');
    }
  };

  return (
    <section
      aria-label="Must-Move Chain Queue"
      data-testid="must-move-chain-panel"
      style={{
        background: '#0A1829',
        border: '1px solid #445E77',
        borderRadius: 14,
        overflow: 'hidden',
        color: '#F2F7FF',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '12px 16px',
          background: '#0D192E',
          borderBottom: '1px solid #445E77',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 9,
              background: 'rgba(16, 84, 174, 0.16)',
              border: '1px solid #1054AE',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ArrowRightLeft size={16} color="#F2F7FF" aria-hidden="true" />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#FFFFFF' }}>
                Must-Move Chain Queue
              </h2>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: queue.length > 0 ? 'rgba(16, 84, 174, 0.22)' : '#132A42',
                  border: `1px solid ${queue.length > 0 ? '#1054AE' : '#445E77'}`,
                  color: '#F2F7FF',
                }}
              >
                {queue.length} In Chain
              </span>
            </div>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#BDD0E2' }}>
              Strict FIFO Feeder-To-Main Balancing Order Protecting Main Game Integrity
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <SatinButton
            type="button"
            variant="primary"
            onClick={() => setShowAddForm((prev) => !prev)}
            style={{ minHeight: 44, padding: '0 12px', fontSize: 12, fontWeight: 700, gap: 5 }}
          >
            <Plus size={14} /> Add To Chain
          </SatinButton>
          <SatinButton
            type="button"
            onClick={() => loadQueue(null)}
            aria-label="Refresh Must-Move Chain"
            style={{ minHeight: 44, padding: '0 12px', fontSize: 12 }}
          >
            <RefreshCw size={14} />
          </SatinButton>
          {typeof onClose === 'function' && (
            <SatinButton
              type="button"
              onClick={onClose}
              aria-label="Close Must-Move Chain"
              style={{ minHeight: 44, minWidth: 44, padding: '0 12px' }}
            >
              <X size={15} />
            </SatinButton>
          )}
        </div>
      </div>

      {errorText ? (
        <div
          role="alert"
          style={{
            padding: '8px 16px',
            background: 'rgba(220, 38, 38, 0.14)',
            borderBottom: '1px solid #DC2626',
            color: '#F2F7FF',
            fontSize: 12,
            fontWeight: 700,
          }}
        >
          {errorText}
        </div>
      ) : null}

      {showAddForm && (
        <form
          onSubmit={handleEnqueue}
          style={{
            padding: '12px 16px',
            background: '#040D18',
            borderBottom: '1px solid #2A4560',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
            gap: 10,
            alignItems: 'end',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#BDD0E2' }}>
            Patron Name
            <input
              type="text"
              value={playerName}
              onChange={(e) => setPlayerName(e.target.value)}
              placeholder="Patron Name"
              style={inputStyle}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#BDD0E2' }}>
            Feeder Table
            <select value={feederTableId} onChange={(e) => setFeederTableId(e.target.value)} style={inputStyle}>
              <option value="">Select Feeder</option>
              {activeTables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {t.table_number ?? t.number} ({t.game_type || 'NLH'} {t.stakes || ''})
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#BDD0E2' }}>
            Feeder Seat
            <input
              type="number"
              min={1}
              max={10}
              value={feederSeat}
              onChange={(e) => setFeederSeat(e.target.value)}
              placeholder="Seat #"
              style={inputStyle}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#BDD0E2' }}>
            Main Table
            <select value={mainTableId} onChange={(e) => setMainTableId(e.target.value)} style={inputStyle}>
              <option value="">Select Main</option>
              {activeTables.map((t) => (
                <option key={t.id} value={t.id}>
                  Table {t.table_number ?? t.number} ({t.game_type || 'NLH'} {t.stakes || ''})
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, fontWeight: 700, color: '#BDD0E2' }}>
            Game & Stakes
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={gameType}
                onChange={(e) => setGameType(e.target.value)}
                aria-label="Must-Move Game Type"
                style={{ ...inputStyle, width: 70 }}
              />
              <input
                type="text"
                value={stakes}
                onChange={(e) => setStakes(e.target.value)}
                aria-label="Must-Move Stakes"
                style={{ ...inputStyle, flex: 1 }}
              />
            </div>
          </label>
          <SatinButton
            type="submit"
            variant="primary"
            disabled={busyId === 'enqueue'}
            style={{ minHeight: 44, fontSize: 12, fontWeight: 700 }}
          >
            {busyId === 'enqueue' ? 'Saving...' : 'Enqueue Player'}
          </SatinButton>
        </form>
      )}

      <div style={{ padding: '12px 16px' }}>
        {loading ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#BDD0E2', padding: '12px 0' }}>
            <Loader2 size={16} /> Loading Must-Move Chain...
          </div>
        ) : queue.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: '#9FB3C8', padding: '6px 0' }}>
            No Active Must-Move Players Queued Right Now.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {queue.map((entry, idx) => {
              const isNextForMain =
                queue.findIndex((r) => String(r.main_table_id) === String(entry.main_table_id)) === idx;
              return (
                <div
                  key={entry.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: isNextForMain ? '#0D192E' : '#040D18',
                    border: `1px solid ${isNextForMain ? '#1054AE' : '#2A4560'}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        minWidth: 32,
                        height: 28,
                        borderRadius: 7,
                        background: isNextForMain ? '#1054AE' : '#132A42',
                        color: '#FFFFFF',
                        fontSize: 12,
                        fontWeight: 800,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 8px',
                      }}
                    >
                      #{entry.must_move_order}
                    </span>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#FFFFFF' }}>
                        {entry.player_name}
                        {entry.status === 'called' ? (
                          <span
                            style={{
                              marginLeft: 8,
                              fontSize: 11,
                              padding: '2px 7px',
                              borderRadius: 999,
                              background: 'rgba(16, 84, 174, 0.25)',
                              border: '1px solid #1054AE',
                              color: '#F2F7FF',
                            }}
                          >
                            Called To Move
                          </span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: 11, color: '#BDD0E2', marginTop: 2 }}>
                        {entry.stakes} {entry.game_type} · {tableLabelById(entry.feeder_table_id)}
                        {entry.feeder_seat_number ? ` Seat ${entry.feeder_seat_number}` : ''} {'->'}{' '}
                        {tableLabelById(entry.main_table_id)}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {isNextForMain && (
                      <>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          placeholder="Seat #"
                          aria-label={`Target Seat For ${entry.player_name}`}
                          value={targetSeats[entry.id] || ''}
                          onChange={(e) =>
                            setTargetSeats((prev) => ({ ...prev, [entry.id]: e.target.value }))
                          }
                          style={{ ...inputStyle, width: 72, height: 36 }}
                        />
                        {entry.status !== 'called' && (
                          <SatinButton
                            type="button"
                            disabled={Boolean(busyId)}
                            onClick={() => handleAction(entry, 'call_next')}
                            style={{ minHeight: 44, padding: '0 10px', fontSize: 11, fontWeight: 700, gap: 4 }}
                          >
                            <Bell size={12} /> Call Next
                          </SatinButton>
                        )}
                        <SatinButton
                          type="button"
                          variant="primary"
                          disabled={Boolean(busyId)}
                          onClick={() => handleAction(entry, 'complete_move')}
                          style={{ minHeight: 44, padding: '0 10px', fontSize: 11, fontWeight: 700, gap: 4 }}
                        >
                          <Check size={12} /> Complete Move
                        </SatinButton>
                      </>
                    )}
                    <SatinButton
                      type="button"
                      disabled={Boolean(busyId)}
                      onClick={() => handleAction(entry, 'exempt')}
                      style={{ minHeight: 44, padding: '0 10px', fontSize: 11, fontWeight: 700, gap: 4 }}
                    >
                      <ShieldCheck size={12} /> Exempt
                    </SatinButton>
                    <SatinButton
                      type="button"
                      variant="danger"
                      disabled={Boolean(busyId)}
                      onClick={() => handleAction(entry, 'cancel')}
                      style={{ minHeight: 44, padding: '0 10px', fontSize: 11, fontWeight: 700 }}
                    >
                      Cancel
                    </SatinButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

const inputStyle = {
  height: 38,
  borderRadius: 8,
  border: '1px solid #445E77',
  background: '#0A1829',
  color: '#F2F7FF',
  padding: '0 10px',
  fontSize: 12,
  fontWeight: 600,
};
