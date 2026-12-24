/** Pure rules of the Cancel A Registration dialog (no React, no requests). */
import { LIVE_ENTRY_STATUSES } from './tournamentEntryStatus';
import { alternatesWaitingNotice } from './alternatesNotice';

const CANCELLABLE = new Set([...LIVE_ENTRY_STATUSES, 'alternate']);
const STATUS_LABEL = { registered: 'Registered', seated: 'Seated', active: 'Playing', bagged: 'Bagged', alternate: 'Alternate' };

/** The same person by member card or account. Never by name: two players can share one. */
export function entryBelongsToPlayer(entry, player) {
  if (!entry || !player) return false;
  const member = entry.metadata?.member_id || entry.member_id;
  if (member && player.id && String(member) === String(player.id)) return true;
  return Boolean(entry.player_id && player.user_id && String(entry.player_id) === String(player.user_id));
}

/** Live registrations, the pulled-up player first, then the newest. */
export function cancellableEntries(entries, { selectedPlayer = null, filter = '' } = {}) {
  const needle = String(filter).trim().toLowerCase();
  return (entries || [])
    .filter((e) => e?.id && CANCELLABLE.has(e.status))
    .filter((e) => !needle || String(e.player_name || '').toLowerCase().includes(needle))
    .map((e) => {
      const at = new Date(e.registered_at || e.created_at || '');
      const time = Number.isNaN(at.getTime()) ? '' : at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const seat = e.table_number && e.seat_number ? `Table ${e.table_number} Seat ${e.seat_number}` : '';
      return {
        ...e,
        isSelectedPlayer: entryBelongsToPlayer(e, selectedPlayer),
        detail: [STATUS_LABEL[e.status] || 'Registered', seat, time].filter(Boolean).join(' · '),
      };
    })
    .sort((a, b) => Number(b.isSelectedPlayer) - Number(a.isSelectedPlayer)
      || String(b.registered_at || b.created_at || '').localeCompare(String(a.registered_at || a.created_at || '')));
}

/** The player card's lines: live entries only, from the /player-entries?open=1 answer. */
export function playerEntryLines(entries, tournaments) {
  return Object.entries(entries || {})
    .filter(([id, e]) => e?.entry_id && CANCELLABLE.has(e.status) && tournaments?.[id])
    .map(([id, e]) => ({
      tournamentId: id,
      entryId: e.entry_id,
      tournament: tournaments[id].name,
      detail: [STATUS_LABEL[e.status], e.table_number && e.seat_number ? `Table ${e.table_number} Seat ${e.seat_number}` : ''].filter(Boolean).join(' · '),
    }));
}

const money = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** What the cashier is told once the server has answered. It never implies money moved when it did not. */
export function cancelRegistrationNotice(entry, data, { started = false } = {}) {
  const who = entry?.player_name || 'Player';
  if (data?.already_cancelled) return `${who} Was Already Cancelled`;
  const refunded = Number(data?.refund?.refunded_amount) || 0;
  const waiting = data?.alternates_waiting ? `. ${alternatesWaitingNotice(data.alternates_waiting).replace(/\.$/, '')}` : '';
  if (refunded > 0) return `${who} Cancelled. Return ${money(refunded)} To The Player${waiting}`;
  if (data?.buy_in_kept || started) return `${who} Cancelled. The Buy-In Was Not Refunded${waiting}`;
  return `${who} Cancelled. No Buy-In Was On Record${waiting}`;
}
