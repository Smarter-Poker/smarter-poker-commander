// Retain the floor's string boundaries when the last table in a string closes.
// Only assigned table numbers are exposed to a paired tablet.
export function dealerStrings(tables, boundaries = []) {
  const ends = Array.isArray(boundaries) ? boundaries.map(Number).filter(Number.isInteger) : [];
  const rows = [...(tables || [])].sort((a, b) => a.table_number - b.table_number);
  const groups = [];
  let current = [];
  rows.forEach((t, i) => {
    const number = Number(t.table_number);
    const next = Number(rows[i + 1]?.table_number);
    current.push(number);
    if (t.is_break_table || t.features?.dealer_break_table === true ||
        ends.some(end => number <= end && (!next || end < next)) || (ends.length && current.length === 6)) {
      groups.push(current);
      current = [];
    }
  });
  if (current.length) groups.push(current);
  return groups;
}
