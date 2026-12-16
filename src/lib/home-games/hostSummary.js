export function discoveryState(group, page, now = Date.now()) {
  if (!group.is_active) return 'Inactive';
  if (group.is_private) return 'Private';
  if (page?.is_public === false) return 'Unlisted';
  const cutoff = now - 45 * 86400000;
  return Date.parse(group.last_activity_at) >= cutoff || Date.parse(group.created_at) >= cutoff ||
    Date.parse(group.visibility_override_until) > now ? 'Listed' : 'Hidden After 45 Days';
}

export function eventSummary(event) {
  const { commander_home_rsvps: replies, ...details } = event;
  const summary = { ...details, reserved: 0, confirmed: 0, waiting: 0, pending: 0 };
  for (const reply of replies) {
    const seats = 1 + Math.max(0, Math.trunc(Number(reply.bringing_guests) || 0));
    if (reply.response === 'yes') {
      summary.reserved += seats;
      if (reply.is_confirmed) summary.confirmed += seats;
      else summary.pending++;
    } else if (reply.response === 'pending') summary.pending++;
    else if (reply.response === 'waitlist') summary.waiting += seats;
  }
  summary.open = event.max_players == null ? null : Math.max(0, event.max_players - summary.reserved);
  return summary;
}

export function homeHostEnabled(staff, known, tier) {
  return Boolean(known && tier === 'home_game' && staff?.user_id && staff.auth_type !== 'pin' && !staff.pin_verified);
}
