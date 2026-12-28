export function discoveryState(group, page, now = Date.now()) {
  if (!group.is_active) return 'Inactive';
  if (group.is_private) return 'Private';
  if (page?.is_public === false || page?.metadata?.home_listing?.paused === true) return 'Unlisted';
  const cutoff = now - 45 * 86400000;
  return Date.parse(group.last_activity_at) >= cutoff || Date.parse(group.created_at) >= cutoff ||
    Date.parse(group.visibility_override_until) > now ? 'Listed' : 'Hidden After 45 Days';
}

export function isGroupPubliclyDiscoverable(group, page = null, now = Date.now()) {
  if (!group || group.is_active !== true || group.is_private !== false) return false;
  if (page?.is_public === false || page?.metadata?.home_listing?.paused === true) return false;
  const hasTimestamps = group.last_activity_at != null || group.created_at != null || group.visibility_override_until != null;
  if (!hasTimestamps) return true;
  const cutoff = now - 45 * 86400000;
  return Date.parse(group.last_activity_at) >= cutoff ||
    Date.parse(group.created_at) >= cutoff ||
    Date.parse(group.visibility_override_until) > now;
}

export function eventSummary(event, roster) {
  const { commander_home_rsvps: replies, commander_home_game_tables: tables = [], ...details } = event;
  const summary = { ...details, reserved: 0, confirmed: 0, waiting: 0, pending: 0, maybe: 0, declined: 0 };
  summary.checkedIn=replies.filter(r=>r.response==='yes' && r.checked_in_at).length;
  summary.late=0;
  const awaiting = roster ? new Set(roster) : null;
  const active = tables.filter(table=>['running','open_for_rsvp'].includes(table.status));
  if (active.length) {
    const seats = active.flatMap(table=>table.commander_home_seat_reservations);
    summary.late=seats.filter(s=>s.status==='reserved' && !s.arrival_at && Date.parse(s.late_until)>Date.now()).length;
    summary.capacity = active.reduce((total,t)=>total+t.max_seats,0);
    summary.runningTables = active.filter(table=>table.status === 'running').length;
    summary.playing = seats.filter(seat=>seat.status === 'seated').length;
    summary.locked = seats.filter(seat=>seat.status === 'reserved').length;
  }
  for (const reply of replies) {
    const seats = 1 + Math.max(0, Math.trunc(Number(reply.bringing_guests) || 0));
    if (['yes','no','maybe','waitlist'].includes(reply.response)) awaiting?.delete(reply.user_id);
    if (reply.response === 'maybe') summary.maybe++;
    else if (reply.response === 'no') summary.declined++;
    else if (reply.response === 'yes') {
      summary.reserved += seats;
      if (reply.is_confirmed) summary.confirmed += seats;
      else summary.pending++;
    } else if (reply.response === 'pending') summary.pending++;
    else if (reply.response === 'waitlist') summary.waiting += seats;
  }
  summary.open = event.max_players == null ? null : Math.max(0, event.max_players - summary.reserved);
  summary.awaiting = awaiting?.size ?? null;
  if (Number.isFinite(summary.capacity)) {
    const remaining = Math.max(0,summary.capacity-summary.playing-summary.locked);
    summary.open = Math.min(summary.open ?? remaining, remaining);
  } else delete summary.capacity;
  return summary;
}

export { isPersonalHomeHost as homeHostEnabled } from '../commander/tierConfig';
