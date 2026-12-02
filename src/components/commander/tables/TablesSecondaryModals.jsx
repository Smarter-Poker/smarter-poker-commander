/**
 * Lazy-Loaded Secondary Table Action Panels & Start-Game Form for /commander/tables
 *
 * Extracted via next/dynamic({ ssr: false }) to keep /commander/tables
 * comfortably below its First-Load JS performance budget while preserving
 * all Table Captain actions, floor navigation, and #SMARTERDESIGN contracts.
 */
import { Trash2, Users, Play, Square, X, ExternalLink } from 'lucide-react';

function formatDuration(startTime, nowMs) {
  const start = new Date(startTime).getTime();
  const minutes = Math.max(0, Math.floor((nowMs - start) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${hours}h ${mins}m`;
}

export function ActiveTableActionPanel({
  table,
  game,
  tNum,
  occupiedCount,
  maxSeats,
  nowMs,
  actionLoading,
  statusColors,
  onCloseGame,
  onNavigateTableDetail,
  onNavigateDealerTablet,
  onSetStatus,
}) {
  return (
    <div style={{
      background: '#0A1829', border: '2px solid #1981EC', borderTop: 'none',
      borderRadius: '0 0 12px 12px', padding: '16px',
      animation: 'fadeIn 0.2s',
    }}>
      <div style={{
        background: 'rgba(25, 129, 236,0.1)', border: '1px solid #1981EC40',
        borderRadius: '8px', padding: '12px', marginBottom: '12px',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10,
      }}>
        <div>
          <div style={{ color: '#86DAFF', fontWeight: 700, fontSize: '15px' }}>
            {(game.game_type || table.game_type || '').toUpperCase()} {game.stakes || table.stakes || ''}
          </div>
          <div style={{ color: '#BDD0E2', fontSize: '13px', marginTop: '2px' }}>
            <Users size={13} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} />
            {occupiedCount} / {maxSeats} Players
            {game.started_at && nowMs ? ` - Running ${formatDuration(game.started_at, nowMs)}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onCloseGame(game.id); }}
          disabled={actionLoading}
          style={{
            display: 'flex', alignItems: 'center', gap: '6px', minHeight: 40,
            padding: '8px 16px', background: 'rgba(239,68,68,0.15)', color: '#EF4444',
            fontWeight: 600, fontSize: '13px', borderRadius: '8px', border: '1px solid #EF444440',
            cursor: 'pointer', opacity: actionLoading ? 0.5 : 1,
          }}
        >
          <Square size={14} /> Close Game
        </button>
      </div>

      {/* Quick Navigation & Valid Active-Table Actions */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onNavigateTableDetail(table.id); }}
          style={{
            minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
            borderRadius: '8px', cursor: 'pointer',
            background: '#0C55C0', color: '#fff', border: '1px solid #1981EC',
            display: 'flex', alignItems: 'center', gap: 6,
          }}
        >
          <ExternalLink size={14} /> Table Detail
        </button>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onNavigateDealerTablet(tNum); }}
          style={{
            minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
            borderRadius: '8px', cursor: 'pointer',
            background: '#132A42', color: '#86DAFF', border: '1px solid #2A4560',
            display: 'flex', alignItems: 'center', gap: 6,
          }}
        >
          <ExternalLink size={14} /> Dealer Tablet
        </button>
        {table.status !== 'reserved' && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onSetStatus('reserved'); }}
            disabled={actionLoading}
            style={{
              minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600,
              borderRadius: '8px', cursor: 'pointer',
              background: statusColors.reserved.bg, color: statusColors.reserved.text,
              border: `1px solid ${statusColors.reserved.border}40`,
              opacity: actionLoading ? 0.4 : 1,
            }}
          >
            Set Reserved
          </button>
        )}
      </div>
    </div>
  );
}

