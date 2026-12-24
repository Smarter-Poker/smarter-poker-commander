import { generateRecurringOccurrences, MAX_SERIES_OCCURRENCES } from '../commander/recurringSeries';
import { zonedTimeToDate } from '../commander/businessDate';

export function previewSeries(body, zone, now = Date.now()) {
  const count = Number(body.count ?? 4);
  const startTime = body.start_time ?? body.startTime ?? '19:00';
  if (!Number.isInteger(count) || count < 1 || count > MAX_SERIES_OCCURRENCES)
    throw new Error('Choose 1 To 12 Dates');
  if (typeof startTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(startTime))
    throw new Error('Choose A Valid Start Time');
  if (body.max_players != null && (!Number.isInteger(Number(body.max_players)) ||
    Number(body.max_players) < 2 || Number(body.max_players) > 200))
    throw new Error('Choose 2 To 200 Seats');
  const first = body.cadence === 'first_weekday';
  const dates = generateRecurringOccurrences({
    startDate: body.start_date ?? body.startDate, cadence: first ? 'monthly' : body.cadence || 'weekly',
    count, dayOfWeek: body.day_of_week ?? body.dayOfWeek ?? null, startTime,
  });
  if (first) {
    const weekday = dates[0].day_of_week;
    if (Number(dates[0].scheduled_date.slice(-2)) > 7)
      throw new Error('Pick The First Occurrence Of That Weekday This Month');
    for (const date of dates) {
      const month=date.scheduled_date.slice(0,7);
      const day = 1+(weekday-new Date(month+'-01T12:00:00Z').getUTCDay()+7)%7;
      date.scheduled_date=month+'-0'+day;
      date.cadence=body.cadence;
      date.day_of_week=weekday;
      date.series_key=body.cadence+':'+date.scheduled_date+':'+startTime;
    }
  }
  const excluded = body.skip_dates ?? [];
  if (!Array.isArray(excluded) || excluded.length>dates.length || new Set(excluded).size!==excluded.length ||
      excluded.some(key=>!dates.some(date=>date.scheduled_date===key))) throw new Error('Check Skipped Dates');
  const selected=dates.filter(d=>!excluded.includes(d.scheduled_date));
  if (!selected.length) throw new Error('Keep At Least One Date');
  const [hours, minutes] = startTime.split(':').map(Number);
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  for (const date of selected) {
    const instant = zonedTimeToDate(date.scheduled_date, zone, hours, minutes);
    if (!instant || instant.valueOf() <= now) throw new Error('Choose A Future Start Time');
    if (clock.format(instant) !== startTime.slice(0,5)) throw new Error('Choose A Time Outside The Daylight Saving Gap');
  }
  return selected;
}
