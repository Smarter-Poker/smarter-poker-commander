// A public reader projects the same terminal state without writing the room.
export function waitlistDeadline(entry) {
  if (entry?.status === 'called') return entry.call_expires_at || null;
  if (entry?.status === 'waiting') return entry.hold_expires_at || null;
  return null;
}

export function deadlineElapsed(entry, now = Date.now()) {
  const deadline = waitlistDeadline(entry);
  return Boolean(deadline) && Date.parse(deadline) <= now;
}

export function nextCallTimestamp(entry) {
  const previous = Date.parse(entry?.last_called_at);
  return new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
}

export function callWindowMinutes(entry, fallback) {
  const span = Date.parse(entry?.call_expires_at) - Date.parse(entry?.last_called_at);
  return span > 0 ? Math.ceil(span / 60000) : fallback;
}

// Protect both the state and the particular call/hold observed by this request.
export function matchWaitlistVersion(query, entry) {
  let guarded = query.eq('status', entry.status);
  const columns = entry.status === 'called' ? ['last_called_at', 'call_expires_at', 'call_count'] : ['hold_expires_at'];
  for (const column of columns) {
    guarded = entry[column] == null ? guarded.is(column, null) : guarded.eq(column, entry[column]);
  }
  return guarded;
}

export function waitlistChanged(res) {
  return res.status(409).json({ success: false, error: {
    code: 'WAITLIST_CHANGED', message: 'This Waitlist Entry Changed Or Expired. Refresh The List.',
  } });
}
