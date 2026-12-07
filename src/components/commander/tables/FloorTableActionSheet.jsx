/**
 * FloorTableActionSheet - Quick Table Action Bottom Sheet for /commander/floor
 * Lazy-loaded via next/dynamic.
 * Actions: View Table, Dealer View, Open Game, Assign Dealer, Floor Call, Close Table
 */
import { useState } from 'react';
import { useRouter } from 'next/router';
import {
  X, Users, Clock, Play, Square, UserCheck, Bell, ExternalLink, Loader2, ShieldAlert
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { breakTableThenClose } from '../../../lib/commander/breakTable';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';

const DEFAULT_GAME_TYPES = ['NLH', 'PLO', 'PLO5', 'Mixed', 'Limit', 'Stud', 'Razz'];
const DEFAULT_STAKES = ['$1/$2', '$1/$3', '$2/$5', '$5/$10', '$10/$20'];
const CALL_REASONS = [
  { key: 'chip_fill', label: 'Chip Fill', priority: 'normal' },
  { key: 'buyin', label: 'Buy-In', priority: 'normal' },
  { key: 'dispute', label: 'Floor Ruling', priority: 'high' },
  { key: 'dealer_relief', label: 'Dealer Relief', priority: 'normal' },
  { key: 'security', label: 'Security', priority: 'urgent' },
];

function extractErr(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  return fallback;
}

export default function FloorTableActionSheet({
  table,
  venueId,
  dealerName,
  dealers = [],
  activeCalls = [],
  elapsed = '',
  statusConfig,
  gameColors,
  onClose,
  onSuccess,
  onError,
  requestConfirm,
}) {
  const router = useRouter();
  const [panel, setPanel] = useState(null); // 'open_game' | 'assign_dealer' | 'floor_call' | null
  const [busy, setBusy] = useState(false);
  const [gameType, setGameType] = useState('NLH');
  const [stakes, setStakes] = useState('$1/$3');
  const [maxPlayers, setMaxPlayers] = useState(table?.max_seats || 9);

  if (!table) return null;

  const tNum = table.table_number ?? table.number;
  const status = table.status || 'available';
  const cfg = (statusConfig && statusConfig[status]) || { color: '#1981EC', label: 'Open' };
  const isActive = status === 'in_use';
  const activeGameType = (table.game_type || '').toUpperCase();
  const gameColor = (gameColors && gameColors[activeGameType]) || '#BDD0E2';
  const maxSeats = table.max_seats || 9;
  const occupied = table.current_players || 0;
  const activeGame = Array.isArray(table.commander_games)
    ? table.commander_games.find((g) => g.status !== 'closed')
    : null;
  const activeGameId = table.active_game_id || activeGame?.id || table.current_game_id || null;

  const handleOpenGame = async () => {
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/games', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_id: table.id,
          game_type: gameType,
          stakes,
          max_players: maxPlayers,
          status: 'waiting',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        onError(extractErr(json, 'Failed To Open Game'));
        return;
      }

      const patchRes = await commanderFetch(`/api/commander/tables/${table.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'in_use',
          game_type: gameType,
          stakes,
          mode: 'cash',
          table_purpose: 'cash_game',
        }),
      });
      const patchJson = await patchRes.json().catch(() => ({}));
      if (!patchRes.ok || patchJson.success === false) {
        onError(extractErr(patchJson, 'Game Created But Failed To Update Table'));
        return;
      }

      broadcastChange('games');
      broadcastChange('tables');
      onSuccess(`Opened ${gameType} ${stakes} On Table ${tNum}`);
      onClose();
    } catch {
      onError('Network Error Opening Game');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignDealer = async (dealer) => {
    if (!dealer?.id) return;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/dealers/rotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          dealer_id: dealer.id,
          table_id: table.id,
          table_number: tNum,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        onError(extractErr(json, 'Failed To Assign Dealer'));
        return;
      }
      broadcastChange('dealers');
      broadcastChange('tables');
      onSuccess(`Assigned ${dealer.name || 'Dealer'} To Table ${tNum}`);
      setPanel(null);
    } catch {
      onError('Network Error Assigning Dealer');
    } finally {
      setBusy(false);
    }
  };

  const handleFloorCall = async (reasonObj) => {
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/floor-calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_number: tNum,
          reason: reasonObj.key,
          priority: reasonObj.priority,
          description: `${reasonObj.label} Requested From Floor Map`,
          called_by: 'floor_map',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.success === false) {
        onError(extractErr(json, 'Failed To Create Floor Call'));
        return;
      }
      broadcastChange('floor_calls');
      onSuccess(`${reasonObj.label} Sent For Table ${tNum}`);
      setPanel(null);
    } catch {
      onError('Network Error Creating Floor Call');
    } finally {
      setBusy(false);
    }
  };

  const executeCloseTable = async () => {
    setBusy(true);
    try {
      if (activeGameId) {
        const res1 = await commanderFetch(`/api/commander/games/${activeGameId}`, { method: 'DELETE' });
        const json1 = await res1.json().catch(() => ({}));
        if (!res1.ok || json1.success === false) {
          onError(extractErr(json1, 'Failed To Close Game'));
          return;
        }
      }
      const res2 = await commanderFetch(`/api/commander/tables/${table.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'available', game_type: null, stakes: null, mode: 'inactive' }),
      });
      const json2 = await res2.json().catch(() => ({}));
      if (!res2.ok || json2.success === false) {
        onError(extractErr(json2, 'Failed To Close Table'));
        return;
      }
      broadcastChange('games');
      broadcastChange('tables');
      onSuccess(`Closed Table ${tNum}`);
      onClose();
    } catch {
      onError('Network Error Closing Table');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseTable = () => {
    if (typeof requestConfirm === 'function') {
      // Break the table first (QA wave 2 A22): seated players move to open
      // seats in the same game or go to the top of its list, then it closes.
      breakTableThenClose({
        fetcher: commanderFetch,
        gameId: activeGameId,
        tableNumber: tNum,
        confirm: requestConfirm,
        close: executeCloseTable,
        onError,
        closeConfirmMessage: `Close Table ${tNum}?`,
      });
    } else {
      executeCloseTable();
    }
  };

  return (
    <div style={{
      position: 'fixed', bottom: 0, left: 0, right: 0,
      background: '#0A1829', borderTop: '2px solid #445E77',
      borderRadius: '16px 16px 0 0', padding: '16px 20px',
      boxShadow: '0 -12px 36px rgba(0,0,0,0.65)',
      zIndex: 60, maxHeight: '80vh', overflowY: 'auto',
    }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div>
          <h3 style={{ fontSize: 18, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>
            Table {tNum}
          </h3>
          <p style={{ fontSize: 12, color: '#9FB3C8', margin: '2px 0 0' }}>
            {table.table_name && table.table_name !== `Table ${tNum}` ? `${table.table_name} · ` : ''}
            {dealerName ? `Dealer: ${dealerName}` : 'No Dealer Assigned'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Table Actions"
          style={{
            width: 44, height: 44, borderRadius: 10,
            background: '#132A42', border: '1px solid #2A4560',
            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          }}
        >
          <X size={18} color="#BDD0E2" />
        </button>
      </div>

      {/* Metadata pills */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ background: `${cfg.color}18`, border: `1px solid ${cfg.color}40`, borderRadius: 10, padding: '6px 12px' }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: cfg.color, textTransform: 'uppercase' }}>{cfg.label}</span>
        </div>
        {isActive && activeGameType && (
          <div style={{ background: `${gameColor}18`, border: `1px solid ${gameColor}40`, borderRadius: 10, padding: '6px 12px' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: gameColor }}>{activeGameType} {table.stakes || ''}</span>
          </div>
        )}
        <div style={{ background: '#132A42', border: '1px solid #2A4560', borderRadius: 10, padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Users size={14} color="#BDD0E2" />
          <span style={{ fontSize: 12, fontWeight: 700, color: '#F2F7FF' }}>{occupied}/{maxSeats}</span>
          {occupied < maxSeats && (
            <span style={{ fontSize: 11, color: '#31A24C', fontWeight: 600 }}>{maxSeats - occupied} Open</span>
          )}
        </div>
        {elapsed && (
          <div style={{ background: '#132A42', border: '1px solid #2A4560', borderRadius: 10, padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 6 }}>
            <Clock size={14} color="#86DAFF" />
            <span style={{ fontSize: 12, color: '#BDD0E2' }}>Running {elapsed}</span>
          </div>
        )}
        {activeCalls.length > 0 && (
          <div style={{ background: 'rgba(239,68,68,0.18)', border: '1px solid #EF444460', borderRadius: 10, padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 6 }}>
            <ShieldAlert size={14} color="#EF4444" />
            <span style={{ fontSize: 12, fontWeight: 700, color: '#EF4444' }}>
              {activeCalls.length} Active Floor {activeCalls.length === 1 ? 'Call' : 'Calls'}
            </span>
          </div>
        )}
      </div>

      {/* Inline Sub-Panels */}
      {panel === 'open_game' && (
        <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12, marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#86DAFF', marginBottom: 8 }}>Open Game On Table {tNum}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {DEFAULT_GAME_TYPES.map((gt) => (
              <button key={gt} type="button" onClick={() => setGameType(gt)} style={pillBtn(gameType === gt)}>
                {gt}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {DEFAULT_STAKES.map((st) => (
              <button key={st} type="button" onClick={() => setStakes(st)} style={pillBtn(stakes === st)}>
                {st}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => setPanel(null)} style={sheetBtn('#132A42', '#BDD0E2', '#2A4560', false)}>Cancel</button>
            <button type="button" disabled={busy} onClick={handleOpenGame} style={sheetBtn('#31A24C', '#fff', '#31A24C', busy)}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              Start {gameType} {stakes}
            </button>
          </div>
        </div>
      )}

      {panel === 'assign_dealer' && (
        <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12, marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#86DAFF', marginBottom: 8 }}>Assign Dealer To Table {tNum}</div>
          {dealers.length === 0 ? (
            <div style={{ fontSize: 12, color: '#9FB3C8', marginBottom: 8 }}>No Active Dealers Found</div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 140, overflowY: 'auto', marginBottom: 8 }}>
              {dealers.filter((d) => d.is_active !== false).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  disabled={busy}
                  onClick={() => handleAssignDealer(d)}
                  style={pillBtn(false)}
                >
                  {d.name || d.display_name || 'Dealer'}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setPanel(null)} style={sheetBtn('#132A42', '#BDD0E2', '#2A4560', false)}>Cancel</button>
        </div>
      )}

      {panel === 'floor_call' && (
        <div style={{ background: '#040D18', border: '1px solid #2A4560', borderRadius: 12, padding: 12, marginBottom: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#22D3EE', marginBottom: 8 }}>Trigger Floor Call For Table {tNum}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {CALL_REASONS.map((r) => (
              <button
                key={r.key}
                type="button"
                disabled={busy}
                onClick={() => handleFloorCall(r)}
                style={{
                  minHeight: 40, padding: '0 12px', borderRadius: 8,
                  background: r.priority === 'urgent' ? 'rgba(239,68,68,0.18)' : '#132A42',
                  border: `1px solid ${r.priority === 'urgent' ? '#EF444460' : '#2A4560'}`,
                  color: r.priority === 'urgent' ? '#EF4444' : '#F2F7FF',
                  fontSize: 12, fontWeight: 700, cursor: 'pointer',
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setPanel(null)} style={sheetBtn('#132A42', '#BDD0E2', '#2A4560', false)}>Cancel</button>
        </div>
      )}

      {/* Primary Action Buttons */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
        <button
          type="button"
          onClick={() => router.push(`/commander/table/${table.id}`)}
          style={sheetBtn('#0C55C0', '#fff', '#1981EC', false)}
        >
          <ExternalLink size={15} /> View Table
        </button>

        {tNum != null && (
          <button
            type="button"
            onClick={() => router.push(`/commander/dealer/${tNum}`)}
            style={sheetBtn('#132A42', '#86DAFF', '#2A4560', false)}
          >
            <ExternalLink size={15} /> Dealer View
          </button>
        )}

        {!isActive && status === 'available' && (
          <button
            type="button"
            onClick={() => setPanel(panel === 'open_game' ? null : 'open_game')}
            style={sheetBtn('rgba(49,162,76,0.18)', '#31A24C', '#31A24C50', false)}
          >
            <Play size={15} /> Open Game
          </button>
        )}

        <button
          type="button"
          onClick={() => setPanel(panel === 'assign_dealer' ? null : 'assign_dealer')}
          style={sheetBtn('#132A42', '#F2F7FF', '#2A4560', false)}
        >
          <UserCheck size={15} color="#86DAFF" /> Assign Dealer
        </button>

        <button
          type="button"
          onClick={() => setPanel(panel === 'floor_call' ? null : 'floor_call')}
          style={sheetBtn('#132A42', '#22D3EE', '#22D3EE40', false)}
        >
          <Bell size={15} /> Floor Call
        </button>

        {isActive && (
          <button
            type="button"
            disabled={busy}
            onClick={handleCloseTable}
            style={sheetBtn('rgba(239,68,68,0.14)', '#EF4444', '#EF444450', busy)}
          >
            <Square size={15} /> Close Table
          </button>
        )}
      </div>
    </div>
  );
}

function pillBtn(active) {
  return {
    minHeight: 38,
    padding: '0 12px',
    borderRadius: 8,
    background: active ? '#0C55C0' : '#132A42',
    border: `1px solid ${active ? '#1981EC' : '#2A4560'}`,
    color: active ? '#fff' : '#BDD0E2',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
  };
}

function sheetBtn(bg, color, border, disabled) {
  return {
    minHeight: 44,
    padding: '0 14px',
    borderRadius: 10,
    background: bg,
    color,
    border: `1px solid ${border}`,
    fontSize: 13,
    fontWeight: 700,
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  };
}
