import { createHash } from 'node:crypto';

// A room/table scoped primary key lets the database arbitrate simultaneous
// retries across server instances, including a retry after dispatch completes.
export function tabletRequestId(key, venueId, tableNumber, operation) {
  if (typeof key !== 'string' || !key || key.length > 160) return null;
  const hex = createHash('sha256')
    .update(JSON.stringify([operation, String(venueId), Number(tableNumber), key]))
    .digest('hex').slice(0, 32);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
