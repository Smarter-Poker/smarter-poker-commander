function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  const [year, month, day] = value.split('-').map(Number);
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

export function leaderboardDateError(start, end) {
  if (!isDateKey(start) || !isDateKey(end)) return 'Enter Valid Start And End Dates.';
  return end < start ? 'End Date Must Be On Or After Start Date.' : '';
}
