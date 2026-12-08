/**
 * How a table is named on screen (2026-12-08).
 *
 * Most tables are created with table_name "Table N" (57 of 67 in production),
 * and screens printed "Table {number}" followed by the name, so staff read
 * "Table 1 · Table 1". A name that only repeats the number is dropped; a real
 * name ("Feature Table", "High Limit") is kept beside the number.
 */
export function tableDisplayName(tableNumber, tableName) {
  const num = tableNumber === undefined || tableNumber === null || tableNumber === '' ? '' : String(tableNumber);
  const name = typeof tableName === 'string' ? tableName.trim() : '';
  const base = num ? `Table ${num}` : (name || 'Table');
  if (!name) return base;
  const plain = name.toLowerCase().replace(/\s+/g, ' ');
  if (num && (plain === `table ${num}` || plain === `t${num}` || plain === num)) return base;
  if (!num) return name;
  return `${base} · ${name}`;
}
