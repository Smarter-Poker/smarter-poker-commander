/**
 * Recurring Home-Game & Charity Series Engine + Waitlist Auto-Promotion Helpers
 *
 * Pure isomorphic helpers (zero Node built-ins, zero Date.toISOString().slice(0, 10)).
 */

export const MAX_SERIES_OCCURRENCES = 12;
export const DEFAULT_CLAIM_WINDOW_MINUTES = 15;
export const VALID_CADENCES = Object.freeze(['weekly', 'biweekly', 'monthly']);

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatUtcDateKey(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function parseDateKeyUtc(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

function addMonthsUtc(baseDate, monthsToAdd) {
  const targetYear = baseDate.getUTCFullYear();
  const targetMonthIndex = baseDate.getUTCMonth() + monthsToAdd;
  const baseDay = baseDate.getUTCDate();
  const firstOfTarget = new Date(Date.UTC(targetYear, targetMonthIndex, 1, 12, 0, 0));
  const daysInTargetMonth = new Date(
    Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0, 12, 0, 0)
  ).getUTCDate();
  const clampedDay = Math.min(baseDay, daysInTargetMonth);
  return new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), clampedDay, 12, 0, 0));
}

/**
 * Generates bounded recurring home-game/charity occurrences.
 * Supports `weekly`, `biweekly`, and `monthly`, capped at 1..12 occurrences.
 */
export function generateRecurringOccurrences({
  startDate,
  cadence = 'weekly',
  count = 4,
  dayOfWeek = null,
  startTime = '19:00',
} = {}) {
  const normCadence = String(cadence || 'weekly').trim().toLowerCase();
  if (!VALID_CADENCES.includes(normCadence)) {
    throw new Error('Cadence Must Be Weekly, Biweekly, Or Monthly');
  }

  const parsedStart = parseDateKeyUtc(startDate);
  if (!parsedStart) {
    throw new Error('Valid Start Date (YYYY-MM-DD) Is Required');
  }

  const boundedCount = Math.max(1, Math.min(MAX_SERIES_OCCURRENCES, Math.floor(Number(count) || 4)));
  const cleanTime = String(startTime || '19:00').trim() || '19:00';

  // Optional dayOfWeek alignment (0 = Sun .. 6 = Sat): advance first date to next matching weekday
  let anchor = new Date(parsedStart.getTime());
  if (dayOfWeek !== null && dayOfWeek !== undefined && dayOfWeek !== '') {
    const targetDow = Number(dayOfWeek);
    if (Number.isInteger(targetDow) && targetDow >= 0 && targetDow <= 6) {
      const currentDow = anchor.getUTCDay();
      const delta = (targetDow - currentDow + 7) % 7;
      if (delta > 0) {
        anchor = new Date(anchor.getTime() + delta * 86400000);
      }
    }
  }

  const occurrences = [];
  for (let i = 0; i < boundedCount; i += 1) {
    let dt;
    if (normCadence === 'weekly') {
      dt = new Date(anchor.getTime() + i * 7 * 86400000);
    } else if (normCadence === 'biweekly') {
      dt = new Date(anchor.getTime() + i * 14 * 86400000);
    } else {
      dt = addMonthsUtc(anchor, i);
    }
    const scheduled_date = formatUtcDateKey(dt);
    occurrences.push({
      occurrence_index: i + 1,
      scheduled_date,
      start_time: cleanTime,
      cadence: normCadence,
      day_of_week: dt.getUTCDay(),
      series_key: `${normCadence}:${scheduled_date}:${cleanTime}`,
    });
  }

  return occurrences;
}

/**
 * Selects the earliest waitlisted player to promote when a confirmed seat opens,
 * assigning a 15-minute claim expiry window.
 */
export function selectNextWaitlistPromotion(
  rsvps = [],
  { nowMs = Date.now(), claimWindowMinutes = DEFAULT_CLAIM_WINDOW_MINUTES } = {}
) {
  const list = Array.isArray(rsvps) ? rsvps : [];
  const boundedMinutes = Math.max(5, Math.min(60, Number(claimWindowMinutes) || DEFAULT_CLAIM_WINDOW_MINUTES));

  const candidates = list
    .filter((r) => {
      if (!r || typeof r !== 'object') return false;
      const resp = String(r.response || '').trim().toLowerCase();
      if (r.is_confirmed === true && resp === 'yes') return false;
      return resp === 'waitlist' || resp === 'waitlisted';
    })
    .sort((a, b) => {
      const ta = new Date(a.responded_at || a.updated_at || a.created_at || 0).getTime();
      const tb = new Date(b.responded_at || b.updated_at || b.created_at || 0).getTime();
      if (ta !== tb) return ta - tb;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

  if (candidates.length === 0) {
    return {
      promoted: null,
      claim_expires_at: null,
      claim_window_minutes: boundedMinutes,
      remaining_waitlist_count: 0,
    };
  }

  const promoted = candidates[0];
  const claimExpiresAt = new Date(nowMs + boundedMinutes * 60 * 1000).toISOString();

  return {
    promoted,
    claim_expires_at: claimExpiresAt,
    claim_window_minutes: boundedMinutes,
    remaining_waitlist_count: Math.max(0, candidates.length - 1),
  };
}

/**
 * Computes player/group attendance reliability from RSVP history rows.
 * Returns `{ score, attended, noShows, total, tier }`.
 */
export function computeAttendanceReliability(history = []) {
  const rows = Array.isArray(history) ? history : [];
  let attended = 0;
  let noShows = 0;

  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    if (r.flaked === true || String(r.status || '').toLowerCase() === 'no_show') {
      noShows += 1;
    } else if (r.checked_in_at || r.attended === true || String(r.status || '').toLowerCase() === 'attended') {
      attended += 1;
    } else if (r.is_confirmed === true && String(r.response || '').toLowerCase() === 'yes' && r.flaked === false) {
      attended += 1;
    }
  }

  const total = attended + noShows;
  const score = total > 0 ? Math.round((attended / total) * 100) : 100;

  let tier = 'new';
  if (total > 0) {
    if (score >= 90 && total >= 3) tier = 'elite';
    else if (score >= 75) tier = 'reliable';
    else if (score >= 50) tier = 'standard';
    else tier = 'caution';
  }

  return {
    score,
    attended,
    noShows,
    total,
    tier,
  };
}

export default {
  MAX_SERIES_OCCURRENCES,
  DEFAULT_CLAIM_WINDOW_MINUTES,
  VALID_CADENCES,
  generateRecurringOccurrences,
  selectNextWaitlistPromotion,
  computeAttendanceReliability,
};
