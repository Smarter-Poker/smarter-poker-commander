import { businessDateKey, businessDayRange } from './businessDate';

export const COMPLETED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const ACTIVE_STATUSES = ['running', 'paused', 'break', 'hand_for_hand', 'final_table'];
export const UPCOMING_STATUSES = ['scheduled', 'registration', 'registering'];

const startTime = t => Date.parse(t.scheduled_start) || 0;
const byStart = (a, b) => startTime(a) - startTime(b);

// Running events survive midnight. Registration alone never means the clock is running.
// An unstarted event that has missed its start stays accessible under Current & Future.
export function tournamentGroups(rows, now, zone) {
  const active = [], today = [], future = [], waiting = [], completed = [], cancelled = [];
  const day = businessDateKey(new Date(now), zone);
  const midnight = Date.parse(businessDayRange(day, zone).end);
  let nextChange = midnight;
  for (const t of rows) {
    if (ACTIVE_STATUSES.includes(t.status)) active.push(t);
    else if (t.status === 'completed') {
      const end = Date.parse(t.ended_at);
      if (end <= now && end >= now - COMPLETED_WINDOW_MS) {
        completed.push(t);
        nextChange = Math.min(nextChange, end + COMPLETED_WINDOW_MS + 1);
      } else if (end > now) nextChange = Math.min(nextChange, end);
    } else if (t.status === 'cancelled') cancelled.push(t);
    else if (UPCOMING_STATUSES.includes(t.status)) {
      const start = startTime(t);
      if (start <= now) waiting.push(t);
      else if (start < midnight) {
        today.push(t);
        nextChange = Math.min(nextChange, start);
      } else future.push(t);
    }
  }
  active.sort(byStart);
  waiting.sort((a, b) => byStart(b, a));
  completed.sort((a, b) => Date.parse(b.ended_at) - Date.parse(a.ended_at));
  cancelled.sort((a, b) => byStart(b, a));
  const upcoming = [...today.sort(byStart), ...future.sort(byStart)];
  return {
    nextChange,
    initial: today.length ? 'today' : active.length ? 'active' : future.length ? 'future' : 'current_future',
    lists: {
      active, today, future, waiting, completed, upcoming, cancelled,
      current_future: [...active, ...upcoming, ...waiting],
      all: [...rows].sort((a, b) => byStart(b, a)),
    },
  };
}

export function filterSchedule(rows, format, search) {
  const q = search.trim().toLowerCase();
  return rows.filter(t =>
    (format === 'all' || String(t.tournament_type || '').toLowerCase() === format)
    && (!q || [t.name, t.flight_label, t.tournament_type].some(v => String(v || '').toLowerCase().includes(q)))
  );
}

export function zoneLabel(zone) {
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortGeneric' })
    .formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value || zone;
}
