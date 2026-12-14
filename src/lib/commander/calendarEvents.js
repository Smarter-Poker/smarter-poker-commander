import { addDaysToKey, businessDateKey, isDateKey } from './businessDate';

export const COVER_KEYS = ['trophy', 'deepstack', 'turbo', 'bounty', 'freezeout'];
export const CALENDAR_IMAGES = (process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '') + '/images/calendar/';
export const ACTIVE_STATES = ['registration', 'running', 'paused', 'break', 'hand_for_hand', 'final_table'];

export function weekFor(day) {
  if (!isDateKey(day)) return [];
  const offset = new Date(day + 'T12:00:00Z').getUTCDay();
  return Array.from({ length: 7 }, (_, index) => addDaysToKey(day, index - offset));
}

// The clock controls registration after play starts. Before play, count the
// scheduled minutes including breaks, but never count a break as a play level.
export function scheduledRegistrationClose(t) {
  if (!['scheduled', 'registration'].includes(t.status) || t.late_reg_open === false || t.actual_start) return null;
  const start = Date.parse(t.scheduled_start);
  const levels = Number(t.late_registration_levels);
  if (!Number.isFinite(start) || !Number.isInteger(levels) || levels < 0 || t.late_registration_levels == null) return null;
  if (!levels) return t.scheduled_start;
  if (!Array.isArray(t.blind_structure)) return null;
  let minutes = 0;
  let played = 0;
  for (const row of t.blind_structure) {
    const duration = Number(row?.duration ?? row?.duration_minutes);
    if (!Number.isFinite(duration) || duration <= 0) return null;
    minutes += duration;
    if (!row.is_break && ++played === levels) {
      const close = new Date(start + minutes * 60000);
      return Number.isFinite(close.getTime()) ? close.toISOString() : null;
    }
  }
  return null;
}

export function published(event, now = Date.now()) {
  return !!event && event.broadcast_to_smarter === true && event.settings?.test_batch == null &&
    (ACTIVE_STATES.includes(event.status) ||
      (event.status === 'scheduled' && Date.parse(event.scheduled_start) >= now));
}

export function eventsForDay(events, day, zone, now = Date.now()) {
  return events.filter(t => published(t, now) && businessDateKey(t.scheduled_start, zone) === day)
    .sort((a, b) => Date.parse(a.scheduled_start) - Date.parse(b.scheduled_start) || String(a.id).localeCompare(String(b.id)));
}

export function eventCover(event, publicUrl = false) {
  const value = event?.settings?.calendar_cover;
  const root = (process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co') +
    '/storage/v1/object/public/social-media/tournaments/' + event?.venue_id + '/';
  if (typeof value === 'string' && value.startsWith(root) && /^[0-9a-f-]{36}\.webp$/.test(value.slice(root.length))) return value;
  const words = (event?.name + ' ' + event?.tournament_type).toLowerCase();
  const inferred = /championship|major|main event/.test(words) ? 'trophy'
    : /bounty|pko|knockout/.test(words) ? 'bounty' : /turbo|hyper/.test(words) ? 'turbo'
    : /deep/.test(words) ? 'deepstack' : /freeze/.test(words) ? 'freezeout' : 'trophy';
  return (publicUrl ? 'https://commander.smarter.poker/images/calendar/' : CALENDAR_IMAGES) +
    (COVER_KEYS.includes(value) ? value : inferred) + '.webp';
}

export function clubSchedule(page, id) {
  if (!page?.id) return '';
  const params = new URLSearchParams({ tab: 'schedule' });
  if (id) params.set('event', id);
  return 'https://smarter.poker/hub/social-pages/' + encodeURIComponent(page.slug || page.id) + '?' + params;
}

export function entryLabel(t) {
  const amount = Number(t.buyin_amount || 0);
  const fee = Number(t.buyin_fee || 0);
  if (!amount && !fee) return 'Freeroll';
  return '$' + amount.toLocaleString('en-US') + (fee ? ' + $' + fee.toLocaleString('en-US') : '');
}

export function shareCaption(rows, venue, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return [venue, ...rows.map(t => [t.name, fmt.format(new Date(t.scheduled_start)), entryLabel(t),
    t.starting_chips ? Number(t.starting_chips).toLocaleString('en-US') + ' Chips' : ''].filter(Boolean).join(' • '))].join('\n');
}

export function shareLinks(url, caption) {
  if (!url) return [];
  const u = encodeURIComponent(url);
  const full = encodeURIComponent(caption + '\n' + url);
  return [
    ['Facebook', 'https://www.facebook.com/sharer/sharer.php?u=' + u],
    ['X', 'https://twitter.com/intent/tweet?url=' + u + '&text=' + encodeURIComponent(Array.from(caption).slice(0, 190).join(''))],
    ['WhatsApp', 'https://wa.me/?text=' + full],
    ['Telegram', 'https://t.me/share/url?url=' + u + '&text=' + encodeURIComponent(caption)],
    ['LinkedIn', 'https://www.linkedin.com/sharing/share-offsite/?url=' + u],
    ['Email', 'mailto:?subject=Tournament%20Schedule&body=' + full],
  ];
}

export function zoneName(zone, day, short = false) {
    if (!zone || !day) return '';
    return new Intl.DateTimeFormat('en-US', {timeZone:zone, timeZoneName:short ? 'shortGeneric' : 'longGeneric'})
        .formatToParts(new Date(day + 'T12:00Z')).find(p => p.type === 'timeZoneName')?.value || zone;
}