export function IdleTableActionPanel({
  selectedTable,
  showStartGame,
  setShowStartGame,
  newGameType,
  setNewGameType,
  newStakes,
  setNewStakes,
  newMaxPlayers,
  setNewMaxPlayers,
  gameTypeOptions,
  stakesOptions,
  purposeColors,
  statusColors,
  actionLoading,
  onClose,
  onStartGame,
  onSetPurpose,
  onNavigateTableDetail,
  onSetStatus,
  onDeleteTable,
}) {
  return (
    <div style={{
      background: '#0A1829', border: '2px solid #1981EC', borderRadius: '12px',
      padding: '20px', marginTop: '16px', animation: 'fadeIn 0.2s',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 style={{ fontSize: '18px', fontWeight: 700, color: '#fff' }}>
          Table {selectedTable.table_number}
          {selectedTable.table_name && (
            <span style={{ color: '#BDD0E2', fontWeight: 400, marginLeft: '8px', fontSize: '14px' }}>
              ({selectedTable.table_name})
            </span>
          )}
        </h3>
        <button type="button" onClick={onClose} aria-label="Close Table Panel" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>
          <X size={20} color="#BDD0E2" />
        </button>
      </div>

      {/* Start Game */}
      {selectedTable.status !== 'in_use' && (
        <>
          {!showStartGame ? (
            <button
              type="button"
              onClick={() => setShowStartGame(true)}
              style={{
                width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
                minHeight: 44, padding: '12px', background: 'rgba(49,162,76,0.15)', color: '#31A24C',
                fontWeight: 600, fontSize: '14px', borderRadius: '8px', border: '1px solid #31A24C40',
                cursor: 'pointer', marginBottom: '16px',
              }}
            >
              <Play size={16} /> Start Game On Table {selectedTable.table_number}
            </button>
          ) : (
            <div style={{
              background: '#040D18', borderRadius: '10px', padding: '16px',
              marginBottom: '16px', border: '1px solid #2A4560',
            }}>
              <h4 style={{ color: '#fff', fontWeight: 600, fontSize: '15px', marginBottom: '12px' }}>Start New Game</h4>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Game Type</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {gameTypeOptions.map((gt) => (
                    <button key={gt} type="button" onClick={() => setNewGameType(gt)}
                      style={{
                        minHeight: 38, padding: '6px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                        background: newGameType === gt ? '#1981EC' : '#132A42', color: newGameType === gt ? '#fff' : '#BDD0E2',
                      }}
                    >{gt}</button>
                  ))}
                </div>
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Stakes</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {stakesOptions.map((s) => (
                    <button key={s} type="button" onClick={() => setNewStakes(s)}
                      style={{
                        minHeight: 38, padding: '6px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                        background: newStakes === s ? '#1981EC' : '#132A42', color: newStakes === s ? '#fff' : '#BDD0E2',
                      }}
                    >{s}</button>
                  ))}
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', color: '#BDD0E2', fontSize: '12px', fontWeight: 600, marginBottom: '6px', textTransform: 'uppercase' }}>Max Players</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {[6, 8, 9, 10].map((n) => (
                    <button key={n} type="button" onClick={() => setNewMaxPlayers(n)}
                      style={{
                        minHeight: 38, padding: '6px 16px', fontSize: '13px', fontWeight: 600, borderRadius: '6px', border: 'none', cursor: 'pointer',
                        background: newMaxPlayers === n ? '#1981EC' : '#132A42', color: newMaxPlayers === n ? '#fff' : '#BDD0E2',
                      }}
                    >{n}</button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" onClick={() => setShowStartGame(false)}
                  style={{ flex: 1, minHeight: 44, padding: '10px', background: '#132A42', color: '#BDD0E2', fontWeight: 600, fontSize: '14px', borderRadius: '8px', border: '1px solid #2A4560', cursor: 'pointer' }}
                >Cancel</button>
                <button type="button" onClick={onStartGame} disabled={actionLoading}
                  style={{
                    flex: 2, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                    padding: '10px', background: '#31A24C', color: '#fff', fontWeight: 700, fontSize: '14px', borderRadius: '8px', border: 'none', cursor: 'pointer',
                    opacity: actionLoading ? 0.5 : 1,
                  }}
                ><Play size={16} /> Start {newGameType} {newStakes}</button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Table Purpose Toggle */}
      <div style={{ marginBottom: 12, display: 'flex', gap: 8 }}>
        {Object.entries(purposeColors).map(([key, pc]) => {
          const tableMode = selectedTable.mode || selectedTable.table_purpose || 'cash';
          const mappedPurpose = tableMode === 'tournament' ? 'tournament' : 'cash_game';
          const isActive = mappedPurpose === key;
          return (
            <button key={key} type="button" onClick={() => onSetPurpose(key)} disabled={actionLoading}
              style={{
                flex: 1, minHeight: 44, padding: '10px 14px', fontSize: '14px', fontWeight: 700,
                borderRadius: '8px', cursor: 'pointer',
                background: isActive ? pc.bg : '#132A42',
                color: isActive ? pc.text : '#BDD0E2',
                border: `2px solid ${isActive ? pc.border : '#2A4560'}`,
                opacity: actionLoading ? 0.5 : 1,
              }}
            >{pc.label}</button>
          );
        })}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        <button
          type="button"
          onClick={() => onNavigateTableDetail(selectedTable.id)}
          style={{
            minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 700,
            borderRadius: '8px', cursor: 'pointer',
            background: '#0C55C0', color: '#fff', border: '1px solid #1981EC',
            display: 'flex', alignItems: 'center', gap: 6,
          }}
        >
          <ExternalLink size={14} /> Table Detail
        </button>
        {['available', 'reserved', 'maintenance'].filter((s) => s !== selectedTable.status).map((status) => {
          const sc = statusColors[status];
          return (
            <button key={status} type="button" onClick={() => onSetStatus(status)} disabled={actionLoading}
              style={{
                minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '8px', cursor: 'pointer',
                background: sc.bg, color: sc.text, border: `1px solid ${sc.border}40`,
                opacity: actionLoading ? 0.4 : 1,
              }}
            >Set {sc.label}</button>
          );
        })}
        <button type="button" onClick={onDeleteTable} disabled={actionLoading || selectedTable.status === 'in_use'}
          style={{
            minHeight: 40, padding: '8px 14px', fontSize: '13px', fontWeight: 600, borderRadius: '8px', cursor: 'pointer', marginLeft: 'auto',
            background: 'rgba(239,68,68,0.1)', color: '#EF4444', border: '1px solid #EF444430',
            opacity: (actionLoading || selectedTable.status === 'in_use') ? 0.4 : 1,
          }}
        >
          <Trash2 size={14} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '4px' }} /> Delete
        </button>
      </div>
    </div>
  );
}

export default function TablesSecondaryModals(props) {
  if (props.section === 'activePanel') {
    return (
      <ActiveTableActionPanel
        table={props.table}
        game={props.game}
        tNum={props.tNum}
        occupiedCount={props.occupiedCount}
        maxSeats={props.maxSeats}
        nowMs={props.nowMs}
        actionLoading={props.actionLoading}
        statusColors={props.statusColors}
        onCloseGame={props.onCloseGame}
        onNavigateTableDetail={props.onNavigateTableDetail}
        onNavigateDealerTablet={props.onNavigateDealerTablet}
        onSetStatus={props.onSetStatus}
      />
    );
  }
  if (props.section === 'idlePanel') {
    return (
      <IdleTableActionPanel
        selectedTable={props.selectedTable}
        showStartGame={props.showStartGame}
        setShowStartGame={props.setShowStartGame}
        newGameType={props.newGameType}
        setNewGameType={props.setNewGameType}
        newStakes={props.newStakes}
        setNewStakes={props.setNewStakes}
        newMaxPlayers={props.newMaxPlayers}
        setNewMaxPlayers={props.setNewMaxPlayers}
        gameTypeOptions={props.gameTypeOptions}
        stakesOptions={props.stakesOptions}
        purposeColors={props.purposeColors}
        statusColors={props.statusColors}
        actionLoading={props.actionLoading}
        onClose={props.onClose}
        onStartGame={props.onStartGame}
        onSetPurpose={props.onSetPurpose}
        onNavigateTableDetail={props.onNavigateTableDetail}
        onSetStatus={props.onSetStatus}
        onDeleteTable={props.onDeleteTable}
      />
    );
  }
  return null;
}
