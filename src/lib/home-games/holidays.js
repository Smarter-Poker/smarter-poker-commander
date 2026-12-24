// United States holidays a home game most often skips. The Repeat A Game
// preview names them beside each date and can untick them in one press; the
// host still decides, and nothing is skipped without the host's choice.
const FIXED = { '01-01': "New Year's Day", '07-04': 'Independence Day', '12-24': 'Christmas Eve', '12-25': 'Christmas Day', '12-31': "New Year's Eve" };

// Day of the month for the nth (1-based) or last (-1) weekday of a month.
function nthWeekday(year, month, weekday, nth) {
  if (nth > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7;
  }
  const last = new Date(Date.UTC(year, month, 0));
  return last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7);
}

/** Holiday name for a YYYY-MM-DD date key, or '' when it is not one. */
export function holidayName(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!match) return '';
  const [year, month, day] = match.slice(1).map(Number);
  const fixed = FIXED[match[2] + '-' + match[3]];
  if (fixed) return fixed;
  if (month === 5 && day === nthWeekday(year, 5, 1, -1)) return 'Memorial Day';
  if (month === 9 && day === nthWeekday(year, 9, 1, 1)) return 'Labor Day';
  if (month === 11 && day === nthWeekday(year, 11, 4, 4)) return 'Thanksgiving';
  return '';
}

/** The date keys in `dates` that fall on a holiday. */
export function holidayDates(dates) {
  return (Array.isArray(dates) ? dates : []).filter((key) => holidayName(key) !== '');
}
