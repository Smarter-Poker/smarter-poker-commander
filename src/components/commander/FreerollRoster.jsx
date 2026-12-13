import { useState } from 'react';
import { qualificationReason, rosterStatus, playerStackSummary } from '../../lib/commander/freerollRoster';
import { broadcastChange } from '../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../lib/commander/commanderFetch';

export default function FreerollRoster({ event, rows, onRefresh, onRemove }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const visible = rows.filter(
    (row) =>
      (filter === 'All' || rosterStatus(row) === filter) &&
      (row.player_name || '').toLowerCase().includes(search.trim().toLowerCase())
  );

  const frozen = ['cancelled', 'completed'].includes(event?.status);

  async function sendPatch(row, payload) {
    setBusyId(row.id);
    setError('');
    try {
      const response = await commanderFetch(`/api/commander/freerolls/${event.id}/qualifications`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qualification_id: row.id, ...payload }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || result.error || 'Could Not Update Roster');
      }
      broadcastChange('freeroll-attendance');
    } catch (err) {
      setError(err.message || 'Could Not Update Roster');
    } finally {
      await onRefresh(event.id);
      setBusyId(null);
    }
  }

  return (
    <section aria-label="Free Roll Roster" className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search Roster By Player Name"
          placeholder="Search Player Name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="cmd-input min-w-0 flex-1 p-2 text-sm"
        />
        <select
          aria-label="Filter Roster Status"
          className="cmd-input p-2 text-sm"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {['All', 'Qualified', 'Registered', 'Checked In', 'Alternate', 'In Progress'].map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p role="alert" className="text-xs text-[#EF4444] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      {visible.map((row) => {
        const status = rosterStatus(row);
        const stack = playerStackSummary(event, row);
        return (
          <div className="cmd-panel flex flex-wrap items-center gap-3 p-3" key={row.id}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {row.seat_priority ? (
                  <span className="text-xs font-bold text-[#9FB3C8] bg-[#0D192E] border border-[#1E3A5F] rounded px-1.5 py-0.5">
                    #{row.seat_priority}
                  </span>
                ) : null}
                <strong className="break-words text-white">{row.player_name || 'Unnamed Player'}</strong>
                {stack.tierLabel && stack.tierLabel !== 'Standard' ? (
                  <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40">
                    {stack.tierLabel}
                  </span>
                ) : null}
              </div>
              <p className="text-sm text-[#A9BDD1] mt-0.5">{qualificationReason(event, row)}</p>
              <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-[#9FB3C8]">
                <span>
                  Stack: <strong className="text-[#F2F7FF]">{stack.totalChips.toLocaleString()}</strong>
                  {stack.bonusChips > 0 ? ` (${stack.startingChips.toLocaleString()} + ${stack.bonusChips.toLocaleString()} bonus)` : ''}
                </span>
                {Number(row.points_earned) > 0 && event?.qualification_type !== 'high_hand' ? (
                  <span>{Number(row.points_earned).toLocaleString()} Pts</span>
                ) : null}
                {Number(row.hours_logged) > 0 && event?.qualification_type !== 'cash_hours' ? (
                  <span>{Number(row.hours_logged)} Hrs</span>
                ) : null}
              </div>
            </div>

            <span className="px-2 py-0.5 rounded text-xs font-semibold uppercase bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF]">
              {status}
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {!frozen && row.is_qualified && ['Qualified', 'Registered'].includes(status) && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={busyId !== null}
                  onClick={() => sendPatch(row, { action: status === 'Qualified' ? 'register' : 'check_in' })}
                >
                  {status === 'Qualified' ? 'Register' : 'Check In'}
                </button>
              )}

              {!frozen && row.is_qualified && !row.attendance?.checked_in_at && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={busyId !== null}
                  onClick={() => sendPatch(row, { action: 'toggle_alternate', is_alternate: !row.is_alternate })}
                >
                  {row.is_alternate ? 'Promote Seat' : 'Alternate'}
                </button>
              )}

              {!row.attendance?.registered_at && (
                <button
                  type="button"
                  className="sd-button"
                  disabled={busyId !== null}
                  onClick={() => onRemove(event.id, row)}
                  aria-label={`Remove ${row.player_name || 'player'}`}
                >
                  Remove
                </button>
              )}
            </div>
          </div>
        );
      })}

      {!visible.length && <p role="status" className="text-sm text-[#9FB3C8] p-3 text-center">No Players Match This Search Or Status.</p>}
    </section>
  );
}
