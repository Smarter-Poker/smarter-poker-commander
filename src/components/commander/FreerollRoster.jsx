import { useState } from 'react';
import { qualificationReason, rosterStatus } from '../../lib/commander/freerollRoster';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../lib/commander/commanderFetch';

export default function FreerollRoster({ event, rows, onRefresh, onRemove }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');
  const visible = rows.filter(row => (filter === 'All' || rosterStatus(row) === filter)
    && (row.player_name || '').toLowerCase().includes(search.trim().toLowerCase()));
  const frozen = event.qualification_type === 'tournament_points' || ['cancelled', 'completed'].includes(event.status);

  async function advance(row, action) {
    setBusyId(row.id);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/freerolls/${event.id}/qualifications`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qualification_id: row.id, action }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error?.message || result.error || 'Could Not Update Attendance');
      broadcastChange('freeroll-attendance');
    } catch (err) {
      setError(err.message || 'Could Not Update Attendance');
    } finally {
      await onRefresh(event.id);
      setBusyId(null);
    }
  }

  return <section aria-label="Free Roll Roster" className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <input type="search" aria-label="Search Roster By Player Name" placeholder="Search Player Name" value={search}
        onChange={e => setSearch(e.target.value)} className="cmd-input min-w-0 flex-1 p-2" />
      <select aria-label="Filter Roster Status" className="cmd-input p-2" value={filter} onChange={e => setFilter(e.target.value)}>
        {['All', 'Qualified', 'Registered', 'Checked in', 'In progress'].map(status => <option key={status}>{status}</option>)}
      </select>
    </div>
    {error && <p role="alert">{error}</p>}
    {visible.map(row => {
      const status = rosterStatus(row);
      return <div className="cmd-panel flex flex-wrap items-center gap-3 p-3" key={row.id}>
        <div className="min-w-0 flex-1">
          <strong className="break-words">{row.player_name || 'Unnamed Player'}</strong>
          <p className="text-sm text-[#A9BDD1]">{qualificationReason(event, row)}</p>
        </div>
        <span>{status}</span>
        {!frozen && row.is_qualified && ['Qualified', 'Registered'].includes(status) &&
          <button className="sd-button" disabled={busyId !== null} onClick={() => advance(row, status === 'Qualified' ? 'register' : 'check_in')}>
            {status === 'Qualified' ? 'Register' : 'Check In'}
          </button>}
        {!row.attendance?.registered_at && <button className="sd-button" onClick={() => onRemove(event.id, row)}
          aria-label={`Remove ${row.player_name || 'player'}`}>Remove</button>}
      </div>;
    })}
    {!visible.length && <p role="status">No Players Match This Search Or Status.</p>}
  </section>;
}
