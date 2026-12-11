export const floorFeeds = [
  { key: 'calls', label: 'Floor Calls', route: '/commander/floor-calls', endpoint: 'floor-calls', field: null },
  { key: 'dealers', label: 'Dealer Coverage', route: '/commander/dealer-rotation', endpoint: 'dealers/push-string', field: 'string_slots' },
  { key: 'moves', label: 'Must-Move Transfers', route: '/commander/must-move', endpoint: 'games/must-move-status', field: 'move_alerts' },
];

export function floorAttentionRows(feed, data, handoff, now) {
  const rows = feed.field ? data?.[feed.field] : data;
  if (!Array.isArray(rows)) throw new Error('Incomplete Floor Response');
  if (feed.key === 'calls') {
    return rows.filter(call => call?.id && ['pending', 'acknowledged', 'en_route'].includes(call.status) &&
      (handoff || (call.priority === 'urgent' && call.status === 'pending'))).map(call => {
      const minutes = Math.floor((now - Date.parse(call.created_at)) / 60000);
      const age = Number.isFinite(minutes) ? ' · ' + Math.max(0, minutes) + ' min' : '';
      return {
        href: feed.route + '?callId=' + encodeURIComponent(call.id),
        label: 'Table ' + call.table_number + ' · ' + (call.priority || 'normal') + ' ' + String(call.reason || 'floor call').replace(/_/g, ' '),
        detail: (call.responded_by_name || 'Unclaimed') + age,
        rank: call.priority === 'urgent' ? 0 : 2,
        since: Date.parse(call.created_at) || 0,
      };
    });
  }
  if (feed.key === 'dealers') {
    return rows.filter(slot => slot?.table_id && !slot.dealer_id).map(slot => ({
      href: feed.route + '?tableId=' + encodeURIComponent(slot.table_id),
      label: 'Table ' + slot.table_number + ' needs a dealer', detail: slot.game_label, rank: 1,
    }));
  }
  return rows.filter(move => move?.must_move_game_id).map(move => ({
    href: feed.route + '?gameId=' + encodeURIComponent(move.must_move_game_id),
    label: 'Table ' + move.from_table + ' to Table ' + move.to_table,
    detail: 'Seat Available For ' + (move.player_name || 'next player'), rank: 3,
  }));
}
